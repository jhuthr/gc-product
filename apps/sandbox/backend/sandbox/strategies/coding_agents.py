"""Coding agents: the sessions of a sandbox's coding agents, for an agent outside it and for the web client
(docs/SANDBOX_CODING_AGENTS_TDD.md). Six strategies on the sandbox, each taking the session as a parameter.
A session lives in the machine: each strategy asks the machine's agents daemon through `gc-agent` and keeps
nothing of the answer. Every one needs `Write`, as a terminal does, and starts a stopped sandbox, as a
window does."""
import re

from graphcore.public.errors import Conflict, InvalidRequest, KernelError, NotFound
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from sandbox import coding_agents as agents
from sandbox import errors
from sandbox.entities.sandbox import DesiredState, ObservedStatus, Sandbox
from sandbox.providers import registry
from sandbox.providers.port import ProviderError
from sandbox.strategies._schema import params
from sandbox.strategies.commands import running_machine
from sandbox.strategies.sandboxes import GONE, Start

# No whitespace, and no leading dash: an id is one argument, never an option.
SESSION = {
    "type": "string", "minLength": 1, "maxLength": 200, "pattern": r"^[^\s-]\S*$",
    "description": "A session's id, as `start_session` and `list_sessions` give it, such as claude:7f3a…",
}
AGENT = {"type": "string", "pattern": "^[a-z][a-z0-9_-]{0,31}$"}
CWD = {"type": "string", "minLength": 1, "maxLength": 1024, "pattern": "^/"}
STATES = ['idle', 'working', 'needs_input', 'failed']
# A coding agent's adapter may be started for a first message, or restarted for a changed secret.
START_TIMEOUT = 120
_SECRET = re.compile(r'\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b')

HOW_TO_STORE = (
    "The sandbox's owner stores a secret with `set_secret` at /sandbox (for Claude Code on a subscription, the "
    "output of `claude setup-token` as CLAUDE_CODE_OAUTH_TOKEN for api.anthropic.com). A running sandbox gets "
    "it at once: nothing needs restarting"
)
HOW_TO_CONNECT = (
    "Ask the sandbox's owner to do that: signing in takes a person, in the sandbox's Agents window. An API key "
    "is billed to them, so whether to use one is theirs to say. Nothing needs restarting after either"
)


def _message(description: str) -> dict:
    return {"type": "string", "minLength": 1, "maxLength": agents.MESSAGE_MAX, "description": description}


def refusal(refused: agents.Refused, *, session: str = '', agent: str = '') -> KernelError:
    """`gc-agent`'s exit code as the error whoever asked reads."""
    code, said = refused.exit_code, refused.message.rstrip('.')
    if code == agents.UNKNOWN_SESSION:
        return NotFound(f"This sandbox has no session {session}. `list_sessions` shows the ones it has")
    if code == agents.TURN_IN_PROGRESS:
        return Conflict("A turn is in progress on this session. `wait` for it, or `interrupt` it first")
    if code == agents.NO_SECRET:
        return InvalidRequest(
            f"{said or 'The coding agent is not signed in in this sandbox'}. "
            + (HOW_TO_STORE if not said or 'CLAUDE_CODE_OAUTH_TOKEN' in said else HOW_TO_CONNECT),
            secrets=sorted(set(_SECRET.findall(said))),
        )
    if code == agents.NOT_INSTALLED:
        return Conflict(
            f"The coding agent {agent or 'asked for'} is not in this sandbox's image"
            + (f" ({said})" if said else '') + ". `list_sessions` shows the coding agents it has"
        )
    if code == agents.NO_COMMAND:
        return Conflict(agents.NOT_IN_IMAGE)
    if code == agents.BAD_USAGE:
        return InvalidRequest(said or "The sandbox's coding agents did not take that request")
    return Conflict(f"The sandbox's coding agents did not answer: {said or f'exit {code}'}")


