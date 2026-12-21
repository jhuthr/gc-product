"""
What each coding agent signs in with (signin.py): which of its owner's keys reach it, and the logins a person
makes from the Agents window, against the fake agent's versions of them.
"""
import base64
import json
import logging
import os
import stat

import pytest

from gcd import agents, gcrun, journal, signin
from helpers import eventually
from test_agents import SECRET, event, gc, of, receive, settings_by_id  # noqa: F401 (gc is a fixture)

OWN_KEYS = {"claude": "ANTHROPIC_API_KEY", "codex": "OPENAI_API_KEY", "antigravity": "GEMINI_API_KEY"}
ALL_KEYS = {name: f"{SECRET}-{name.lower()}" for name in OWN_KEYS.values()}
CODE = "FAKE-C0DE1"                    # the fake device login's
PASTED = "4/fake-code-that-is-pasted"  # what the fake Google login takes


def login_path(agent: str) -> str:
    return signin.login_files(signin.AGENTS[agent])[0]


def keep_login(agent: str, **login) -> None:
    os.makedirs(os.path.dirname(login_path(agent)), exist_ok=True)
    with open(login_path(agent), "w") as f:
        json.dump(login or {"tokens": {"id_token": "x"}}, f)


def id_token(plan: str) -> str:
    claims = {"https://api.openai.com/auth": {"chatgpt_plan_type": plan}}
    return "h." + base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip("=") + ".s"


async def auth_of(ws, agent: str, predicate=lambda auth: True) -> dict:
    """The agent's sign-in, from the next `agents` message in which *predicate* holds of it."""
    def found(message):
        return message.get("type") == "agents" and predicate(
            next(a for a in message["agents"] if a["name"] == agent)["auth"])
    message = await receive(ws, found, timeout=8)
    return next(a for a in message["agents"] if a["name"] == agent)["auth"]


def connecting(state: str):
    return lambda auth: auth["connecting"] is not None and auth["connecting"]["state"] == state


@pytest.fixture
def approve(monkeypatch, tmp_path):
    """The person finishing the device login in their browser: approve("ok"), or why it fails."""
    path = tmp_path / "answer"
    monkeypatch.setenv("FAKE_LOGIN_ANSWER", str(path))
    return path.write_text


@pytest.fixture(autouse=True)
def google_code(monkeypatch):
    monkeypatch.setenv("FAKE_LOGIN_CODE", PASTED)


# ─── API keys ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("agent", list(OWN_KEYS))
async def test_a_stored_key_reaches_an_agent_only_when_its_owner_lets_that_agent_use_it(gc, agent):
    keep_login("codex")
    keep_login("antigravity")
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET, **ALL_KEYS)
    seen = "\n".join(f"#env {name}" for name in ALL_KEYS)
    own, others = OWN_KEYS[agent], [name for name in ALL_KEYS if name != OWN_KEYS[agent]]

    def said(result) -> dict:
        return {name: f"{name}=set" in result["reply"] for name in ALL_KEYS}

    result = await gc.turn(seen, None, "--agent", agent)
    assert said(result) == {own: False, **{name: True for name in others}}, "another provider's key stays"
    assert gc.calls("authenticate") == []

    await gc.allow(*(f"{name}:{key}" for name, key in OWN_KEYS.items() if name != agent))
    result = await gc.turn(seen, result["session"])
    assert said(result)[own] is False, "another agent's switch is not this one's"

    await gc.allow(f"{agent}:{own}")
    result = await gc.turn(seen, result["session"])
    assert said(result)[own] is True

    await gc.allow()
    result = await gc.turn(seen, result["session"])
    assert said(result)[own] is False, "a key taken back is gone from the next turn"
    assert result["ended"] == "end_turn", "the plan is used again"


@pytest.mark.parametrize("agent", list(OWN_KEYS))
async def test_a_key_that_is_only_stored_signs_nobody_in(gc, agent):
    gc.secrets(**ALL_KEYS)
    err = await gc.refused(5, "start", "--agent", agent, "--", "hello")
    assert f"let it use their stored {OWN_KEYS[agent]}" in err
    await gc.allow(f"{agent}:{OWN_KEYS[agent]}")
    assert (await gc.turn("hello", None, "--agent", agent))["ended"] == "end_turn"


