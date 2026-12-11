"""A provider that keeps its project in a file, so a stack's web process and
worker see the same machines, and answers `gc-run` as the base image does.

`FakeCloud` is the project: what tests plant in it, script and read back.
`FakeProvider` is the adapter the app reaches it through."""
from __future__ import annotations

import asyncio
import copy
import fcntl
import json
import os
import shlex
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Iterator, Optional, Sequence

from sandbox import conf
from sandbox.providers.port import (
    ExecResult, Found, Inventory, Machine, MachineSpec, ProviderError, SandboxProvider, Snapshot, Upstream,
)

_EMPTY = {'seq': 0, 'machines': {}, 'snapshots': {}, 'secrets': {}, 'failures': [], 'scripts': [], 'calls': []}
_MAX_CALLS = 2000


def _iso(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).isoformat()


def _moment(value: str) -> datetime:
    return datetime.fromisoformat(value)


def _fresh_inside() -> dict:
    return {'runs': {}, 'last_activity': None, 'ports': [], 'aliases': []}


class FakeCloud:
    """The fake provider's project, in one JSON file."""

    def __init__(self, path: Optional[str] = None, now=None):
        self.path = path or conf.fake_state_path()
        # A scenario's process reads the stack's clock, which it moves, not its own.
        self._now = now or (lambda: conf.now())

    @contextmanager
    def _state(self, write: bool = True) -> Iterator[dict]:
        os.makedirs(os.path.dirname(self.path) or '.', exist_ok=True)
        with open(self.path, 'a+') as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            handle.seek(0)
            raw = handle.read()
            state = json.loads(raw) if raw.strip() else copy.deepcopy(_EMPTY)
            self._expire(state)
            yield state
            if write:
                handle.seek(0)
                handle.truncate()
                json.dump(state, handle)

    def _expire(self, state: dict) -> None:
        """The provider deletes a machine at the end of its lifetime, saving nothing."""
        now = self._now()
        for machine_id in [m for m, entry in state['machines'].items() if _moment(entry['expires_at']) <= now]:
            del state['machines'][machine_id]

    # What a test does to the project.

    def reset(self) -> None:
        with open(self.path, 'w') as handle:
            json.dump(_EMPTY, handle)

    def remove(self) -> None:
        try:
            os.remove(self.path)
        except FileNotFoundError:
            pass

    def fail(self, op: str, times: int = 1, code: str = 'unavailable', retryable: bool = True,
             message: str = 'The provider did not answer') -> None:
        """Make the next `times` calls of `op` raise."""
        with self._state() as state:
            state['failures'].append({'op': op, 'times': times, 'code': code, 'retryable': retryable,
                                      'message': message})

    def delay(self, op: str, seconds: float) -> None:
        """Make every call of `op` take this long, as a real provider's does."""
        with self._state() as state:
            state.setdefault('delays', {})[op] = seconds

    def script(self, match: str, exit_code: Optional[int] = 0, output: str = '') -> None:
        """What a command containing `match` does: a run ends at once with
        `exit_code` and `output`, or keeps running when `exit_code` is None; any
        other command returns them."""
        with self._state() as state:
            state['scripts'].insert(0, {'match': match, 'exit_code': exit_code, 'output': output})

    def finish_run(self, key: str, run_id: str, exit_code: Optional[int] = 0, output: Optional[str] = None) -> None:
        with self._state() as state:
            run = self._machine(state, key)['inside']['runs'][run_id]
            run.update(state='exited', exit_code=exit_code, ended_at=self._now().timestamp())
            if output is not None:
                run['output'] = output

    def forget_run(self, key: str, run_id: str) -> None:
        """The machine loses a run's record and log."""
        with self._state() as state:
            del self._machine(state, key)['inside']['runs'][run_id]

    def touch(self, key: str, at: Optional[datetime] = None) -> None:
        """Someone used the machine."""
        with self._state() as state:
            self._machine(state, key)['inside']['last_activity'] = (at or self._now()).timestamp()

    def listen(self, key: str, *ports: int) -> None:
        with self._state() as state:
            self._machine(state, key)['inside']['ports'] = sorted(ports)

    def plant_machine(self, key: str = '', **fields) -> str:
        """A machine nobody asked this deployment for."""
        with self._state() as state:
            return self._new_machine(state, key, secrets=(), **fields)['id']

    def plant_snapshot(self, key: str = '', name: Optional[str] = None, created_at: Optional[datetime] = None) -> str:
        with self._state() as state:
            snapshot_id = self._next(state, 's')
            state['snapshots'][snapshot_id] = {
                'id': snapshot_id, 'key': key, 'name': name or f'planted-{snapshot_id}',
                'created_at': _iso(created_at or self._now()), 'inside': _fresh_inside(), 'secrets': [], 'machine': None,
            }
            return snapshot_id

    def break_machine(self, key: str) -> None:
        """The provider reports the key's machine as failed."""
        with self._state() as state:
            self._machine(state, key)['broken'] = True

    def lose(self, key: str) -> None:
        """The provider loses everything a key has, as when a machine outlives its lifetime."""
        with self._state() as state:
            for kind in ('machines', 'snapshots'):
                for item_id in [i for i, entry in state[kind].items() if entry['key'] == key]:
                    del state[kind][item_id]

    def age_snapshots(self, key: str, created_at: datetime) -> None:
        with self._state() as state:
            for entry in state['snapshots'].values():
                if entry['key'] == key:
                    entry['created_at'] = _iso(created_at)

    def machines(self, key: Optional[str] = None) -> list[dict]:
        with self._state(write=False) as state:
            return [copy.deepcopy(m) for m in state['machines'].values() if key is None or m['key'] == key]

    def snapshots(self, key: Optional[str] = None) -> list[dict]:
        with self._state(write=False) as state:
            return [copy.deepcopy(s) for s in state['snapshots'].values() if key is None or s['key'] == key]

    def secrets(self) -> dict[str, dict]:
        with self._state(write=False) as state:
            return copy.deepcopy(state['secrets'])

    def runs(self, key: str) -> dict[str, dict]:
        with self._state(write=False) as state:
            return copy.deepcopy(self._machine(state, key)['inside']['runs'])

    def calls(self, op: Optional[str] = None) -> list[list]:
        with self._state(write=False) as state:
            return [call for call in state['calls'] if op is None or call[0] == op]

    def under_way(self, op: str) -> bool:
        """Whether a call of `op` that was made to take time has begun."""
        with self._state(write=False) as state:
            return op in (state.get('under_way') or [])

    def forget_calls(self) -> None:
        with self._state() as state:
            state['calls'] = []

    # What the adapter does to the project.

    @staticmethod
    def _next(state: dict, prefix: str) -> str:
        state['seq'] += 1
        return f"{prefix}-{state['seq']:06d}"

    @staticmethod
    def _machine(state: dict, key: str) -> dict:
        found = sorted((m for m in state['machines'].values() if m['key'] == key),
                       key=lambda m: (m['created_at'], m['id']), reverse=True)
        if not found:
            raise KeyError(f'no machine has the key {key!r}')
        return found[0]

    def _new_machine(self, state: dict, key: str, secrets: Sequence[str], inside: Optional[dict] = None,
                     restored_from: Optional[str] = None, spec: Optional[dict] = None,
                     created_at: Optional[datetime] = None) -> dict:
        machine_id = self._next(state, 'm')
        now = created_at or self._now()
        state['machines'][machine_id] = {
            'id': machine_id, 'key': key, 'created_at': _iso(now), 'expires_at': _iso(now + conf.MACHINE_LIFETIME),
            'secrets': list(secrets), 'restored_from': restored_from, 'spec': spec or {},
            'inside': copy.deepcopy(inside) if inside is not None else _fresh_inside(),
        }
        return state['machines'][machine_id]

    @staticmethod
    def _record(state: dict, *call) -> None:
        state['calls'].append(list(call))
        del state['calls'][:-_MAX_CALLS]

    @staticmethod
    def _maybe_fail(state: dict, op: str) -> None:
        state['failures'] = [f for f in state['failures'] if f['times'] > 0]
        for failure in state['failures']:
            if failure['op'] == op:
                failure['times'] -= 1
                raise _Failure(failure['code'], failure['message'], failure['retryable'])


