"""
The Agents daemon (agents.py, journal.py) and gc-agent (gcagent.py), against a fake coding agent that
speaks ACP on its stdio (fake_acp_agent.py), as claude-agent-acp, codex-acp and agy do.

One daemon per test, in this process, on a port of its own. gc-agent is called the way the backend calls
it: as a command, reading the one line of JSON it prints. The window is a WebSocket client.
"""
import asyncio
import base64
import json
import os
import sys
import time

import aiohttp
import pytest

from gcd import activity, agents, gcrun, journal
from helpers import eventually, free_port

HERE = os.path.dirname(os.path.abspath(__file__))
FAKE = os.path.join(HERE, "fake_acp_agent.py")
SOURCE = os.path.dirname(os.path.dirname(HERE))   # where `gcd` is imported from
# The installed commands when the tests run against the installed package, the modules anywhere else.
INSTALLED = os.path.dirname(os.path.abspath(gcrun.__file__)) == "/opt/gc/src/gcd"
GC_AGENT = ["/usr/local/bin/gc-agent"] if INSTALLED else [sys.executable, "-m", "gcd.gcagent"]
GC_RUN = ["/usr/local/bin/gc-run"] if INSTALLED else [sys.executable, "-m", "gcd.gcrun"]
SECRET = "placeholder-that-must-never-be-printed"
AGENT_SECRETS = ("CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "OPENAI_API_KEY",
                 "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTIGRAVITY_API_KEY", "CODEX_HOME")

TURN_RESULT = {"session", "agent", "cwd", "state", "mode", "turn", "via", "reply", "reply_chars", "doing", "did",
               "took", "ended", "error"}
SESSION = {"session", "agent", "cwd", "title", "state", "mode", "turns", "updated_at"}


class Machine:
    def __init__(self, state, port: int, log: str, store: str):
        self.state, self.port, self.log, self.store = state, port, log, store
        self.outputs: "list[bytes]" = []
        self.runner = None
        self.http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=60))

    async def start(self) -> None:
        self.runner = await agents.serve("127.0.0.1", self.port)

    async def stop(self) -> None:
        if self.runner is not None:
            await self.runner.cleanup()
            self.runner = None

    @property
    def hub(self) -> agents.Hub:
        return self.runner.app[agents.HUB]

    def secrets(self, **values: str) -> None:
        gcrun._write_atomic(gcrun.secrets_path(), gcrun.render_secrets(values).encode())

    async def allow(self, *pairs: str) -> None:
        """Which API keys the owner lets each coding agent use, as the backend says it."""
        code, _, err = await self.command([*GC_RUN, "allow-keys", *pairs])
        assert code == 0, err

    async def command(self, argv: "list[str]") -> "tuple[int, bytes, bytes]":
        proc = await asyncio.create_subprocess_exec(
            *argv, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            env={**os.environ, "PYTHONPATH": SOURCE})
        out, err = await asyncio.wait_for(proc.communicate(), 120)
        self.outputs += [out, err]
        return proc.returncode, out, err

    async def agent(self, *args: str) -> "tuple[int, dict | None, str]":
        """gc-agent ARGS: (exit code, its JSON or None, stderr)."""
        code, out, err = await self.command([*GC_AGENT, *args])
        if code == 0:
            assert err == b""
            assert out.endswith(b"\n") and out.count(b"\n") == 1, "exactly one line"
            return code, json.loads(out), ""
        assert out == b""
        text = err.decode()
        assert text.startswith("gc-agent: ") and text.endswith("\n") and text.count("\n") == 1, text
        return code, None, text

    async def ok(self, *args: str) -> dict:
        code, value, err = await self.agent(*args)
        assert code == 0, err
        return value

    async def refused(self, code: int, *args: str) -> str:
        got, value, err = await self.agent(*args)
        assert got == code, (got, value, err)
        return err

    async def start_session(self, message: str, *options: str) -> dict:
        return await self.ok("start", *options, "--", message)

    async def turn(self, message: str, session: "str | None" = None, *options: str) -> dict:
        """A whole turn: started (a new session without *session*), then waited for."""
        if session is None:
            session = (await self.start_session(message, *options))["session"]
        else:
            await self.ok("send", "--session", session, "--", message)
        result = await self.ok("wait", "--session", session, "--timeout", "30")
        assert result["timed_out"] is False, result
        return result

    def calls(self, name: "str | None" = None) -> "list[dict]":
        try:
            with open(self.log) as f:
                lines = [json.loads(line) for line in f]
        except FileNotFoundError:
            return []
        return [line for line in lines if name is None or line["call"] == name]

    def window(self, owner: bool = False, headers: "dict | None" = None, **kwargs):
        return self.http.ws_connect(f"http://127.0.0.1:{self.port}/",
                                    headers={**(headers or {}), **({"X-GC-Owner": "1"} if owner else {})}, **kwargs)

    def put_terminal_session(self, session_id: str, cwd: str, history: "list[dict]", title: str = "") -> None:
        """A session as `claude` in a terminal leaves it in the harness's store: never seen by the daemon."""
        os.makedirs(self.store, exist_ok=True)
        with open(os.path.join(self.store, f"{session_id}.json"), "w") as f:
            json.dump({"sessionId": session_id, "cwd": cwd, "title": title or None, "history": history,
                       "updatedAt": "2026-12-01T10:00:00.000Z"}, f)


@pytest.fixture
async def gc(machine, tmp_path, monkeypatch):
    for name in (*AGENT_SECRETS, "GC_TEST_TOKEN"):
        monkeypatch.delenv(name, raising=False)
    port = free_port()
    log, store = str(tmp_path / "acp.log"), str(tmp_path / "store")
    monkeypatch.setenv("GC_AGENTS_PORT", str(port))
    monkeypatch.setenv("FAKE_ACP_LOG", log)
    monkeypatch.setenv("FAKE_ACP_STORE", store)
    monkeypatch.setenv("GC_AGENTS_CLAUDE_COMMAND", f"{sys.executable} {FAKE}")
    monkeypatch.setenv("GC_AGENTS_CODEX_COMMAND", f"{sys.executable} {FAKE} --codex")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    # The harnesses' own commands, before any the image has.
    (tmp_path / "bin").mkdir()
    for name, flavor in (("codex", "--codex"), ("agy", "--antigravity")):
        (tmp_path / "bin" / name).write_text(f'#!/bin/sh\nexec {sys.executable} {FAKE} {flavor} "$@"\n')
        (tmp_path / "bin" / name).chmod(0o755)
    monkeypatch.setenv("PATH", f"{tmp_path / 'bin'}{os.pathsep}{os.environ['PATH']}")
    gc = Machine(machine, port, log, store)
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET)
    await gc.start()
    yield gc
    await gc.stop()
    await gc.http.close()
    for output in gc.outputs:
        assert SECRET.encode() not in output, "a secret's placeholder was printed"


