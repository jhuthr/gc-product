"""The `gc-run` protocol: the commands the app sends a machine and what it
reads back (apps/sandbox/image/PROTOCOL.md). Runs' logs and exit codes live
in the machine; the app keeps only what `Observe` records."""
from __future__ import annotations

import json
import shlex
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Mapping, Optional, Sequence

from sandbox import conf
from sandbox.providers.port import Machine, ProviderError, SandboxProvider

RUNNING = 'running'
EXITED = 'exited'
UNKNOWN_RUN_EXIT = 3


@dataclass(frozen=True)
class RunState:
    id: str
    state: str
    exit_code: Optional[int] = None
    hold: bool = False
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None

    @property
    def ended(self) -> bool:
        return self.state != RUNNING


@dataclass(frozen=True)
class MachineStatus:
    """What a machine says of itself: its own clock, when it was last used, its runs."""
    now: datetime
    last_activity: Optional[datetime]
    runs: Mapping[str, RunState]
    ports: tuple[int, ...] = ()
    # Sessions of coding agents with a turn in progress; none in an image from before them.
    agents_working: int = 0

    @property
    def idle_for(self) -> Optional[timedelta]:
        """How long since it was last used, by its own clock; None when never."""
        return None if self.last_activity is None else max(self.now - self.last_activity, timedelta(0))

    @property
    def held(self) -> bool:
        """Whether a held run, or a coding agent's turn, is in progress, counting every held run."""
        return self.held_except(frozenset())

    def held_except(self, released: frozenset[str]) -> bool:
        """Whether a coding agent's turn, or a held run whose hold is not in `released` (machine run ids), is in
        progress."""
        return self.agents_working > 0 or any(
            run.hold and not run.ended and run_id not in released for run_id, run in self.runs.items())


def start_command(run_id: str, command: str, *, cwd: Optional[str] = None, hold: bool = False,
                  env: Optional[Mapping[str, str]] = None) -> str:
    parts = ['gc-run', 'start', '--id', run_id]
    if cwd:
        parts += ['--cwd', cwd]
    if hold:
        parts.append('--hold')
    for name, value in (env or {}).items():
        parts += ['--env', f'{name}={value}']
    return shlex.join([*parts, '--', command])


def wait_command(run_id: str, timeout: int) -> str:
    return shlex.join(['gc-run', 'wait', '--id', run_id, '--timeout', str(int(timeout))])


def tail_command(run_id: str, *, max_bytes: Optional[int] = None, lines: Optional[int] = None) -> str:
    parts = ['gc-run', 'tail', '--id', run_id]
    if lines is not None:
        parts += ['--lines', str(int(lines))]
    else:
        parts += ['--bytes', str(int(max_bytes or conf.OUTPUT_TAIL_BYTES))]
    return shlex.join(parts)


def kill_command(run_id: str) -> str:
    return shlex.join(['gc-run', 'kill', '--id', run_id])


def allow_keys_command(allowed: Mapping[str, Sequence[str]]) -> str:
    pairs = [f'{agent}:{name}' for agent in sorted(allowed) for name in sorted(allowed[agent])]
    return shlex.join(['gc-run', 'allow-keys', *pairs])


STATUS_COMMAND = 'gc-run status'
SYNC_SECRETS_COMMAND = 'gc-run sync-secrets'
# `gc-run`'s exit code for a command it does not have: an image from before it.
UNKNOWN_COMMAND_EXIT = 2
# Stop prunes Docker's build cache before the snapshot, so it is not saved with the machine.
PRUNE_COMMAND = 'docker builder prune --all --force >/dev/null 2>&1 || true'


def _moment(value) -> Optional[datetime]:
    if value is None:
        return None
    return datetime.fromtimestamp(float(value), timezone.utc)


def _json(output: str, what: str) -> dict:
    try:
        parsed = json.loads(output.strip().splitlines()[-1])
    except (ValueError, IndexError):
        parsed = None
    if not isinstance(parsed, dict):
        raise ProviderError('refused', f"The machine's {what} did not answer as expected", retryable=False)
    return parsed


def parse_status(output: str) -> MachineStatus:
    data = _json(output, 'gc-run status')
    runs = {
        str(run['id']): RunState(
            id=str(run['id']), state=EXITED if run.get('state') == EXITED else RUNNING,
            exit_code=run.get('exit_code'), hold=bool(run.get('hold')),
            started_at=_moment(run.get('started_at')), ended_at=_moment(run.get('ended_at')),
        )
        for run in data.get('runs') or []
    }
    agents = data.get('agents')
    try:
        working = max(0, int((agents if isinstance(agents, dict) else {}).get('working') or 0))
    except (TypeError, ValueError):
        working = 0
    return MachineStatus(
        now=_moment(data.get('now')) or conf.now(), last_activity=_moment(data.get('last_activity')),
        runs=runs, ports=tuple(int(port) for port in data.get('ports') or []), agents_working=working,
    )


