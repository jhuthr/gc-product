"""The reconciler (docs/SANDBOX_TDD.md, Reconciler): a pass over every sandbox
that decides what each needs and runs it as the sandbox's owner, then sweeps
the provider's project. It writes nothing itself: every change to a sandbox or
its machine is a strategy, authorized and recorded like anyone's."""
from __future__ import annotations

import asyncio
import logging
import re
from dataclasses import dataclass, field
from typing import Optional

from graphcore.public.background import all_entities, graph_api, principal
from graphcore.public.persistence import Equal
from graphcore.public.strategies import StrategyRequestPayload

from sandbox import conf, keys, locks, runs
from sandbox.entities.sandbox import DesiredState, Run, Sandbox
from sandbox.providers import registry
from sandbox.providers.port import Found, Inventory, Machine, ProviderError, SandboxProvider
from sandbox.reconciler import idle, sweep
from sandbox.reconciler.plan import plan, status_of
from sandbox.strategies.commands import ReleaseHold
from sandbox.strategies.sandboxes import Heartbeat, Observe, Stop

logger = logging.getLogger(__name__)

APP_ID = 'sandbox'
# Sandboxes visited at once in a pass: enough to finish well inside a pass, few enough for a provider's rate limit.
CONCURRENCY = 8
_LOCAL_ID = re.compile(r'^[0-9a-hjkmnp-tv-z]{12}$')


@dataclass
class PassResult:
    """What a pass did, for its log line and for tests."""
    skipped: bool = False
    sandboxes: int = 0
    observed: list[str] = field(default_factory=list)
    heartbeats: list[str] = field(default_factory=list)
    stopped: list[str] = field(default_factory=list)
    runs_observed: list[str] = field(default_factory=list)
    runs_killed: list[str] = field(default_factory=list)
    holds_released: list[str] = field(default_factory=list)
    unreachable: list[str] = field(default_factory=list)
    swept: dict[str, sweep.Swept] = field(default_factory=dict)


async def every(entity_type: type, where=None) -> list:
    """Every entity of one of the app's types, whoever owns it."""
    found, cursor = [], None
    while True:
        page = await all_entities(APP_ID, entity_type, where=where, cursor=cursor, limit=200)
        found += page.entities
        cursor = page.next_cursor
        if cursor is None:
            return found


async def one(entity_type: type, entity_id: str):
    """The entity with this id, or None when it does not exist: asked for by id, never inferred from a list."""
    return next(iter((await all_entities(APP_ID, entity_type, where=Equal('entity_id', entity_id), limit=1)).entities), None)


async def run_as(owner_id: Optional[str], payload: StrategyRequestPayload) -> bool:
    """Run a strategy as a sandbox's owner. False when it was refused or failed, which the next pass meets again."""
    if not owner_id:
        logger.error("%s on %s has no owner to run as", payload.strategy_name, payload.target_entity_id)
        return False
    (outcome,) = await graph_api().execute_strategies(principal(owner_id), [payload], wait=True)
    if outcome.status != 'succeeded':
        log = logger.info if outcome.error_code == 'conflict' else logger.warning
        log("%s on %s as its owner: %s (%s)", payload.strategy_name, payload.target_entity_id, outcome.error,
            outcome.error_code)
    return outcome.status == 'succeeded'


async def visit_one(sandbox_id: str) -> None:
    """Bring one sandbox's machine and observed fields up to date now. Strategies ask for this when they change
    what a sandbox should be."""
    sandbox = await one(Sandbox, sandbox_id)
    if sandbox is not None:
        await run_as(sandbox.owner, Observe.request_constructor(sandbox_id))