async def receive(ws, predicate, timeout: float = 15.0) -> dict:
    """The window's next message that *predicate* accepts."""
    deadline = time.monotonic() + timeout
    while True:
        message = await asyncio.wait_for(ws.receive(), max(deadline - time.monotonic(), 0.01))
        assert message.type == aiohttp.WSMsgType.TEXT, message
        value = json.loads(message.data)
        if predicate(value):
            return value


def of(kind: str, **fields):
    return lambda m: m.get("type") == kind and all(m.get(k) == v for k, v in fields.items())


def event(kind: str):
    return lambda m: m.get("type") == "update" and m["event"]["kind"] == kind


# ─── the coding agents ──────────────────────────────────────────────────────

async def test_an_image_without_adapters_lists_every_agent_not_installed(gc, monkeypatch, tmp_path):
    monkeypatch.delenv("GC_AGENTS_CLAUDE_COMMAND")
    monkeypatch.delenv("GC_AGENTS_CODEX_COMMAND")
    monkeypatch.setenv("PATH", str(tmp_path))   # no claude-agent-acp, no codex-acp, no agy
    listed = await gc.ok("list")
    assert listed == {"agents": [
        {"name": "claude", "title": "Claude Code", "installed": False, "signed_in": True,
         "secrets": ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"]},
        {"name": "codex", "title": "Codex", "installed": False, "signed_in": False, "secrets": ["OPENAI_API_KEY"]},
        {"name": "antigravity", "title": "Antigravity", "installed": False, "signed_in": False,
         "secrets": ["GEMINI_API_KEY"]},
    ], "sessions": [], "more": 0}
    err = await gc.refused(6, "start", "--", "hello")
    assert "Claude Code is not installed" in err


async def test_installed_agents_and_their_secrets(gc):
    listed = await gc.ok("list")
    assert [(a["name"], a["installed"], a["signed_in"]) for a in listed["agents"]] == [
        ("claude", True, True), ("codex", True, False), ("antigravity", True, False)]


# ─── a turn ─────────────────────────────────────────────────────────────────

async def test_start_returns_at_once_and_wait_gives_the_turn_result(gc, machine):
    folder = os.environ["GC_WORKSPACE"]
    started = await gc.start_session("#say Fixed it.\n#exec npm test 1\n#edit src/auth.py\n#read README.md")
    session = started["session"]
    assert started == {"session": session, "agent": "claude", "cwd": folder, "state": "working", "turn": 1}
    assert session.startswith("claude:fake-")
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert set(result) == TURN_RESULT | {"timed_out"}
    assert result["state"] == "idle" and result["mode"] == "auto" and result["via"] == "tools"
    assert result["turn"] == 1 and result["ended"] == "end_turn" and result["error"] is None
    assert result["reply"] == "Fixed it." and result["reply_chars"] == 9 and result["doing"] is None
    assert result["did"] == {"steps": 4, "kinds": {"said": 1, "execute": 1, "edit": 1, "read": 1}, "failed": 1,
                             "changed": ["src/auth.py"], "changed_more": 0}
    assert isinstance(result["took"], int) and result["timed_out"] is False
    # A wait with no turn in progress answers at once, with the latest turn.
    again = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert again == result
    # Written where the design says.
    assert os.path.exists(machine / "agents" / "claude" / f"{session.split(':', 1)[1]}.jsonl")


async def test_the_reply_is_the_last_message_and_cut_at_4096(gc):
    result = await gc.turn("#say first\n#exec ls 0\n#say " + "y" * 5000)
    assert result["reply"] == "y" * 4096 and result["reply_chars"] == 5000
    assert result["did"]["kinds"] == {"said": 2, "execute": 1}


async def test_one_turn_at_a_time(gc):
    session = (await gc.start_session("#sleep 20"))["session"]
    err = await gc.refused(4, "send", "--session", session, "--", "again")
    assert "turn is in progress" in err
    waiting = await gc.ok("wait", "--session", session, "--timeout", "0.3")
    assert waiting["timed_out"] is True and waiting["state"] == "working"
    assert waiting["reply"] is None and waiting["ended"] is None
    stopped = await gc.ok("stop", "--session", session)
    assert stopped["stopped"] is True and stopped["ended"] == "cancelled" and stopped["state"] == "idle"
    assert gc.calls("cancel")
    again = await gc.ok("stop", "--session", session)
    assert again["stopped"] is False and again["turn"] == 1
    result = await gc.turn("next", session)
    assert result["turn"] == 2 and result["reply"] == "Echo: next"


async def test_while_working_the_result_says_what_it_is_doing(gc):
    session = (await gc.start_session("#exec make 0\n#sleep 20"))["session"]
    await eventually(lambda: gc.hub.sessions[session].journal.turns[-1].steps)
    result = await gc.ok("wait", "--session", session, "--timeout", "0")
    assert result["timed_out"] is True and result["doing"] == "Run make" and result["did"]["steps"] == 1
    await gc.ok("stop", "--session", session)


async def test_a_message_never_goes_through_a_shell(gc, tmp_path):
    canary = tmp_path / "touched"
    message = f"$(touch {canary}) `touch {canary}`; touch {canary} && echo '\"'"
    result = await gc.turn(message)
    assert result["reply"] == f"Echo: {message}"
    assert not canary.exists()
    assert gc.calls("prompt")[0]["text"] == message


async def test_how_a_turn_ends(gc):
    result = await gc.turn("#say partial\n#error the model is overloaded")
    assert result["ended"] == "error" and "the model is overloaded" in result["error"]
    assert result["state"] == "failed" and result["reply"] == "partial"
    session = result["session"]
    assert (await gc.turn("#stop max_tokens", session))["ended"] == "max_tokens"
    assert (await gc.turn("#stop refusal", session))["ended"] == "refusal"
    signed_out = await gc.turn("#auth", session)
    assert signed_out["ended"] == "error"
    assert signed_out["error"] == "Claude Code could not sign in with the CLAUDE_CODE_OAUTH_TOKEN secret"


async def test_a_crashed_adapter_ends_the_turn_and_the_next_message_continues(gc):
    first = await gc.turn("#pid")
    session = first["session"]
    crashed = await gc.turn("#die", session)
    assert crashed["ended"] == "error" and crashed["error"] == "the coding agent's process ended"
    after = await gc.turn("#pid", session)
    assert after["ended"] == "end_turn" and after["reply"] != first["reply"], "a new adapter process"
    assert [c["session"] for c in gc.calls("resume_session")] == [session.split(":", 1)[1]]


# ─── refusals and exit codes ────────────────────────────────────────────────

async def test_exit_codes(gc, machine):
    for args in (["send", "--session", "claude:nope", "--", "hi"], ["wait", "--session", "claude:nope",
                 "--timeout", "1"], ["stop", "--session", "nope"], ["read", "--session", "codex:nope"]):
        assert "unknown session" in await gc.refused(3, *args)
    assert "unknown coding agent" in await gc.refused(2, "start", "--agent", "gemini", "--", "hi")
    assert "not a directory" in await gc.refused(2, "start", "--cwd", str(machine / "missing"), "--", "hi")
    await gc.refused(2, "send", "--", "no session")
    await gc.refused(2, "wait", "--session", "x")
    await gc.refused(2, "start", "--", "   ")
    await gc.refused(2, "list", "--state", "sleeping")
    await gc.refused(2, "wait", "--session", "x", "--timeout", "-1")
    await gc.refused(2, "frobnicate")


async def test_the_daemon_not_running_is_exit_1(gc):
    await gc.stop()
    assert "the agents daemon is not running" in await gc.refused(1, "list")


async def test_no_secret_names_the_secrets_and_a_stored_one_works_without_a_restart(gc):
    gc.secrets()
    err = await gc.refused(5, "start", "--", "hello")
    assert "CLAUDE_CODE_OAUTH_TOKEN" in err and "store ANTHROPIC_API_KEY" in err
    assert (await gc.ok("list"))["agents"][0]["signed_in"] is False
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET)
    assert (await gc.turn("hello"))["ended"] == "end_turn"
    gc.secrets()
    await gc.refused(5, "send", "--session", (await gc.ok("list"))["sessions"][0]["session"], "--", "again")


