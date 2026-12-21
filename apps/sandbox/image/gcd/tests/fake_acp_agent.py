"""A stand-in for a coding agent's ACP adapter (`claude-agent-acp`, `codex-acp`), started by
test_agents.py as the Agents daemon starts the real ones: ACP on its stdio, through the SDK's agent side.

It keeps its sessions in FAKE_ACP_STORE (a directory, one JSON file a session; `-codex` appended for codex), so a session outlives the
process as a harness's own store does, and a test can put one there as `claude` in a terminal would.
`--codex` makes it look like codex-acp: other mode ids, and no session until it is signed in, by the login in
CODEX_HOME's auth.json or by `authenticate` with the key in its environment. Its device login shows a code and
waits for the file FAKE_LOGIN_ANSWER: "ok" keeps a login, anything else is why it failed. `--antigravity` makes
it look like `agy`: `acp` serves ACP, with no mode that runs everything; `login --no-browser` prints a link and
takes the code FAKE_LOGIN_CODE; `logout` removes the login. FAKE_LOGIN_LINK replaces either login's link.
FAKE_ACP_LOG (a file) gets a JSON line for each call made
of it. FAKE_ACP_NO_RESUME takes `resume` out of its capabilities, so the daemon must `load`.

Like claude-agent-acp it has settings (a model, an effort and its mode, as config
options; codex has its mode only as modes), answers `session/options`, names its
slash commands after a session starts, says the context used after a turn and
names a session when told to (`#name`). A resumed session starts with the default model,
as a real adapter's may. It takes images; FAKE_ACP_NO_IMAGES says it does not.

A prompt is a script, a directive a line; a prompt with none is answered "Echo: <its first line>".

  #say TEXT            a message, streamed in two chunks
  #think TEXT          a thought
  #lines N             a message of N lines
  #exec CMD EXIT       a command run (failed unless EXIT is 0), with its output
  #edit PATH           an edit of PATH (absolute or in the session's folder), with a diff and a location
  #read PATH           a file read
  #steps N             N reads
  #plan A|B|C          a plan; the first entry done, the second in progress
  #ask                 asks before an edit, unless the session's mode allows everything; says what it got
  #ask!                asks whatever the mode
  #sleep S             works for S seconds (a stop ends the turn `cancelled`)
  #error TEXT          the prompt fails with TEXT
  #auth                the prompt fails as an adapter without credentials does
  #stop REASON         ends the turn with that stop reason
  #env NAME            says whether NAME is in its environment (never its value)
  #pid                 says its process id
  #mode                says the session's mode id
  #die                 exits at once, as a crashed adapter does
  #name TEXT           names the session, as Claude Code does after a first message
  #model               says the session's model and effort
  #images              says how many images and of what types it got
  #agyfail TEXT        says TEXT as Antigravity says that its turn failed, and ends the turn as if it had not
  #exitplan            leaves plan mode on its own, as Claude Code does when a plan is approved
"""
import asyncio
import json
import os
import sys
import time
import uuid

import acp
from acp import RequestError
from acp.schema import (AgentMessageChunk, AgentPlanUpdate, AgentThoughtChunk, AllowedOutcome,
                        AvailableCommandsUpdate, CurrentModeUpdate, ElicitationUrlRequestMode, InitializeResponse, ListSessionsResponse,
                        LoadSessionResponse, NewSessionResponse, PermissionOption, PromptResponse,
                        ResumeSessionResponse, SessionInfoUpdate, SessionOptionsResponse,
                        SetSessionConfigOptionResponse, SetSessionModeResponse, ToolCallProgress, ToolCallStart,
                        ToolCallUpdate, UsageUpdate, UserMessageChunk)