async def run_pass() -> PassResult:
    result = PassResult()
    async with locks.pass_lock() as held:
        if not held:
            result.skipped = True
            return result
        sandboxes = await every(Sandbox)
        open_runs: dict[str, list[Run]] = {}
        for run in await every(Run, where=Equal('ended_at', None)):
            open_runs.setdefault(run.parent_id, []).append(run)
        result.sandboxes = len(sandboxes)
        inventories: dict[str, Inventory] = {}
        for name in conf.providers():
            try:
                inventories[name] = await registry.provider(name).inventory()
            except ProviderError as exc:
                # Nothing is decided about a project that could not be read.
                result.unreachable.append(name)
                logger.warning("Could not list what %s has: %s", name, exc)
        gate = asyncio.Semaphore(CONCURRENCY)

        async def visit(sandbox: Sandbox) -> None:
            inventory = inventories.get(str(sandbox.provider))
            if inventory is None:
                return
            async with gate:
                try:
                    await _visit(sandbox, inventory.of(keys.key_of(sandbox.entity_id)),
                                 open_runs.get(sandbox.entity_id, []), result)
                except ProviderError as exc:
                    logger.warning("Could not visit %s: %s", sandbox.entity_id, exc)
                except Exception:
                    logger.exception("Could not visit %s", sandbox.entity_id)

        await asyncio.gather(*(visit(sandbox) for sandbox in sandboxes))
        known = {sandbox.entity_id for sandbox in sandboxes}
        for name, inventory in inventories.items():
            try:
                result.swept[name] = await sweep.sweep(name, registry.provider(name), inventory, known)
            except Exception:
                logger.exception("Could not sweep %s", name)
    return result


def _settled(sandbox: Sandbox, found: Found) -> bool:
    """Whether the provider has what the sandbox should be and the sandbox's observed fields say so."""
    if plan(sandbox, found, conf.now()):
        return False
    return (sandbox.observed_status, sandbox.saved_at, sandbox.error) == (*status_of(found), None)


async def _visit(sandbox: Sandbox, found: Found, open_runs: list[Run], result: PassResult) -> None:
    provider = registry.provider(sandbox.provider)
    if not _settled(sandbox, found):
        result.observed.append(sandbox.entity_id)
        await run_as(sandbox.owner, Observe.request_constructor(sandbox.entity_id))
        found = await provider.find(keys.key_of(sandbox.entity_id))
    if sandbox.desired_state != DesiredState.RUNNING or found.machine is None:
        return
    status = await runs.status(provider, found.machine)
    await _runs(sandbox, provider, found.machine, status, open_runs, result)
    now = conf.now()
    for run in idle.holds_to_release(open_runs, status, now):
        # Recorded so it is shown, and never applied again; the decision below counts it as released either way.
        if await run_as(sandbox.owner, ReleaseHold.request_constructor(run.entity_id)):
            result.holds_released.append(run.entity_id)
    decision = idle.decide(sandbox, status, now, idle.released(open_runs, status, now))
    if decision.heartbeat:
        result.heartbeats.append(sandbox.entity_id)
        await run_as(sandbox.owner, Heartbeat.request_constructor(sandbox.entity_id))
    elif decision.stop_since is not None:
        # Refused if a heartbeat or a start landed after what this pass read.
        if await run_as(sandbox.owner, Stop.request_constructor(
                sandbox.entity_id, idle_since=decision.stop_since.isoformat())):
            result.stopped.append(sandbox.entity_id)


async def _runs(sandbox: Sandbox, provider: SandboxProvider, machine: Machine, status: runs.MachineStatus,
                open_runs: list[Run], result: PassResult) -> None:
    """Record the runs that ended, and stop the ones whose entity was deleted."""
    unfinished = set()
    for run in open_runs:
        machine_id = runs.machine_run_id(run.entity_id)
        unfinished.add(machine_id)
        state = status.runs.get(machine_id)
        if state is None or state.ended:
            result.runs_observed.append(run.entity_id)
            await run_as(sandbox.owner, Observe.request_constructor(run.entity_id))
    backend_id = keys.backend_of(sandbox.entity_id)
    for machine_id, state in status.runs.items():
        # Only a run the app started, and only once its entity is looked up and gone: a run a person
        # started by hand in a terminal is theirs.
        if state.ended or machine_id in unfinished or not _LOCAL_ID.fullmatch(machine_id):
            continue
        if await one(Run, keys.entity_id(backend_id, machine_id)) is None:
            result.runs_killed.append(machine_id)
            await runs.kill(provider, machine, machine_id)