def pid(reply: str) -> str:
    return reply.rsplit("pid ", 1)[1]


async def test_an_adapter_is_restarted_before_its_next_turn_when_secrets_env_changed(gc):
    first = await gc.turn("#env GC_TEST_TOKEN\n#pid")
    session = first["session"]
    assert first["reply"].startswith("GC_TEST_TOKEN=unset") and len(gc.calls("start")) == 1
    same = await gc.turn("#pid", session)
    assert pid(same["reply"]) == pid(first["reply"]), "nothing changed: the same process"
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET, GC_TEST_TOKEN=SECRET + "-test")
    changed = await gc.turn("#env GC_TEST_TOKEN\n#pid", session)
    assert changed["reply"].startswith("GC_TEST_TOKEN=set")
    assert pid(changed["reply"]) != pid(first["reply"]) and len(gc.calls("start")) == 2
    assert [c["session"] for c in gc.calls("resume_session")] == [session.split(":", 1)[1]]


async def test_a_secrets_change_waits_for_a_turn_in_progress(gc):
    sleeping = (await gc.start_session("#sleep 20"))["session"]
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET, GC_TEST_TOKEN="x" * 8)
    other = await gc.turn("#env GC_TEST_TOKEN")
    assert other["reply"] == "GC_TEST_TOKEN=unset", "the adapter is not restarted under a working turn"
    assert len(gc.calls("start")) == 1
    await gc.ok("stop", "--session", sleeping)
    assert (await gc.turn("#env GC_TEST_TOKEN", other["session"]))["reply"] == "GC_TEST_TOKEN=set"


# ─── sessions ───────────────────────────────────────────────────────────────

async def test_list_merges_the_agents_own_list_with_the_journals(gc):
    workspace = os.environ["GC_WORKSPACE"]
    app = os.path.join(workspace, "app")
    os.mkdir(app)
    for n in range(3):   # more than a page of the agent's list
        gc.put_terminal_session(f"term-{n}", app, [], title=f"terminal session {n}")
    ours = await gc.turn("ours", None, "--cwd", workspace)
    listed = await gc.ok("list")
    assert [s["session"] for s in listed["sessions"]] == [
        ours["session"], "claude:term-0", "claude:term-1", "claude:term-2"]
    assert all(set(s) == SESSION for s in listed["sessions"])
    assert listed["sessions"][0] == {"session": ours["session"], "agent": "claude", "cwd": workspace,
                                     "title": "ours", "state": "idle", "mode": "auto", "turns": 1,
                                     "updated_at": listed["sessions"][0]["updated_at"]}
    assert listed["sessions"][1]["title"] == "terminal session 0" and listed["more"] == 0
    assert len(gc.calls("list_sessions")) >= 2, "every page of the agent's list"
    limited = await gc.ok("list", "--cwd", app, "--limit", "2")
    assert [s["session"] for s in limited["sessions"]] == ["claude:term-0", "claude:term-1"]
    assert limited["more"] == 1
    assert (await gc.ok("list", "--agent", "codex"))["sessions"] == []
    assert [s["session"] for s in (await gc.ok("list", "--state", "idle", "--cwd", workspace))["sessions"]] == [
        ours["session"]]
    assert (await gc.ok("list", "--limit", "500"))["more"] == 0


async def test_a_terminal_session_is_journaled_on_first_read_its_turns_via_terminal(gc, machine):
    workspace = os.environ["GC_WORKSPACE"]
    text = lambda kind, value: {"sessionUpdate": kind, "content": {"type": "text", "text": value}}  # noqa: E731
    gc.put_terminal_session("term-a", workspace, [
        text("user_message_chunk", "fix the login"), text("user_message_chunk", " redirect"),
        text("agent_thought_chunk", "looking"),
        {"sessionUpdate": "tool_call", "toolCallId": "t1", "title": "Run pytest", "kind": "execute",
         "status": "completed", "rawInput": {"command": "pytest"}},
        text("agent_message_chunk", "Done: "), text("agent_message_chunk", "fixed."),
        text("user_message_chunk", "now open a PR"), text("agent_message_chunk", "Opened."),
    ])
    overview = await gc.ok("read", "--session", "claude:term-a")
    assert overview["level"] == "session" and overview["total"] == 2
    assert [(t["turn"], t["via"], t["message"], t["reply"]) for t in overview["turns"]] == [
        (1, "terminal", "fix the login redirect", "Done: fixed."), (2, "terminal", "now open a PR", "Opened.")]
    assert overview["turns"][0]["did"]["kinds"] == {"thought": 1, "execute": 1, "said": 1}
    assert os.path.exists(machine / "agents" / "claude" / "term-a.jsonl")
    assert len(gc.calls("load_session")) == 1
    # Read again: from the journal, not loaded again. Continued: by the process that loaded it.
    await gc.ok("read", "--session", "claude:term-a", "--turn", "1")
    result = await gc.turn("and tests", "claude:term-a")
    assert result["turn"] == 3 and result["via"] == "tools"
    assert len(gc.calls("load_session")) == 1 and not gc.calls("resume_session")