class _Failure(Exception):
    """A scripted failure, raised inside the state lock and turned into a
    `ProviderError` once the state (with the failure counted) is written."""

    def __init__(self, code: str, message: str, retryable: bool):
        super().__init__(message)
        self.code, self.message, self.retryable = code, message, retryable


def _as_machine(entry: dict) -> Machine:
    return Machine(id=entry['id'], key=entry['key'], created_at=_moment(entry['created_at']),
                   expires_at=_moment(entry['expires_at']), broken=bool(entry.get('broken')))


def _as_snapshot(entry: dict) -> Snapshot:
    return Snapshot(id=entry['id'], key=entry['key'], name=entry['name'], created_at=_moment(entry['created_at']))


class FakeProvider(SandboxProvider):
    name = 'fake'
    needs_key = False

    @property
    def cloud(self) -> FakeCloud:
        return FakeCloud()

    async def _slow(self, op: str) -> None:
        with self.cloud._state(write=False) as state:
            seconds = (state.get('delays') or {}).get(op)
        if seconds:
            with self.cloud._state() as state:
                state.setdefault('under_way', []).append(op)
            await asyncio.sleep(seconds)

    @contextmanager
    def _op(self, op: str, *detail) -> Iterator[dict]:
        """One call on the project: recorded, failing when a test scripted it to."""
        cloud = self.cloud
        failure = None
        with cloud._state() as state:
            cloud._record(state, op, *detail)
            try:
                cloud._maybe_fail(state, op)
            except _Failure as exc:
                failure = exc
        if failure is not None:
            raise ProviderError(failure.code, failure.message, retryable=failure.retryable)
        with cloud._state() as state:
            yield state

    async def create(self, spec: MachineSpec, key: str, *, secrets: Sequence[str] = ()) -> Machine:
        await self._slow('create')
        with self._op('create', key) as state:
            existing = [m for m in state['machines'].values() if m['key'] == key]
            if existing:
                return _as_machine(existing[0])
            self._known_secrets(state, secrets)
            entry = self.cloud._new_machine(
                state, key, secrets,
                spec={'image': spec.image, 'vcpu': spec.vcpu, 'memory_gib': spec.memory_gib, 'disk_gib': spec.disk_gib},
            )
            return _as_machine(entry)

    async def find(self, key: str) -> Found:
        await self._slow('find')
        with self._op('find', key) as state:
            return self._inventory(state).of(key)

    async def snapshot(self, machine: Machine, name: str) -> Snapshot:
        await self._slow('snapshot')
        with self._op('snapshot', name) as state:
            named = [s for s in state['snapshots'].values() if s['name'] == name]
            if named:
                return _as_snapshot(named[0])
            entry = self._live(state, machine)
            snapshot_id = self.cloud._next(state, 's')
            state['snapshots'][snapshot_id] = {
                'id': snapshot_id, 'key': entry['key'], 'name': name, 'created_at': _iso(conf.now()),
                'inside': copy.deepcopy(entry['inside']), 'secrets': list(entry['secrets']), 'machine': entry['id'],
                'spec': entry.get('spec') or {},
            }
            return _as_snapshot(state['snapshots'][snapshot_id])

    async def restore(self, snapshot: Snapshot, key: str) -> Machine:
        await self._slow('restore')
        with self._op('restore', key) as state:
            existing = [m for m in state['machines'].values() if m['key'] == key]
            if existing:
                return _as_machine(existing[0])
            saved = state['snapshots'].get(snapshot.id)
            if saved is None:
                raise ProviderError('not_found', f"No snapshot {snapshot.id}", retryable=False)
            entry = self.cloud._new_machine(
                state, key, saved['secrets'], inside=saved['inside'], restored_from=saved['id'],
                spec=saved.get('spec'),
            )
            return _as_machine(entry)

    async def destroy(self, machine: Machine) -> None:
        await self._slow('destroy')
        with self._op('destroy', machine.id) as state:
            state['machines'].pop(machine.id, None)

    async def delete_snapshot(self, snapshot: Snapshot) -> None:
        await self._slow('delete_snapshot')
        with self._op('delete_snapshot', snapshot.id) as state:
            if any(m['restored_from'] == snapshot.id for m in state['machines'].values()):
                raise ProviderError('in_use', f"A machine restored from {snapshot.name} still exists", retryable=True)
            state['snapshots'].pop(snapshot.id, None)

    async def renew(self, machine: Machine) -> Machine:
        await self._slow('renew')
        with self._op('renew', machine.id) as state:
            entry = self._live(state, machine)
            entry['expires_at'] = _iso(conf.now() + conf.MACHINE_LIFETIME)
            return _as_machine(entry)

    async def inventory(self) -> Inventory:
        await self._slow('inventory')
        with self._op('inventory') as state:
            return self._inventory(state)

    async def exec(self, machine: Machine, command: str, *, timeout: int = 30) -> ExecResult:
        await self._slow('exec')
        with self._op('exec', machine.key, command) as state:
            entry = self._live(state, machine)
            container = self.settings.get('container')
            if not container:
                return _run_in(entry, command, state['scripts'])
            attached = list(entry['secrets'])
        return await _run_in_container(str(container), command, attached, timeout)

    async def upstream(self, machine: Machine, port: int) -> Upstream:
        await self._slow('upstream')
        with self._op('upstream', machine.id, port) as state:
            self._live(state, machine)
            base = str(self.settings.get('upstream') or 'http://127.0.0.1:7780').rstrip('/')
            return Upstream(url=base, headers={'X-Fake-Machine': machine.id})

    async def attach_secrets(self, machine: Machine, names: Sequence[str]) -> None:
        await self._slow('attach_secrets')
        with self._op('attach_secrets', machine.id, sorted(names)) as state:
            self._known_secrets(state, names)
            self._live(state, machine)['secrets'] = list(names)

    async def put_secret(self, name: str, value: str, hosts: Sequence[str]) -> None:
        # The call is recorded by name only: a value is in the provider's store and nowhere else.
        await self._slow('put_secret')
        with self._op('put_secret', name) as state:
            state['secrets'][name] = {'value': value, 'hosts': list(hosts)}

    async def delete_secret(self, name: str) -> None:
        await self._slow('delete_secret')
        with self._op('delete_secret', name) as state:
            holders = [machine['id'] for machine in state['machines'].values() if name in machine['secrets']]
            if holders:
                raise ProviderError('in_use', f"The secret is still used by {', '.join(holders)}", retryable=True)
            state['secrets'].pop(name, None)

    async def secret_names(self) -> list[str]:
        await self._slow('secret_names')
        with self._op('secret_names') as state:
            return sorted(state['secrets'])

    @staticmethod
    def _inventory(state: dict) -> Inventory:
        return Inventory(
            machines=tuple(_as_machine(m) for m in state['machines'].values()),
            snapshots=tuple(_as_snapshot(s) for s in state['snapshots'].values()),
            secrets=tuple(sorted(state['secrets'])),
        )

    @staticmethod
    def _live(state: dict, machine: Machine) -> dict:
        entry = state['machines'].get(machine.id)
        if entry is None:
            raise ProviderError('not_found', f"No machine {machine.id}", retryable=False)
        return entry

    @staticmethod
    def _known_secrets(state: dict, names: Sequence[str]) -> None:
        unknown = [name for name in names if name not in state['secrets']]
        if unknown:
            raise ProviderError('refused', f"No such secret: {', '.join(unknown)}", retryable=False)


