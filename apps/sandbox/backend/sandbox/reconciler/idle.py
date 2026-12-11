"""The idle rule (docs/SANDBOX_TDD.md, Staying on while in use): a running
sandbox nobody has used for `stop_after` minutes is stopped. Pure: it reads
the sandbox's desired and reported fields and what its machine says."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional

from sandbox import conf
from sandbox.entities.sandbox import Sandbox
from sandbox.runs import MachineStatus


@dataclass(frozen=True)
class Decision:
    # Record that it is in use now.
    heartbeat: bool = False
    # Stop it: nothing has used it since this moment.
    stop_since: Optional[datetime] = None


def latest_use(sandbox: Sandbox) -> Optional[datetime]:
    """The last heartbeat or `Start` the app recorded."""
    return max((at for at in (sandbox.last_active_at, sandbox.started_at) if at is not None), default=None)


def decide(sandbox: Sandbox, status: MachineStatus, now: datetime) -> Decision:
    quiet = status.idle_for
    if status.held or (quiet is not None and quiet < conf.RECENT_ACTIVITY):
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