class _CodingAgents(Strategy):
    """What the six share: the sandbox's machine, started when it was stopped, and `gc-agent` asked there."""

    async def _machine(self) -> tuple:
        sandbox = self.entity
        if sandbox.observed_status == ObservedStatus.GONE:
            raise Conflict(GONE)
        if sandbox.desired_state != DesiredState.RUNNING:
            await self.execute_request(Start.request_constructor(sandbox.entity_id))
            # The start saved the sandbox: carry on from what it saved, so this run's own end finds it current
            # and is not retried, which would send the coding agent a message twice.
            sandbox = self.entity = await self.get_entity(sandbox.entity_id)
        provider = registry.provider(sandbox.provider)
        return provider, await running_machine(self, provider, sandbox)

    async def _ask(self, command: str, *, session: str = '', agent: str = '', timeout: int = 60) -> dict:
        try:
            provider, machine = await self._machine()
            return await agents.ask(provider, machine, command, timeout=timeout)
        except ProviderError as exc:
            raise errors.refusal(exc, str(self.entity.provider).title())
        except agents.Refused as refused:
            raise refusal(refused, session=session, agent=agent)

    def _done(self, result: dict) -> tuple:
        self.strategy_request.ret_val.update(result)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Sandbox)
class ListCodingSessions(_CodingAgents):
    strategy_description = (
        "Lists the sandbox's coding agents, with whether each has a secret to sign in with, and its sessions, "
        "newest first, a line each: those a tool started, those a person started in the Agents window, and "
        "those started in a terminal. Starts the sandbox if it is stopped"
    )
    param_schema = params({
        "agent": {**AGENT, "description": "Only this coding agent's sessions, such as claude"},
        "cwd": {**CWD, "description": "Only sessions in this folder"},
        "state": {"type": "string", "enum": STATES, "description": "Only sessions in this state"},
        "limit": {"type": "integer", "minimum": 1, "maximum": agents.SESSIONS_MAX,
                  "description": f"How many; {agents.SESSIONS_DEFAULT} when omitted, {agents.SESSIONS_MAX} at most"},
    })

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        answer = await self._ask(agents.list_command(
            agent=given.get('agent'), cwd=given.get('cwd'), state=given.get('state'), limit=given.get('limit')))
        return self._done(agents.listing(answer, given))