def _scripted(scripts: list, command: str) -> Optional[dict]:
    return next((script for script in scripts if script['match'] in command), None)


def _run_in(machine: dict, command: str, scripts: list) -> ExecResult:
    """What the base image's `gc-run` answers, or a scripted answer for any other command."""
    inside = machine['inside']
    try:
        argv = shlex.split(command)
    except ValueError:
        argv = []
    if argv[:1] != ['gc-run'] or len(argv) < 2:
        script = _scripted(scripts, command)
        if script is not None:
            return ExecResult(exit_code=script.get('exit_code') or 0, output=script.get('output', ''))
        # Enough of a shell for the contract every adapter passes.
        if argv[:1] == ['exit'] and len(argv) == 2 and argv[1].isdigit():
            return ExecResult(int(argv[1]), '')
        if argv[:1] == ['echo']:
            return ExecResult(0, ' '.join(argv[1:]) + '\n')
        return ExecResult(0, '')
    verb, now = argv[1], conf.now().timestamp()

    def option(name: str) -> Optional[str]:
        return argv[argv.index(name) + 1] if name in argv else None

    if verb == 'status':
        runs = [
            {key: run[key] for key in ('id', 'state', 'exit_code', 'hold', 'started_at', 'ended_at')}
            for run in inside['runs'].values()
        ]
        return ExecResult(0, json.dumps({
            'now': now, 'last_activity': inside['last_activity'], 'runs': runs, 'ports': inside['ports'],
            'daemons': {'terminal': True, 'browser': True, 'editor': True, 'docker': True},
        }))
    if verb == 'sync-secrets':
        from sandbox import keys

        inside['aliases'] = sorted(
            parsed[1] for parsed in (keys.owner_and_name(name) for name in machine['secrets']) if parsed
        )
        return ExecResult(0, json.dumps({'names': inside['aliases']}))
    run_id = option('--id')
    if verb == 'start':
        if run_id in inside['runs']:
            return ExecResult(0, json.dumps({'id': run_id, 'pid': 1000, 'started': False}))
        run_command = argv[argv.index('--') + 1] if '--' in argv else ''
        script = _scripted(scripts, run_command) or {'exit_code': 0, 'output': ''}
        ended = script['exit_code'] is not None
        inside['runs'][run_id] = {
            'id': run_id, 'command': run_command, 'cwd': option('--cwd') or '/workspace', 'hold': '--hold' in argv,
            'env': dict(pair.split('=', 1) for pair in _all(argv[:argv.index('--')], '--env')),
            'state': 'exited' if ended else 'running', 'exit_code': script['exit_code'],
            'started_at': now, 'ended_at': now if ended else None, 'output': script.get('output', ''),
        }
        inside['last_activity'] = now
        return ExecResult(0, json.dumps({'id': run_id, 'pid': 1000, 'started': True}))
    run = inside['runs'].get(run_id)
    if run is None:
        return ExecResult(3, f'gc-run: no run {run_id}\n')
    if verb == 'wait':
        ended = run['state'] == 'exited'
        if not ended:
            inside['last_activity'] = now
        return ExecResult(0, json.dumps({'id': run_id, 'exit_code': run['exit_code'], 'timed_out': not ended}))
    if verb == 'tail':
        output = run['output']
        lines, max_bytes = option('--lines'), option('--bytes')
        if lines is not None:
            output = ''.join(output.splitlines(keepends=True)[-int(lines):])
        else:
            output = output.encode()[-int(max_bytes or conf.OUTPUT_TAIL_BYTES):].decode(errors='ignore')
        return ExecResult(0, output)
    if verb == 'kill':
        killed = run['state'] == 'running'
        if killed:
            run.update(state='exited', exit_code=143, ended_at=now)
        return ExecResult(0, json.dumps({'id': run_id, 'killed': killed}))
    return ExecResult(2, f'gc-run: unknown command {verb}\n')