async def test_a_session_from_the_window_is_via_window(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "r1", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "from a person", "mode": "auto"})
        started = await receive(ws, of("started", ref="r1"))
    result = await gc.ok("wait", "--session", started["session"], "--timeout", "30")
    assert result["via"] == "window" and result["reply"] == "Echo: from a person"


async def test_sessions_and_journals_outlive_the_daemon(gc):
    done = await gc.turn("#say kept")
    # A turn whose daemon was killed before it ended: its journal has no end.
    lost = journal.Journal("claude", "lost-1", os.environ["GC_WORKSPACE"], "lost")
    lost.start_turn("window", "lost")
    await gc.stop()
    await gc.start()
    result = await gc.ok("wait", "--session", done["session"], "--timeout", "1")
    assert result["reply"] == "kept" and result["via"] == "tools"
    assert (await gc.turn("again", done["session"]))["turn"] == 2
    ended = await gc.ok("wait", "--session", "claude:lost-1", "--timeout", "1")
    assert ended["ended"] == "error" and ended["state"] == "failed" and ended["via"] == "window"
    assert "stopped during this turn" in ended["error"]


# ─── reading a session ──────────────────────────────────────────────────────

async def test_the_four_levels_and_their_bounds(gc):
    notes = "\n".join(f"note {n}" for n in range(30))
    first = await gc.turn(f"#steps 60\n#exec npm test 1\n#lines 450\n{notes}")
    session = first["session"]
    turn = await gc.ok("read", "--session", session, "--turn", "1")
    assert turn["level"] == "turn" and turn["via"] == "tools" and turn["ended"] == "end_turn"
    assert turn["message"]["total"] == 33 and len(turn["message"]["lines"]) == 20
    assert turn["reply"]["total"] == 450 and turn["reply"]["offset"] == 0
    assert turn["reply"]["lines"] == [f"line {n}" for n in range(1, 201)]
    rest = await gc.ok("read", "--session", session, "--turn", "1", "--offset", "400", "--limit", "500")
    assert rest["reply"]["lines"] == [f"line {n}" for n in range(401, 451)] and rest["reply"]["offset"] == 400

    steps = await gc.ok("read", "--session", session, "--turn", "1", "--steps")
    assert steps["level"] == "steps" and steps["total"] == 62 and len(steps["steps"]) == 50
    assert steps["steps"][0] == {"step": 1, "kind": "read", "title": "Read f0.py", "status": "ok", "note": None}
    tail = await gc.ok("read", "--session", session, "--turn", "1", "--steps", "--offset", "50", "--limit", "99")
    assert [s["step"] for s in tail["steps"]] == list(range(51, 63))
    assert tail["steps"][10] == {"step": 61, "kind": "execute", "title": "Run npm test", "status": "failed",
                                 "note": "exit 1"}
    assert tail["steps"][11]["kind"] == "said" and tail["steps"][11]["title"] == "line 1"

    command = await gc.ok("read", "--session", session, "--turn", "1", "--step", "61")
    assert command["level"] == "step" and command["kind"] == "execute" and command["status"] == "failed"
    assert command["lines"] == ["npm test", "--- output ---", "output of npm test", "exit 1"]
    said = await gc.ok("read", "--session", session, "--turn", "1", "--step", "62", "--offset", "100")
    assert said["total"] == 450 and len(said["lines"]) == 200 and said["lines"][0] == "line 101"
    message = await gc.ok("read", "--session", session, "--turn", "1", "--step", "0")
    assert message["kind"] == "message" and message["total"] == 33 and message["lines"][0] == "#steps 60"

    assert "turns 1 to 1" in await gc.refused(2, "read", "--session", session, "--turn", "2")
    assert "steps 0 to 62" in await gc.refused(2, "read", "--session", session, "--turn", "1", "--step", "63")
    await gc.refused(2, "read", "--session", session, "--steps")
    await gc.refused(2, "read", "--session", session, "--turn", "1", "--offset", "-1")


async def test_the_overview_is_the_last_ten_turns_and_offset_reads_back(gc):
    session = None
    for n in range(1, 13):
        session = (await gc.turn(f"message {n}\nsecond line", session))["session"]
    overview = await gc.ok("read", "--session", session)
    assert set(overview) == SESSION | {"level", "total", "offset", "turns"}
    assert overview["total"] == 12 and overview["offset"] == 0 and overview["turns"] == overview["turns"]
    assert [t["turn"] for t in overview["turns"]] == list(range(3, 13))
    assert overview["turns"][-1] == {"turn": 12, "via": "tools", "message": "message 12", "reply": "Echo: message 12",
                                     "did": {"steps": 1, "kinds": {"said": 1}, "failed": 0, "changed": [],
                                             "changed_more": 0},
                                     "ended": "end_turn", "took": overview["turns"][-1]["took"]}
    earlier = await gc.ok("read", "--session", session, "--offset", "10", "--limit", "50")
    assert [t["turn"] for t in earlier["turns"]] == [1, 2]


async def test_a_long_line_is_cut_so_a_line_bound_is_real(gc):
    result = await gc.turn("#say " + "x" * 5000 + "\n#edit app.py")
    step = await gc.ok("read", "--session", result["session"], "--turn", "1", "--step", "1")
    assert step["lines"] == ["x" * 2000 + "…"]
    edit = await gc.ok("read", "--session", result["session"], "--turn", "1", "--step", "2")
    assert edit["kind"] == "edit" and edit["files"] == ["app.py"]
    assert edit["lines"][edit["lines"].index("--- output ---") + 1:] == ["--- app.py", "-old line", "-",
                                                                        "+new line", "+"]


async def test_search_finds_steps_by_title_input_and_output_twenty_at_most(gc):
    session = (await gc.turn("#steps 30\n#exec grep -r token 1"))["session"]
    found = await gc.ok("read", "--session", session, "--search", "READ F")
    assert found["level"] == "search" and found["turn"] is None and found["query"] == "READ F"
    assert len(found["matches"]) == 20 and found["more"] == 10
    assert found["matches"][0] == {"turn": 1, "step": 1, "kind": "read", "title": "Read f0.py", "status": "ok",
                                   "note": None}
    by_output = await gc.ok("read", "--session", session, "--search", "output of grep", "--turn", "1")
    assert [(m["step"], m["note"]) for m in by_output["matches"]] == [(31, "exit 1")] and by_output["turn"] == 1
    by_message = await gc.ok("read", "--session", session, "--search", "#steps")
    assert [m["step"] for m in by_message["matches"]] == [0]
    await gc.refused(2, "read", "--session", session, "--search", "")


