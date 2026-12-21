"""Carrying out the plan at the provider. Every caller holds the sandbox's
lock and has read the sandbox after taking it."""
from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional, Sequence

from graphcore.public.background import all_entities
from graphcore.public.persistence import AllOf, Equal

from sandbox import coding_agents, conf, keys, runs
from sandbox.entities.sandbox import ObservedStatus, Sandbox, Secret
from sandbox.providers import registry
from sandbox.providers.port import Found, Machine, ProviderError, SandboxProvider, Snapshot
from sandbox.reconciler.plan import DeleteSnapshot, Destroy, Renew, Restore, Save, Step, plan, status_of

logger = logging.getLogger(__name__)

# How long a stop waits for the provider to let go of the snapshot its machine came from.
IN_USE_TRIES = 6
IN_USE_PAUSE = 1.0
# A new machine's first command can go unanswered (Daytona's proxy answers 504).
ALLOW_TRIES = 2
# A machine the provider will not renew is stopped and started once this close to its end.
RESTART_BELOW_SECONDS = 3600


@dataclass(frozen=True)
class Outcome:
    """What the provider has for a sandbox once the plan has run."""
    status: ObservedStatus
    saved_at: Optional[datetime] = None
    machine: Optional[Machine] = None
    snapshot: Optional[Snapshot] = None


async def pause(seconds: float) -> None:
    await asyncio.sleep(seconds)


async def converge(sandbox: Sandbox) -> Outcome:
    """Make the provider match the sandbox's desired state and say what it has."""
    provider = registry.provider(sandbox.provider)
    key = keys.key_of(sandbox.entity_id)
    found = await provider.find(key)
    return await execute(provider, sandbox, found, plan(sandbox, found, conf.now()))


async def execute(provider: SandboxProvider, sandbox: Sandbox, found: Found, steps: list[Step]) -> Outcome:
    key = keys.key_of(sandbox.entity_id)
    machines, snapshots = list(found.machines), list(found.snapshots)
    for step in steps:
        if isinstance(step, Destroy):
            await provider.destroy(step.machine)
            machines.remove(step.machine)
        elif isinstance(step, Restore):
            machines.insert(0, await _restore(provider, step.snapshot, key, sandbox))
        elif isinstance(step, Save):
            snapshots.insert(0, await _save(provider, step.machine, key, snapshots))
            machines.remove(step.machine)
        elif isinstance(step, Renew):
            await _renew(provider, step.machine, key, sandbox, machines, snapshots)
        elif isinstance(step, DeleteSnapshot):
            if await _delete_snapshot(provider, step.snapshot):
                snapshots.remove(step.snapshot)
    after = Found(machines=tuple(machines), snapshots=tuple(snapshots))
    status, saved_at = status_of(after)
    return Outcome(status=status, saved_at=saved_at, machine=after.machine, snapshot=after.snapshot)


async def _save(provider: SandboxProvider, machine: Machine, key: str, existing: list) -> Snapshot:
    try:
        await provider.exec(machine, runs.PRUNE_COMMAND, timeout=60)
    except ProviderError as exc:
        logger.info("Could not prune the build cache of %s before saving it: %s", key, exc)
    # A provider answers a name it has with the snapshot it has: never the name of an earlier stop's,
    # or this machine would be deleted with only that older state saved.
    taken, at = {snapshot.name for snapshot in existing}, conf.now()
    while keys.snapshot_name(key, at) in taken:
        at += timedelta(seconds=1)
    snapshot = await provider.snapshot(machine, keys.snapshot_name(key, at))
    await provider.destroy(machine)
    return snapshot


async def _restore(provider: SandboxProvider, snapshot: Snapshot, key: str, sandbox: Sandbox) -> Machine:
    machine = await provider.restore(snapshot, key)
    await sync_secrets(provider, machine, sandbox.owner)
    # Told again: the choice may have changed while it was stopped.
    await allow_keys(provider, machine, sandbox.api_key_agents)
    return machine


async def _renew(provider: SandboxProvider, machine: Machine, key: str, sandbox: Sandbox,
                 machines: list, snapshots: list) -> None:
    try:
        renewed = await provider.renew(machine)
    except ProviderError as exc:
        if exc.code != 'refused':
            raise
        remaining = (machine.expires_at - conf.now()).total_seconds()
        if remaining > RESTART_BELOW_SECONDS:
            return
        # The provider will not extend it: stop and start once, so it is saved before it is deleted.
        logger.info("%s cannot be renewed (%s); restarting it", key, exc.message)
        saved = await _save(provider, machine, key, snapshots)
        machines.remove(machine)
        machines.insert(0, await _restore(provider, saved, key, sandbox))
        for older in list(snapshots):
            if await _delete_snapshot(provider, older):
                snapshots.remove(older)
        snapshots.insert(0, saved)
        return
    machines[machines.index(machine)] = renewed


async def _delete_snapshot(provider: SandboxProvider, snapshot: Snapshot) -> bool:
    """Delete a snapshot, waiting a little while the machine restored from it
    is still being deleted. False when the provider still holds it: a later
    pass deletes it."""
    for attempt in range(IN_USE_TRIES):
        try:
            await provider.delete_snapshot(snapshot)
            return True
        except ProviderError as exc:
            if exc.code != 'in_use':
                raise
            if attempt + 1 < IN_USE_TRIES:
                await pause(IN_USE_PAUSE)
    return False


async def sync_secrets(provider: SandboxProvider, machine: Machine, owner_id: Optional[str]) -> bool:
    """Give a running machine its owner's secrets as the provider has them now,
    each under the name the owner chose. A machine that cannot take them keeps
    running: its runs say what is missing. False when it could not take them."""
    try:
        if owner_id:
            await provider.attach_secrets(machine, await owner_secrets(provider, owner_id))
        await runs.sync_secrets(provider, machine)
    except ProviderError as exc:
        logger.warning("Could not give %s its owner's secrets: %s", machine.key, exc)
        return False
    return True


async def owner_secrets(provider: SandboxProvider, owner_id: str) -> list[str]:
    """The provider's names of the secrets a person has stored there, from the app's own record of them: a
    provider's list can lag a store or a delete by seconds (Daytona's does, and can answer older than it just
    did), and what a machine is given must not."""
    where = AllOf((Equal('holder', owner_id), Equal('provider', provider.name)))
    names, cursor = set(), None
    while True:
        page = await all_entities('sandbox', Secret, where=where, cursor=cursor)
        names.update(keys.provider_secret(owner_id, secret.name) for secret in page.entities)
        cursor = page.next_cursor
        if cursor is None:
            return sorted(names)


async def allow_keys(provider: SandboxProvider, machine: Machine, agents: Sequence[str]) -> bool:
    """Tell a running machine which coding agents run on their provider's API key in it, in place of what it was
    told before. False when it was not told: it keeps what it was told before, and a new machine lets none."""
    allowed = {agent: [coding_agents.API_KEYS[agent]] for agent in agents if agent in coding_agents.API_KEYS}
    for attempt in range(ALLOW_TRIES):
        try:
            if await runs.allow_keys(provider, machine, allowed):
                return True
            logger.info("%s is of an image from before API keys were a choice: its agents run on any it has", machine.key)
            return False
        except ProviderError as exc:
            if not exc.retryable or attempt + 1 == ALLOW_TRIES:
                logger.warning("Could not tell %s which coding agents run on an API key: %s", machine.key, exc)
                return False
    return False