@register_strategy(Sandbox)
class StartCodingSession(_CodingAgents):
    strategy_description = (
        "Hands a task to a coding agent in the sandbox: starts a session with it, which works in the "
        "background, in the sandbox, with the owner's secrets and without asking before it acts. Returns the "
        "session at once: `wait` for its reply, then `send` to continue it. Starts the sandbox if it is stopped"
    )
    param_schema = params({
        "prompt": _message(
            "The task, as you would brief a colleague: what to do, where, and how to know it is done. "
            "For a longer brief, write it to a file in the sandbox and point the agent at it"),
        "agent": {**AGENT, "description": "The coding agent; claude (Claude Code) when omitted. `list_sessions` shows which the sandbox has"},
        "cwd": {**CWD, "description": "The folder it works in, for every turn; /workspace when omitted"},
    }, required=('prompt',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        agent = given.get('agent') or 'claude'
        answer = await self._ask(
            agents.start_command(agent, given.get('cwd') or '/workspace', given['prompt']), agent=agent,
            timeout=START_TIMEOUT)
        return self._done(agents.started(answer))


@register_strategy(Sandbox)
class SendToCodingSession(_CodingAgents):
    strategy_description = (
        "Sends a session's coding agent the next message: it sees everything before it, whoever sent it. "
        "Returns at once; `wait` for the reply. Refused while a turn is in progress on the session"
    )
    param_schema = params({
        "session": SESSION, "message": _message("What to tell or ask it next"),
    }, required=('session', 'message'))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        answer = await self._ask(agents.send_command(given['session'], given['message']), session=given['session'],
                                 timeout=START_TIMEOUT)
        return self._done(agents.started(answer))


@register_strategy(Sandbox)
class WaitForCodingSession(_CodingAgents):
    strategy_description = (
        "Waits for a session's turn in progress to end, up to `timeout` seconds, and returns the turn result: "
        "the reply, and one line of what was done. Returns at once when no turn is in progress, with the "
        "latest turn, which a person may have sent. The turn keeps working after a wait that times out"
    )
    param_schema = params({
        "session": SESSION,
        "timeout": {"type": "integer", "minimum": 1, "maximum": agents.WAIT_MAX,
                    "description": f"Seconds to wait; {agents.WAIT_DEFAULT} when omitted, {agents.WAIT_MAX} at most"},
    }, required=('session',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        session = given['session']
        timeout = min(given.get('timeout', agents.WAIT_DEFAULT), agents.WAIT_MAX)
        try:
            provider, machine = await self._machine()
            answer = await agents.wait(provider, machine, session, timeout)
        except ProviderError as exc:
            raise errors.refusal(exc, str(self.entity.provider).title())
        except agents.Refused as refused:
            raise refusal(refused, session=session)
        return self._done(agents.turn_result(answer))


@register_strategy(Sandbox)
class InterruptCodingSession(_CodingAgents):
    strategy_description = (
        "Stops a session's turn in progress and returns the turn result, ended `cancelled`. The session is "
        "kept: `send` continues it"
    )
    param_schema = params({"session": SESSION}, required=('session',))

    async def apply(self) -> tuple:
        session = self.strategy_request.param_config['session']
        answer = await self._ask(agents.stop_command(session), session=session)
        return self._done(agents.turn_result(answer))


@register_strategy(Sandbox)
class ReadCodingSession(_CodingAgents):
    strategy_description = (
        "Reads one level of a session, a bounded amount at a time. With `session` alone: its last 10 turns, a "
        "line each. With `turn`: that turn's message and whole reply. With `turn` and `steps`: a line per "
        "step. With `turn` and `step`: that step's input and output. With `search`: the steps that contain "
        "the text. Every cut names the call that reads on"
    )
    param_schema = params({
        "session": SESSION,
        "turn": {"type": "integer", "minimum": 1, "description": "A turn's number"},
        "steps": {"type": "boolean", "description": "true lists the turn's steps, a line each"},
        "step": {"type": "integer", "minimum": 0,
                 "description": "A step's number in the turn: its input and output. Step 0 is the turn's message"},
        "search": {"type": "string", "minLength": 1, "maxLength": 200,
                   "description": "Text to find in steps' titles, input and output; in one turn when `turn` is given"},
        "offset": {"type": "integer", "minimum": 0,
                   "description": "Where to read on from, as a cut says: lines, steps, or turns back from the newest"},
        "limit": {"type": "integer", "minimum": 1, "maximum": agents.LINES_MAX,
                  "description": (f"How many: {agents.TURNS_MAX} turns, {agents.STEPS_MAX} steps or "
                                  f"{agents.LINES_MAX} lines at most, which is also what is read when omitted")},
    }, required=('session',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        session, turn, step = given['session'], given.get('turn'), given.get('step')
        steps, search = bool(given.get('steps')), given.get('search')
        if turn is None and (steps or step is not None):
            raise InvalidRequest("`steps` and `step` read a turn: give `turn` too")
        if search is not None and (steps or step is not None):
            raise InvalidRequest("`search` finds steps by their text: give it without `steps` or `step`")
        if steps and step is not None:
            raise InvalidRequest("Give `steps` for the list of steps, or `step` for one of them, not both")
        most = (agents.MATCHES_MAX if search is not None else agents.LINES_MAX if step is not None
                else agents.STEPS_MAX if steps else agents.LINES_MAX if turn is not None else agents.TURNS_MAX)
        limit = min(given['limit'], most) if 'limit' in given else None
        answer = await self._ask(agents.read_command(
            session, turn=turn, steps=steps, step=step, search=search, offset=given.get('offset'),
            limit=None if search is not None else limit), session=session)
        try:
            return self._done(agents.reading(answer, session, given))
        except agents.Refused as refused:
            raise refusal(refused, session=session)
