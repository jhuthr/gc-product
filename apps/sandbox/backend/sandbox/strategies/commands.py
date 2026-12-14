from graphcore.public.errors import Conflict, DuplicateEntity, NotFound
from graphcore.public.persistence import AllOf, EntityFilter, Equal
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from sandbox import conf, errors, keys, locks, runs
from sandbox.entities.sandbox import DesiredState, Run, Sandbox
from sandbox.providers import registry
from sandbox.providers.port import Machine, ProviderError, SandboxProvider
from sandbox.reconciler import actions
from sandbox.strategies._schema import params
from sandbox.strategies.sandboxes import GONE, Observe

_VARIABLE = "^[A-Za-z_][A-Za-z0-9_]*$"


async def running_machine(strategy: Strategy, provider: SandboxProvider, sandbox: Sandbox) -> Machine:
    """The machine of a sandbox that should be running, started first when a start is still under way."""
    found = await provider.find(keys.key_of(sandbox.entity_id))
    if found.machine is not None:
        return found.machine
    async with locks.sandbox_lock(sandbox.entity_id):
        sandbox = await strategy.get_entity(sandbox.entity_id)
        if sandbox.desired_state != DesiredState.RUNNING:
            raise Conflict("The sandbox is stopped. Start it first.")
        outcome = await actions.converge(sandbox)
    if outcome.machine is None:
        raise Conflict(GONE)
    return outcome.machine


def hold_description() -> str:
    limit = conf.span_text(conf.hold_max().total_seconds())
    return (
        "true makes it a held run: for a finite job that must not be cut off by the idle stop, never for a server "
        f"or another long-running operation. It keeps the sandbox on while it runs, for {limit} at most (the "
        "configured maximum); then the hold is released and the command carries on without keeping the sandbox on"
    )


@register_strategy(Sandbox)
class RunCommand(Strategy):
    strategy_description = (
        "Runs one command in a running sandbox, in a login shell with the owner's secrets: for quick checks, such "
        "as a status, a log or a file. Setup, installs, builds, servers and code changes go to a coding agent. "
        "Waits for it and returns its exit code and the end of its output, or with wait: false returns at once and "
        "leaves it going"
    )
    _PARAMS = {
        "command": {"type": "string", "minLength": 1, "maxLength": 32768, "description": "A shell command"},
        "cwd": {"type": "string", "minLength": 1, "maxLength": 1024,
                "description": "The directory to run it in; /workspace when omitted"},
        "env": {
            "type": "object", "maxProperties": 64, "propertyNames": {"pattern": _VARIABLE},
            "additionalProperties": {"type": "string", "maxLength": 8192},
            "description": "Extra environment variables. Not for credentials: store those as secrets",
        },
        "wait": {"type": "boolean", "description": "true (the default) waits for it to end; false returns at once"},
        "timeout": {
            "type": "integer", "minimum": 1, "maximum": conf.RUN_WAIT_MAX,
            "description": "Seconds to wait when waiting, 600 at most and by default. The run carries on after it",
        },
        "request_id": {
            "type": "string", "minLength": 1, "maxLength": 128,
            "description": "Makes a retry safe: a second request with the same id returns the run the first started",
        },
    }

    @classmethod
    def get_request_schema(cls) -> dict:
        # The hold's description names the configured maximum, which a test or a deployment may change.
        given = dict(cls._PARAMS)
        request_id = given.pop('request_id')
        return params({**given, "hold": {"type": "boolean", "description": hold_description()},
                       "request_id": request_id}, required=('command',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        sandbox = self.entity
        if sandbox.desired_state != DesiredState.RUNNING:
            raise Conflict("The sandbox is stopped. Start it first.")
        run = await self._run(sandbox, given)
        result = self.strategy_request.ret_val
        result.update({'run_id': run.entity_id, 'log': runs.log_path(runs.machine_run_id(run.entity_id))})
        try:
            provider = registry.provider(sandbox.provider)
            if run.ended_at is None:
                machine = await self._machine(provider, sandbox)
                run_id = runs.machine_run_id(run.entity_id)
                await runs.start(provider, machine, run_id, run.command, cwd=run.cwd, hold=run.hold,
                                 env=given.get('env'))
                if given.get('wait', True):
                    await self._wait(provider, machine, run, min(given.get('timeout', conf.RUN_WAIT_MAX), conf.RUN_WAIT_MAX))
                    run = await self.get_entity(run.entity_id)
            if run.ended_at is not None:
                result['exit_code'] = run.exit_code
                result['output'] = await self._output(provider, sandbox, run)
        except ProviderError as exc:
            raise errors.refusal(exc, str(sandbox.provider).title())
        result['ended'] = run.ended_at is not None
        return self.strategy_request, self.entity

    async def _run(self, sandbox: Sandbox, given: dict) -> Run:
        """The run this request starts, or the one an earlier request with the same `request_id` started."""
        # Created first on every attempt, so a retried attempt names the same run.
        run = self.session.create(Run, parent_id=sandbox.entity_id)
        request_id = given.get('request_id')
        if request_id is not None:
            existing = await self._with_request_id(sandbox.entity_id, request_id)
            if existing is not None:
                return existing
        run.command = given['command']
        run.cwd = given.get('cwd')
        run.hold = bool(given.get('hold', False))
        run.request_id = request_id
        run.sandbox_id = sandbox.entity_id
        run.started_at = conf.now()
        try:
            return await self.save_entity(run)
        except DuplicateEntity:
            # Another request with the same id saved its run first.
            existing = await self._with_request_id(sandbox.entity_id, request_id)
            if existing is None:
                raise
            return existing

    async def _with_request_id(self, sandbox_id: str, request_id: str):
        found = await self.session.list_all(EntityFilter(
            type_ids=frozenset({Run.get_entity_type_id()}), parent_id=sandbox_id,
            where=AllOf((Equal('sandbox_id', sandbox_id), Equal('request_id', request_id))),
        ))
        return next((run for run in found if isinstance(run, Run)), None)

    async def _machine(self, provider: SandboxProvider, sandbox: Sandbox) -> Machine:
        return await running_machine(self, provider, sandbox)

    async def _wait(self, provider: SandboxProvider, machine: Machine, run: Run, timeout: int) -> None:
        try:
            ended = await runs.wait(provider, machine, runs.machine_run_id(run.entity_id), timeout)
        except KeyError:
            ended = True
        if ended:
            await self.execute_request(Observe.request_constructor(run.entity_id))

    async def _output(self, provider: SandboxProvider, sandbox: Sandbox, run: Run) -> str:
        """The end of the run's log, which is in the machine: empty when the machine is not running."""
        machine = (await provider.find(keys.key_of(sandbox.entity_id))).machine
        if machine is None:
            return ''
        return await runs.tail(provider, machine, runs.machine_run_id(run.entity_id)) or ''

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Run)
class ReleaseHold(Strategy):
    strategy_description = (
        "Releases a held run's hold once it has kept its sandbox on for SANDBOX_HOLD_MAX_SECONDS since the run "
        "started: the command carries on, and the sandbox stops when it is idle. Run by the reconciler; takes "
        "nothing from its caller, and does nothing to a run whose hold is not due"
    )
    param_schema = params({})

    async def apply(self) -> tuple:
        run, now = self.entity, conf.now()
        if run.holding and run.started_at is not None and now - run.started_at >= conf.hold_max():
            run.hold_released_at = now
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config={})


