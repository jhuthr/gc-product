"""Delegation: handing a task to a coding agent in a sandbox, and talking to it over several turns
(docs/SANDBOX_TDD.md, Delegation). Each turn is a held background run, so the sandbox stays on while the
agent works and its log is the run's."""
import uuid
from typing import Optional

from graphcore.public.errors import Conflict, InvalidRequest, KernelError
from graphcore.public.persistence import AllOf, EntityFilter, Equal
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from sandbox import conf, errors, keys, runs
from sandbox.entities.sandbox import Delegation, DelegationState, DesiredState, ObservedStatus, Run, Sandbox, Secret
from sandbox.harnesses import PROMPT_VARIABLE, Harness, TurnEnd, harness, harnesses
from sandbox.providers import registry
from sandbox.providers.port import Machine, ProviderError, SandboxProvider
from sandbox.strategies._schema import params
from sandbox.strategies.commands import RunCommand
from sandbox.strategies.sandboxes import GONE, Observe, Start

# A message reaches the harness in an environment variable, which a run takes this long.
MESSAGE_MAX = 8192
# A turn's reply, as the delegation keeps it. The whole of it is in the turn's log.
REPLY_MAX = 16 * 1024
# The lines of a finished turn's log read for its reply: the harness ends with it.
TURN_LOG_LINES = 50
WAIT_DEFAULT = 300

MESSAGE = {"type": "string", "minLength": 1, "maxLength": MESSAGE_MAX}


def _session_id(delegation_id: str) -> str:
    """The harness's conversation id, which follows from the delegation's, so a retried start names the same."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f'gc-delegation:{delegation_id}'))


def _harness(name: str) -> Harness:
    found = harness(name)
    if found is None:
        raise InvalidRequest(f"No harness named {name!r}", harnesses=sorted(harnesses()))
    return found


def _cut(text: Optional[str]) -> Optional[str]:
    if text is None or len(text) <= REPLY_MAX:
        return text
    return text[:REPLY_MAX] + "\n…(cut: the whole reply is in the turn's log)"


def result_of(delegation: Delegation) -> dict:
    """What a delegation's tools return: where it is, and the last turn's reply or error."""
    turn = delegation.last_turn or {}
    return {
        'delegation_id': delegation.entity_id, 'state': str(delegation.state), 'turn': len(delegation.turns),
        'run_id': turn.get('run'),
        **({'reply': turn['reply']} if turn.get('reply') is not None else {}),
        **({'error': turn['error']} if turn.get('error') else {}),
    }


async def _running(strategy: Strategy, sandbox: Sandbox) -> None:
    """Start the sandbox if it is stopped: a turn needs its machine."""
    if sandbox.observed_status == ObservedStatus.GONE:
        raise Conflict(GONE)
    if sandbox.desired_state != DesiredState.RUNNING:
        await strategy.execute_request(Start.request_constructor(sandbox.entity_id))


async def _start_turn(strategy: Strategy, sandbox: Sandbox, delegation: Delegation, message: str,
                      command: str) -> None:
    """Start a turn as a held background run, and record it on the delegation (not saved)."""
    number = len(delegation.turns) + 1
    local = delegation.entity_id.rsplit('/', 1)[-1]
    started, _ = await strategy.execute_request(RunCommand.request_constructor(
        sandbox.entity_id, command=command, cwd=delegation.cwd, env={PROMPT_VARIABLE: message},
        wait=False, hold=True, request_id=f'delegation-{local}-{number}',
    ))
    run_id = started.ret_val['run_id']
    delegation.turns = [*delegation.turns, {
        'run': run_id, 'message': message, 'reply': None, 'error': None,
        'started_at': conf.now().isoformat(), 'ended_at': None,
    }]
    delegation.state = DelegationState.WORKING
    delegation.working_run = run_id


async def record_turn_end(strategy: Strategy, run: Run, provider: Optional[SandboxProvider],
                          machine: Optional[Machine]) -> None:
    """Read a delegation's finished turn from its log into its reply or error. Nothing when the run is not a
    delegation's turn in progress."""
    found = await strategy.session.list_all(EntityFilter(
        type_ids=frozenset({Delegation.get_entity_type_id()}), parent_id=run.parent_id,
        where=Equal('working_run', run.entity_id),
    ))
    delegation = next((d for d in found if isinstance(d, Delegation)), None)
    if delegation is None:
        return
    log = None
    if provider is not None and machine is not None:
        log = await runs.tail(provider, machine, runs.machine_run_id(run.entity_id), lines=TURN_LOG_LINES)
    if log is None:
        end = TurnEnd(error="The sandbox's machine was gone before the turn's reply was read")
    else:
        end = _harness(delegation.harness).read(log, run.exit_code)
    turns = list(delegation.turns)
    if turns and turns[-1].get('run') == run.entity_id:
        turns[-1] = {**turns[-1], 'reply': _cut(end.reply), 'error': end.error,
                     'ended_at': (run.ended_at or conf.now()).isoformat()}
    delegation.turns = turns
    delegation.working_run = None
    delegation.state = DelegationState.WAITING if end.reply is not None else DelegationState.FAILED
    await strategy.save_entity(delegation)