# ─── modes and approvals ────────────────────────────────────────────────────

async def test_an_auto_session_runs_in_the_agents_allow_everything_mode(gc):
    result = await gc.turn("#ask\n#mode")
    assert result["reply"] == "permission: not askedmode bypassPermissions", "said twice in a row: one message"
    assert gc.calls("set_session_mode")[0]["mode"] == "bypassPermissions"
    assert gc.calls("permission")[0]["got"] == "not asked"
    forced = await gc.turn("#ask!", result["session"])
    assert forced["reply"] == "permission: allow", "an agent that asks anyway is allowed by the daemon"


async def test_an_ask_session_waits_for_a_person_in_the_window(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#ask\n#mode", "mode": "ask"})
        session = (await receive(ws, of("started", ref="a")))["session"]
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history", session=session))
        if history["ask"] is None:
            ask = (await receive(ws, event("ask")))["event"]["ask"]
        else:
            ask = history["ask"]
        assert ask["title"] == "Edit secret.txt" and ask["turn"] == 1
        assert [o["kind"] for o in ask["options"]] == ["allow_once", "allow_always", "reject_once"]
        waiting = await gc.ok("wait", "--session", session, "--timeout", "30")
        assert waiting["state"] == "needs_input" and waiting["timed_out"] is False
        assert (await gc.ok("list"))["sessions"][0]["state"] == "needs_input"
        status = json.loads((await gc.command([*GC_RUN, "status"]))[1])
        assert status["agents"] == {"working": 0}, "a person is awaited: nothing works"
        await ws.send_json({"type": "answer", "session": session, "id": ask["id"], "option": "always"})
        await receive(ws, lambda m: m.get("type") == "update" and m["event"] == {"kind": "asked", "id": ask["id"]})
        end = await receive(ws, event("end"))
        assert end["event"]["ended"] == "end_turn"
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert result["reply"] == "permission: alwaysmode default" and result["mode"] == "ask"
    assert gc.calls("permission")[0]["got"] == "always"


async def test_switching_to_auto_lets_a_waiting_approval_through(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#ask", "mode": "ask"})
        session = (await receive(ws, of("started", ref="a")))["session"]
        await eventually(lambda: gc.hub.sessions[session].asks)
        await ws.send_json({"type": "open", "session": session})
        await receive(ws, of("history", session=session))
        await ws.send_json({"type": "mode", "session": session, "mode": "auto"})
        assert (await receive(ws, event("mode")))["event"] == {"kind": "mode", "mode": "auto"}
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert result["reply"] == "permission: allow" and result["mode"] == "auto"
    assert gc.calls("set_session_mode")[-1]["mode"] == "bypassPermissions"


async def test_stop_withdraws_a_waiting_approval(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#ask", "mode": "ask"})
        session = (await receive(ws, of("started", ref="a")))["session"]
        await eventually(lambda: gc.hub.sessions[session].asks)
    stopped = await gc.ok("stop", "--session", session)
    assert stopped["stopped"] is True and stopped["ended"] == "cancelled"
    assert gc.calls("permission")[0]["got"] == "cancelled"


# ─── the window ─────────────────────────────────────────────────────────────

async def test_the_window_gets_agents_sessions_history_and_live_updates(gc):
    session = (await gc.turn("first"))["session"]
    async with gc.window() as ws:
        agents_message = await receive(ws, of("agents"))
        assert [a["name"] for a in agents_message["agents"]] == ["claude", "codex", "antigravity"]
        sessions = await receive(ws, of("sessions"))
        assert sessions["sessions"][0]["session"] == session
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history"))
        assert history["mode"] == "auto" and history["state"] == "idle" and history["more"] == 0
        assert history["ask"] is None
        (turn,) = history["turns"]
        assert set(turn) == {"turn", "via", "message", "started_at", "ended", "error", "took", "steps", "images"}
        assert turn["images"] == []
        assert turn["steps"][0]["text"] == "Echo: first" and turn["steps"][0]["kind"] == "said"

        await ws.send_json({"type": "send", "session": session,
                            "message": "#say hello world\n#plan read|fix|test\n#edit src/a.py\n#exec make 2"})
        assert (await receive(ws, event("turn")))["event"]["turn"]["via"] == "window"
        said = await receive(ws, event("step"))
        assert said["event"]["step"]["kind"] == "said" and said["event"]["turn"] == 2
        appended = await receive(ws, event("text"))
        assert appended["event"]["append"] == " world" and appended["event"]["step"] == 1
        plan = await receive(ws, lambda m: m.get("type") == "update" and m["event"]["kind"] == "step"
                             and m["event"]["step"]["kind"] == "plan")
        assert plan["event"]["step"]["plan"] == [{"content": "read", "status": "completed"},
                                                 {"content": "fix", "status": "in_progress"},
                                                 {"content": "test", "status": "pending"}]
        edit = await receive(ws, lambda m: m.get("type") == "update" and m["event"]["kind"] == "step"
                             and m["event"]["step"]["kind"] == "edit" and m["event"]["step"]["status"] == "ok")
        assert edit["event"]["step"]["diffs"] == [{"path": "src/a.py", "old": "old line\n", "new": "new line\n"}]
        assert edit["event"]["step"]["files"] == ["src/a.py"] and edit["event"]["step"]["cut"] is False
        failed = await receive(ws, lambda m: m.get("type") == "update" and m["event"]["kind"] == "step"
                               and m["event"]["step"]["kind"] == "execute" and m["event"]["step"]["status"] != "running")
        assert failed["event"]["step"]["status"] == "failed" and failed["event"]["step"]["input"] == "make"
        assert failed["event"]["step"]["output"] == "output of make\nexit 2"
        end = await receive(ws, event("end"))
        assert end["event"]["turn"] == 2 and end["event"]["ended"] == "end_turn"
        await ws.send_json({"type": "close", "session": session})
        await ws.send_json({"type": "send", "session": session, "message": "unwatched"})
        listed = await receive(ws, lambda m: m.get("type") == "sessions" and m["sessions"][0]["turns"] == 3
                               and m["sessions"][0]["state"] == "idle")
        assert listed["sessions"][0]["session"] == session


async def test_the_window_is_told_the_workspace_folders_on_connect_and_when_it_asks(gc):
    workspace = os.environ["GC_WORKSPACE"]
    for name in ("web", "Api", ".cache"):
        os.makedirs(os.path.join(workspace, name), exist_ok=True)
    with open(os.path.join(workspace, "notes.txt"), "w") as file:
        file.write("not a folder")
    async with gc.window() as ws:
        told = await receive(ws, of("folders"))
        assert told["root"] == workspace and told["more"] == 0
        assert os.path.join(workspace, "Api") in told["folders"] and os.path.join(workspace, "web") in told["folders"]
        assert not any(path.endswith((".cache", "notes.txt")) for path in told["folders"])
        assert told["folders"] == sorted(told["folders"], key=lambda path: (path.lower(), path))
        os.makedirs(os.path.join(workspace, "later"), exist_ok=True)
        await ws.send_json({"type": "folders"})
        assert os.path.join(workspace, "later") in (await receive(ws, of("folders")))["folders"]


def settings_by_id(options) -> dict:
    return {option["id"]: option for option in options}


async def test_the_window_is_told_a_new_sessions_settings_and_its_choices_start_the_session(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "options", "agent": "claude"})
        told = await receive(ws, of("options", agent="claude"))
        options = settings_by_id(told["options"])
        assert list(options) == ["model", "effort", "mode"] and told["images"] is True
        assert options["model"]["value"] == "default" and options["model"]["category"] == "model"
        assert [c["value"] for c in options["model"]["choices"]] == ["default", "fake-large", "fake-small"]
        assert options["model"]["choices"][1] == {"value": "fake-large", "name": "Fake Large", "description": None,
                                                  "group": None}
        assert options["mode"]["value"] == "bypassPermissions", "the mode an auto session gets"
        assert told["commands"] is None, "none named yet: no session has started"

        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#model\n#mode",
                            "options": {"model": "fake-large", "effort": "high", "mode": "acceptEdits"}})
        session = (await receive(ws, of("started", ref="a")))["session"]
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert result["reply"] == "model fake-large effort highmode acceptEdits"
    assert result["mode"] == "ask", "any mode but the allow-everything one asks a person"
    assert gc.calls("new_session")[-1]["options"] == {"model": "fake-large", "effort": "high"}
    assert gc.calls("set_config_option") == [], "set as the session started"
    async with gc.window() as ws:
        await ws.send_json({"type": "options", "agent": "claude"})
        told = await receive(ws, of("options", agent="claude"))
        assert [c["name"] for c in told["commands"]] == ["compact", "review"]
        assert told["commands"][1] == {"name": "review", "description": "Review a pull request", "hint": "pr number"}
        await ws.send_json({"type": "options", "agent": "nope"})
        assert (await receive(ws, of("error", re="options")))["code"] == "invalid"