async def _run(provider: SandboxProvider, machine: Machine, command: str, *, timeout: int = 30, what: str) -> str:
    result = await provider.exec(machine, command, timeout=timeout)
    if result.exit_code != 0:
        raise ProviderError(
            'refused', f"{what} failed in the machine (exit {result.exit_code}): {result.output.strip()[-400:]}",
            retryable=False,
        )
    return result.output


async def status(provider: SandboxProvider, machine: Machine) -> MachineStatus:
    return parse_status(await _run(provider, machine, STATUS_COMMAND, what='gc-run status'))


async def start(provider: SandboxProvider, machine: Machine, run_id: str, command: str, *,
                cwd: Optional[str] = None, hold: bool = False, env: Optional[Mapping[str, str]] = None) -> None:
    """Start a run in the machine. Safe to repeat: a run id that exists is not started again."""
    await _run(provider, machine, start_command(run_id, command, cwd=cwd, hold=hold, env=env), what='gc-run start')


async def wait(provider: SandboxProvider, machine: Machine, run_id: str, timeout: int) -> Optional[RunState]:
    """Wait up to `timeout` seconds for a run to end, a step at a time. Returns
    how it ended, or None when it is still running. Raises `KeyError` when the
    machine no longer knows the run."""
    remaining = max(1, int(timeout))
    while True:
        # The machine holds each call for up to `step` seconds, so the steps add up to the wait.
        step = min(conf.RUN_WAIT_STEP, remaining)
        result = await provider.exec(machine, wait_command(run_id, step), timeout=step + 15)
        if result.exit_code == UNKNOWN_RUN_EXIT:
            raise KeyError(run_id)
        if result.exit_code != 0:
            raise ProviderError('refused', f"gc-run wait failed: {result.output.strip()[-400:]}", retryable=False)
        answer = _json(result.output, 'gc-run wait')
        if not answer.get('timed_out'):
            return RunState(id=run_id, state=EXITED, exit_code=answer.get('exit_code'))
        remaining -= step
        if remaining <= 0:
            return None


async def tail(provider: SandboxProvider, machine: Machine, run_id: str, *, max_bytes: Optional[int] = None,
               lines: Optional[int] = None) -> Optional[str]:
    """The end of a run's log, or None when the machine no longer knows the run."""
    result = await provider.exec(machine, tail_command(run_id, max_bytes=max_bytes, lines=lines), timeout=30)
    if result.exit_code == UNKNOWN_RUN_EXIT:
        return None
    if result.exit_code != 0:
        raise ProviderError('refused', f"gc-run tail failed: {result.output.strip()[-400:]}", retryable=False)
    return result.output


async def kill(provider: SandboxProvider, machine: Machine, run_id: str) -> None:
    await provider.exec(machine, kill_command(run_id), timeout=30)


async def sync_secrets(provider: SandboxProvider, machine: Machine) -> list[str]:
    """Have the machine write each attached secret's placeholder under the name its owner chose. Returns
    those names, as the machine found them."""
    output = await _run(provider, machine, SYNC_SECRETS_COMMAND, what='gc-run sync-secrets')
    return sorted(str(name) for name in _json(output, 'gc-run sync-secrets').get('names') or [])


async def allow_keys(provider: SandboxProvider, machine: Machine, allowed: Mapping[str, Sequence[str]]) -> bool:
    """Tell the machine which API keys each coding agent may run on, in place of what it was told before. False
    for an image from before the choice, whose agents run on any key there is."""
    result = await provider.exec(machine, allow_keys_command(allowed), timeout=30)
    if result.exit_code == UNKNOWN_COMMAND_EXIT:
        return False
    if result.exit_code != 0:
        raise ProviderError(
            'refused', f"gc-run allow-keys failed in the machine (exit {result.exit_code}): "
                       f"{result.output.strip()[-400:]}", retryable=False)
    return True


def log_path(run_id: str) -> str:
    return f'/var/lib/gc/runs/{run_id}/log'


def machine_run_id(run_entity_id: str) -> str:
    """A run's id inside the machine: its entity's local id."""
    return run_entity_id.rsplit('/', 1)[-1]