async def test_claude_runs_on_its_plan_or_its_key_and_never_has_both(gc):
    gc.secrets(CLAUDE_CODE_OAUTH_TOKEN=SECRET, ANTHROPIC_API_KEY=SECRET, ANTHROPIC_AUTH_TOKEN=SECRET)
    asked = "#env CLAUDE_CODE_OAUTH_TOKEN\n#env ANTHROPIC_API_KEY\n#env ANTHROPIC_AUTH_TOKEN"
    plan = await gc.turn(asked)
    assert plan["reply"].split() == ["CLAUDE_CODE_OAUTH_TOKEN=setANTHROPIC_API_KEY=unsetANTHROPIC_AUTH_TOKEN=unset"]
    await gc.allow("claude:ANTHROPIC_API_KEY")
    key = await gc.turn(asked, plan["session"])
    assert key["reply"].split() == ["CLAUDE_CODE_OAUTH_TOKEN=unsetANTHROPIC_API_KEY=setANTHROPIC_AUTH_TOKEN=unset"]


async def test_a_key_in_the_daemons_own_environment_is_withheld_too(gc, monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", SECRET)
    assert (await gc.turn("#env ANTHROPIC_API_KEY"))["reply"] == "ANTHROPIC_API_KEY=unset"


@pytest.mark.parametrize("written", ["", "not json", "[]", '{"codex": "OPENAI_API_KEY"}', '{"codex": null}'])
async def test_an_unreadable_choice_allows_no_key(gc, machine, written):
    gc.secrets(**ALL_KEYS)
    (machine / "agent-keys.json").write_text(written)
    await gc.refused(5, "start", "--agent", "codex", "--", "hello")


async def test_a_key_used_by_codex_leaves_the_plans_login_as_it_was(gc):
    keep_login("codex")
    before = open(login_path("codex")).read()
    gc.secrets(OPENAI_API_KEY=SECRET)
    await gc.allow("codex:OPENAI_API_KEY")
    session = (await gc.turn("hello", None, "--agent", "codex"))["session"]
    (signed,) = gc.calls("authenticate")
    assert signed["method"] == "api-key" and os.access(signed["codex"], os.X_OK)
    assert open(login_path("codex")).read() == before
    await gc.allow()
    assert (await gc.turn("hello", session))["ended"] == "end_turn"
    assert len(gc.calls("authenticate")) == 1, "the plan's login needs no call"


async def test_an_api_key_in_codexs_login_file_is_not_a_plan(gc):
    keep_login("codex", OPENAI_API_KEY="sk-from-a-terminal", tokens=None)
    await gc.refused(5, "start", "--agent", "codex", "--", "hello")


# ─── connecting ChatGPT ─────────────────────────────────────────────────────

async def test_a_person_connects_codex_with_a_code(gc, approve, monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    monkeypatch.setenv("FAKE_LOGIN_ID_TOKEN", id_token("plus"))
    gc.secrets(**ALL_KEYS)
    async with gc.window(owner=True) as ws, gc.window() as other:
        first = await receive(ws, of("agents"))
        assert first["owner"] is True and (await receive(other, of("agents")))["owner"] is False
        auth = next(a for a in first["agents"] if a["name"] == "codex")["auth"]
        assert auth == {"using": None, "account": None, "expired": False, "login": "device", "provider": "ChatGPT",
                        "key": "OPENAI_API_KEY", "key_allowed": False, "connecting": None}
        await ws.send_json({"type": "connect", "agent": "codex"})
        waiting = (await auth_of(ws, "codex", connecting("waiting")))["connecting"]
        assert waiting["code"] == CODE and waiting["link"] == "https://auth.openai.com/codex/device"
        seen = (await auth_of(other, "codex", connecting("waiting")))["connecting"]
        assert seen["code"] is None and seen["link"] is None, "the code is the owner's alone"
        approve("ok")
        auth = await auth_of(ws, "codex", lambda auth: auth["using"] == "plan")
        assert auth["account"] == "ChatGPT Plus" and auth["connecting"] is None
    (signed,) = gc.calls("authenticate")
    assert "OPENAI_API_KEY" not in signed["keys"] and signed["codex"] is None
    assert (await gc.turn("hello", None, "--agent", "codex"))["ended"] == "end_turn"
    assert CODE not in caplog.text and "auth.openai.com" not in caplog.text


async def test_connecting_can_be_cancelled_and_begun_again(gc, approve):
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "codex"})
        await auth_of(ws, "codex", connecting("waiting"))
        await ws.send_json({"type": "connect_cancel", "agent": "codex"})
        assert (await auth_of(ws, "codex", lambda auth: auth["connecting"] is None))["using"] is None
        await ws.send_json({"type": "connect", "agent": "codex"})
        await auth_of(ws, "codex", connecting("waiting"))
        await ws.send_json({"type": "connect", "agent": "codex"})   # again, in place of that one
        await auth_of(ws, "codex", connecting("starting"))
        await auth_of(ws, "codex", connecting("waiting"))
        approve("ok")
        await auth_of(ws, "codex", lambda auth: auth["using"] == "plan")


