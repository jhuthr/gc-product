"""The provider port: what the app asks of a service that runs machines
(docs/SANDBOX_TDD.md, Provider port). Machines and snapshots carry the
provider's ids and times in memory only; no entity stores them."""
from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from datetime import datetime
from typing import ClassVar, Mapping, Optional, Sequence


@dataclass(frozen=True)
class MachineSpec:
    image: str
    vcpu: int
    memory_gib: int
    disk_gib: int


@dataclass(frozen=True)
class Machine:
    id: str
    key: str
    # When it was made, or the nearest the provider tells. Only orders a key's machines.
    created_at: datetime
    # When the provider deletes it unless it is renewed first.
    expires_at: Optional[datetime] = None
    # The provider has it and it cannot run: it is deleted, and the sandbox started from its saved state.
    broken: bool = False


@dataclass(frozen=True)
class Snapshot:
    id: str
    key: str
    name: str
    created_at: datetime


@dataclass(frozen=True)
class Found:
    """What the provider has for one key, newest first."""
    machines: tuple[Machine, ...] = ()
    snapshots: tuple[Snapshot, ...] = ()

    @property
    def machine(self) -> Optional[Machine]:
        """The sandbox's machine: the newest that can run."""
        return next((machine for machine in self.machines if not machine.broken), None)

    @property
    def snapshot(self) -> Optional[Snapshot]:
        return self.snapshots[0] if self.snapshots else None


@dataclass(frozen=True)
class Inventory:
    """Everything in the deployment's project at the provider. A machine or
    snapshot that carries no key has `key == ''`."""
    machines: tuple[Machine, ...] = ()
    snapshots: tuple[Snapshot, ...] = ()
    secrets: tuple[str, ...] = ()

    def of(self, key: str) -> Found:
        return Found(
            machines=_newest_first(m for m in self.machines if m.key == key),
            snapshots=_newest_first(s for s in self.snapshots if s.key == key),
        )

    def keys(self) -> set[str]:
        return {item.key for item in (*self.machines, *self.snapshots)}


def _newest_first(items) -> tuple:
    return tuple(sorted(items, key=lambda item: (item.created_at, item.id), reverse=True))


@dataclass(frozen=True)
class ExecResult:
    exit_code: int
    output: str


@dataclass(frozen=True)
class Upstream:
    """Where the preview proxy forwards a machine's port, and the headers the provider wants."""
    url: str
    headers: Mapping[str, str] = field(default_factory=dict)
    expires_at: Optional[datetime] = None


class ProviderError(Exception):
    """The only error an adapter raises. Codes: `unavailable` (the provider did
    not answer, or answered with an outage), `in_use` (a snapshot a machine was
    restored from, while that machine exists), `not_found`, `refused` (a limit
    or a bad request), `no_key`."""

    def __init__(self, code: str, message: str, *, retryable: bool):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.retryable = retryable

    def __reduce__(self):
        return _provider_error, (type(self), self.code, self.message, self.retryable)


def _provider_error(cls, code: str, message: str, retryable: bool) -> 'ProviderError':
    return cls(code, message, retryable=retryable)


class SandboxProvider(ABC):
    """One adapter per provider. `create`, `snapshot` and `restore` are safe to
    repeat: a second call with the same key or name returns what the first made.
    Every method raises only `ProviderError`."""

    name: ClassVar[str]
    needs_key: ClassVar[bool] = True

    def __init__(self, api_key: Optional[str], settings: Mapping):
        self.api_key = api_key
        self.settings = dict(settings)

    @abstractmethod
    async def create(self, spec: MachineSpec, key: str, *, secrets: Sequence[str] = ()) -> Machine:
        """A started machine labelled `key`, with the named secrets attached;
        the existing one when the key already has a machine."""

    @abstractmethod
    async def find(self, key: str) -> Found:
        """Every machine and snapshot labelled `key`."""

    @abstractmethod
    async def snapshot(self, machine: Machine, name: str) -> Snapshot:
        """Save the machine's memory and disk under `name`; ready on return. The machine carries on."""

    @abstractmethod
    async def restore(self, snapshot: Snapshot, key: str) -> Machine:
        """A new started machine from the snapshot, processes running, labelled `key`."""

    @abstractmethod
    async def destroy(self, machine: Machine) -> None:
        """Delete the machine. One already gone is not an error."""

    @abstractmethod
    async def delete_snapshot(self, snapshot: Snapshot) -> None:
        """Delete the snapshot. Raises `in_use` (retryable) while a machine restored from it exists."""

    @abstractmethod
    async def renew(self, machine: Machine) -> Machine:
        """Move the machine's `expires_at` a full lifetime from now. Raises `refused` when the provider will not."""

    @abstractmethod
    async def inventory(self) -> Inventory:
        """Everything in the project."""

    @abstractmethod
    async def exec(self, machine: Machine, command: str, *, timeout: int = 30) -> ExecResult:
        """Run a shell command in the machine and return its exit code and output."""

    @abstractmethod
    async def upstream(self, machine: Machine, port: int) -> Upstream:
        """Where to reach `port` of the machine."""

    @abstractmethod
    async def attach_secrets(self, machine: Machine, names: Sequence[str]) -> None:
        """Make exactly the named secrets available to the machine's new processes."""

    @abstractmethod
    async def put_secret(self, name: str, value: str, hosts: Sequence[str]) -> None:
        """Store or replace a secret. The provider swaps its value into HTTPS requests to `hosts` only."""

    @abstractmethod
    async def delete_secret(self, name: str) -> None:
        """Delete a secret. One already gone is not an error."""

    @abstractmethod
    async def secret_names(self) -> list[str]:
        """The names of every secret in the project."""

    async def close(self) -> None:
        """Release the adapter's connections."""
