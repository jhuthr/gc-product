"""The Daytona adapter, on Daytona's v2 API (docs/SANDBOX_TDD.md, Provider port).

- A machine is a Daytona sandbox named and labelled with its key. A snapshot's
  name starts with its key. Nothing else ties them to a sandbox entity.
- Daytona's lists (of sandboxes, snapshots and secrets) lag a second or so
  behind a change, and for about as long a read of a sandbox can still say
  `creating` of one that has started. A read of one thing by id or by name
  does not lag. So whatever changes something here returns once the list
  shows it, `find` reads again by id each thing the lists name, and a call
  into a machine waits for it to be started. `inventory` is the lists as
  they are.
- A create is sent with a key made from the sandbox's key and the request
  itself. Daytona answers a repeated key with the machine it made, or makes
  another once that one is deleted: so `create` and `restore` are safe to
  repeat, and a snapshot can be restored again.
- Every machine is given the longest lifetime Daytona allows, 24 hours, and
  no idle timeout: the app decides when a sandbox stops."""
from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import weakref
from datetime import datetime, timedelta, timezone
from typing import Mapping, Optional, Sequence

from daytona import AsyncDaytona, DaytonaConfig
from daytona.v2 import Resources
from daytona.v2 import errors as daytona_errors

from sandbox import conf, keys
from sandbox.providers.port import (
    ExecResult, Found, Inventory, Machine, MachineSpec, ProviderError, SandboxProvider, Snapshot, Upstream,
)

logger = logging.getLogger(__name__)

KEY_LABEL = 'gc-key'
DEFAULT_REGION = 'us'
LIFETIME_SECONDS = int(conf.MACHINE_LIFETIME.total_seconds())
LIFECYCLE = {'timeout_seconds': LIFETIME_SECONDS, 'on_timeout': 'delete'}
PREVIEW_TOKEN_HEADER = 'X-Daytona-Preview-Token'
# Without it Daytona answers a browser's first visit to a preview address with a warning page of its own.
SKIP_WARNING_HEADER = 'X-Daytona-Skip-Preview-Warning'

# States of a sandbox at Daytona.
_COMING_UP = frozenset({'queued', 'creating', 'starting'})
_ASLEEP = frozenset({'stopped', 'paused', 'stopping', 'pausing'})
_GONE = frozenset({'destroying', 'destroyed'})

START_TIMEOUT = 180
# How long a call into a machine waits for one that is not started yet.
RESUME_TIMEOUT = 60
DELETE_TIMEOUT = 120
SNAPSHOT_TIMEOUT = 900
IMAGE_TIMEOUT = 3600
# How long a change waits for Daytona's list to show it, and how often it looks.
INDEX_TIMEOUT = 15
INDEX_POLL = 0.3
# How long `find` keeps asking when the list shows a key nothing at all: the list can leave out a machine it
# showed a moment before, and "nothing" would read as the sandbox's machine and saved state being gone.
FIND_AGAIN_TIMEOUT = 5
# How long a change to a machine's secrets waits for the machine to have it (about half a second, measured).
SECRETS_TIMEOUT = 30
SECRETS_POLL = 0.1
PAGE = 100