async def test_a_sessions_settings_are_set_kept_and_set_again_when_it_is_taken_up_again(gc):
    session = (await gc.turn("first"))["session"]
    await gc.hub.adapters["claude"].stop()
    async with gc.window() as ws:
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history", session=session))
        assert history["title"] == "first" and set(history["settings"]) == {"options", "commands", "usage"}
        # Opened, the session is taken up again: its settings and commands follow.
        options = (await receive(ws, event("options")))["event"]["options"]
        assert settings_by_id(options)["model"]["value"] == "default"
        commands = (await receive(ws, event("commands")))["event"]["commands"]
        assert [c["name"] for c in commands] == ["compact", "review"]

        await ws.send_json({"type": "set", "session": session, "option": "model", "value": "fake-small"})
        changed = await receive(ws, lambda m: m.get("type") == "update" and m["event"]["kind"] == "options"
                                and settings_by_id(m["event"]["options"])["model"]["value"] == "fake-small")
        assert settings_by_id(changed["event"]["options"])["effort"]["value"] == "default"
        await ws.send_json({"type": "set", "session": session, "option": "mode", "value": "plan"})
        assert (await receive(ws, event("mode")))["event"]["mode"] == "ask"
        await ws.send_json({"type": "set", "session": session, "option": "model", "value": "nope"})
        assert (await receive(ws, of("error", re="set")))["code"] == "invalid"
        await ws.send_json({"type": "set", "session": session, "option": "colour", "value": "red"})
        assert (await receive(ws, of("error", re="set")))["code"] == "invalid"
    assert gc.calls("set_config_option")[-1] == {**gc.calls("set_config_option")[-1], "option": "model",
                                                  "value": "fake-small"}
    assert gc.calls("set_session_mode")[-1]["mode"] == "plan"

    await gc.stop()   # a new daemon, a new adapter: the session starts with the agent's defaults
    await gc.start()
    result = await gc.turn("#model\n#mode", session)
    assert result["reply"] == "model fake-small effort defaultmode plan" and result["mode"] == "ask"


async def test_the_agent_leaving_plan_mode_is_followed(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#exitplan\n#mode", "options": {"mode": "plan"}})
        session = (await receive(ws, of("started", ref="a")))["session"]
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert result["reply"] == "mode default" and result["mode"] == "ask"
    assert gc.hub.sessions[session].journal.options["mode"] == "default", "not put back in plan mode"
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "b", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#sleep 0.5\n#exitplan", "options": {"mode": "bypassPermissions"}})
        session = (await receive(ws, of("started", ref="b")))["session"]
        await ws.send_json({"type": "open", "session": session})
        assert (await receive(ws, event("mode")))["event"]["mode"] == "ask", "it now asks a person"
    assert (await gc.ok("wait", "--session", session, "--timeout", "30"))["mode"] == "ask"


async def test_the_context_used_and_the_agents_title_reach_the_window_and_are_kept(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "fix it\n#name Fix the flaky test"})
        session = (await receive(ws, of("started", ref="a")))["session"]
        await ws.send_json({"type": "open", "session": session})
        listed = await receive(ws, lambda m: m.get("type") == "sessions" and m["sessions"]
                               and m["sessions"][0]["title"] == "Fix the flaky test")
        assert listed["sessions"][0]["session"] == session
        usage = (await receive(ws, event("usage")))["event"]["usage"]
        assert usage["size"] == 200000 and usage["used"] > 0 and usage["cost"]["currency"] == "USD"
        await receive(ws, event("end"))
    await gc.stop()
    await gc.start()
    async with gc.window() as ws:
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history", session=session))
        assert history["title"] == "Fix the flaky test" and history["settings"]["usage"] == usage