CODEX = "--codex" in sys.argv[1:]
ANTIGRAVITY = "--antigravity" in sys.argv[1:]
FLAVOR = "codex" if CODEX else "antigravity" if ANTIGRAVITY else "claude"
# Each harness has its own store: codex's is the given one with "-codex" after it.
STORE = ((os.environ.get("FAKE_ACP_STORE") or os.path.join(os.getcwd(), "fake-acp-store"))
         + ("" if FLAVOR == "claude" else f"-{FLAVOR}"))
MODES = {"codex": ["read-only", "workspace-write", "agent", "agent-full-access"],
         "antigravity": ["default", "accept-edits", "plan"],
         "claude": ["default", "acceptEdits", "plan", "auto", "bypassPermissions"]}[FLAVOR]
FIRST_MODE = "agent" if CODEX else "default"
ALLOWS_ALL = {"codex": "agent-full-access", "antigravity": None, "claude": "bypassPermissions"}[FLAVOR]
HOME = os.environ.get("HOME") or "/root"
LOGIN = (os.path.join(os.environ.get("CODEX_HOME") or os.path.join(HOME, ".codex"), "auth.json") if CODEX
         else os.path.join(HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token-unified"))
LINK = os.environ.get("FAKE_LOGIN_LINK") or (
    "https://auth.openai.com/codex/device" if CODEX
    else "https://accounts.google.com/o/oauth2/auth?client_id=fake&state=" + "s" * 300)
KEYS = {"api-key": "OPENAI_API_KEY", "gemini-api-key": "GEMINI_API_KEY"}
UPDATES = {"user_message_chunk": UserMessageChunk, "agent_message_chunk": AgentMessageChunk,
           "agent_thought_chunk": AgentThoughtChunk, "tool_call": ToolCallStart,
           "tool_call_update": ToolCallProgress, "plan": AgentPlanUpdate}


def note(**what) -> None:
    path = os.environ.get("FAKE_ACP_LOG")
    if path:
        with open(path, "a") as f:
            f.write(json.dumps({"pid": os.getpid(), "flavor": FLAVOR, **what}) + "\n")


def store_path(session_id: str) -> str:
    return os.path.join(STORE, f"{session_id}.json")


def load(session_id: str) -> dict:
    try:
        with open(store_path(session_id)) as f:
            return json.load(f)
    except OSError:
        raise RequestError.resource_not_found(session_id) from None


def save(session: dict) -> None:
    os.makedirs(STORE, exist_ok=True)
    session["updatedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())
    with open(store_path(session["sessionId"]), "w") as f:
        json.dump(session, f)


def modes(current: str) -> dict:
    return {"currentModeId": current, "availableModes": [{"id": mode, "name": mode} for mode in MODES]}


MODELS = [("default", "Default (recommended)"), ("fake-large", "Fake Large"), ("fake-small", "Fake Small")]
EFFORTS = ["default", "low", "high"]
COMMANDS = [{"name": "compact", "description": "Clear the conversation but keep a summary"},
            {"name": "review", "description": "Review a pull request", "input": {"hint": "pr number"}}]


def config(settings: dict) -> list:
    """The session's config options; codex's mode is in its modes only."""
    options = [
        {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": settings["model"],
         "options": [{"value": value, "name": name} for value, name in MODELS]},
        {"id": "effort", "name": "Effort", "category": "thought_level", "type": "select",
         "currentValue": settings["effort"], "options": [{"value": value, "name": value.title()} for value in EFFORTS]},
    ]
    if not CODEX:
        options.append({"id": "mode", "name": "Mode", "category": "mode", "type": "select",
                        "currentValue": settings["mode"],
                        "options": [{"value": mode, "name": mode} for mode in MODES]})
    return options


class FakeAgent:
    def __init__(self):
        self.conn = None
        self.signed_in = FLAVOR == "claude" or os.path.exists(LOGIN)
        self.elicits = False
        self.mode: "dict[str, str]" = {}           # session id -> mode id, for this process's sessions
        self.settings: "dict[str, dict]" = {}      # session id -> its model and effort, in this process
        self.cancelled: "dict[str, asyncio.Event]" = {}

    def on_connect(self, conn) -> None:
        self.conn = conn

    async def initialize(self, protocol_version, client_capabilities=None, client_info=None, **kwargs):
        note(call="initialize")
        self.elicits = bool(client_capabilities and client_capabilities.elicitation
                            and client_capabilities.elicitation.url)
        sessions = {"list": {}, "close": {}}
        if not ANTIGRAVITY:
            sessions["options"] = {}
        if not os.environ.get("FAKE_ACP_NO_RESUME"):
            sessions["resume"] = {}
        auth = {"claude": [], "codex": ["api-key", "chat-gpt"] + ["chat-gpt-device-code"] * self.elicits,
                "antigravity": ["oauth-personal", "gemini-api-key"]}[FLAVOR]
        return InitializeResponse.model_validate({
            "protocolVersion": acp.PROTOCOL_VERSION, "authMethods": [{"id": method, "name": method} for method in auth],
            "agentCapabilities": {"loadSession": True, "sessionCapabilities": sessions,
                                  "promptCapabilities": {"image": not os.environ.get("FAKE_ACP_NO_IMAGES")}}})

    async def authenticate(self, method_id, **kwargs):
        note(call="authenticate", method=method_id, codex=os.environ.get("CODEX_PATH"),
             keys=sorted(name for name in os.environ if name.endswith("_API_KEY")))
        if method_id == "chat-gpt-device-code" and self.elicits:
            await self.device_login()
        elif not os.environ.get(KEYS.get(method_id, "")):
            raise RequestError.auth_required()
        self.signed_in = True
        return None

    async def device_login(self) -> None:
        answer = await self.conn.create_elicitation(
            message="Sign in to ChatGPT and enter this code: FAKE-C0DE1",
            mode=ElicitationUrlRequestMode.model_validate(
                {"mode": "url", "url": LINK, "elicitationId": "e1", "requestId": 1}))
        note(call="elicitation", answer=answer.action)
        while True:
            try:
                with open(os.environ["FAKE_LOGIN_ANSWER"]) as f:
                    said = f.read()
                if said:    # an empty file is one the test has made but not yet written
                    break
            except (KeyError, OSError):
                pass
            await asyncio.sleep(0.02)
        if said != "ok":
            raise RequestError.internal_error({"details": said})
        keep_login()

    def answer(self, session_id: str) -> dict:
        settings = {**self.settings[session_id], "mode": self.mode[session_id]}
        return {"modes": modes(self.mode[session_id]), "configOptions": config(settings)}

    def take_up(self, session_id: str) -> None:
        self.mode.setdefault(session_id, FIRST_MODE)
        self.settings.setdefault(session_id, {"model": "default", "effort": "default"})

    async def commands(self, session_id: str) -> None:
        await asyncio.sleep(0.01)   # after the answer, as claude-agent-acp's come
        await self.conn.session_update(session_id=session_id, update=AvailableCommandsUpdate.model_validate(
            {"sessionUpdate": "available_commands_update", "availableCommands": COMMANDS}))

    async def session_options(self, cwd, additional_directories=None, session_id=None, **kwargs):
        note(call="session_options", cwd=cwd)
        return SessionOptionsResponse.model_validate({
            "modes": modes(FIRST_MODE),
            "configOptions": config({"model": "default", "effort": "default", "mode": FIRST_MODE})})

    async def new_session(self, cwd, mcp_servers=None, config_options=None, **kwargs):
        if not self.signed_in:
            raise RequestError.auth_required()
        session = {"sessionId": f"fake-{uuid.uuid4().hex[:12]}", "cwd": cwd, "title": None, "history": []}
        save(session)
        self.take_up(session["sessionId"])
        initial = {}
        for option in config_options or []:
            initial[option.config_id] = option.value
            self.settings[session["sessionId"]][option.config_id] = option.value
        note(call="new_session", session=session["sessionId"], cwd=cwd, options=initial)
        asyncio.ensure_future(self.commands(session["sessionId"]))
        return NewSessionResponse.model_validate({"sessionId": session["sessionId"],
                                                  **self.answer(session["sessionId"])})

    async def set_config_option(self, config_id, session_id, value, **kwargs):
        if session_id not in self.mode:
            raise RequestError.invalid_params({"sessionId": "not loaded in this process"})
        if config_id == "mode" and not CODEX:
            await self.set_session_mode(session_id, value)
            return SetSessionConfigOptionResponse.model_validate({"configOptions": self.answer(session_id)["configOptions"]})
        allowed = {"model": [value for value, _ in MODELS], "effort": EFFORTS}.get(config_id)
        if allowed is None or value not in allowed:
            raise RequestError.invalid_params({"configId": config_id, "value": value})
        self.settings[session_id][config_id] = value
        note(call="set_config_option", session=session_id, option=config_id, value=value)
        return SetSessionConfigOptionResponse.model_validate({"configOptions": self.answer(session_id)["configOptions"]})

    async def load_session(self, cwd, session_id, mcp_servers=None, **kwargs):
        session = load(session_id)
        note(call="load_session", session=session_id)
        for update in session["history"]:
            await self.conn.session_update(session_id=session_id, update=UPDATES[update["sessionUpdate"]]
                                           .model_validate(update))
        self.take_up(session_id)
        asyncio.ensure_future(self.commands(session_id))
        return LoadSessionResponse.model_validate(self.answer(session_id))

    async def resume_session(self, cwd, session_id, mcp_servers=None, **kwargs):
        load(session_id)
        note(call="resume_session", session=session_id)
        self.take_up(session_id)
        asyncio.ensure_future(self.commands(session_id))
        return ResumeSessionResponse.model_validate(self.answer(session_id))

    async def list_sessions(self, cwd=None, cursor=None, **kwargs):
        note(call="list_sessions", cursor=cursor)
        try:
            names = sorted(os.listdir(STORE))
        except OSError:
            names = []
        found = []
        for name in names:
            if name.endswith(".json"):
                session = load(name[:-5])
                if cwd is None or session["cwd"] == cwd:
                    found.append({key: session[key] for key in ("sessionId", "cwd", "title", "updatedAt")
                                  if session.get(key) is not None})
        start = int(cursor or 0)
        page = found[start:start + 2]   # two a page: the daemon must follow the cursor
        more = str(start + 2) if start + 2 < len(found) else None
        return ListSessionsResponse.model_validate({"sessions": page, "nextCursor": more})

    async def set_session_mode(self, session_id, mode_id, **kwargs):
        if mode_id not in MODES:
            raise RequestError.invalid_params({"modeId": mode_id})
        self.mode[session_id] = mode_id
        note(call="set_session_mode", session=session_id, mode=mode_id)
        return SetSessionModeResponse()

    async def close_session(self, session_id, **kwargs):
        return None

    async def cancel(self, session_id, **kwargs):
        note(call="cancel", session=session_id)
        event = self.cancelled.get(session_id)
        if event is not None:
            event.set()

    async def ext_method(self, method, params):
        raise RequestError.method_not_found(method)

    async def ext_notification(self, method, params):
        pass

    # ─── a turn ─────────────────────────────────────────────────────────────

    async def prompt(self, prompt, session_id, **kwargs):
        session = load(session_id)
        if session_id not in self.mode:
            raise RequestError.invalid_params({"sessionId": "not loaded in this process"})
        text = "".join(block.text for block in prompt if getattr(block, "type", None) == "text")
        images = [block.mime_type for block in prompt if getattr(block, "type", None) == "image"]
        note(call="prompt", session=session_id, mode=self.mode[session_id], text=text, images=images,
             model=self.settings[session_id]["model"])
        cancelled = self.cancelled[session_id] = asyncio.Event()
        session["title"] = session.get("title") or (text.splitlines() or ["Image"])[0][:60]
        session["history"].append({"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": text}})

        async def send(update: dict) -> None:
            session["history"].append(update)
            await self.conn.session_update(session_id=session_id,
                                           update=UPDATES[update["sessionUpdate"]].model_validate(update))

        async def say(words: str, kind: str = "agent_message_chunk") -> None:
            half = len(words) // 2 or len(words)
            for part in (words[:half], words[half:]):
                if part:
                    await send({"sessionUpdate": kind, "content": {"type": "text", "text": part}})

        def path_of(name: str) -> str:
            return name if os.path.isabs(name) else os.path.join(session["cwd"], name)

        stop = "end_turn"
        lines = [line for line in text.splitlines() if line.startswith("#")]
        try:
            if not lines:
                await say(f"Echo: {text.splitlines()[0] if text else ''}")

            for line in lines:
                word, _, rest = line.partition(" ")
                if word == "#say":
                    await say(rest)
                elif word == "#think":
                    await say(rest, "agent_thought_chunk")
                elif word == "#lines":
                    await say("\n".join(f"line {n}" for n in range(1, int(rest) + 1)))
                elif word == "#exec":
                    command, _, code = rest.rpartition(" ")
                    call = uuid.uuid4().hex
                    await send({"sessionUpdate": "tool_call", "toolCallId": call, "title": f"Run {command}",
                                "kind": "execute", "status": "pending", "rawInput": {"command": command}})
                    await send({"sessionUpdate": "tool_call_update", "toolCallId": call, "status": "in_progress"})
                    output = f"output of {command}\nexit {code}"
                    await send({"sessionUpdate": "tool_call_update", "toolCallId": call,
                                "status": "completed" if code == "0" else "failed",
                                "content": [{"type": "content", "content": {"type": "text", "text": output}}],
                                "rawOutput": {"stdout": output, "exit_code": int(code)}})
                elif word in ("#edit", "#read"):
                    call = uuid.uuid4().hex
                    target = path_of(rest)
                    edit = word == "#edit"
                    await send({"sessionUpdate": "tool_call", "toolCallId": call,
                                "title": f"{'Edit' if edit else 'Read'} {rest}", "kind": "edit" if edit else "read",
                                "status": "pending", "locations": [{"path": target}],
                                "rawInput": {"file_path": target}})
                    content = ([{"type": "diff", "path": target, "oldText": "old line\n", "newText": "new line\n"}]
                               if edit else [{"type": "content", "content": {"type": "text", "text": "file text"}}])
                    await send({"sessionUpdate": "tool_call_update", "toolCallId": call, "status": "completed",
                                "content": content})
                elif word == "#steps":
                    for n in range(int(rest)):
                        await send({"sessionUpdate": "tool_call", "toolCallId": f"r{n}", "title": f"Read f{n}.py",
                                    "kind": "read", "status": "completed", "rawInput": {"file_path": f"f{n}.py"}})
                elif word == "#plan":
                    entries = rest.split("|")
                    states = ["completed", "in_progress"] + ["pending"] * len(entries)
                    await send({"sessionUpdate": "plan", "entries": [
                        {"content": entry, "status": states[n], "priority": "medium"}
                        for n, entry in enumerate(entries)]})
                elif word in ("#ask", "#ask!"):
                    call = uuid.uuid4().hex
                    await send({"sessionUpdate": "tool_call", "toolCallId": call, "title": "Edit secret.txt",
                                "kind": "edit", "status": "pending"})
                    if word == "#ask!" or self.mode[session_id] != ALLOWS_ALL:
                        answer = await self.conn.request_permission(
                            session_id=session_id,
                            tool_call=ToolCallUpdate.model_validate({"toolCallId": call, "title": "Edit secret.txt"}),
                            options=[PermissionOption.model_validate(option) for option in (
                                {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
                                {"optionId": "always", "name": "Always allow", "kind": "allow_always"},
                                {"optionId": "reject", "name": "Reject", "kind": "reject_once"})])
                        outcome = answer.outcome
                        got = outcome.option_id if isinstance(outcome, AllowedOutcome) else "cancelled"
                    else:
                        got = "not asked"
                    note(call="permission", session=session_id, got=got)
                    if got in ("reject", "cancelled"):
                        await send({"sessionUpdate": "tool_call_update", "toolCallId": call, "status": "failed"})
                        if got == "cancelled":
                            stop = "cancelled"
                            break
                    else:
                        await send({"sessionUpdate": "tool_call_update", "toolCallId": call, "status": "completed"})
                    await say(f"permission: {got}")
                elif word == "#sleep":
                    try:
                        await asyncio.wait_for(cancelled.wait(), float(rest))
                        stop = "cancelled"
                        break
                    except asyncio.TimeoutError:
                        pass
                elif word == "#error":
                    raise RequestError.internal_error({"details": rest})
                elif word == "#auth":
                    raise RequestError.auth_required()
                elif word == "#stop":
                    stop = rest
                elif word == "#env":
                    await say(f"{rest}={'set' if os.environ.get(rest) else 'unset'}")
                elif word == "#pid":
                    await say(f"pid {os.getpid()}")
                elif word == "#mode":
                    await say(f"mode {self.mode[session_id]}")
                elif word == "#die":
                    os._exit(3)
                elif word == "#name":
                    await self.conn.session_update(session_id=session_id, update=SessionInfoUpdate.model_validate(
                        {"sessionUpdate": "session_info_update", "title": rest}))
                elif word == "#model":
                    settings = self.settings[session_id]
                    await say(f"model {settings['model']} effort {settings['effort']}")
                elif word == "#images":
                    await say(f"images {len(images)} {','.join(images)}")
                elif word == "#agyfail":
                    await say(f"\n⚠ agent executor error: {rest}")
                elif word == "#exitplan":
                    self.mode[session_id] = "default"
                    await self.conn.session_update(session_id=session_id, update=CurrentModeUpdate.model_validate(
                        {"sessionUpdate": "current_mode_update", "currentModeId": "default"}))
                if cancelled.is_set():
                    stop = "cancelled"
                    break
        finally:
            save(session)
        if stop != "cancelled":
            await self.conn.session_update(session_id=session_id, update=UsageUpdate.model_validate(
                {"sessionUpdate": "usage_update", "used": 1000 * len(session["history"]), "size": 200000,
                 "cost": {"amount": 0.01 * len(session["history"]), "currency": "USD"}}))
        return PromptResponse.model_validate({"stopReason": stop})


def keep_login() -> None:
    os.makedirs(os.path.dirname(LOGIN), exist_ok=True)
    with open(LOGIN, "w") as f:
        json.dump({"tokens": {"id_token": os.environ.get("FAKE_LOGIN_ID_TOKEN", "x")}} if CODEX else {"token": {}}, f)


def harness(verb: str) -> int:
    """The harness's own commands, as `codex` and `agy` in a terminal."""
    note(call=verb, keys=sorted(name for name in os.environ if name.endswith("_API_KEY")))
    if verb == "logout":
        os.unlink(LOGIN)
        return 0
    print(f"Open this link to sign in:\n\n\x1b[4m{LINK}\x1b[0m\n")
    code = input("Paste the authorization code (or full callback URL) and press Enter: ")
    if code != os.environ.get("FAKE_LOGIN_CODE"):
        print(f"Error: token exchange failed for {code}: invalid_grant")
        return 1
    keep_login()
    return 0


async def main() -> None:
    note(call="start", cwd=os.getcwd(), argv=sys.argv[1:])
    await acp.run_agent(FakeAgent(), use_unstable_protocol=True)


if __name__ == "__main__":
    for verb in ("login", "logout"):
        if verb in sys.argv[1:]:
            sys.exit(harness(verb))
    asyncio.run(main())