def _error(exc: Exception, doing: str) -> ProviderError:
    """Any failure as the port's one error."""
    if isinstance(exc, ProviderError):
        return exc
    message = str(getattr(exc, 'message', None) or exc) or type(exc).__name__
    if isinstance(exc, (daytona_errors.SandboxTerminalStateError, daytona_errors.GoneError,
                        daytona_errors.NotFoundError)):
        return ProviderError('not_found', f"{doing}: {message}", retryable=False)
    if isinstance(exc, daytona_errors.SandboxNotRunningError):
        return ProviderError('unavailable', f"{doing}: {message}", retryable=True)
    if isinstance(exc, daytona_errors.ConflictError):
        # "N sandbox(es) still reference this snapshot", "... that reference this snapshot are still
        # being deleted", "secret is still referenced by N sandbox(es)": all pass once the machine lets go.
        if 'referenc' in message:
            return ProviderError('in_use', f"{doing}: {message}", retryable=True)
        return ProviderError('refused', f"{doing}: {message}", retryable=False)
    if isinstance(exc, daytona_errors.LimitExceededError):
        return ProviderError('refused', f"{doing}: {message}", retryable=False)
    if isinstance(exc, daytona_errors.DaytonaError):
        status = getattr(exc, 'status_code', None)
        if status is None or status == 408 or status == 429 or status >= 500:
            return ProviderError('unavailable', f"{doing}: {message}", retryable=True)
        return ProviderError('refused', f"{doing}: {message}", retryable=False)
    if isinstance(exc, (asyncio.TimeoutError, OSError)):
        return ProviderError('unavailable', f"{doing}: {message}", retryable=True)
    return ProviderError('unavailable', f"{doing}: {type(exc).__name__}: {message}", retryable=True)


class _Calls:
    """Turns whatever a block of SDK calls raises into `ProviderError`."""

    def __init__(self, doing: str):
        self.doing = doing

    def __enter__(self) -> '_Calls':
        return self

    def __exit__(self, exc_type, exc, traceback) -> bool:
        if exc is None or isinstance(exc, (ProviderError, asyncio.CancelledError)):
            return False
        if not isinstance(exc, Exception):
            return False
        raise _error(exc, self.doing) from exc


def _request_key(key: str, **request) -> str:
    """The key a create is sent with: the same for the same request, so a repeat is
    answered with the machine the first made, and another for any other request,
    which Daytona would refuse under a key it has seen."""
    digest = hashlib.sha256(json.dumps(request, sort_keys=True, default=str).encode()).hexdigest()
    return f'{key}-{digest[:20]}'


def _key_of(sandbox) -> str:
    """The key a Daytona sandbox carries: its name when that is a key, else its label."""
    name = getattr(sandbox, 'name', None) or ''
    if keys.sandbox_of(name):
        return name
    label = dict(getattr(sandbox, 'labels', None) or {}).get(KEY_LABEL) or ''
    return label if keys.sandbox_of(label) else ''


def _as_machine(sandbox, key: Optional[str] = None) -> Machine:
    lifecycle = getattr(sandbox, 'lifecycle_policy', None)
    expires_at = getattr(lifecycle, 'timeout_at', None)
    seconds = getattr(lifecycle, 'timeout_seconds', None)
    # Daytona does not say when a sandbox was made: when its lifetime was last set is the nearest.
    if expires_at is not None and seconds:
        created_at = expires_at - timedelta(seconds=seconds)
    else:
        created_at = getattr(lifecycle, 'last_activity_at', None) or datetime.fromtimestamp(0, timezone.utc)
    return Machine(
        id=sandbox.id, key=_key_of(sandbox) if key is None else key, created_at=created_at, expires_at=expires_at,
        broken=sandbox.state == 'error',
    )


def _as_snapshot(snapshot) -> Snapshot:
    name = snapshot.name or ''
    return Snapshot(
        id=snapshot.id, key=keys.key_of_snapshot(name) or '', name=name,
        created_at=snapshot.created_at or datetime.fromtimestamp(0, timezone.utc),
    )