async def test_how_long_a_step_took_is_kept_once_it_is_done(gc):
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#think hmm\n#sleep 0.3\n#say done\n#exec make 0"})
        session = (await receive(ws, of("started", ref="a")))["session"]
        await ws.send_json({"type": "open", "session": session})
        thought = await receive(ws, lambda m: m.get("type") == "update" and m["event"]["kind"] == "step"
                                and m["event"]["step"]["kind"] == "thought" and m["event"]["step"]["took"])
        assert thought["event"]["step"]["took"] >= 0.2 and thought["event"]["step"]["at"]
        await receive(ws, event("end"))
        await ws.send_json({"type": "open", "session": session})
        (turn,) = (await receive(ws, of("history", session=session)))["turns"]
    kinds = {step["kind"]: step for step in turn["steps"]}
    assert kinds["thought"]["took"] >= 0.2 and kinds["execute"]["took"] is not None


async def test_images_go_with_a_message_and_are_kept(gc, monkeypatch):
    big = base64.b64encode(os.urandom(1_500_000)).decode()   # a window message over a megabyte
    small = base64.b64encode(b"\x89PNG small").decode()
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#images", "images": [{"mime": "image/png", "data": big},
                                                             {"mime": "image/jpeg", "data": small}]})
        session = (await receive(ws, of("started", ref="a")))["session"]
        result = await gc.ok("wait", "--session", session, "--timeout", "30")
        assert result["reply"] == "images 2 image/png,image/jpeg"
        await ws.send_json({"type": "send", "session": session, "message": "",
                            "images": [{"mime": "image/webp", "data": small}]})
        await eventually(lambda: len(gc.calls("prompt")) == 2)
        assert gc.calls("prompt")[-1]["images"] == ["image/webp"] and gc.calls("prompt")[-1]["text"] == ""
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history", session=session))
        assert history["turns"][0]["images"] == [{"mime": "image/png"}, {"mime": "image/jpeg"}]
        await ws.send_json({"type": "image", "session": session, "turn": 1, "index": 1})
        image = await receive(ws, of("image", session=session))
        assert image == {"type": "image", "session": session, "turn": 1, "index": 1, "mime": "image/jpeg",
                         "data": small}
        await ws.send_json({"type": "image", "session": session, "turn": 1, "index": 5})
        assert (await receive(ws, of("error", re="image")))["code"] == "not_found"
        for images in ([{"mime": "text/html", "data": small}], [{"mime": "image/png", "data": "not base64!"}],
                       [{"mime": "image/png", "data": small}] * 5):
            await ws.send_json({"type": "new", "ref": "b", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                                "message": "hi", "images": images})
            assert (await receive(ws, of("error", re="new")))["code"] == "invalid"
    monkeypatch.setenv("FAKE_ACP_NO_IMAGES", "1")
    await gc.hub.adapters["claude"].stop()
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "c", "agent": "claude", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "hi", "images": [{"mime": "image/png", "data": small}]})
        refused = await receive(ws, of("error", re="new"))
        assert refused["code"] == "invalid" and "does not take images" in refused["message"]