async def test_a_login_that_fails_says_why_without_the_code(gc, approve):
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "codex"})
        await auth_of(ws, "codex", connecting("waiting"))
        approve(f"device code {CODE} was denied at https://auth.openai.com/x?code=1")
        failed = (await auth_of(ws, "codex", connecting("failed")))["connecting"]
        assert "was denied" in failed["error"] and CODE not in failed["error"] and "?code" not in failed["error"]
        assert failed["code"] is None and failed["link"] is None


async def test_a_login_nobody_finishes_is_given_up(gc, monkeypatch):
    monkeypatch.setattr(signin, "LOGIN_SECONDS", 1.5)
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "codex"})
        failed = (await auth_of(ws, "codex", connecting("failed")))["connecting"]
        assert "Nobody finished" in failed["error"]


@pytest.mark.parametrize("link", [
    "https://auth.openai.com.evil.example/codex/device", "https://evil.example/auth.openai.com",
    "http://auth.openai.com/codex/device", "https://auth.openai.com@evil.example/", "javascript:alert(1)",
    "https://auth.openai.com:8443/codex/device"])
async def test_a_link_to_anywhere_else_is_never_shown(gc, monkeypatch, link):
    monkeypatch.setenv("FAKE_LOGIN_LINK", link)
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "codex"})
        failed = (await auth_of(ws, "codex", connecting("failed")))["connecting"]
        assert "is not ChatGPT's" in failed["error"] and "evil" not in json.dumps(failed)
    assert not os.path.exists(login_path("codex"))


@pytest.mark.parametrize("link", [
    "https://auth.openai.com\\@evil.example/", "https://auth.openai.com/\nhttps://evil.example", "//auth.openai.com/",
    "https://AUTH.openai.com.", "https://[auth.openai.com", "", None, 7, "https://auth.openai.com/" + "x" * 8192])
def test_a_link_that_a_browser_could_read_otherwise_is_not_one(link):
    assert not signin.good_link(signin.AGENTS["codex"], link)
    assert signin.good_link(signin.AGENTS["codex"], "https://auth.openai.com/codex/device")


async def test_a_turn_goes_on_while_a_person_connects(gc, approve):
    gc.secrets(OPENAI_API_KEY=SECRET)
    await gc.allow("codex:OPENAI_API_KEY")
    session = (await gc.start_session("#sleep 3\n#say done", "--agent", "codex"))["session"]
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "codex"})
        await auth_of(ws, "codex", connecting("waiting"))
        approve("ok")
        await auth_of(ws, "codex", lambda auth: auth["connecting"] is None)
    result = await gc.ok("wait", "--session", session, "--timeout", "30")
    assert result["ended"] == "end_turn" and result["reply"] == "done"


# ─── connecting Google ──────────────────────────────────────────────────────

async def test_a_person_connects_antigravity_by_pasting_a_code(gc, caplog):
    caplog.set_level(logging.DEBUG)
    gc.secrets(**ALL_KEYS)
    async with gc.window(owner=True) as ws, gc.window() as other:
        await ws.send_json({"type": "connect", "agent": "antigravity"})
        asked = (await auth_of(ws, "antigravity", connecting("code")))["connecting"]
        assert asked["link"].startswith("https://accounts.google.com/o/oauth2/auth?")
        assert asked["link"].endswith("s" * 300), "the whole link"
        assert (await auth_of(other, "antigravity", connecting("code")))["connecting"]["link"] is None
        await ws.send_json({"type": "connect_code", "agent": "antigravity", "code": f"  {PASTED}\n"})
        auth = await auth_of(ws, "antigravity", lambda auth: auth["using"] == "plan")
        assert auth["account"] == "Google" and auth["connecting"] is None
    (login,) = gc.calls("login")
    assert "GEMINI_API_KEY" not in login["keys"]
    assert (await gc.turn("hello", None, "--agent", "antigravity"))["ended"] == "end_turn"
    assert PASTED not in caplog.text and "accounts.google.com" not in caplog.text


async def test_a_wrong_code_fails_the_login_and_is_not_repeated(gc):
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "antigravity"})
        await auth_of(ws, "antigravity", connecting("code"))
        await ws.send_json({"type": "connect_code", "agent": "antigravity", "code": "4/wrong"})
        failed = (await auth_of(ws, "antigravity", connecting("failed")))["connecting"]
        assert "did not accept that code" in failed["error"] and "4/wrong" not in failed["error"]