@register_strategy(Run)
class ReadLog(Strategy):
    strategy_description = (
        "Returns the end of a run's log. The log is kept in the sandbox's machine, so the sandbox must be running"
    )
    read_only_strategy = True
    param_schema = params({
        "lines": {
            "type": "integer", "minimum": 1, "maximum": conf.LOG_LINES_MAX,
            "description": "How many lines from the end; 200 when omitted",
        },
    })

    async def apply(self) -> tuple:
        run = self.entity
        sandbox = await self.get_entity(run.parent_id)
        lines = self.strategy_request.param_config.get('lines', conf.LOG_LINES)
        try:
            provider = registry.provider(sandbox.provider)
            found = await provider.find(keys.key_of(sandbox.entity_id))
            if found.machine is None:
                raise Conflict(self._why_not(sandbox, found.snapshot is not None))
            log = await runs.tail(provider, found.machine, runs.machine_run_id(run.entity_id), lines=lines)
        except ProviderError as exc:
            raise errors.refusal(exc, str(sandbox.provider).title())
        if log is None:
            raise NotFound("The sandbox's machine no longer has this run's log")
        self.strategy_request.ret_val.update({
            'log': log[-conf.LOG_MAX_CHARS:], 'cut': len(log) > conf.LOG_MAX_CHARS,
            'ended': run.ended_at is not None, 'exit_code': run.exit_code,
        })
        return self.strategy_request, self.entity

    @staticmethod
    def _why_not(sandbox: Sandbox, saved: bool) -> str:
        if not saved:
            return "The sandbox's machine is gone, and this run's log with it"
        if sandbox.desired_state == DesiredState.RUNNING:
            return "The sandbox is starting. Read the log again in a moment."
        return "The sandbox is stopped, and this run's log is in its machine. Start the sandbox to read it."

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)
