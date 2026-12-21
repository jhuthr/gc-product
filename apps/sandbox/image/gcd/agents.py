"""
gcd.agents: the coding agents of a machine, on 127.0.0.1:7784.

A coding agent is a harness the image installs (Claude Code, Codex, Antigravity)
behind an adapter that makes it speak the Agent Client Protocol (ACP) on its stdio. This
daemon is the ACP client, built on the official Python SDK. It starts one
adapter process per coding agent when one is first needed, keeps it between
turns, and stops it after IDLE seconds with no turn in progress and no window
attached. The conversations stay in the harness's own store (~/.claude for
Claude Code), so `claude --resume` in a terminal continues the same ones.

Two doors on the one port, both reached only over loopback:

  WebSocket, any path   the Agents window, through the router's target
                        `agents` (PROTOCOL.md, Agents WebSocket)
  POST /v1/<call>       gc-agent (gcagent.py): list, start, send, wait, stop,
                        read. JSON in, JSON out; a refusal is
                        {"error": {"code", "message"}} with a 4xx or 5xx
  GET /v1/working       {"working": n}: sessions with a turn in progress and
                        nobody to wait for, read by `gc-run status`

What it keeps of its own is the journal (journal.py): a line per turn and per
step, from which every bounded read is answered.

A message reaches a coding agent as an ACP prompt: no shell ever reads it. An
adapter's environment is this daemon's and then secrets.env, as a run's is,
without the API keys its owner has not let it use (signin.py); it holds
placeholders, never a secret's value, and no error this daemon writes or
sends repeats one.

Signing an agent in or out is the owner's alone. GraphCore's proxy says which
windows are theirs (OWNER_HEADER, which no client can set through it).

No authentication: the router is trusted, as by the other daemons. A request
with an Origin header (a page in some browser) or a Host other than this
loopback address (DNS rebinding) is refused with 403; the router, for the
target `agents`, names this address and drops the Origin that GraphCore's
proxy has judged.
"""
import argparse
import asyncio
import contextlib
import datetime
import json
import logging
import os
import shlex
import shutil
import signal
import time
import uuid
from typing import Optional

from aiohttp import WSMsgType, web

from . import activity, agents_port, journal, signin, workspace_dir
from .gcrun import read_allowed_keys, read_secrets
from .journal import Journal, ReadError, Step, Turn
from .signin import AGENTS, Agent, Login

log = logging.getLogger("gcd.agents")

STOP_GRACE = 10.0          # a stopped turn's own time to end before it is ended here
LIST_TTL = 5.0             # the agents' own lists are asked for this often at most
LIST_TIMEOUT = 20.0        # one agent's list, its adapter's start included
LIST_PAGES = 20
START_TIMEOUT = 60.0       # an adapter's start: its process, initialize, authenticate
TICK = 5.0                 # idle adapters and changed secrets are looked for this often
MAX_BODY = 1024 * 1024     # one request, one window message
WINDOW_BACKLOG = 4096      # messages a window may be behind before it is dropped
FOLDERS_MAX = 200          # folders of the workspace a window is told of
WINDOW_MESSAGE = 16 * 1024 * 1024   # one message from a window: its images are in it
IMAGES_MAX = 4             # images with one message
IMAGE_BYTES = 5 * 1024 * 1024       # one image, decoded
IMAGE_TYPES = frozenset({"image/png", "image/jpeg", "image/gif", "image/webp"})
OPTIONS_TTL = 300.0        # an agent's settings for a new session are asked for this often at most
OPTIONS_MAX = 20           # settings of a session
CHOICES_MAX = 100          # choices of one setting
COMMANDS_MAX = 300         # slash commands a window is told of
STDIO_LIMIT = 50 * 1024 * 1024   # one ACP message from an adapter

MODES = ("auto", "ask")
MODE_OPTION = "mode"       # the setting that is the agent's own mode, made from its modes when it has none
# What an agent says of a session besides a turn's steps: kept as the session's settings.
SETTINGS_UPDATES = frozenset({"available_commands_update", "config_option_update", "current_mode_update",
                              "usage_update", "session_info_update"})
ENDED = {"end_turn": "end_turn", "cancelled": "cancelled", "refusal": "refusal", "max_tokens": "max_tokens"}
TOOL_KINDS = frozenset({"read", "edit", "execute", "search", "fetch", "think", "delete", "move", "other"})
STATUS = {"pending": "running", "in_progress": "running", "completed": "ok", "failed": "failed"}
AUTH_REQUIRED = -32000
OWNER_HEADER = "X-GC-Owner"   # "1" on a window of the sandbox's owner: set by GraphCore's proxy alone


DEFAULT_AGENT = "claude"


class Refusal(Exception):
    """What a caller is told instead of an answer. `code` is one of not_found,
    conflict, no_secret, not_installed, invalid, forbidden, error."""

    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


def idle_seconds() -> float:
    try:
        return float(os.environ["GC_AGENTS_IDLE_S"])
    except (KeyError, ValueError):
        return 600.0


def command(agent: Agent) -> "Optional[list[str]]":
    """How the agent's adapter is started, or None if this image does not have it:
    GC_AGENTS_<NAME>_COMMAND, else its own, both shell words; the program is found on PATH."""
    given = os.environ.get(f"GC_AGENTS_{agent.name.upper()}_COMMAND")
    words = shlex.split(given or agent.command)
    found = shutil.which(words[0]) if words else None
    return [found, *words[1:]] if found else None


def signed_in(agent: Agent) -> bool:
    return signin.credentials(agent).using is not None


def describe_agents() -> "list[dict]":
    return [{"name": agent.name, "title": agent.title, "installed": command(agent) is not None,
             "signed_in": signed_in(agent), "secrets": list(agent.secrets)}
            for agent in AGENTS.values()]


def describe_folders() -> dict:
    """The workspace and the folders directly in it, for a new session's folder: where repositories are
    cloned. Hidden ones are left out."""
    root = workspace_dir()
    found = []
    try:
        with os.scandir(root) as entries:
            for entry in entries:
                try:
                    if not entry.name.startswith(".") and entry.is_dir():
                        found.append(os.path.join(root, entry.name))
                except OSError:
                    continue
    except OSError:
        pass
    found.sort(key=lambda path: (path.lower(), path))
    return {"type": "folders", "root": root, "folders": found[:FOLDERS_MAX],
            "more": max(len(found) - FOLDERS_MAX, 0)}


def _commands_path(agent: Agent) -> str:
    return os.path.join(journal.agents_dir(), agent.name, "commands.json")


def save_commands(agent: Agent, commands: "list[dict]") -> None:
    """The agent's slash commands, kept for a new session's box after its adapter stops."""
    path = _commands_path(agent)
    try:
        os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
        with open(path + ".tmp", "w") as f:
            json.dump(commands, f)
        os.replace(path + ".tmp", path)
    except OSError as exc:
        log.warning("%s: commands not kept: %s", agent.name, type(exc).__name__)


def load_commands(agent: Agent) -> "list[dict] | None":
    try:
        with open(_commands_path(agent)) as f:
            return commands_of(json.load(f))
    except (OSError, ValueError):
        return None


def no_secret(agent: Agent) -> Refusal:
    return Refusal("no_secret", signin.why_not(agent))


def one_line(text: object, limit: int = 300) -> str:
    """An error as one line that holds no secret's placeholder."""
    line = " ".join(str(text).split())
    for value in read_secrets().values():
        if len(value) >= 6:
            line = line.replace(value, "***")
    return journal.cut(line, limit)


def _dump(model) -> dict:
    if isinstance(model, dict):
        return model
    return model.model_dump(mode="json", by_alias=True, exclude_none=True)


def _epoch(value: object) -> float:
    try:
        return datetime.datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0.0


# ─── what an ACP update says, as text ───────────────────────────────────────

def content_text(block: object) -> str:
    """One ACP content block as text."""
    if not isinstance(block, dict):
        return ""
    kind = block.get("type")
    if kind == "text":
        return str(block.get("text") or "")
    if kind == "resource":
        resource = block.get("resource") or {}
        return str(resource.get("text") or f"[{resource.get('uri') or 'resource'}]")
    if kind == "resource_link":
        return f"[{block.get('uri') or block.get('name') or 'link'}]"
    return f"[{kind}]" if kind else ""


def render(raw: object, keys: "tuple[str, ...]") -> str:
    """A tool call's raw input or output for a reader: the command or the
    output when it names one, else the JSON."""
    if isinstance(raw, str):
        return raw
    if isinstance(raw, dict):
        found = [raw[key] for key in keys if isinstance(raw.get(key), (str, list)) and raw[key]]
        if found:
            return "\n".join(part if isinstance(part, str) else " ".join(map(str, part)) for part in found)
    try:
        return json.dumps(raw, indent=2, ensure_ascii=False, default=str)
    except (TypeError, ValueError):
        return str(raw)


def exit_code(raw: object) -> "int | None":
    if isinstance(raw, dict):
        for key in ("exit_code", "exitCode", "exit_status", "exitStatus"):
            if isinstance(raw.get(key), int) and not isinstance(raw[key], bool):
                return raw[key]
    return None


def relative(path: str, cwd: str) -> str:
    """A path as the session's folder sees it."""
    if cwd and os.path.isabs(path):
        inside = os.path.relpath(path, cwd)
        if not inside.startswith(".."):
            return inside
    return path


def with_auto(agent: Agent, options: "list[dict] | None", auto: bool) -> None:
    """An agent without a mode of its own that runs everything still has our `auto`, in which this daemon allows
    each request: it is a choice of its mode setting, and what the setting shows while it holds."""
    option = mode_setting(options)
    ours = agent.modes["auto"]
    if option is None or option["type"] != "select":
        return
    if not any(choice["value"] in ours and not choice.get("own") for choice in option["choices"]):
        if not any(choice.get("own") for choice in option["choices"]):
            option["choices"].insert(0, {"value": ours[0], "name": "Auto", "group": None, "own": True,
                                         "description": "Runs everything without asking you"})
        if auto:
            option["value"] = ours[0]