@pytest.mark.parametrize("code", ["", "  ", "two\nlines", "esc\x1b[A", "x" * 4097, 7, None])
async def test_what_is_not_a_code_is_never_typed(gc, code):
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "antigravity"})
        await auth_of(ws, "antigravity", connecting("code"))
        await ws.send_json({"type": "connect_code", "agent": "antigravity", "code": code})
        assert (await receive(ws, of("error", re="connect_code")))["code"] == "invalid"


async def test_a_code_nobody_asked_for_is_refused(gc):
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect_code", "agent": "antigravity", "code": PASTED})
        refused = await receive(ws, of("error", re="connect_code"))
        assert refused["code"] == "not_found" and refused["agent"] == "antigravity"


# ─── who, and signing out ───────────────────────────────────────────────────

@pytest.mark.parametrize("kind", ["connect", "connect_code", "connect_cancel", "disconnect"])
async def test_only_the_owner_signs_an_agent_in_or_out(gc, kind):
    keep_login("codex")
    async with gc.window() as ws:
        await ws.send_json({"type": kind, "agent": "codex", "code": "x"})
        assert (await receive(ws, of("error", re=kind)))["code"] == "forbidden"
    assert os.path.exists(login_path("codex")) and gc.calls("authenticate") == []


@pytest.mark.parametrize("agent", ["codex", "antigravity"])
async def test_disconnecting_signs_the_agent_out(gc, agent):
    keep_login(agent)
    session = (await gc.turn("hello", None, "--agent", agent))["session"]
    async with gc.window(owner=True) as ws:
        assert (await auth_of(ws, agent))["using"] == "plan"
        await ws.send_json({"type": "disconnect", "agent": agent})
        await auth_of(ws, agent, lambda auth: auth["using"] is None)
    assert len(gc.calls("logout")) == 1 and not os.path.exists(login_path(agent))
    await gc.refused(5, "send", "--session", session, "--", "again")


async def test_an_agent_at_work_on_its_plan_is_not_signed_out(gc):
    keep_login("codex")
    session = (await gc.start_session("#sleep 20", "--agent", "codex"))["session"]
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "disconnect", "agent": "codex"})
        assert (await receive(ws, of("error", re="disconnect")))["code"] == "conflict"
    assert os.path.exists(login_path("codex"))
    await gc.ok("stop", "--session", session)


async def test_claude_has_no_login_here(gc):
    async with gc.window(owner=True) as ws:
        for kind in ("connect", "disconnect"):
            await ws.send_json({"type": kind, "agent": "claude"})
            assert "CLAUDE_CODE_OAUTH_TOKEN" in (await receive(ws, of("error", re=kind)))["message"] \
                or kind == "disconnect"
        await ws.send_json({"type": "connect", "agent": ["codex"]})
        assert (await receive(ws, of("error", re="connect")))["code"] == "invalid"


async def test_a_login_no_longer_accepted_says_so_and_no_key_is_used_in_its_place(gc):
    keep_login("codex")
    gc.secrets(OPENAI_API_KEY=SECRET)
    async with gc.window(owner=True) as ws:
        result = await gc.turn("#auth", None, "--agent", "codex")
        assert result["ended"] == "error" and "ChatGPT sign-in is no longer accepted" in result["error"]
        assert (await auth_of(ws, "codex", lambda auth: auth["expired"]))["using"] == "plan"
    assert gc.calls("authenticate") == []
    again = await gc.turn("#error 401 Unauthorized: token expired", result["session"])
    assert "no longer accepted" in again["error"]
    limit = await gc.turn("#error You've hit your usage limit", result["session"])
    assert "usage limit" in limit["error"], "a limit is said as it is"


# ─── Antigravity's own ways ─────────────────────────────────────────────────

async def test_antigravitys_auto_is_ours_and_what_the_window_shows_is_what_happens(gc):
    keep_login("antigravity")
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "antigravity", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#ask"})
        session = (await receive(ws, of("started", ref="a")))["session"]
        result = await gc.ok("wait", "--session", session, "--timeout", "30")
        assert result["reply"] == "permission: allow" and result["mode"] == "auto"
        assert (await gc.turn("#mode", session))["reply"] == "mode default"
        await ws.send_json({"type": "open", "session": session})
        history = await receive(ws, of("history"))
        mode = settings_by_id(history["settings"]["options"])["mode"]
        assert mode["value"] == "auto" and [c["value"] for c in mode["choices"]] == [
            "auto", "default", "accept-edits", "plan"]

        await ws.send_json({"type": "set", "session": session, "option": "mode", "value": "plan"})
        shown = await receive(ws, lambda m: event("options")(m)
                              and settings_by_id(m["event"]["options"])["mode"]["value"] == "plan")
        assert settings_by_id(shown["event"]["options"])["mode"]["choices"][0]["value"] == "auto"
        assert (await gc.turn("#mode", session))["reply"] == "mode plan"
        await ws.send_json({"type": "set", "session": session, "option": "mode", "value": "auto"})
        await receive(ws, lambda m: event("options")(m)
                      and settings_by_id(m["event"]["options"])["mode"]["value"] == "auto")
        assert (await gc.turn("#mode", session))["reply"] == "mode default", "out of plan mode"
        assert (await gc.turn("#ask", session))["reply"] == "permission: allow"