async def _machine_of(sandbox: Sandbox) -> tuple[SandboxProvider, Optional[Machine]]:
    provider = registry.provider(sandbox.provider)
    return provider, (await provider.find(keys.key_of(sandbox.entity_id))).machine


async def _settle(strategy: Strategy, delegation: Delegation) -> Delegation:
    """The delegation once its turn in progress has been looked at: a turn that has ended is recorded."""
    if delegation.state != DelegationState.WORKING or not delegation.working_run:
        return delegation
    await strategy.execute_request(Observe.request_constructor(delegation.working_run))
    delegation = await strategy.get_entity(delegation.entity_id)
    if delegation.state == DelegationState.WORKING and delegation.working_run:
        run = await strategy.get_entity(delegation.working_run)
        if run.ended_at is not None:
            # Its end was recorded by an Observe that could not read the log then.
            sandbox = await strategy.get_entity(delegation.parent_id)
            provider, machine = await _machine_of(sandbox)
            await record_turn_end(strategy, run, provider, machine)
            delegation = await strategy.get_entity(delegation.entity_id)
    return delegation


@register_strategy(Sandbox)
class Delegate(Strategy):
    strategy_description = (
        "Hands a task to a coding agent in the sandbox, which works on it in the background, in the sandbox, with "
        "the owner's secrets. Returns the delegation: `wait` there for the agent's reply, then `reply` to "
        "continue the same conversation. Starts the sandbox if it is stopped"
    )

    @classmethod
    def get_request_schema(cls) -> dict:
        return params({
            "prompt": {**MESSAGE, "description": (
                "The task, as you would brief a colleague: what to do, where, and how to know it is done. "
                "For a longer brief, write it to a file in the sandbox and point the agent at it"
            )},
            "harness": {"type": "string", "enum": sorted(harnesses()),
                        "description": "The coding agent; claude (Claude Code) when omitted"},
            "cwd": {"type": "string", "minLength": 1, "maxLength": 1024,
                    "description": "The directory it works in, for every turn; /workspace when omitted"},
        }, required=('prompt',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        sandbox = self.entity
        chosen = _harness(given.get('harness', 'claude'))
        await self._refuse_without_secret(sandbox, chosen)
        # Created first on every attempt, so a retried attempt names the same delegation.
        delegation = self.session.create(Delegation, parent_id=sandbox.entity_id)
        await _running(self, sandbox)
        delegation.harness, delegation.cwd, delegation.prompt = chosen.name, given.get('cwd') or '/workspace', given['prompt']
        delegation.session_id = _session_id(delegation.entity_id)
        delegation = await self.save_entity(delegation)
        try:
            await _start_turn(self, sandbox, delegation, given['prompt'], chosen.start(delegation.session_id))
        except KernelError:
            # A delegation is made with its first turn started or not at all.
            await self.session.delete_tree(delegation.entity_id)
            raise
        delegation = await self.save_entity(delegation)
        self.strategy_request.ret_val.update(result_of(delegation))
        return self.strategy_request, self.entity

    async def _refuse_without_secret(self, sandbox: Sandbox, chosen: Harness) -> None:
        """Refuse at once when the caller owns the sandbox and has stored no secret the harness signs in with.
        Anyone else cannot see the owner's secrets: the turn says so if there is none."""
        if sandbox.owner != self.principal_entity_id:
            return
        found = await self.session.list_all(EntityFilter(
            type_ids=frozenset({Secret.get_entity_type_id()}),
            where=AllOf((Equal('holder', sandbox.owner), Equal('provider', str(sandbox.provider)))),
        ))
        if not {secret.name for secret in found if isinstance(secret, Secret)} & set(chosen.secrets):
            raise InvalidRequest(chosen.missing_secret(), secrets=list(chosen.secrets))

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Delegation)
class Reply(Strategy):
    strategy_description = (
        "Sends the coding agent the next message, in the same conversation: it sees everything before it. "
        "Refused while it is still working on the last one. `wait` for its reply after"
    )
    param_schema = params({"message": {**MESSAGE, "description": "What to tell or ask it next"}}, required=('message',))

    async def apply(self) -> tuple:
        delegation = await _settle(self, self.entity)
        if delegation.state == DelegationState.WORKING:
            raise Conflict("It is still working on the last message. `wait` for its reply, or `stop` it first")
        sandbox = await self.get_entity(delegation.parent_id)
        await _running(self, sandbox)
        sandbox = await self.get_entity(sandbox.entity_id)
        chosen = _harness(delegation.harness)
        await _start_turn(self, sandbox, delegation, self.strategy_request.param_config['message'],
                          chosen.resume(delegation.session_id))
        self.entity = await self.save_entity(delegation)
        self.strategy_request.ret_val.update(result_of(self.entity))
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Delegation)
class WaitForReply(Strategy):
    strategy_description = (
        "Waits for the coding agent to finish its turn, up to `timeout` seconds, and returns its reply, or its "
        "error. Returns at once when it is not working. It keeps working after a wait that times out"
    )
    param_schema = params({
        "timeout": {"type": "integer", "minimum": 1, "maximum": conf.RUN_WAIT_MAX,
                    "description": f"Seconds to wait; {WAIT_DEFAULT} when omitted, {conf.RUN_WAIT_MAX} at most"},
    })

    async def apply(self) -> tuple:
        delegation = self.entity
        if delegation.state == DelegationState.WORKING and delegation.working_run:
            sandbox = await self.get_entity(delegation.parent_id)
            timeout = min(self.strategy_request.param_config.get('timeout', WAIT_DEFAULT), conf.RUN_WAIT_MAX)
            try:
                provider, machine = await _machine_of(sandbox)
                if machine is not None:
                    try:
                        await runs.wait(provider, machine, runs.machine_run_id(delegation.working_run), timeout)
                    except KeyError:
                        pass
            except ProviderError as exc:
                raise errors.refusal(exc, str(sandbox.provider).title())
            delegation = await _settle(self, await self.get_entity(delegation.entity_id))
        self.entity = delegation
        self.strategy_request.ret_val.update(result_of(delegation))
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Delegation)
class StopTurn(Strategy):
    strategy_description = (
        "Stops the coding agent's turn in progress. The conversation is kept: `reply` continues it"
    )
    param_schema = params({})

    async def apply(self) -> tuple:
        delegation = self.entity
        if delegation.state == DelegationState.WORKING and delegation.working_run:
            run_id = delegation.working_run
            sandbox = await self.get_entity(delegation.parent_id)
            try:
                provider, machine = await _machine_of(sandbox)
                if machine is not None:
                    await runs.kill(provider, machine, runs.machine_run_id(run_id))
                    try:
                        await runs.wait(provider, machine, runs.machine_run_id(run_id), 10)
                    except KeyError:
                        pass
            except ProviderError as exc:
                raise errors.refusal(exc, str(sandbox.provider).title())
            delegation = await _settle(self, await self.get_entity(delegation.entity_id))
            turn = delegation.last_turn
            if turn and turn.get('run') == run_id and turn.get('reply') is None:
                delegation.turns = [*delegation.turns[:-1], {**turn, 'error': "Stopped before it replied"}]
                delegation = await self.save_entity(delegation)
        self.entity = delegation
        self.strategy_request.ret_val.update(result_of(delegation))
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config={})