def allow(options: "list[dict]") -> "str | None":
    """The option that lets the agent go on, the least lasting one first."""
    for kind in ("allow_once", "allow_always"):
        for option in options:
            if option.get("kind") == kind:
                return option.get("optionId")
    return None


# ─── a session ──────────────────────────────────────────────────────────────

def _maybe(text: object, limit: int) -> "str | None":
    """One line of an agent's text, or None when it gave none."""
    return one_line(text, limit) or None if isinstance(text, str) else None


def settings_of(options: object, modes: object = None) -> "list[dict] | None":
    """An agent's session config options, as a window gets them: one shape for a
    select and a toggle, a select's groups flattened. Its modes become the `mode`
    setting when it has none (`via: modes`). None: the agent named neither."""
    found: "list[dict]" = []
    for option in (options if isinstance(options, list) else [])[:OPTIONS_MAX]:
        if not isinstance(option, dict) or not isinstance(option.get("id"), str):
            continue
        kind = "boolean" if option.get("type") == "boolean" else "select"
        choices: "list[dict]" = []
        for entry in option.get("options") or []:
            if not isinstance(entry, dict):
                continue
            group = entry.get("name") if "group" in entry else None
            for choice in (entry.get("options") or []) if "group" in entry else [entry]:
                if isinstance(choice, dict) and isinstance(choice.get("value"), str):
                    choices.append({"value": choice["value"], "name": one_line(choice.get("name") or choice["value"], 80),
                                    "description": _maybe(choice.get("description"), 200),
                                    "group": _maybe(group, 80)})
        value = option.get("currentValue")
        if kind == "boolean":
            value = bool(value)
        elif not isinstance(value, str):
            continue
        found.append({"id": option["id"], "name": one_line(option.get("name") or option["id"], 80),
                      "description": _maybe(option.get("description"), 200),
                      "category": option.get("category") if isinstance(option.get("category"), str) else None,
                      "type": kind, "value": value, "choices": choices[:CHOICES_MAX]})
    modes = modes if isinstance(modes, dict) else {}
    available = [mode for mode in modes.get("availableModes") or [] if isinstance(mode, dict) and mode.get("id")]
    if available and not any(option["id"] == MODE_OPTION or option["category"] == "mode" for option in found):
        found.append({"id": MODE_OPTION, "name": "Mode", "description": None, "category": "mode", "type": "select",
                      "value": str(modes.get("currentModeId") or available[0]["id"]), "via": "modes",
                      "choices": [{"value": str(mode["id"]), "name": one_line(mode.get("name") or mode["id"], 80),
                                   "description": _maybe(mode.get("description"), 200), "group": None}
                                  for mode in available]})
    if not found and options is None and not available:
        return None
    return found


def mode_setting(options: "list[dict] | None") -> "dict | None":
    return next((option for option in options or [] if option["id"] == MODE_OPTION or option["category"] == "mode"),
                None)


def commands_of(commands: object) -> "list[dict]":
    """An agent's slash commands, as a window gets them."""
    found = []
    for command in (commands if isinstance(commands, list) else [])[:COMMANDS_MAX]:
        if isinstance(command, dict) and isinstance(command.get("name"), str) and command["name"].strip():
            hint = (command.get("input") or {}).get("hint") if isinstance(command.get("input"), dict) else None
            found.append({"name": one_line(command["name"], 80).lstrip("/"),
                          "description": one_line(command.get("description"), 300),
                          "hint": _maybe(hint, 120)})
    return found


def usage_of(update: dict) -> "dict | None":
    used, size = update.get("used"), update.get("size")
    if not isinstance(used, int) or not isinstance(size, int):
        return None
    cost = update.get("cost") if isinstance(update.get("cost"), dict) else None
    if cost is not None and isinstance(cost.get("amount"), (int, float)):
        cost = {"amount": float(cost["amount"]), "currency": str(cost.get("currency") or "USD")}
    else:
        cost = None
    return {"used": used, "size": size, "cost": cost}


def images_of(images: object) -> "list[dict]":
    """The images a window sent with a message, checked: {"mime", "data"} with data in base64."""
    import base64
    import binascii

    if images is None:
        return []
    if not isinstance(images, list) or len(images) > IMAGES_MAX:
        raise Refusal("invalid", f"a message takes at most {IMAGES_MAX} images")
    found = []
    for image in images:
        if not isinstance(image, dict) or image.get("mime") not in IMAGE_TYPES or not isinstance(image.get("data"), str):
            raise Refusal("invalid", "an image is PNG, JPEG, GIF or WebP, in base64")
        try:
            size = len(base64.b64decode(image["data"], validate=True))
        except (binascii.Error, ValueError):
            raise Refusal("invalid", "an image is not valid base64") from None
        if size > IMAGE_BYTES:
            raise Refusal("invalid", f"an image is larger than {IMAGE_BYTES // (1024 * 1024)} MB")
        found.append({"mime": image["mime"], "data": image["data"]})
    return found


def chosen_of(options: object) -> "dict[str, str | bool]":
    """The settings a window chose for a new session: {id: value}."""
    if options is None:
        return {}
    if not isinstance(options, dict) or len(options) > OPTIONS_MAX \
            or not all(isinstance(key, str) and isinstance(value, (str, bool)) for key, value in options.items()):
        raise Refusal("invalid", "options is an object of setting ids and their values")
    return dict(options)


class Session:
    """One conversation with one coding agent, and what this daemon is doing with it now."""

    def __init__(self, agent: Agent, record: Journal, read: bool):
        self.agent = agent
        self.journal = record
        self.id = f"{agent.name}:{record.session_id}"
        self.read = read                  # False: listed by the agent, its history not journaled yet
        self.listed_at = 0.0              # when the agent says it last changed
        self.running: "Turn | None" = None
        self.task: "asyncio.Task | None" = None
        self.stopping = False
        self.asks: "dict[str, tuple[dict, asyncio.Future]]" = {}
        self.watchers: "set[Window]" = set()
        self.waiters: "list[asyncio.Future]" = []
        self.lock = asyncio.Lock()        # one load of its history at a time
        self.replay: "list[dict] | None" = None   # updates of a load, kept apart from a turn's
        self.text: "Step | None" = None   # the said or thought step still being streamed
        self.calls: "dict[str, Step]" = {}
        self.plan: "Step | None" = None
        self.mode_id: "str | None" = None  # the agent's mode this session was last put in
        self.options: "list[dict] | None" = None   # its settings, as the agent last said (settings_of)
        self.commands: "list[dict] | None" = None
        self.usage: "dict | None" = record.usage
        self.usage_changed = False
        self.attaching = asyncio.Lock()   # one attach to an adapter at a time

    @property
    def state(self) -> str:
        if self.running is not None:
            return "needs_input" if self.asks else "working"
        turns = self.journal.turns
        return "failed" if turns and turns[-1].ended == "error" else "idle"

    @property
    def updated_at(self) -> int:
        return int(max(self.journal.updated_at, self.listed_at))

    def summary(self) -> dict:
        record = self.journal
        return {"session": self.id, "agent": self.agent.name, "cwd": record.cwd, "title": record.title,
                "state": self.state, "mode": record.mode, "turns": len(record.turns),
                "updated_at": self.updated_at}

    def result(self) -> dict:
        """The turn result: the latest turn, and its reply once it has ended."""
        record = self.journal
        base = {"session": self.id, "agent": self.agent.name, "cwd": record.cwd, "state": self.state,
                "mode": record.mode}
        if not record.turns:
            return {**base, "turn": 0, "via": None, "reply": None, "reply_chars": None, "doing": None,
                    "did": {"steps": 0, "kinds": {}, "failed": 0, "changed": [], "changed_more": 0},
                    "took": 0, "ended": None, "error": None}
        turn = record.turns[-1]
        reply = chars = doing = None
        if turn.ended is not None:
            reply, chars = record.reply(turn, journal.REPLY_CHARS)
        elif self.state == "working" and turn.steps:
            going = [step for step in turn.steps if step.status == "running"]
            doing = record._row(going[-1] if going else turn.steps[-1])["title"] or None
        took = turn.took if turn.ended is not None else max(int(time.time() - turn.started_at), 0)
        return {**base, "turn": turn.number, "via": turn.via, "reply": reply, "reply_chars": chars,
                "doing": doing, "did": turn.did(), "took": took, "ended": turn.ended, "error": turn.error}

    def ask(self) -> "dict | None":
        return next((ask for ask, _ in self.asks.values()), None)

    def settings(self) -> dict:
        return {"options": self.options, "commands": self.commands, "usage": self.usage}

    def emit(self, event: dict) -> None:
        for window in list(self.watchers):
            window.send({"type": "update", "session": self.id, "event": event})

    def changed(self) -> None:
        """Wake whoever waits on this session's state."""
        waiters, self.waiters = self.waiters, []
        for waiter in waiters:
            if not waiter.done():
                waiter.set_result(None)

    def withdraw_asks(self) -> None:
        for _, answer in list(self.asks.values()):
            if not answer.done():
                answer.set_result(None)


# ─── an adapter ─────────────────────────────────────────────────────────────