class DaytonaProvider(SandboxProvider):
    name = 'daytona'

    def __init__(self, api_key: Optional[str], settings: Mapping):
        super().__init__(api_key, settings)
        # Where machines are made and found: one region or a group of them (`us`). Daytona places a machine in the
        # group's region that fits, and a lookup by a group finds machines in every region inside it.
        self.region = str(self.settings.get('region') or DEFAULT_REGION)
        # Where an image is built: one concrete region, which Daytona demands (a group is "too broad for an image").
        # A machine can be made from an image in any region, so this does not decide where machines run.
        self.image_region = str(self.settings.get('image_region') or self.region)
        # The SDK's client belongs to the event loop it was made on, and a worker runs each task on a new one.
        self._clients: 'weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, AsyncDaytona]' = weakref.WeakKeyDictionary()

    def _v2(self):
        loop = asyncio.get_running_loop()
        client = self._clients.get(loop)
        if client is None:
            client = self._clients[loop] = AsyncDaytona(DaytonaConfig(api_key=self.api_key))
        return client.v2

    async def close(self) -> None:
        client = self._clients.pop(asyncio.get_running_loop(), None)
        if client is not None:
            await client.close()

    # Machines.

    async def _named(self, key: str) -> list:
        """The sandboxes the index has under a key, each read again by id: the index lags, a read does not."""
        v2 = self._v2()
        confirmed = []
        for listed in await v2.find_by_name(key, region=self.region):
            try:
                fresh = await v2.get(listed.id)
            except (daytona_errors.NotFoundError, daytona_errors.GoneError):
                continue
            if fresh.state not in _GONE:
                confirmed.append(fresh)
        return confirmed

    async def _listed(self, what: str, listed, want: bool = True) -> None:
        """Return once Daytona's list agrees with a change just made, so that whoever lists next sees it."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + INDEX_TIMEOUT
        while await listed() != want:
            if loop.time() >= deadline:
                logger.warning("Daytona's list did not show the change to %s within %ss", what, INDEX_TIMEOUT)
                return
            await asyncio.sleep(INDEX_POLL)

    async def _indexed(self, key: str, sandbox_id: str) -> None:
        async def listed() -> bool:
            return any(each.id == sandbox_id for each in await self._v2().find_by_name(key, region=self.region))

        await self._listed(f'the machine of {key}', listed)

    async def _started(self, sandbox, *, timeout: float = START_TIMEOUT):
        """Wait until the sandbox is started, starting it if Daytona has it stopped. A read
        just after a change can still answer the state before it, so one answer is not taken
        as final. Raises `not_found` for one that is deleted or failed."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + timeout
        while sandbox.state != 'started':
            if sandbox.state in _GONE or sandbox.state == 'error':
                raise ProviderError('not_found', f"The machine {sandbox.id} is {sandbox.state}", retryable=False)
            remaining = deadline - loop.time()
            if remaining <= 0:
                raise ProviderError('unavailable', f"The machine is {sandbox.state}, not started", retryable=True)
            try:
                if sandbox.state in _ASLEEP:
                    await sandbox.start(timeout=remaining)
                else:
                    await sandbox.wait(until='started', timeout=remaining)
            except daytona_errors.SandboxTerminalStateError:
                pass
            await sandbox.refresh_data()
            if sandbox.state != 'started':
                await asyncio.sleep(INDEX_POLL)
                await sandbox.refresh_data()
        return sandbox

    async def _running(self, machine: Machine):
        """Daytona's sandbox for a machine, started."""
        return await self._started(await self._v2().get(machine.id), timeout=RESUME_TIMEOUT)

    async def _up(self, sandbox, key: str) -> Machine:
        """The machine once it is started. One that failed is deleted, so the next attempt makes another."""
        try:
            return _as_machine(await self._started(sandbox), key)
        except ProviderError as exc:
            if exc.code != 'not_found' or sandbox.state != 'error':
                raise
            reason = sandbox.error or 'Daytona gave no reason'
            await self._v2().delete(sandbox.id, timeout=DELETE_TIMEOUT)
            raise ProviderError('refused', f"The machine did not start: {reason}", retryable=False) from exc

    async def _existing(self, key: str):
        """The key's machine that can run, if it has one."""
        return next((sandbox for sandbox in await self._named(key) if sandbox.state != 'error'), None)

    async def _make(self, key: str, make) -> Machine:
        """A started machine for the key: the one it has, or the one `make` creates under the key's name."""
        existing = await self._existing(key)
        if existing is None:
            try:
                existing = await make()
            except daytona_errors.ConflictError:
                # Daytona has a machine for this request that the list did not have yet.
                deadline = asyncio.get_running_loop().time() + INDEX_TIMEOUT
                while existing is None:
                    if asyncio.get_running_loop().time() >= deadline:
                        raise
                    await asyncio.sleep(INDEX_POLL)
                    existing = await self._existing(key)
        machine = await self._up(existing, key)
        await self._indexed(key, machine.id)
        return machine

    async def create(self, spec: MachineSpec, key: str, *, secrets: Sequence[str] = ()) -> Machine:
        with _Calls('Creating the machine'):
            request = dict(
                name=key, labels={KEY_LABEL: key}, region=self.region, lifecycle_policy=dict(LIFECYCLE),
                secrets=sorted(set(secrets)) or None,
            )
            # A fixed shape: each limit equals its request. With requests alone the machine boots with the
            # provider's cap (32 vCPUs, 251 GB of disk) and may use, and bill, past its size. Daytona counts cores,
            # two vCPUs each.
            cores = spec.vcpu / 2
            sizes = dict(cpu=cores, cpu_max=cores, memory=spec.memory_gib, memory_max=spec.memory_gib,
                         disk=spec.disk_gib, disk_max=spec.disk_gib)
            attempt = _request_key(key, image=spec.image, **sizes, **request)
            try:
                return await self._make(key, lambda: self._v2().create(
                    spec.image, resources=Resources(**sizes), idempotency_key=attempt, wait_seconds=60, **request,
                ))
            except (daytona_errors.ImageNotFoundError, daytona_errors.ImageNotReadyError) as exc:
                raise ProviderError(
                    'refused', f"Daytona cannot start a machine from the image {spec.image!r}: {exc}", retryable=False,
                ) from exc

    async def restore(self, snapshot: Snapshot, key: str) -> Machine:
        with _Calls('Starting the machine from its saved state'):
            request = dict(name=key, labels={KEY_LABEL: key}, region=self.region, lifecycle_policy=dict(LIFECYCLE))
            attempt = _request_key(key, snapshot=snapshot.id, **request)
            return await self._make(key, lambda: self._v2().create_from_snapshot(
                snapshot.id, idempotency_key=attempt, wait_seconds=60, **request,
            ))

    async def find(self, key: str) -> Found:
        with _Calls('Asking Daytona what it has'):
            loop = asyncio.get_running_loop()
            deadline = loop.time() + FIND_AGAIN_TIMEOUT
            while True:
                machines = [_as_machine(sandbox, key) for sandbox in await self._named(key)]
                snapshots = await self._saved(key)
                if machines or snapshots or loop.time() >= deadline:
                    return Inventory(machines=tuple(machines), snapshots=tuple(snapshots)).of(key)
                await asyncio.sleep(INDEX_POLL * 3)

    async def destroy(self, machine: Machine) -> None:
        with _Calls('Deleting the machine'):
            try:
                await self._v2().delete(machine.id, timeout=DELETE_TIMEOUT)
            except (daytona_errors.NotFoundError, daytona_errors.GoneError, daytona_errors.SandboxTerminalStateError):
                return

    async def renew(self, machine: Machine) -> Machine:
        with _Calls('Renewing the machine'):
            sandbox = await self._v2().get(machine.id)
            await sandbox.update_lifecycle_policy(timeout_seconds=LIFETIME_SECONDS)
            await sandbox.refresh_data()
            return _as_machine(sandbox, machine.key)

    # Snapshots.

    async def _snapshots(self) -> list[Snapshot]:
        """Every snapshot in the project. Daytona finds one by its exact name only, and a
        sandbox's are named for when they were taken."""
        return [_as_snapshot(each) async for each in self._v2().snapshots.iter(limit=PAGE)]

    async def _saved(self, key: str) -> list[Snapshot]:
        """A key's snapshots that a machine can start from, each read again by id: one
        just deleted is still listed, and one whose save did not finish is no saved state."""
        v2 = self._v2()
        saved = []
        for listed in await self._snapshots():
            if listed.key != key:
                continue
            try:
                fresh = await v2.snapshots.get(listed.id)
            except daytona_errors.NotFoundError:
                continue
            if fresh.status == 'ready':
                saved.append(_as_snapshot(fresh))
        return saved

    async def _snapshot_listed(self, snapshot_id: str) -> bool:
        return any(each.id == snapshot_id for each in await self._snapshots())

    async def snapshot(self, machine: Machine, name: str) -> Snapshot:
        with _Calls('Saving the machine'):
            v2 = self._v2()
            try:
                taken = await (await v2.get(machine.id)).create_snapshot(name)
            except daytona_errors.ConflictError as exc:
                # The name is taken: by this same save, tried before. The list may not have it yet.
                loop = asyncio.get_running_loop()
                deadline = loop.time() + INDEX_TIMEOUT
                while not (named := (await v2.snapshots.list(name=name)).items):
                    if loop.time() >= deadline:
                        raise _error(exc, 'Saving the machine') from exc
                    await asyncio.sleep(INDEX_POLL)
                taken = named[0]
            ready = await v2.snapshots.get(taken.id, wait='ready', timeout=SNAPSHOT_TIMEOUT)
            if ready.status != 'ready':
                reason = ready.error or f"it is {ready.status}"
                try:
                    await v2.snapshots.delete(ready.id)
                except daytona_errors.DaytonaError:
                    logger.info("Could not delete the failed snapshot %s", name)
                raise ProviderError('refused', f"Daytona could not save the machine: {reason}", retryable=False)
            await self._listed(f'the snapshot {name}', lambda: self._snapshot_listed(ready.id))
            return _as_snapshot(ready)

    async def delete_snapshot(self, snapshot: Snapshot) -> None:
        with _Calls('Deleting the saved state'):
            try:
                await self._v2().snapshots.delete(snapshot.id)
            except daytona_errors.NotFoundError:
                return

    # Images. Not part of the port: only a deployment's operator builds one (`manage.py sandbox_image`).

    async def build_image(self, context: str, dockerfile: str, name: str, *, on_log=None,
                          timeout: float = IMAGE_TIMEOUT) -> str:
        """Build the image `name` in the project from a build context directory; its id. Daytona builds
        a name once: the same content again is the image there is, other content under it is refused."""
        with _Calls(f'Building the image {name}'):
            v2 = self._v2()
            image = await v2.images.build_from_context(context, dockerfile=dockerfile, name=name, region=self.image_region)
            if on_log is not None and image.status != 'ready':
                try:
                    # With no `on_event` the SDK writes its own state events into the log.
                    await v2.images.follow_build_logs(
                        image.id, on_logs=on_log, on_event=lambda event: None, timeout=timeout)
                except Exception as exc:    # the log is for the person watching; the build's outcome is read below
                    logger.info("Daytona's build log for %s stopped: %r", name, exc)
            image = await v2.images.get(image.id, wait='ready', timeout=timeout)
            if image.status != 'ready':
                raise ProviderError(
                    'refused', f"The image {name} did not build: {image.error or image.status}", retryable=False)
            return image.id

    async def image_status(self, name: str, *, wait: bool = False, timeout: float = IMAGE_TIMEOUT) -> Optional[str]:
        """The status of the image `name` in the project (`ready`, `building`, `failed`, ...), or None when the
        project has no image of that name. With `wait`, a build under way is waited for."""
        with _Calls(f'Looking for the image {name}'):
            try:
                if wait:
                    return (await self._v2().images.get(name, wait='ready', timeout=timeout)).status
                return (await self._v2().images.get(name)).status
            except daytona_errors.NotFoundError:
                return None

    async def delete_image(self, name: str) -> None:
        """Delete the image `name` from the project. Daytona keeps a name whose build failed, and builds a name
        once, so a failed image is deleted before its name can be built again. One the project lacks is gone."""
        with _Calls(f'Deleting the image {name}'):
            try:
                await self._v2().images.delete(name)
            except daytona_errors.NotFoundError:
                return

    # The project.

    async def inventory(self) -> Inventory:
        with _Calls('Listing what Daytona has'):
            v2 = self._v2()
            machines, cursor = [], None
            while True:
                page = await v2.list(cursor=cursor, limit=PAGE)
                machines += [_as_machine(sandbox) for sandbox in page.items if sandbox.state not in _GONE]
                cursor = page.next_cursor
                if not cursor:
                    break
            return Inventory(
                machines=tuple(machines), snapshots=tuple(await self._snapshots()),
                secrets=tuple(await self.secret_names()),
            )

    # Inside a machine.

    async def exec(self, machine: Machine, command: str, *, timeout: int = 30) -> ExecResult:
        with _Calls('Running a command in the machine'):
            sandbox = await self._running(machine)
            # The machine ends the command at `timeout`; the wait for its answer is a little longer.
            result = await sandbox.process.run(command, timeout=timeout + 10, execution_timeout=timeout)
            if result.exit_code is None:
                raise ProviderError(
                    'unavailable', f"The command did not finish in the machine ({result.reason})", retryable=True,
                )
            return ExecResult(exit_code=result.exit_code, output=result.output or '')

    async def upstream(self, machine: Machine, port: int) -> Upstream:
        with _Calls('Asking Daytona for the machine\'s address'):
            sandbox = await self._running(machine)
            link = await sandbox.ports.preview_link(port)
            return Upstream(
                url=link.url, headers={PREVIEW_TOKEN_HEADER: link.token, SKIP_WARNING_HEADER: 'true'},
                expires_at=link.expires_at)

    # Secrets.

    async def attach_secrets(self, machine: Machine, names: Sequence[str]) -> None:
        with _Calls("Giving the machine its owner's secrets"):
            sandbox = await self._running(machine)
            wanted = sorted(set(names))
            # Another change between the read and the write is refused by its etag; read again and retry.
            for attempt in range(3):
                current = await sandbox.get_secrets()
                if sorted(current.secrets) == wanted:
                    break
                try:
                    current = await sandbox.replace_secrets(secrets=wanted, if_match=current.etag)
                    break
                except daytona_errors.PreconditionFailedError:
                    if attempt == 2:
                        raise
            await self._secrets_applied(sandbox, current)

    async def _secrets_applied(self, sandbox, info) -> None:
        """Return once the machine has the set of secrets it was last given. Daytona answers a change at once and
        applies it about half a second later; until then a new process gets the set before (a sync straight after
        a change missed it 3 times in 5), and the machine would be told its owner has no such secret."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + SECRETS_TIMEOUT
        # A machine never given a secret has applied nothing (null) of nothing desired (0): there is no change to wait for.
        while (info.applied_revision or 0) < (info.desired_revision or 0):
            if info.status != 'pending' and info.error:
                raise ProviderError('unavailable', f"Daytona could not give the machine its secrets: {info.error}",
                                    retryable=True)
            if loop.time() >= deadline:
                raise ProviderError(
                    'unavailable', f"Daytona had not given the machine its secrets after {SECRETS_TIMEOUT} s",
                    retryable=True)
            await asyncio.sleep(SECRETS_POLL)
            info = await sandbox.get_secrets()

    async def _secret_listed(self, name: str) -> bool:
        return name in await self.secret_names()

    async def put_secret(self, name: str, value: str, hosts: Sequence[str]) -> None:
        with _Calls('Storing the secret'):
            await self._v2().secrets.set(name, value, allowed_domains=list(hosts))
            await self._listed('a secret', lambda: self._secret_listed(name))

    async def delete_secret(self, name: str) -> None:
        with _Calls('Deleting the secret'):
            try:
                await self._v2().secrets.delete(name)
            except daytona_errors.NotFoundError:
                return
            await self._listed('a secret', lambda: self._secret_listed(name), want=False)

    async def secret_names(self) -> list[str]:
        with _Calls("Listing Daytona's secrets"):
            return [secret.name async for secret in self._v2().secrets.iter(limit=PAGE)]