async def test_an_agent_with_modes_and_no_mode_setting_gets_one(gc):
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET, OPENAI_API_KEY=SECRET + "-openai")
    await gc.allow("codex:OPENAI_API_KEY")
    async with gc.window() as ws:
        await ws.send_json({"type": "options", "agent": "codex"})
        options = settings_by_id((await receive(ws, of("options", agent="codex")))["options"])
        assert list(options) == ["model", "effort", "mode"] and options["mode"]["value"] == "agent-full-access"
        assert [c["value"] for c in options["mode"]["choices"]] == [
            "read-only", "workspace-write", "agent", "agent-full-access"]
        await ws.send_json({"type": "new", "ref": "a", "agent": "codex", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#mode", "options": {"mode": "read-only", "model": "fake-small"}})
        session = (await receive(ws, of("started", ref="a")))["session"]
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert result["reply"] == "mode read-only" and result["mode"] == "ask"
    assert gc.calls("new_session")[-1]["options"] == {"model": "fake-small"}


async def test_the_window_is_told_what_it_cannot_do(gc):
    session = (await gc.start_session("#sleep 20"))["session"]
    async with gc.window() as ws:
        await ws.send_json({"type": "send", "session": session, "message": "more"})
        assert (await receive(ws, of("error", re="send")))["code"] == "conflict"
        await ws.send_json({"type": "open", "session": "claude:nope"})
        assert (await receive(ws, of("error", re="open")))["code"] == "not_found"
        await ws.send_json({"type": "new", "ref": "x", "agent": "codex", "cwd": "/", "message": "hi",
                            "mode": "auto"})
        refused = await receive(ws, of("error", re="new"))
        assert refused["code"] == "no_secret" and "OPENAI_API_KEY" in refused["message"]
        await ws.send_json({"type": "unknown"})
        await ws.send_json({"type": "stop", "session": session})
        await receive(ws, lambda m: m.get("type") == "sessions" and m["sessions"][0]["state"] == "idle")


async def test_the_windows_page_of_history_and_earlier_pages(gc):
    session = None
    for n in range(1, 23):
        session = (await gc.turn(f"m{n}", session))["session"]
    async with gc.window() as ws:
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history"))
        assert [t["turn"] for t in history["turns"]] == list(range(3, 23)) and history["more"] == 2
        await ws.send_json({"type": "open", "session": session, "before": 3})
        earlier = await receive(ws, of("history"))
        assert [t["turn"] for t in earlier["turns"]] == [1, 2] and earlier["more"] == 0


# ─── codex ──────────────────────────────────────────────────────────────────

async def test_codex_signs_in_with_its_key_and_uses_its_own_modes(gc):
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET, OPENAI_API_KEY=SECRET + "-openai")
    await gc.allow("codex:OPENAI_API_KEY")
    result = await gc.turn("#mode", None, "--agent", "codex")
    assert result["session"].startswith("codex:") and result["reply"] == "mode agent-full-access"
    (signed,) = gc.calls("authenticate")
    assert signed["method"] == "api-key" and os.path.basename(signed["codex"]) == "codex-in-memory"


# ─── staying on ─────────────────────────────────────────────────────────────

async def test_activity_is_a_person_or_a_waiter_never_a_watcher(gc, stamps):
    session = (await gc.turn("first"))["session"]
    stamps.reset()
    await gc.ok("list")
    await gc.ok("read", "--session", session)
    await gc.ok("send", "--session", session, "--", "an agent's message")
    assert not stamps.stamped, "gc-agent's calls other than wait are not activity"
    await gc.ok("wait", "--session", session, "--timeout", "10")
    assert stamps.stamped, "waiting is"
    stamps.reset()
    async with gc.window() as ws:
        await receive(ws, of("sessions"))
        await ws.send_json({"type": "open", "session": session})
        await receive(ws, of("history"))
        await ws.send_json({"type": "mode", "session": session, "mode": "ask"})
        await ws.send_json({"type": "close", "session": session})
        await ws.send_json({"type": "mode", "session": session, "mode": "auto"})
        await receive(ws, lambda m: m.get("type") == "sessions" and m["sessions"][0]["mode"] == "auto")
        assert not stamps.stamped, "connecting, opening, closing and the mode are not"
        for message in ({"type": "send", "session": session, "message": "hi"},
                        {"type": "stop", "session": session},
                        {"type": "answer", "session": session, "id": "gone", "option": "allow"},
                        {"type": "new", "ref": "n", "agent": "claude", "cwd": "/", "message": "x", "mode": "auto"}):
            stamps.reset()
            await ws.send_json(message)
            await eventually(lambda: stamps.stamped)


async def test_a_person_typing_in_a_window_stamps_and_nothing_else_happens(gc, stamps):
    """The window sends `activity` while a person types a message not sent yet (only on input, only while it is
    visible, at most every 30 s): that is use, as a keystroke in the terminal is. It is answered with nothing."""
    session = (await gc.turn("first"))["session"]
    async with gc.window() as ws:
        await receive(ws, of("sessions"))
        await ws.send_json({"type": "open", "session": session})
        await receive(ws, of("history"))
        stamps.reset()
        await ws.send_json({"type": "activity"})
        await eventually(lambda: stamps.stamped)
        # Nothing is said back: the next thing the window hears is the answer to what it asks next.
        await ws.send_json({"type": "folders"})
        assert (await receive(ws, lambda m: True))["type"] == "folders"
    assert len(gc.calls("prompt")) == 1, "it starts no turn"


async def test_wait_stamps_every_30_seconds(gc, stamps, monkeypatch):
    from gcd import gcagent

    session = (await gc.start_session("#sleep 20"))["session"]
    stamps.reset()
    touched = []
    monkeypatch.setattr(gcagent, "WAIT_STAMP_EVERY", 0.2)
    monkeypatch.setattr(activity, "touch", lambda: touched.append(time.monotonic()))
    code = await asyncio.to_thread(gcagent.main, ["wait", "--session", session, "--timeout", "1"])
    assert code == 0 and 5 <= len(touched) <= 7
    await gc.ok("stop", "--session", session)


async def test_gc_run_status_counts_working_turns(gc):
    async def status() -> dict:
        code, out, _ = await gc.command([*GC_RUN, "status"])
        assert code == 0
        return json.loads(out)

    idle = await status()
    assert idle["agents"] == {"working": 0} and idle["daemons"]["agents"] is True
    session = (await gc.start_session("#sleep 20"))["session"]
    other = (await gc.start_session("#sleep 20"))["session"]
    assert (await status())["agents"] == {"working": 2}
    await gc.ok("stop", "--session", session)
    assert (await status())["agents"] == {"working": 1}
    await gc.ok("stop", "--session", other)
    await gc.stop()
    down = await status()
    assert down["agents"] == {"working": 0} and down["daemons"]["agents"] is False
    assert gc.port not in down["ports"]


# ─── adapters ───────────────────────────────────────────────────────────────

async def test_an_adapter_is_kept_between_turns_and_stopped_when_idle(gc, monkeypatch):
    monkeypatch.setattr(agents, "TICK", 0.05)
    monkeypatch.setenv("GC_AGENTS_IDLE_S", "0.5")
    await gc.stop()
    await gc.start()
    session = (await gc.turn("#pid"))["session"]
    starts = lambda: [c for c in gc.calls("start") if c["flavor"] == "claude"]  # noqa: E731
    assert (await gc.turn("#pid", session))["turn"] == 2 and len(starts()) == 1
    async with gc.window():
        await asyncio.sleep(1.0)
        assert gc.hub.adapters["claude"].alive, "not while a window is attached"
    await eventually(lambda: not gc.hub.adapters["claude"].alive, timeout=5)
    result = await gc.turn("#pid", session)
    assert result["turn"] == 3 and len(starts()) == 2
    assert [c["session"] for c in gc.calls("resume_session")] == [session.split(":", 1)[1]]


async def test_an_adapter_without_resume_is_loaded_and_its_replay_not_journaled_twice(gc, monkeypatch):
    monkeypatch.setenv("FAKE_ACP_NO_RESUME", "1")
    session = (await gc.turn("#say one"))["session"]
    await gc.hub.adapters["claude"].stop()
    result = await gc.turn("#say two", session)
    assert result["reply"] == "two" and len(gc.calls("load_session")) == 1
    overview = await gc.ok("read", "--session", session)
    assert [t["reply"] for t in overview["turns"]] == ["one", "two"]
    assert overview["turns"][1]["did"]["steps"] == 1


# ─── who may ask ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("headers", [{"Origin": "https://page.example"}, {"Host": "agents-abc.example.dev"},
                                     {"Host": "127.0.0.1:1"}])
async def test_a_page_or_a_foreign_host_is_refused(gc, headers):
    async with gc.http.post(f"http://127.0.0.1:{gc.port}/v1/list", json={}, headers=headers) as response:
        assert response.status == 403
    with pytest.raises(aiohttp.WSServerHandshakeError) as refused:
        async with gc.window(headers=headers):
            pass
    assert refused.value.status == 403


async def test_localhost_is_its_own_name(gc):
    async with gc.http.get(f"http://localhost:{gc.port}/v1/working") as response:
        assert response.status == 200 and await response.json() == {"working": 0}


# ─── the journal ────────────────────────────────────────────────────────────

def test_a_session_id_never_names_a_path(machine):
    record = journal.Journal("claude", "../../etc/x.y", "/workspace", "t")
    record.create()
    assert os.path.dirname(record.path) == str(machine / "agents" / "claude")
    assert [j.session_id for j in journal.load_all()] == ["../../etc/x.y"]


def test_what_is_kept_of_one_output_is_bounded(machine):
    record = journal.Journal("claude", "s1", "/workspace")
    turn = record.start_turn("tools", "m")
    step = record.new_step(turn, "execute", "Run x", "ok")
    step.set("output", "z" * (journal.MAX_BODY + 10))
    record.end_turn(turn, "end_turn")
    again = journal.Journal.load(record.path)
    kept = again.body(again.turns[0].steps[0], "output")
    assert kept.startswith("z" * 100) and kept.endswith(journal.CUT_NOTE)
    assert len(kept) == journal.MAX_BODY + len(journal.CUT_NOTE)