class _Client:
    """The client side of ACP: what an adapter tells us and asks of us."""

    def __init__(self, hub: "Hub", agent: Agent):
        self.hub, self.agent = hub, agent

    # No await before the hub has the update: updates are then applied in the order they were sent.
    async def session_update(self, session_id: str, update, **kwargs) -> None:
        self.hub.on_update(self.agent, session_id, _dump(update))

    async def request_permission(self, session_id: str, tool_call, options, **kwargs):
        from acp.schema import AllowedOutcome, DeniedOutcome, RequestPermissionResponse

        chosen = await self.hub.on_permission(self.agent, session_id, _dump(tool_call),
                                              [_dump(option) for option in options])
        if chosen is None:
            return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))
        return RequestPermissionResponse(outcome=AllowedOutcome(option_id=chosen, outcome="selected"))

    async def auth_status_update(self, state, accounts=None, **kwargs) -> None:
        pass

    async def ext_notification(self, method: str, params: dict) -> None:
        pass

    async def ext_method(self, method: str, params: dict) -> dict:
        from acp import RequestError
        raise RequestError.method_not_found(method)

    def on_connect(self, conn) -> None:
        pass


class Adapter:
    """One coding agent's adapter process and the ACP connection to it."""

    def __init__(self, hub: "Hub", agent: Agent):
        self.hub, self.agent = hub, agent
        self.conn = None
        self.proc = None
        self.credentials: "signin.Credentials | None" = None   # what it was started with
        self.attached: "set[str]" = set()     # the agent's session ids this process holds
        self.modes: "list[str]" = []
        self.default_mode: "str | None" = None
        self.can_resume = self.can_load = self.can_list = False
        self.can_options = self.takes_images = False
        self.defaults: "tuple[float, dict] | None" = None   # (when, a new session's settings and commands)
        self.commands: "list[dict] | None" = None    # the slash commands it last named, for a new session's box
        self.early: "dict[str, list[dict]]" = {}     # settings it sent of a session before we knew of it
        self.stale = False                    # its agent was signed in or out since it started
        self.used = time.monotonic()
        self._stack = contextlib.AsyncExitStack()

    @property
    def alive(self) -> bool:
        return self.conn is not None and self.proc is not None and self.proc.returncode is None

    async def start(self) -> None:
        import acp
        from acp.schema import ClientCapabilities, Implementation

        argv = command(self.agent)
        if argv is None:
            raise Refusal("not_installed", f"{self.agent.title} is not installed in this machine's image")
        self.credentials = signin.credentials(self.agent)
        environment = signin.environment(self.agent, self.credentials)
        try:
            # stderr goes to this daemon's log; nobody reads a pipe, and a full one would stop the adapter.
            self.conn, self.proc = await self._stack.enter_async_context(acp.spawn_agent_process(
                _Client(self.hub, self.agent), argv[0], *argv[1:], env=environment,
                transport_kwargs={"stderr": None, "limit": STDIO_LIMIT}, use_unstable_protocol=True))
            answer = _dump(await self.conn.initialize(
                protocol_version=acp.PROTOCOL_VERSION, client_capabilities=ClientCapabilities(),
                client_info=Implementation(name="gc-agents", version="1")))
            capabilities = answer.get("agentCapabilities") or {}
            sessions = capabilities.get("sessionCapabilities") or {}
            self.can_load = bool(capabilities.get("loadSession"))
            self.can_resume = sessions.get("resume") is not None
            self.can_list = sessions.get("list") is not None
            self.can_options = sessions.get("options") is not None
            self.takes_images = bool((capabilities.get("promptCapabilities") or {}).get("image"))
            offered = {method.get("id") for method in answer.get("authMethods") or []}
            if self.credentials.using == "api_key" and self.agent.key_method in offered:
                await self.conn.authenticate(method_id=self.agent.key_method)
        except BaseException:
            await self.stop()
            raise
        log.info("%s: adapter started (pid %s)", self.agent.name, self.proc.pid)

    async def stop(self) -> None:
        self.conn = None
        self.attached = set()
        stack, self._stack = self._stack, contextlib.AsyncExitStack()
        try:
            await stack.aclose()
        except Exception as exc:
            log.warning("%s: adapter did not stop cleanly: %s", self.agent.name, type(exc).__name__)

    def note_modes(self, answer) -> None:
        modes = (_dump(answer) if answer is not None else {}).get("modes") or {}
        available = [mode.get("id") for mode in modes.get("availableModes") or []]
        if available:
            self.modes = available
            self.default_mode = self.default_mode or modes.get("currentModeId")

    def mode_id(self, mode: str) -> "str | None":
        """The agent's own mode for ours, or None when it has none we know: an
        `ask` session is then left in the mode the agent starts in, and an
        `auto` one has its requests allowed here."""
        for wanted in self.agent.modes.get(mode, ()):
            if wanted in self.modes:
                return wanted
        if mode == "auto" and self.default_mode in self.agent.modes["ask"]:
            return self.default_mode   # out of a mode such as `plan`, which does nothing whatever is allowed
        return self.default_mode if mode == "ask" else None


# ─── a window ───────────────────────────────────────────────────────────────

class Window:
    """One attached Agents window. It is fed by its own task, so a slow one holds up nobody."""

    def __init__(self, ws: web.WebSocketResponse, owner: bool = False):
        self.ws = ws
        self.owner = owner
        self.queue: "asyncio.Queue[str | None]" = asyncio.Queue(WINDOW_BACKLOG)
        self.task = asyncio.ensure_future(self._feed())

    def send(self, message: dict) -> None:
        try:
            self.queue.put_nowait(json.dumps(message, separators=(",", ":"), ensure_ascii=False))
        except asyncio.QueueFull:
            self.task.cancel()
            asyncio.ensure_future(self.ws.close(code=1013, message=b"too far behind"))

    async def _feed(self) -> None:
        try:
            while True:
                await self.ws.send_str(await self.queue.get())
        except (ConnectionError, RuntimeError):
            pass  # the client is gone; its handler notices


# ─── the daemon ─────────────────────────────────────────────────────────────

