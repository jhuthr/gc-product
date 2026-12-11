"""The action table (docs/SANDBOX_TDD.md, Reconciler): what makes the provider
match one sandbox's desired state. Pure: it reads the sandbox's desired fields
and what the provider has, never an observed field."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Optional, Union

from sandbox import conf
from sandbox.entities.sandbox import DesiredState, ObservedStatus, Sandbox
from sandbox.providers.port import Found, Machine, Snapshot


@dataclass(frozen=True)
class Restore:
    """Start: a new machine from the saved state."""
    snapshot: Snapshot


@dataclass(frozen=True)
class Save:
    """Stop: save the machine, then delete it."""
    machine: Machine


@dataclass(frozen=True)
class Renew:
    """Keep a running machine past the provider's lifetime."""
    machine: Machine


@dataclass(frozen=True)
class Destroy:
    """Delete a machine that is not the sandbox's newest."""
    machine: Machine


@dataclass(frozen=True)
class DeleteSnapshot:
    """Delete saved state that is superseded or kept longer than `keep_saved_for`."""
    snapshot: Snapshot
    expired: bool = False


Step = Union[Restore, Save, Renew, Destroy, DeleteSnapshot]


def expired(snapshot: Snapshot, sandbox: Sandbox, now: datetime) -> bool:
    """By the provider's own timestamp."""
    return now - snapshot.created_at > timedelta(days=sandbox.keep_saved_for)


def plan(sandbox: Sandbox, found: Found, now: datetime) -> list[Step]:
    """The steps, in order, that leave the provider as the sandbox wants it. Empty in steady state."""
    machine, snapshot = found.machine, found.snapshot
    # One machine is the sandbox's: an older one, or one that cannot run, goes.
    steps: list[Step] = [Destroy(other) for other in found.machines if other != machine]
    if sandbox.desired_state == DesiredState.RUNNING:
        if machine is not None:
            # Its snapshots wait for the next stop: the provider keeps the one it was restored from.
            if machine.expires_at is not None and machine.expires_at - now < conf.RENEW_BELOW:
                steps.append(Renew(machine))
        elif snapshot is not None:
            steps.append(Restore(snapshot))
            steps += [DeleteSnapshot(older) for older in found.snapshots[1:]]
        return steps
    if machine is not None:
        steps.append(Save(machine))
        steps += [DeleteSnapshot(older) for older in found.snapshots]
    elif snapshot is not None:
        if expired(snapshot, sandbox, now):
            steps += [DeleteSnapshot(each, expired=True) for each in found.snapshots]
        else:
            steps += [DeleteSnapshot(older) for older in found.snapshots[1:]]
    return steps


def status_of(found: Found) -> tuple[ObservedStatus, Optional[datetime]]:
    """What the provider has, and when its saved state was taken."""
    if found.machine is not None:
        return ObservedStatus.RUNNING, None
    if found.snapshot is not None:
        return ObservedStatus.STOPPED, found.snapshot.created_at
    return ObservedStatus.GONE, None