async def _run_in_container(container: str, command: str, secrets: Sequence[str], timeout: int) -> ExecResult:
    """The command in a local container of the base image: what a provider does in a machine. An attached
    secret is there as a placeholder under its provider-side name, never as its value."""
    placeholders = [arg for name in secrets for arg in ('-e', f'{name}=placeholder-{name}')]
    try:
        process = await asyncio.create_subprocess_exec(
            'docker', 'exec', *placeholders, container, 'sh', '-c', command,
            stdin=asyncio.subprocess.DEVNULL, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
        )
    except OSError as exc:
        raise ProviderError('unavailable', f"Could not run docker: {exc}", retryable=True) from exc
    try:
        raw, _ = await asyncio.wait_for(process.communicate(), timeout + 10)
    except asyncio.TimeoutError as exc:
        process.kill()
        await process.wait()
        raise ProviderError('unavailable', 'The command did not finish in the machine', retryable=True) from exc
    output = raw.decode(errors='replace')
    # `docker exec` answers these itself when the container is not there or not running.
    if process.returncode == 125 or output.startswith(('Error response from daemon', 'Error: No such container')):
        raise ProviderError('unavailable', f"The local machine is not running: {output.strip()[-200:]}", retryable=True)
    return ExecResult(exit_code=process.returncode or 0, output=output)


def _all(argv: list[str], name: str) -> list[str]:
    return [argv[index + 1] for index, arg in enumerate(argv[:-1]) if arg == name]