class Hub:
    def __init__(self):
        self.sessions: "dict[str, Session]" = {}
        self.adapters: "dict[str, Adapter]" = {}
        self.windows: "set[Window]" = set()
        self._starting = {name: asyncio.Lock() for name in AGENTS}
        self._listing = asyncio.Lock()
        self._listed = 0.0
        self._agents: "list[dict] | None" = None   # what the windows were last told
        self.logins: "dict[str, Login]" = {}       # the ones under way, and the last that failed
        self.expired: "set[str]" = set()           # agents whose plan's login their provider refused
        self._tasks: "set[asyncio.Task]" = set()
        for record in journal.load_all():
            agent = AGENTS.get(record.agent)
            if agent is None:
                continue
            for turn in record.turns:
                if turn.ended is None:   # this daemon's predecessor did not see it end
                    record.end_turn(turn, "error", "the agents daemon stopped during this turn", took=0)
            self.sessions[f"{agent.name}:{record.session_id}"] = Session(agent, record, read=True)

    def spawn(self, coroutine) -> asyncio.Task:
        task = asyncio.ensure_future(coroutine)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    # ─── telling the windows ────────────────────────────────────────────────

    def listing(self) -> "list[dict]":
        ordered = sorted(self.sessions.values(), key=lambda session: (-session.updated_at, session.id))
        return [session.summary() for session in ordered]

    def changed(self, session: "Session | None" = None) -> None:
        if session is not None:
            session.changed()
        message = {"type": "sessions", "sessions": self.listing()}
        for window in list(self.windows):
            window.send(message)

    def describe_agents(self, owner: bool) -> "list[dict]":
        """The agents as a window is told of them: what each runs on, and a login under way."""
        found = describe_agents()
        allowed = read_allowed_keys()
        for row in found:
            agent = AGENTS[row["name"]]
            using, login = signin.credentials(agent).using, self.logins.get(agent.name)
            row["auth"] = {
                "using": using, "account": signin.account(agent) if using == "plan" else None,
                "expired": using == "plan" and agent.name in self.expired,
                "login": agent.login, "provider": agent.account, "key": agent.key,
                "key_allowed": agent.key in allowed.get(agent.name, ()),
                "connecting": login.describe(owner) if login is not None else None,
            }
        return found

    def tell_agents(self, only_if_changed: bool = True) -> None:
        agents = self.describe_agents(True)
        if only_if_changed and agents == self._agents:
            return
        self._agents = agents
        for window in list(self.windows):
            window.send(self.agents_message(window))

    def agents_message(self, window: Window) -> dict:
        return {"type": "agents", "owner": window.owner, "agents": self.describe_agents(window.owner)}

    # ─── signing in ─────────────────────────────────────────────────────────

    def not_accepted(self, agent: Agent) -> str:
        """The provider refused what the agent signed in with. Nothing else is tried in its place."""
        using = signin.credentials(agent).using
        if using == "api_key":
            return f"{agent.title} could not sign in with the {agent.key} it is allowed to use"
        if using is None:
            return signin.why_not(agent)
        if agent.login is None:
            return f"{agent.title} could not sign in with the {' or '.join(agent.plan)} secret"
        self.expired.add(agent.name)
        self.tell_agents()
        return f"{agent.title}'s {agent.account} sign-in is no longer accepted: its owner can connect it again"

    def explain(self, agent: Agent, error: str) -> str:
        """A turn's error; one that says its plan's login was refused is said as that."""
        return self.not_accepted(agent) if signin.refused(error) and signin.credentials(agent).using == "plan" else error

    def connect(self, agent: Agent) -> None:
        """Begin a person's login, in place of one under way or failed."""
        if agent.login is None:
            raise Refusal("invalid", f"{agent.title} does not sign in here: its plan is the "
                                     f"{' or '.join(agent.plan)} secret")
        argv = command(agent)
        if argv is not None and agent.login == "paste":
            found = shutil.which(agent.login_command[0])
            argv = [found, *agent.login_command[1:]] if found else None
        if argv is None:
            raise Refusal("not_installed", f"{agent.title} is not installed in this machine's image")
        self._forget_login(agent)
        login = self.logins[agent.name] = Login(agent, self.tell_agents)
        login.task = self.spawn(self._connect(login, argv))
        self.tell_agents()

    async def _connect(self, login: Login, argv: "list[str]") -> None:
        agent = login.agent
        if await signin.run(login, argv, _reason) and self.logins.get(agent.name) is login:
            del self.logins[agent.name]
            await self._signed(agent)

    async def _signed(self, agent: Agent) -> None:
        """The agent signed in or out: its adapter takes that up now, or after the turn in progress."""
        self.expired.discard(agent.name)
        async with self._starting[agent.name]:
            adapter = self.adapters.get(agent.name)
            if adapter is not None:
                adapter.stale = True
                if not self._busy(agent):
                    await adapter.stop()
        self.tell_agents()

    def _forget_login(self, agent: Agent) -> None:
        login = self.logins.pop(agent.name, None)
        if login is not None and login.task is not None:
            login.task.cancel()

    def paste_code(self, agent: Agent, code: object) -> None:
        login = self.logins.get(agent.name)
        code = code.strip() if isinstance(code, str) else ""
        if not code or len(code) > signin.CODE_MAX or not code.isprintable():
            raise Refusal("invalid", "that is not a sign-in code")
        if login is None or not login.paste(code):
            raise Refusal("not_found", f"{agent.title} is not waiting for a code: connect it again")

    async def disconnect(self, agent: Agent) -> None:
        if agent.login is None:
            raise Refusal("invalid", f"{agent.title}'s plan is a secret: delete the secret to sign it out")
        if self._busy(agent) and signin.credentials(agent).using == "plan":
            raise Refusal("conflict", f"{agent.title} is working: wait for its turn to end, or stop it first")
        self._forget_login(agent)
        await signin.logout(agent)
        await self._signed(agent)

    def working(self) -> int:
        return sum(1 for session in self.sessions.values() if session.state == "working")

    # ─── adapters ───────────────────────────────────────────────────────────

    def _busy(self, agent: Agent, but: "Session | None" = None) -> bool:
        return any(session.running is not None for session in self.sessions.values()
                   if session.agent is agent and session is not but)

    async def adapter(self, agent: Agent, turn_of: "Session | None" = None, for_turn: bool = False) -> Adapter:
        """The agent's adapter, started if it is not running. Before a turn it is
        started again when what it signs in with, or another secret, has changed
        since it started and no other turn of its is in progress: a stored secret
        or a key its owner no longer allows reaches the next message."""
        async with self._starting[agent.name]:
            adapter = self.adapters.get(agent.name)
            if adapter is not None and adapter.alive and for_turn and not self._busy(agent, turn_of) \
                    and (adapter.stale or adapter.credentials != signin.credentials(agent)):
                log.info("%s: its secrets or its sign-in changed; starting its adapter again", agent.name)
                await adapter.stop()
            if adapter is None or not adapter.alive:
                if adapter is not None:
                    await adapter.stop()
                adapter = Adapter(self, agent)
                try:
                    await asyncio.wait_for(adapter.start(), START_TIMEOUT)
                except asyncio.TimeoutError:
                    raise Refusal("error", f"{agent.title}'s adapter did not start in time") from None
                self.adapters[agent.name] = adapter
            adapter.used = time.monotonic()
            return adapter

    async def _attach(self, adapter: Adapter, session: Session) -> None:
        """Have this adapter process hold the session, with the settings a person chose, in its mode."""
        async with session.attaching:
            record = session.journal
            if record.session_id not in adapter.attached:
                arguments = {"session_id": record.session_id, "cwd": record.cwd or workspace_dir(),
                             "mcp_servers": []}
                if adapter.can_resume:
                    answer = await adapter.conn.resume_session(**arguments)
                elif adapter.can_load:
                    session.replay = []   # what it replays is in the journal already
                    try:
                        answer = await adapter.conn.load_session(**arguments)
                        await _settle(adapter, record.session_id)
                    finally:
                        session.replay = None
                else:
                    raise Refusal("error", f"{session.agent.title} cannot continue a session after a restart")
                adapter.note_modes(answer)
                session.mode_id = None
                self._take(session, answer)
                adapter.attached.add(record.session_id)
            await self._apply_chosen(adapter, session)
            await self._set_mode(adapter, session)

    def _wanted_mode(self, adapter: Adapter, session: Session) -> "str | None":
        """The agent's mode for the session: the one a person chose, while it agrees with
        whether the session asks; otherwise the agent's own for `auto` or `ask`."""
        record = session.journal
        chosen = record.options.get(MODE_OPTION)
        if isinstance(chosen, str) and (chosen in session.agent.modes["auto"]) == (record.mode == "auto") \
                and (not adapter.modes or chosen in adapter.modes):
            return chosen
        return adapter.mode_id(record.mode)

    async def _set_mode(self, adapter: Adapter, session: Session) -> bool:
        """Put the session in the mode it should be in; False if the agent refused."""
        wanted = self._wanted_mode(adapter, session)
        if wanted is not None and wanted != session.mode_id:
            before, session.mode_id = session.mode_id, wanted   # before the agent can say it back
            try:
                await adapter.conn.set_session_mode(session_id=session.journal.session_id, mode_id=wanted)
            except Exception as exc:   # an `auto` session's requests are then allowed here
                log.warning("%s: mode %s not set: %s", session.id, wanted, type(exc).__name__)
                session.mode_id = before
                self._show_mode(session)
                return False
        self._show_mode(session)
        return True

    def _show_mode(self, session: Session) -> None:
        """Have the mode setting say what the session does."""
        option = mode_setting(session.options)
        if option is None or session.mode_id is None:
            return
        before = option["value"]
        option["value"] = session.mode_id
        with_auto(session.agent, session.options, session.journal.mode == "auto")
        if option["value"] != before:
            session.emit({"kind": "options", "options": session.options})

    async def _apply_chosen(self, adapter: Adapter, session: Session) -> None:
        """Set what a person chose that the agent's session does not have (the mode apart):
        a session an adapter took up again starts with the agent's defaults."""
        for key, value in list(session.journal.options.items()):
            option = next((o for o in session.options or [] if o["id"] == key), None)
            if key == MODE_OPTION or option is None or option is mode_setting(session.options) \
                    or option["value"] == value:
                continue
            if option["type"] == "select" and value not in [choice["value"] for choice in option["choices"]]:
                continue   # a model the agent no longer offers
            try:
                self._take(session, await adapter.conn.set_config_option(
                    config_id=key, session_id=session.journal.session_id, value=value), value_of=(key, value))
            except Exception as exc:
                log.warning("%s: setting %s not applied: %s", session.id, key, type(exc).__name__)

    # ─── a session's settings ───────────────────────────────────────────────

    def _take(self, session: Session, answer: object, value_of: "tuple[str, object] | None" = None) -> None:
        """The settings in an agent's answer (a new, resumed or loaded session, a setting set).
        The agent's mode is noted and not followed: the session is put in its own next."""
        data = answer if isinstance(answer, dict) else (_dump(answer) if answer is not None else {})
        options = settings_of(data.get("configOptions"), data.get("modes"))
        said = options is not None
        if options is None:
            if value_of is None:
                return
            options = [dict(option) for option in session.options or []]
            for option in options:
                if option["id"] == value_of[0]:
                    option["value"] = value_of[1]
        else:
            old = mode_setting(session.options)
            if old is not None and old.get("via") == "modes" and mode_setting(options) is None:
                options.append(old)
        mode = mode_setting(options)
        if mode is not None and said:
            session.mode_id = mode["value"]
        session.options = options
        with_auto(session.agent, options, session.journal.mode == "auto")
        session.emit({"kind": "options", "options": options})

    def _setting(self, agent: Agent, session: "Session | None", session_id: str, update: dict) -> None:
        """An agent's word on a session's settings, its slash commands, the context used or its title."""
        kind = update["sessionUpdate"]
        adapter = self.adapters.get(agent.name)
        if kind == "available_commands_update":
            commands = commands_of(update.get("availableCommands"))
            if adapter is not None and commands != adapter.commands:
                adapter.commands = commands
                save_commands(agent, commands)
        if session is None:
            if adapter is not None:   # a session it is starting: taken up when we know of it
                if session_id not in adapter.early and len(adapter.early) >= 20:
                    adapter.early.pop(next(iter(adapter.early)))
                adapter.early.setdefault(session_id, []).append(update)
            return
        record = session.journal
        if kind == "available_commands_update":
            session.commands = commands_of(update.get("availableCommands"))
            session.emit({"kind": "commands", "commands": session.commands})
        elif kind == "config_option_update":
            options = settings_of(update.get("configOptions"))
            old = mode_setting(session.options)
            if old is not None and old.get("via") == "modes" and mode_setting(options) is None:
                options.append(old)
            session.options = options
            mode = mode_setting(options)
            if mode is not None and not (old is mode) and mode["value"] != session.mode_id:
                self._follow_mode(session, mode["value"])
            with_auto(agent, options, record.mode == "auto")
            session.emit({"kind": "options", "options": options})
        elif kind == "current_mode_update":
            value = update.get("currentModeId")
            if isinstance(value, str) and value != session.mode_id:   # else our own word, said back
                self._follow_mode(session, value)
                self._show_mode(session)
        elif kind == "usage_update":
            usage = usage_of(update)
            if usage is not None:
                session.usage = usage
                session.emit({"kind": "usage", "usage": usage})
                if session.running is None:
                    record.set_usage(usage)
                else:
                    session.usage_changed = True
        elif kind == "session_info_update":
            title = journal.first_line(update.get("title") if isinstance(update.get("title"), str) else "",
                                       journal.SESSION_TITLE)
            if title and title != record.title:
                record.set_title(title)
                session.emit({"kind": "title", "title": title})
                self.changed(session)

    def _follow_mode(self, session: Session, value: str) -> None:
        """The agent changed the session's mode itself (it left plan mode): whether it asks follows."""
        session.mode_id = value
        record = session.journal
        if record.options.get(MODE_OPTION) not in (None, value):
            record.set_options({**record.options, MODE_OPTION: value})
        self._mode_changed(session, "auto" if value in session.agent.modes["auto"] else "ask")

    def _mode_changed(self, session: Session, mode: str) -> None:
        if mode == session.journal.mode:
            return
        session.journal.set_mode(mode)
        session.emit({"kind": "mode", "mode": mode})
        self.changed(session)
        if mode == "auto":   # what was waiting for a person no longer is
            for ask, answer in list(session.asks.values()):
                if not answer.done():
                    answer.set_result(allow([{"optionId": o["id"], "kind": o["kind"]} for o in ask["options"]]))

    async def set_option(self, session: Session, option_id: object, value: object) -> None:
        """A person set one of the session's settings: its model, effort, mode…"""
        from acp import RequestError

        if not isinstance(option_id, str) or not isinstance(value, (str, bool)):
            raise Refusal("invalid", "a setting is an option id and a value")
        agent, record = session.agent, session.journal
        if command(agent) is None:
            raise Refusal("not_installed", f"{agent.title} is not installed in this machine's image")
        if not signed_in(agent):
            raise no_secret(agent)
        await self.ready(session)
        try:
            adapter = await self.adapter(agent)
            await self._attach(adapter, session)
        except RequestError as exc:
            raise Refusal("error", f"the session could not be reached: {_reason(exc)}") from None
        option = next((o for o in session.options or [] if o["id"] == option_id), None)
        if option is None:
            raise Refusal("invalid", f"{agent.title} has no setting {one_line(option_id, 80)} for this session")
        if option["type"] == "select" and value not in [choice["value"] for choice in option["choices"]]:
            raise Refusal("invalid", f"{one_line(value, 80)} is not one of {option['name']}'s choices")
        if option["type"] == "boolean" and not isinstance(value, bool):
            raise Refusal("invalid", f"{option['name']} is on or off")
        if option is mode_setting(session.options):
            if not isinstance(value, str):
                raise Refusal("invalid", "a mode is one of the mode's choices")
            record.set_options({**record.options, MODE_OPTION: value})
            self._mode_changed(session, "auto" if value in agent.modes["auto"] else "ask")
            if not await self._set_mode(adapter, session):
                raise Refusal("error", f"{agent.title} did not change the session's mode")
            return
        try:
            answer = await adapter.conn.set_config_option(config_id=option_id, session_id=record.session_id,
                                                          value=value)
        except RequestError as exc:
            raise Refusal("error", f"{option['name']} was not changed: {_reason(exc)}") from None
        record.set_options({**record.options, option_id: value})
        self._take(session, answer, value_of=(option_id, value))

    async def agent_settings(self, agent: Agent) -> dict:
        """What a new session of the agent would have: its settings (in the mode an
        `auto` session gets), its last slash commands, and whether it takes images."""
        if command(agent) is None:
            return {"options": None, "commands": None, "images": False}
        adapter = await self.adapter(agent)
        if adapter.can_options and (adapter.defaults is None or time.monotonic() - adapter.defaults[0] > OPTIONS_TTL):
            try:
                answer = _dump(await asyncio.wait_for(adapter.conn.session_options(cwd=workspace_dir()),
                                                      LIST_TIMEOUT))
                adapter.note_modes(answer)
                adapter.defaults = (time.monotonic(), settings_of(answer.get("configOptions"), answer.get("modes")))
            except Exception as exc:   # one that cannot say before a session: no settings in the box
                log.warning("%s: settings not read: %s", agent.name, _reason(exc))
        options = [dict(option) for option in (adapter.defaults[1] or [])] if adapter.defaults else None
        mode = mode_setting(options)
        auto = adapter.mode_id("auto")
        if mode is not None and auto in [choice["value"] for choice in mode["choices"]]:
            mode["value"] = auto
        with_auto(agent, options, auto=True)
        if adapter.commands is None:
            adapter.commands = load_commands(agent)
        return {"options": options, "commands": adapter.commands, "images": adapter.takes_images}

    async def _warm(self, session: Session) -> None:
        """A window opened the session: have its adapter hold it, so that its settings and
        commands are there before the next message."""
        if command(session.agent) is None or not signed_in(session.agent):
            return
        try:
            adapter = await self.adapter(session.agent)
            await self._attach(adapter, session)
        except Exception as exc:
            log.info("%s: not taken up for its window: %s", session.id, _reason(exc))
            return
        if session.commands is None and adapter.commands:
            session.commands = adapter.commands
            session.emit({"kind": "commands", "commands": session.commands})

    async def tick(self) -> None:
        """Stop the adapters nobody has needed for a while, and tell the windows when an agent's secret came or went."""
        if self.windows:
            self.tell_agents()
        idle = idle_seconds()
        for adapter in list(self.adapters.values()):
            if not adapter.alive:
                continue
            if self.windows or self._busy(adapter.agent):
                adapter.used = time.monotonic()
            elif idle and time.monotonic() - adapter.used >= idle:
                log.info("%s: adapter idle; stopping it", adapter.agent.name)
                await adapter.stop()

    async def close(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        for session in self.sessions.values():
            if session.task is not None:
                session.task.cancel()
        await asyncio.gather(*self._tasks, *(s.task for s in self.sessions.values() if s.task is not None),
                             return_exceptions=True)
        for adapter in self.adapters.values():
            await adapter.stop()

    # ─── the list ───────────────────────────────────────────────────────────

    async def refresh(self, force: bool = False) -> None:
        """Merge each installed agent's own list of sessions into ours, so that
        the ones a person started in a terminal are listed."""
        async with self._listing:
            if not force and time.monotonic() - self._listed < LIST_TTL:
                return
            before = self.listing()
            await asyncio.gather(*(self._refresh(agent) for agent in AGENTS.values() if command(agent)))
            self._listed = time.monotonic()
            if self.listing() != before:
                self.changed()

    async def _refresh(self, agent: Agent) -> None:
        try:
            async with asyncio.timeout(LIST_TIMEOUT):
                adapter = await self.adapter(agent)
                if not adapter.can_list:
                    return
                found, cursor = [], None
                for _ in range(LIST_PAGES):
                    page = _dump(await adapter.conn.list_sessions(cursor=cursor))
                    found.extend(page.get("sessions") or [])
                    cursor = page.get("nextCursor")
                    if not cursor:
                        break
        except Exception as exc:   # an agent that cannot list: the journals stand in
            log.warning("%s: sessions not listed: %s", agent.name, type(exc).__name__)
            return
        listed = set()
        for info in found:
            if not info.get("sessionId"):
                continue
            key = f"{agent.name}:{info['sessionId']}"
            listed.add(key)
            session = self.sessions.get(key)
            if session is None:
                record = Journal(agent.name, info["sessionId"], str(info.get("cwd") or ""),
                                 journal.first_line(info.get("title"), journal.SESSION_TITLE))
                session = self.sessions[key] = Session(agent, record, read=False)
            elif not session.journal.title and info.get("title"):
                session.journal.title = journal.first_line(info["title"], journal.SESSION_TITLE)
            session.listed_at = _epoch(info.get("updatedAt")) if info.get("updatedAt") else session.listed_at
        for key, session in list(self.sessions.items()):
            # One we only ever knew from the agent's list, and it is no longer there.
            if session.agent is agent and not session.read and key not in listed and session.running is None:
                del self.sessions[key]

    async def find(self, session_id: object) -> Session:
        session = self.sessions.get(session_id) if isinstance(session_id, str) else None
        if session is None and isinstance(session_id, str) and session_id.partition(":")[0] in AGENTS:
            await self.refresh(force=True)   # one a terminal made since we last asked
            session = self.sessions.get(session_id)
        if session is None:
            raise Refusal("not_found", f"unknown session: {one_line(session_id, 120)}")
        return session

    async def ready(self, session: Session) -> Session:
        """A session this daemon did not drive has no journal: load it, and write
        the history the agent replays as one, its turns `via: terminal`. Turns
        are split where the replay has a user's message; when and how long each
        took is not in a replay."""
        if session.read:
            return session
        async with session.lock:
            if session.read:
                return session
            try:
                adapter = await self.adapter(session.agent)
                record = session.journal
                updates: "list[dict]" = []
                if adapter.can_load:
                    session.replay = updates
                    try:
                        adapter.note_modes(await adapter.conn.load_session(
                            session_id=record.session_id, cwd=record.cwd or workspace_dir(), mcp_servers=[]))
                        await _settle(adapter, record.session_id)
                    finally:
                        session.replay = None
                    adapter.attached.add(record.session_id)
                    session.mode_id = None
            except Refusal:
                raise
            except Exception as exc:
                raise Refusal("error", f"the session could not be loaded: {_reason(exc)}") from None
            at = session.listed_at or time.time()
            record.create()
            turn = None
            for position, update in enumerate(updates):
                if update.get("sessionUpdate") == "user_message_chunk":
                    text = content_text(update.get("content"))
                    follows = position and updates[position - 1].get("sessionUpdate") == "user_message_chunk"
                    if turn is not None and follows:
                        turn.message += text
                        continue
                    self._close_replayed(session, turn, at)
                    turn = Turn(0, "terminal", text, at)
                    session.running = turn   # not in the journal until its message is whole
                    continue
                if turn is None:
                    turn = session.running = Turn(0, "terminal", "", at)
                if turn.number == 0:
                    turn = session.running = record.start_turn("terminal", turn.message, at)
                self._apply(session, turn, update)
            self._close_replayed(session, turn, at)
            session.read = True
            self.changed(session)
            return session

    def _close_replayed(self, session: Session, turn: "Turn | None", at: float) -> None:
        if turn is None:
            return
        if turn.number == 0:
            turn = session.journal.start_turn("terminal", turn.message, at)
        session.journal.end_turn(turn, "end_turn", took=0, at=at)
        session.running, session.text, session.plan, session.calls = None, None, None, {}

    # ─── what an adapter tells us ───────────────────────────────────────────

    def on_update(self, agent: Agent, session_id: str, update: dict) -> None:
        session = self.sessions.get(f"{agent.name}:{session_id}")
        if update.get("sessionUpdate") in SETTINGS_UPDATES:
            try:
                self._setting(agent, session, session_id, update)
            except Exception:
                log.exception("%s: a setting was not taken", session.id if session else agent.name)
            return
        if session is None:
            return
        if session.replay is not None:
            session.replay.append(update)
        elif session.running is not None:
            try:
                self._apply(session, session.running, update, live=True)
            except Exception:
                log.exception("%s: an update was not applied", session.id)

    def _apply(self, session: Session, turn: Turn, update: dict, live: bool = False) -> None:
        kind = update.get("sessionUpdate")
        record = session.journal
        if kind in ("agent_message_chunk", "agent_thought_chunk"):
            text = content_text(update.get("content"))
            wanted = "said" if kind == "agent_message_chunk" else "thought"
            step = session.text
            if step is not None and step.kind == wanted:
                step.append("text", text)
                if live:
                    session.emit({"kind": "text", "turn": turn.number, "step": step.number, "append": text})
                return
            self._close_text(session, turn)
            step = session.text = record.new_step(turn, wanted, status="ok", at=time.time() if live else None)
            step.set("text", text)
        elif kind in ("tool_call", "tool_call_update"):
            step = self._tool(session, turn, update)
        elif kind == "plan":
            entries = [{"content": str(entry.get("content") or ""), "status": entry.get("status") or "pending"}
                       for entry in (update.get("entries") or [])[:200] if isinstance(entry, dict)]
            step = session.plan
            if step is None:
                self._close_text(session, turn)
                step = session.plan = record.new_step(turn, "plan", status="ok", at=time.time() if live else None)
            done = sum(1 for entry in entries if entry["status"] == "completed")
            step.plan, step.title = entries, f"Plan: {done} of {len(entries)} done"
            marks = {"completed": "x", "in_progress": "~"}
            step.set("text", "\n".join(f"[{marks.get(e['status'], ' ')}] {e['content']}" for e in entries))
        else:
            return   # modes, commands, usage: nothing a turn's record holds
        if live:
            session.emit({"kind": "step", "turn": turn.number, "step": record.window_step(step)})
        if step.kind in TOOL_KINDS and step.status != "running":
            record.write_step(turn, step)

    def _close_text(self, session: Session, turn: Turn) -> None:
        if session.text is not None:
            step, session.text = session.text, None
            session.journal.write_step(turn, step)
            if step.took is not None:   # how long it thought, now that it has stopped
                session.emit({"kind": "step", "turn": turn.number, "step": session.journal.window_step(step)})

    def _tool(self, session: Session, turn: Turn, data: dict) -> Step:
        """A tool call started or changed: only what the update names is replaced."""
        record = session.journal
        call = str(data.get("toolCallId") or "")
        step = session.calls.get(call)
        if step is None:
            self._close_text(session, turn)
            step = session.calls[call] = record.new_step(turn, "other", at=time.time() if session.replay is None
                                                        and session.read else None)
        if data.get("kind"):
            step.kind = data["kind"] if data["kind"] in TOOL_KINDS else "other"
        if data.get("title"):
            step.title = journal.cut(" ".join(str(data["title"]).split()), journal.STEP_TITLE)
        if data.get("status"):
            step.status = STATUS.get(data["status"], step.status)
        files = [location.get("path") for location in data.get("locations") or [] if isinstance(location, dict)]
        if "rawInput" in data:
            step.set("input", render(data["rawInput"], ("command", "cmd")))
        if data.get("content") is not None:
            texts, diffs = [], []
            for item in data["content"]:
                if not isinstance(item, dict):
                    continue
                if item.get("type") == "diff":
                    diffs.append({"path": relative(str(item.get("path") or ""), record.cwd),
                                  "old": item.get("oldText"), "new": item.get("newText") or ""})
                    files.append(item.get("path"))
                elif item.get("type") == "content":
                    texts.append(content_text(item.get("content")))
                elif item.get("type") == "terminal":
                    texts.append(f"[terminal {item.get('terminalId')}]")
            if texts or not step.chars.get("output"):
                step.set("output", "\n".join(texts))
                step.from_content = bool(texts)
            if diffs:
                step.set("diffs", json.dumps(diffs, ensure_ascii=False))
        if "rawOutput" in data:
            if not getattr(step, "from_content", False):
                step.set("output", render(data["rawOutput"], ("stdout", "output", "stderr")))
            code = exit_code(data["rawOutput"])
            if code:
                step.note = f"exit {code}"
        for path in files:
            path = relative(str(path), record.cwd) if path else None
            if path and path not in step.files:
                step.files.append(path)
        if step.status == "failed" and step.note is None:
            step.note = "failed"
        step.dirty = True
        return step

    async def on_permission(self, agent: Agent, session_id: str, call: dict, options: "list[dict]") -> "str | None":
        """The agent asks before a tool call. In `auto` it is allowed here; in
        `ask` the attached windows are asked, and the session needs input until
        one answers. None: the request is withdrawn."""
        session = self.sessions.get(f"{agent.name}:{session_id}")
        turn = session.running if session is not None else None
        if turn is None or session.stopping:
            return None
        step = self._tool(session, turn, call)
        session.emit({"kind": "step", "turn": turn.number, "step": session.journal.window_step(step)})
        if session.journal.mode == "auto":
            return allow(options)
        ask = {"id": uuid.uuid4().hex, "turn": turn.number, "step": step.number,
               "title": step.title or "Use a tool",
               "options": [{"id": option.get("optionId"), "name": option.get("name"), "kind": option.get("kind")}
                           for option in options]}
        answer: asyncio.Future = asyncio.get_running_loop().create_future()
        session.asks[ask["id"]] = (ask, answer)
        session.emit({"kind": "ask", "ask": ask})
        self.changed(session)
        try:
            return await answer
        finally:
            session.asks.pop(ask["id"], None)
            session.emit({"kind": "asked", "id": ask["id"]})
            self.changed(session)

    # ─── turns ──────────────────────────────────────────────────────────────

    def _check(self, agent: Agent, message: object, images: "list[dict] | None" = None) -> str:
        if images and message in (None, ""):
            message = ""
        elif not isinstance(message, str) or not message.strip():
            raise Refusal("invalid", "no message given")
        if len(message) > journal.MAX_MESSAGE:
            raise Refusal("invalid", f"the message is longer than {journal.MAX_MESSAGE} characters")
        if command(agent) is None:
            raise Refusal("not_installed", f"{agent.title} is not installed in this machine's image")
        if not signed_in(agent):
            raise no_secret(agent)
        return message

    def _begin(self, session: Session, message: str, via: str, images: "list[dict] | None" = None) -> Turn:
        """Start a turn. Nothing is awaited between the check and the claim: a session has one turn at a time."""
        if session.running is not None:
            raise Refusal("conflict", "a turn is in progress on this session: wait for it, or stop it first")
        turn = session.running = session.journal.start_turn(via, message, images=images)
        session.stopping = False
        session.emit({"kind": "turn", "turn": session.journal.window_turn(turn, steps=False)})
        self.changed(session)
        session.task = asyncio.ensure_future(self._run(session, turn, message, images or []))
        return turn

    async def _run(self, session: Session, turn: Turn, message: str, images: "list[dict]") -> None:
        from acp import RequestError
        from acp.schema import ImageContentBlock, TextContentBlock

        ended, error = "error", None
        try:
            adapter = await self.adapter(session.agent, session, for_turn=True)
            if images and not adapter.takes_images:
                raise Refusal("invalid", f"{session.agent.title} does not take images")
            await self._attach(adapter, session)
            if session.stopping:
                ended = "cancelled"
            else:
                prompt = [ImageContentBlock(type="image", mime_type=image["mime"], data=image["data"])
                          for image in images]
                if message:
                    prompt.append(TextContentBlock(type="text", text=message))
                answer = await adapter.conn.prompt(session_id=session.journal.session_id, prompt=prompt)
                ended = ENDED.get(answer.stop_reason)
                if ended is None:
                    ended, error = "error", f"the coding agent stopped: {one_line(answer.stop_reason, 80)}"
                said = session.text.live.get("text", "") if session.text is not None else ""
                failure = session.agent.failure.search(said) if session.agent.failure and ended == "end_turn" else None
                if failure is not None:   # a failure it says as its last message, and ends the turn as if done
                    ended, error = "error", self.explain(session.agent, one_line(failure.group(1)))
        except asyncio.CancelledError:
            ended = "cancelled"
        except Refusal as refusal:
            error = str(refusal)
        except RequestError as exc:
            if exc.code == AUTH_REQUIRED:
                error = self.not_accepted(session.agent)
            else:
                error = self.explain(session.agent, _reason(exc))
        except Exception as exc:
            error = _reason(exc)
        if session.stopping and ended == "error":
            ended, error = "cancelled", None
        try:
            session.withdraw_asks()
            session.journal.end_turn(turn, ended, error)
            if session.usage_changed:
                session.usage_changed = False
                session.journal.set_usage(session.usage)
        except Exception:
            log.exception("%s: the turn's end was not written", session.id)
            turn.ended, turn.error = ended, error
        session.running, session.task = None, None
        session.text, session.plan, session.calls = None, None, {}
        adapter = self.adapters.get(session.agent.name)
        if adapter is not None:
            adapter.used = time.monotonic()
        session.emit({"kind": "end", "turn": turn.number, "ended": turn.ended, "error": turn.error,
                      "took": turn.took})
        self.changed(session)

    async def start(self, agent_name: object, cwd: object, message: object, mode: object = "auto",
                    via: str = "tools", options: object = None, images: object = None) -> Session:
        agent_name = DEFAULT_AGENT if agent_name is None else agent_name
        agent = AGENTS.get(agent_name) if isinstance(agent_name, str) else None
        if agent is None:
            raise Refusal("invalid", f"unknown coding agent: {one_line(agent_name, 80)} "
                                     f"(this machine knows {', '.join(AGENTS)})")
        cwd = cwd or workspace_dir()
        if not isinstance(cwd, str) or not os.path.isabs(cwd) or not os.path.isdir(cwd):
            raise Refusal("invalid", f"cwd is not a directory: {one_line(cwd, 200)}")
        chosen = chosen_of(options)
        if isinstance(chosen.get(MODE_OPTION), str):   # the agent's own mode: whether it asks follows
            mode = "auto" if chosen[MODE_OPTION] in agent.modes["auto"] else "ask"
        if mode not in MODES:
            raise Refusal("invalid", "mode is auto or ask")
        images = images_of(images)
        message = self._check(agent, message, images)
        cwd = os.path.abspath(cwd)
        from acp import RequestError
        from acp.schema import InitialSessionConfigOption1, InitialSessionConfigOption2
        try:
            adapter = await self.adapter(agent, for_turn=True)
            if images and not adapter.takes_images:
                raise Refusal("invalid", f"{agent.title} does not take images")
            # What the agent named for a new session can be set as it starts; the rest after.
            known = {option["id"]: option for option in (adapter.defaults[1] or [])} if adapter.defaults else {}
            initial = [(InitialSessionConfigOption1(config_id=key, value=value) if isinstance(value, bool)
                        else InitialSessionConfigOption2(config_id=key, value=value))
                       for key, value in chosen.items()
                       if adapter.can_options and key in known and key != MODE_OPTION
                       and known[key] is not mode_setting(list(known.values()))
                       and (known[key]["type"] == "boolean") == isinstance(value, bool)
                       and (isinstance(value, bool) or value in [c["value"] for c in known[key]["choices"]])]
            answer = await adapter.conn.new_session(cwd=cwd, mcp_servers=[], config_options=initial or None)
        except RequestError as exc:
            if exc.code == AUTH_REQUIRED:
                raise Refusal("no_secret", self.not_accepted(agent)) from None
            raise Refusal("error", f"the session was not started: {_reason(exc)}") from None
        except (ConnectionError, OSError) as exc:
            raise Refusal("error", f"the session was not started: {_reason(exc)}") from None
        adapter.note_modes(answer)
        title = journal.first_line(message, journal.SESSION_TITLE) or ("Image" if images else "")
        record = Journal(agent.name, answer.session_id, cwd, title, mode)
        record.create()
        if chosen:
            record.set_options(chosen)
        session = self.sessions[f"{agent.name}:{answer.session_id}"] = Session(agent, record, read=True)
        self._take(session, answer)
        for update in adapter.early.pop(answer.session_id, []):
            self._setting(agent, session, answer.session_id, update)
        if session.commands is None and adapter.commands:
            session.commands = adapter.commands
        adapter.attached.add(answer.session_id)
        self._begin(session, message, via, images)
        return session

    async def send(self, session_id: object, message: object, via: str = "tools", images: object = None) -> Session:
        session = await self.find(session_id)
        images = images_of(images)
        message = self._check(session.agent, message, images)
        if session.running is not None:   # said before its history is loaded, which can take a while
            raise Refusal("conflict", "a turn is in progress on this session: wait for it, or stop it first")
        await self.ready(session)
        self._begin(session, message, via, images)
        return session

    async def stop(self, session: Session) -> bool:
        """Cancel the session's turn; False when it had none. The agent ends the
        turn itself (`cancelled`); one that has not after STOP_GRACE is ended here."""
        task = session.task
        if session.running is None or task is None:
            return False
        session.stopping = True
        session.withdraw_asks()
        adapter = self.adapters.get(session.agent.name)
        if adapter is not None and adapter.alive and session.journal.session_id in adapter.attached:
            try:
                await adapter.conn.cancel(session_id=session.journal.session_id)
            except Exception as exc:
                log.warning("%s: cancel not sent: %s", session.id, type(exc).__name__)
        done, _ = await asyncio.wait({task}, timeout=STOP_GRACE)
        if not done:
            task.cancel()
            await asyncio.wait({task}, timeout=STOP_GRACE)
        return True

    async def wait(self, session: Session, timeout: float) -> bool:
        """Until the session is no longer working, or *timeout* seconds; True if it still is."""
        deadline = time.monotonic() + max(timeout, 0.0)
        while session.state == "working":
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return True
            waiter = asyncio.get_running_loop().create_future()
            session.waiters.append(waiter)
            try:
                await asyncio.wait_for(waiter, remaining)
            except asyncio.TimeoutError:
                pass
        return False

    async def set_mode(self, session: Session, mode: object) -> None:
        if mode not in MODES:
            raise Refusal("invalid", "mode is auto or ask")
        if mode == session.journal.mode:
            return
        self._mode_changed(session, mode)
        adapter = self.adapters.get(session.agent.name)
        if adapter is not None and adapter.alive and session.journal.session_id in adapter.attached:
            await self._set_mode(adapter, session)

    # ─── gc-agent's calls ───────────────────────────────────────────────────

    async def call(self, name: str, asked: dict) -> dict:
        if name == "list":
            return await self.call_list(asked)
        if name == "start":
            session = await self.start(asked.get("agent"), asked.get("cwd"), asked.get("message"))
            return self._started(session)
        if name == "send":
            return self._started(await self.send(asked.get("session"), asked.get("message")))
        session = await self.find(asked.get("session"))
        if name == "wait":
            await self.ready(session)
            timed_out = await self.wait(session, min(_number(asked.get("timeout"), "timeout", 0.0), 60.0))
            return {**session.result(), "timed_out": timed_out}
        if name == "stop":
            stopped = await self.stop(session)
            await self.ready(session)
            return {**session.result(), "stopped": stopped}
        if name == "read":
            return await self.call_read(session, asked)
        raise Refusal("not_found", f"no such call: {name}")

    @staticmethod
    def _started(session: Session) -> dict:
        return {"session": session.id, "agent": session.agent.name, "cwd": session.journal.cwd,
                "state": session.state, "turn": len(session.journal.turns)}

    async def call_list(self, asked: dict) -> dict:
        agent, cwd, state = asked.get("agent"), asked.get("cwd"), asked.get("state")
        limit = _integer(asked.get("limit"), "limit", 10)
        if agent is not None and agent not in AGENTS:
            raise Refusal("invalid", f"unknown coding agent: {one_line(agent, 80)} "
                                     f"(this machine knows {', '.join(AGENTS)})")
        if state is not None and state not in ("idle", "working", "needs_input", "failed"):
            raise Refusal("invalid", "state is idle, working, needs_input or failed")
        if limit < 1:
            raise Refusal("invalid", "limit must be at least 1")
        await self.refresh()
        cwd = os.path.abspath(cwd) if isinstance(cwd, str) and cwd else None
        found = [row for row in self.listing()
                 if (agent is None or row["agent"] == agent) and (state is None or row["state"] == state)
                 and (cwd is None or os.path.abspath(row["cwd"] or "/") == cwd)]
        limit = min(limit, 50)
        return {"agents": describe_agents(), "sessions": found[:limit], "more": max(len(found) - limit, 0)}

    async def call_read(self, session: Session, asked: dict) -> dict:
        await self.ready(session)
        record = session.journal
        turn, step = _integer(asked.get("turn"), "turn", None), _integer(asked.get("step"), "step", None)
        offset, limit = _integer(asked.get("offset"), "offset", 0), _integer(asked.get("limit"), "limit", None)
        search = asked.get("search")
        try:
            if search is not None:
                return record.search(session.id, str(search), turn)
            if (step is not None or asked.get("steps")) and turn is None:
                raise ReadError("--step and --steps need --turn")
            if step is not None:
                return record.read_step(session.id, turn, step, offset, limit)
            if asked.get("steps"):
                return record.read_steps(session.id, turn, offset, limit)
            if turn is not None:
                return record.read_turn(session.id, turn, offset, limit)
            return record.overview(session.summary(), offset, limit)
        except ReadError as exc:
            raise Refusal("invalid", str(exc)) from None

    # ─── a window's messages ────────────────────────────────────────────────

    async def on_message(self, window: Window, kind: str, asked: dict) -> None:
        try:
            if kind == "new":
                session = await self.start(asked.get("agent"), asked.get("cwd"), asked.get("message"),
                                           asked.get("mode") or "auto", via="window", options=asked.get("options"),
                                           images=asked.get("images"))
                window.send({"type": "started", "ref": asked.get("ref"), "session": session.id})
            elif kind == "send":
                await self.send(asked.get("session"), asked.get("message"), via="window", images=asked.get("images"))
            elif kind == "set":
                await self.set_option(await self.find(asked.get("session")), asked.get("option"), asked.get("value"))
            elif kind == "options":
                name = asked.get("agent")
                agent = AGENTS.get(name) if isinstance(name, str) else None
                if agent is None:
                    raise Refusal("invalid", f"unknown coding agent: {one_line(name, 80)}")
                window.send({"type": "options", "agent": agent.name, **await self.agent_settings(agent)})
            elif kind == "image":
                session = await self.find(asked.get("session"))
                index = asked.get("index")
                try:
                    turn = session.journal.turn(asked.get("turn") if isinstance(asked.get("turn"), int) else None)
                except ReadError as exc:
                    raise Refusal("not_found", str(exc)) from None
                got = session.journal.image(turn, index) if isinstance(index, int) else None
                if got is None:
                    raise Refusal("not_found", "that turn has no such image")
                window.send({"type": "image", "session": session.id, "turn": turn.number, "index": index,
                             "mime": got[0], "data": got[1]})
            elif kind == "open":
                session = await self.ready(await self.find(asked.get("session")))
                before = asked.get("before")
                # The page and the following of it in one step: no event falls between them.
                turns, more = session.journal.history(before if isinstance(before, int) else None)
                session.watchers.add(window)
                window.send({"type": "history", "session": session.id, "mode": session.journal.mode,
                             "state": session.state, "turns": turns, "more": more, "ask": session.ask(),
                             "title": session.journal.title, "settings": session.settings()})
                if before is None:
                    self.spawn(self._warm(session))
            elif kind == "folders":
                window.send(describe_folders())
            elif kind in SIGNING:
                if not window.owner:
                    raise Refusal("forbidden", "only the sandbox's owner signs its coding agents in and out")
                name = asked.get("agent")
                agent = AGENTS.get(name) if isinstance(name, str) else None
                if agent is None:
                    raise Refusal("invalid", f"unknown coding agent: {one_line(name, 80)}")
                if kind == "connect":
                    self.connect(agent)
                elif kind == "connect_code":
                    self.paste_code(agent, asked.get("code"))
                elif kind == "connect_cancel":
                    self._forget_login(agent)
                    self.tell_agents()
                else:
                    await self.disconnect(agent)
            elif kind == "close":
                session = self.sessions.get(asked.get("session")) if isinstance(asked.get("session"), str) else None
                if session is not None:
                    session.watchers.discard(window)
            elif kind == "stop":
                await self.stop(await self.find(asked.get("session")))
            elif kind == "mode":
                await self.set_mode(await self.find(asked.get("session")), asked.get("mode"))
            elif kind == "answer":
                session = await self.find(asked.get("session"))
                pending = session.asks.get(asked.get("id")) if isinstance(asked.get("id"), str) else None
                if pending is None:
                    raise Refusal("not_found", "that approval is no longer waiting")
                ask, answer = pending
                if asked.get("option") not in [option["id"] for option in ask["options"]]:
                    raise Refusal("invalid", "that is not one of the approval's options")
                if not answer.done():
                    answer.set_result(asked["option"])
        except Refusal as refusal:
            code = "invalid" if refusal.code == "not_installed" else refusal.code
            window.send({"type": "error", "re": kind, "message": str(refusal), "code": code,
                         **({"agent": asked["agent"]} if kind in SIGNING and isinstance(asked.get("agent"), str)
                            else {})})
        except Exception as exc:
            log.exception("window message %s failed", kind)
            window.send({"type": "error", "re": kind, "message": f"internal error ({type(exc).__name__})",
                         "code": "error"})


SIGNING = frozenset({"connect", "connect_code", "connect_cancel", "disconnect"})
WINDOW_MESSAGES = SIGNING | {"open", "close", "new", "send", "stop", "answer", "mode", "folders", "set",
                             "options", "image", "activity"}
# A person doing something. Opening, closing, the mode, a setting and signing out are not: a window that only
# watches or is set up stamps nothing. `activity` is a person typing a message not sent yet: the window sends it
# only on input, only while it is visible, at most every 30 s, and it does nothing else.
STAMPING = frozenset({"new", "send", "stop", "answer", "activity", "connect", "connect_code"})


def _reason(exc: BaseException) -> str:
    """Why something failed, in one line. An ACP error's own words are often in its data."""
    from acp import RequestError

    if isinstance(exc, ConnectionError):
        return "the coding agent's process ended"
    text = str(exc)
    if isinstance(exc, RequestError) and isinstance(exc.data, dict):
        more = exc.data.get("details") or exc.data.get("message")
        if isinstance(more, str) and more.strip() and more.strip() != text:
            text = f"{text}: {more}"
    return one_line(text) or type(exc).__name__


def _integer(value: object, name: str, default):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise Refusal("invalid", f"{name} must be a whole number")
    return value


def _number(value: object, name: str, default: float) -> float:
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value != value:
        raise Refusal("invalid", f"{name} must be a number")
    return float(value)


async def _settle(adapter: "Adapter", session_id: str) -> None:
    """Let the updates that came before an answer be handled before going on: the SDK waits for them
    after a prompt, and not after a load, whose answer can overtake the history it replays."""
    tracker = getattr(adapter.conn, "_session_updates", None)
    if tracker is not None and hasattr(tracker, "wait"):
        await tracker.wait(session_id)
    for _ in range(3):
        await asyncio.sleep(0)


# ─── HTTP and WebSocket ─────────────────────────────────────────────────────

HUB = web.AppKey("hub", Hub)
PORT = web.AppKey("port", int)
STATUS_OF = {"not_found": 404, "conflict": 409, "no_secret": 412, "not_installed": 501, "invalid": 400,
             "forbidden": 403, "error": 500}


def _refused(code: str, message: str) -> web.Response:
    return web.json_response({"error": {"code": code, "message": message}}, status=STATUS_OF.get(code, 500))


async def handle(request: web.Request) -> web.StreamResponse:
    port = request.app[PORT]
    if request.headers.get("Host", "") not in (f"127.0.0.1:{port}", f"localhost:{port}"):
        return web.Response(status=403, text="agents: Host must be loopback\n")
    if "Origin" in request.headers:
        return web.Response(status=403, text="agents: Origin not allowed\n")
    hub = request.app[HUB]
    if request.headers.get("Upgrade", "").lower() == "websocket":
        return await attach(request, hub)
    if request.path == "/v1/working" and request.method == "GET":
        return web.json_response({"working": hub.working()})
    if not request.path.startswith("/v1/") or request.method != "POST":
        return _refused("not_found", "not found")
    try:
        asked = json.loads(await request.read() or b"{}")
        if not isinstance(asked, dict):
            raise ValueError
    except ValueError:
        return _refused("invalid", "the request is not a JSON object")
    try:
        return web.json_response(await hub.call(request.path[4:], asked))
    except Refusal as refusal:
        return _refused(refusal.code, str(refusal))
    except Exception as exc:
        log.exception("%s failed", request.path)
        return _refused("error", f"internal error ({type(exc).__name__})")


async def attach(request: web.Request, hub: Hub) -> web.WebSocketResponse:
    """One Agents window, for as long as it is connected."""
    ws = web.WebSocketResponse(heartbeat=20.0, max_msg_size=WINDOW_MESSAGE, compress=False)
    await ws.prepare(request)
    window = Window(ws, owner=request.headers.get(OWNER_HEADER) == "1")
    hub.windows.add(window)
    tasks: "set[asyncio.Task]" = set()
    try:
        window.send(hub.agents_message(window))
        window.send({"type": "sessions", "sessions": hub.listing()})
        window.send(describe_folders())
        hub.spawn(hub.refresh())   # the agents' own lists follow, as `sessions` again
        async for message in ws:
            if message.type != WSMsgType.TEXT:
                continue
            try:
                asked = json.loads(message.data)
                kind = asked["type"]
            except (ValueError, KeyError, TypeError):
                continue
            if kind not in WINDOW_MESSAGES:
                continue
            if kind in STAMPING:
                activity.touch()
            if kind in ("open", "new", "stop", "set", "options", "disconnect"):
                # These can take a while (a history to load, an adapter to start): the window's
                # next message is not held up by them.
                task = asyncio.ensure_future(hub.on_message(window, kind, asked))
                tasks.add(task)
                task.add_done_callback(tasks.discard)
            else:
                await hub.on_message(window, kind, asked)
    finally:
        hub.windows.discard(window)
        for session in hub.sessions.values():
            session.watchers.discard(window)
        for adapter in hub.adapters.values():
            adapter.used = time.monotonic()   # idle is counted from when the last window left
        window.task.cancel()
    return ws


def make_app(port: int, hub: "Hub | None" = None) -> web.Application:
    app = web.Application(client_max_size=MAX_BODY)
    app[PORT] = port

    async def run(app: web.Application):
        app[HUB] = hub or Hub()

        async def ticking() -> None:
            while True:
                await asyncio.sleep(TICK)
                try:
                    await app[HUB].tick()
                except Exception:
                    log.exception("tick failed")

        ticker = asyncio.ensure_future(ticking())
        yield
        ticker.cancel()
        await app[HUB].close()

    app.cleanup_ctx.append(run)
    app.router.add_route("*", "/{tail:.*}", handle)
    return app


async def serve(host: str = "127.0.0.1", port: "int | None" = None, hub: "Hub | None" = None) -> web.AppRunner:
    """Start the daemon; the caller keeps the runner."""
    port = agents_port() if port is None else port
    runner = web.AppRunner(make_app(port, hub), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, host, port).start()
    return runner


async def _main(host: str, port: int) -> None:
    runner = await serve(host, port)
    log.info("listening on %s:%d", host, port)
    stop = asyncio.get_running_loop().create_future()
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, lambda: stop.done() or stop.set_result(None))
    try:
        await stop
    finally:
        await runner.cleanup()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="gcd agents daemon (coding agents over ACP)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=agents_port())
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    asyncio.run(_main(args.host, args.port))