async def test_antigravity_asks_when_it_is_told_to(gc):
    keep_login("antigravity")
    async with gc.window() as ws:
        await ws.send_json({"type": "new", "ref": "a", "agent": "antigravity", "cwd": os.environ["GC_WORKSPACE"],
                            "message": "#ask", "mode": "ask"})
        session = (await receive(ws, of("started", ref="a")))["session"]
    await eventually(lambda: gc.hub.sessions[session].asks)
    option = agents.mode_setting(gc.hub.sessions[session].options)
    assert option["value"] == "default"
    await gc.ok("stop", "--session", session)


async def test_a_failure_antigravity_only_says_ends_the_turn_as_one(gc):
    keep_login("antigravity")
    result = await gc.turn("#agyfail 402: prepayment credits are depleted", None, "--agent", "antigravity")
    assert result["ended"] == "error" and result["error"].startswith("402: prepayment credits")
    said = await gc.turn("#say all is well", result["session"])
    assert said["ended"] == "end_turn"


# ─── the machine's files ────────────────────────────────────────────────────

async def test_no_code_or_token_is_in_what_the_daemon_keeps(gc, approve, machine):
    async with gc.window(owner=True) as ws:
        await ws.send_json({"type": "connect", "agent": "codex"})
        await auth_of(ws, "codex", connecting("waiting"))
        approve("ok")
        await auth_of(ws, "codex", lambda auth: auth["using"] == "plan")
        await ws.send_json({"type": "connect", "agent": "antigravity"})
        await auth_of(ws, "antigravity", connecting("code"))
        await ws.send_json({"type": "connect_code", "agent": "antigravity", "code": PASTED})
        await auth_of(ws, "antigravity", lambda auth: auth["using"] == "plan")
    await gc.turn("hello", None, "--agent", "codex")
    await gc.turn("hello", None, "--agent", "antigravity")
    for folder, _, names in os.walk(machine):
        for name in names:
            kept = open(os.path.join(folder, name), errors="replace").read()
            assert CODE not in kept and PASTED not in kept, name


@pytest.mark.parametrize("agent", ["codex", "antigravity"])
def test_a_login_outlives_the_daemon(agent, machine, monkeypatch, tmp_path):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.delenv("CODEX_HOME", raising=False)
    for name in OWN_KEYS.values():
        monkeypatch.delenv(name, raising=False)
    assert signin.credentials(signin.AGENTS[agent]).using is None
    keep_login(agent)
    assert signin.credentials(signin.AGENTS[agent]).using == "plan"


@pytest.mark.parametrize("name", ["antigravity-oauth-token", "antigravity-oauth-token-unified"])
async def test_either_file_antigravity_keeps_a_login_in_is_one_and_goes_with_it(machine, monkeypatch, tmp_path, name):
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("PATH", str(tmp_path))   # no `agy` here: what is removed, this daemon removes
    for key in OWN_KEYS.values():
        monkeypatch.delenv(key, raising=False)
    agent = signin.AGENTS["antigravity"]
    folder = tmp_path / ".gemini" / "antigravity-cli"
    folder.mkdir(parents=True)
    (folder / name).write_text("{}")
    (folder / "antigravity-oauth-token-unified-session").touch()   # `agy` leaves it beside a login, empty
    assert signin.credentials(agent).using == "plan"

    await signin.logout(agent)
    assert signin.credentials(agent).using is None and not (folder / name).exists()


@pytest.mark.parametrize("token, account", [
    (id_token("plus"), "ChatGPT Plus"), (id_token("<b>"), "ChatGPT"), ("x", "ChatGPT"), (None, "ChatGPT")])
def test_what_the_plan_is_called(machine, monkeypatch, tmp_path, token, account):
    monkeypatch.setenv("CODEX_HOME", str(tmp_path / "codex"))
    keep_login("codex", tokens={"id_token": token})
    assert signin.account(signin.AGENTS["codex"]) == account
