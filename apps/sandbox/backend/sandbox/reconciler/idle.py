"""The idle rule (docs/SANDBOX_TDD.md, Staying on while in use): a running
sandbox nobody has used for `stop_after` minutes is stopped. A held run keeps
it on for at most `SANDBOX_HOLD_MAX_SECONDS` from the run's start; then the
hold is released and the sandbox stops as any idle one does. Pure: it reads
the sandbox's desired and reported fields, its runs, and what its machine says."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Iterable, Optional

from sandbox import conf
from sandbox.entities.sandbox import Run, Sandbox
from sandbox.runs import MachineStatus, machine_run_id


@dataclass(frozen=True)
class Decision:
    # Record that it is in use now.
    heartbeat: bool = False
    # Stop it: nothing has used it since this moment.
    stop_since: Optional[datetime] = None


def latest_use(sandbox: Sandbox) -> Optional[datetime]:
    """The last heartbeat or `Start` the app recorded."""
    return max((at for at in (sandbox.last_active_at, sandbox.started_at) if at is not None), default=None)


def _due(started_at: Optional[datetime], now: datetime) -> bool:
    """Whether a hold that began at `started_at` has lasted the maximum."""
    return started_at is not None and now - started_at >= conf.hold_max()


def holds_to_release(open_runs: Iterable[Run], status: MachineStatus, now: datetime) -> list[Run]:
    """The held runs, still going in the machine, whose hold has lasted the maximum since the run started and
    is not yet recorded as released."""
    return [
        run for run in open_runs
        if run.holding and _going(status, run) and _due(run.started_at, now)
    ]


def released(open_runs: Iterable[Run], status: MachineStatus, now: datetime) -> frozenset[str]:
    """The machine's runs whose hold no longer keeps the sandbox on: recorded as released, or past the maximum
    (by the entity's start, or by the machine's own clock for a run the app has no open entity for)."""
    by_id = {machine_run_id(run.entity_id): run for run in open_runs}
    gone = set()
    for run_id, state in status.runs.items():
        if not state.hold or state.ended:
            continue
        run = by_id.get(run_id)
        if run is not None:
            if run.hold_released_at is not None or _due(run.started_at, now):
                gone.add(run_id)
        elif _due(state.started_at, status.now):
            gone.add(run_id)
    return frozenset(gone)


def _going(status: MachineStatus, run: Run) -> bool:
    state = status.runs.get(machine_run_id(run.entity_id))
    return state is not None and not state.ended


def decide(sandbox: Sandbox, status: MachineStatus, now: datetime,
           released_holds: frozenset[str] = frozenset()) -> Decision:
    """`released_holds`: the machine's held runs whose hold no longer counts (`released`)."""
    quiet = status.idle_for
    if status.held_except(released_holds) or (quiet is not None and quiet < conf.RECENT_ACTIVITY):
        last = sandbox.last_active_at
        return Decision(heartbeat=last is None or now - last >= conf.HEARTBEAT_EVERY)
    latest = latest_use(sandbox)
    if latest is None:
        return Decision()
    unused_for = now - latest
    if quiet is not None:
        # Its own record counts too, so a pass that was late never stops a machine used in the meantime.
        unused_for = min(unused_for, quiet)
    if unused_for >= timedelta(minutes=sandbox.stop_after):
        return Decision(stop_since=latest)
    return Decision()
