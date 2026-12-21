"""
gcd.signin: what each coding agent signs in with, and a person signing one in from the Agents window.

An agent runs on one of two things, never on a mix:

  its plan     Claude Code: the CLAUDE_CODE_OAUTH_TOKEN secret. Codex and Antigravity: a login made in this
               machine, in the file the harness keeps it in, so a terminal's `codex` and `agy` share it.
  an API key   the secret that is its provider's key, only while its owner lets this agent use it
               (agent-keys.json, written by `gc-run allow-keys`; no file: none). It is then used in place of
               the plan, and the plan's login stays as it was.

A key an agent may not use is taken out of its adapter's environment. Another provider's keys stay: a project's
tests may need them.

A login is one of two flows. `device`: the adapter gives a link and a one-time code, and waits for the person to
finish in their browser. `paste`: the harness's own command prints a link, and takes the code the person brings
back. Links, codes and tokens are shown to the sandbox's owner and are never logged, journaled or in an error.
"""
import asyncio
import base64
import contextlib
import fcntl
import json
import logging
import os
import pty
import re
import shutil
import signal
import struct
import termios
import time
from typing import Callable, NamedTuple, Optional
from urllib.parse import urlsplit

from .gcrun import read_allowed_keys, read_secrets

log = logging.getLogger("gcd.signin")

LOGIN_SECONDS = 15 * 60    # a login nobody finishes is given up
LOGOUT_TIMEOUT = 20.0
CODE_MAX = 4096            # a pasted code, or the whole address it came in
DEVICE_CODE = re.compile(r"\b[A-Z0-9]{4,6}-[A-Z0-9]{4,6}\b")
LINK = re.compile(r"(https://[^\s\x1b\x07]+)(?=[\s\x1b\x07])")
ANSI = re.compile(r"\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")


class Agent(NamedTuple):
    name: str
    title: str
    command: str                          # the adapter, as shell words: found on PATH
    plan: "tuple[str, ...]"               # secrets that are its plan's credential
    key: str                              # the secret that is its provider's API key
    withheld: "tuple[str, ...]"           # every variable its harness would take as a key of its own
    key_method: Optional[str]             # the ACP auth method that takes the key, when it needs one
    login: Optional[str]                  # how a person signs it in here: "device", "paste" or None
    login_method: Optional[str]           # the ACP auth method of a "device" login
    login_command: "tuple[str, ...]"      # the command of a "paste" login
    logout_command: "tuple[str, ...]"
    link_host: Optional[str]              # the only host a login's link may be on
    account: str                          # what its plan is called
    modes: "dict[str, tuple[str, ...]]"   # our mode -> the agent's mode ids, the first it has
    failure: "Optional[re.Pattern]" = None   # how it says, as a message, that its turn failed

    @property
    def secrets(self) -> "tuple[str, ...]":
        return (*self.plan, self.key)


# Adding a coding agent is installing its adapter in the image and naming it here.
AGENTS = {agent.name: agent for agent in (
    Agent("claude", "Claude Code", "claude-agent-acp",
          plan=("CLAUDE_CODE_OAUTH_TOKEN",), key="ANTHROPIC_API_KEY",
          withheld=("ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN"), key_method=None,
          login=None, login_method=None, login_command=(), logout_command=(), link_host=None, account="Claude",
          modes={"auto": ("bypassPermissions",), "ask": ("default",)}),
    # Codex's modes are its approval presets: `agent-full-access` runs everything without asking; the one it
    # starts in, `agent`, decides for itself what to ask about.
    Agent("codex", "Codex", "codex-acp",
          plan=(), key="OPENAI_API_KEY", withheld=("OPENAI_API_KEY", "CODEX_API_KEY"), key_method="api-key",
          login="device", login_method="chat-gpt-device-code", login_command=(),
          logout_command=("codex", "logout"), link_host="auth.openai.com", account="ChatGPT",
          modes={"auto": ("agent-full-access",), "ask": ("workspace-write", "read-only")}),
    # Antigravity has no mode that runs everything when it serves ACP: `auto` is then this daemon's (`with_auto`
    # in agents.py), which allows each request.
    Agent("antigravity", "Antigravity", "agy acp",
          plan=(), key="GEMINI_API_KEY", withheld=("GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTIGRAVITY_API_KEY"),
          key_method="gemini-api-key",
          login="paste", login_method=None, login_command=("agy", "login", "--no-browser"),
          logout_command=("agy", "logout"), link_host="accounts.google.com", account="Google",
          modes={"auto": ("auto",), "ask": ("default", "accept-edits", "plan")},
          failure=re.compile(r"(?:^|\n)\s*⚠\s*agent executor error:\s*(.+)", re.DOTALL)),
)}


# ─── what an agent signs in with ────────────────────────────────────────────

class Credentials(NamedTuple):
    using: Optional[str]                  # "api_key", "plan" or None: not signed in
    secrets: "dict[str, str]"             # the machine's secrets this agent's adapter gets
    unset: "tuple[str, ...]"              # variables it must not have, wherever they came from


def _home() -> str:
    return os.environ.get("HOME") or "/root"


def login_files(agent: Agent) -> "tuple[str, ...]":
    """Where the agent's harness keeps a login made in this machine: any one of them is a login."""
    if agent.name == "codex":
        return (os.path.join(os.environ.get("CODEX_HOME") or os.path.join(_home(), ".codex"), "auth.json"),)
    if agent.name == "antigravity":   # which of the two `agy` writes depends on the Google account
        kept = os.path.join(_home(), ".gemini", "antigravity-cli", "antigravity-oauth-token")
        return (f"{kept}-unified", kept)
    return ()


def _login(agent: Agent) -> "dict | None":
    """The login in the agent's files, or None. A key in it (`codex login --with-api-key`) is not a plan."""
    for path in login_files(agent):
        found = _login_in(agent, path)
        if found is not None:
            return found
    return None


def _login_in(agent: Agent, path: str) -> "dict | None":
    try:
        with open(path, errors="replace") as f:
            text = f.read()
    except OSError:
        return None
    if agent.name == "antigravity":   # its own format: that it is there is all there is to know
        return {"kept": True} if text.strip() else None
    try:
        found = json.loads(text)
    except ValueError:
        return None
    if not isinstance(found, dict):
        return None
    return found if found.get("tokens") else None


def account(agent: Agent) -> str:
    """What the plan is called: "ChatGPT Plus" when the login says which, else its provider's name."""
    if agent.name == "codex":
        try:
            payload = _login(agent)["tokens"]["id_token"].split(".")[1]
            claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
            plan = claims["https://api.openai.com/auth"]["chatgpt_plan_type"]
        except (TypeError, KeyError, IndexError, AttributeError, ValueError):
            return agent.account
        if isinstance(plan, str) and re.fullmatch(r"[A-Za-z]{1,20}", plan):
            return f"{agent.account} {plan.title()}"
    return agent.account


def credentials(agent: Agent) -> Credentials:
    """The one place that decides what an agent runs on."""
    secrets = read_secrets()
    have = {**os.environ, **secrets}
    if agent.key in read_allowed_keys().get(agent.name, ()) and have.get(agent.key):
        # The key alone: a harness given both picks one by rules of its own.
        unset = (*agent.plan, *(name for name in agent.withheld if name != agent.key))
        using = "api_key"
    else:
        unset = agent.withheld
        using = "plan" if any(have.get(name) for name in agent.plan) or _login(agent) else None
    return Credentials(using, {name: value for name, value in secrets.items() if name not in unset}, unset)


def environment(agent: Agent, found: Credentials) -> "dict[str, str]":
    """What the agent's adapter is started with: this daemon's environment, its secrets, and what its harness
    needs to be told."""
    env = {name: value for name, value in {**os.environ, **found.secrets}.items() if name not in found.unset}
    env.setdefault("HOME", "/root")
    if agent.name == "claude":
        executable = shutil.which("claude")
        if executable:
            env["CLAUDE_CODE_EXECUTABLE"] = executable
    if agent.name == "codex" and found.using == "api_key":
        # Signing in with the key would write it over the plan's login: this codex keeps it in memory.
        env["CODEX_PATH"] = os.path.join(os.path.dirname(os.path.abspath(__file__)), "codex-in-memory")
    return env


REFUSED = re.compile(r"\b401\b|unauthori[sz]ed|unauthenticated|invalid_grant|not signed in|not logged in|"
                     r"(?:token|session|credentials?|sign-in|login)\b.{0,30}\b(?:expired|revoked|invalidated)", re.IGNORECASE)


def refused(error: str) -> bool:
    """Whether an error is the provider refusing what the agent signed in with."""
    return REFUSED.search(error) is not None


def why_not(agent: Agent) -> str:
    """What to do about an agent that is not signed in."""
    held = bool({**os.environ, **read_secrets()}.get(agent.key))
    key = f"let it use their stored {agent.key}" if held else f"store {agent.key} and let it use that"
    if agent.login is None:
        return (f"{agent.title} is not signed in on this machine. Its owner can store their plan's "
                f"{' or '.join(agent.plan)} secret, or in the Agents window {key}")
    return (f"{agent.title} is not connected on this machine. In the Agents window its owner can connect "
            f"{agent.account}, or {key}")


# ─── a login ────────────────────────────────────────────────────────────────

class LoginFailed(Exception):
    """Said to the person as it is."""


def good_link(agent: Agent, link: object) -> bool:
    """Whether a link is one to open: https, on the agent's provider's own sign-in host, and nothing else."""
    if not isinstance(link, str) or len(link) > 8192 or re.search(r"[\s\x00-\x1f\\]", link):
        return False
    try:
        parts = urlsplit(link)
        return parts.scheme == "https" and parts.netloc == agent.link_host
    except ValueError:
        return False


class Login:
    """A person signing an agent in. `state` is starting, waiting (for them to finish in their browser), code
    (for the code they bring back), checking or failed."""

    def __init__(self, agent: Agent, changed: "Callable[[], None]"):
        self.agent = agent
        self.state = "starting"
        self.link: "str | None" = None
        self.code: "str | None" = None
        self.error: "str | None" = None
        self.until = time.time() + LOGIN_SECONDS
        self.task: "asyncio.Task | None" = None
        self._changed = changed
        self._pasted: "asyncio.Future[str] | None" = None

    def describe(self, owner: bool) -> dict:
        """What a window is told: only the owner's gets the link and the code."""
        return {"state": self.state, "link": self.link if owner else None, "code": self.code if owner else None,
                "error": self.error if owner else None, "until": int(self.until)}

    def to(self, state: str, *, link: "str | None" = None, code: "str | None" = None,
           error: "str | None" = None) -> None:
        self.state, self.link, self.code, self.error = state, link, code, error
        self._changed()

    def offer(self, state: str, link: object, code: "str | None" = None) -> None:
        if not good_link(self.agent, link):
            raise LoginFailed(f"{self.agent.title} gave a sign-in page that is not {self.agent.account}'s")
        self.to(state, link=link, code=code)

    def paste(self, code: str) -> bool:
        """The code a person brought back; False when none is waited for."""
        if self._pasted is None or self._pasted.done():
            return False
        self._pasted.set_result(code)
        return True

    async def pasted(self) -> str:
        self._pasted = asyncio.get_running_loop().create_future()
        try:
            return await self._pasted
        finally:
            self._pasted = None


async def device_login(login: Login, argv: "list[str]") -> None:
    """The adapter's own login, in a process of its own: a turn in progress goes on in the other one."""
    import acp
    from acp.schema import (AcceptElicitationResponse, ClientCapabilities, DeclineElicitationResponse,
                            ElicitationCapabilities, ElicitationFormCapabilities, ElicitationUrlCapabilities,
                            Implementation)

    agent = login.agent
    refused: "asyncio.Future" = asyncio.get_running_loop().create_future()

    class Client:
        def on_connect(self, conn) -> None:
            pass

        async def create_elicitation(self, message, mode, **kwargs):
            link = getattr(mode, "url", None)   # what it asks with is told by its type: a form has none
            code = DEVICE_CODE.search(str(message or ""))
            if link is None or code is None:
                return DeclineElicitationResponse(action="decline")
            try:
                login.offer("waiting", str(link), code.group())
            except LoginFailed as failed:
                if not refused.done():
                    refused.set_exception(failed)
                return DeclineElicitationResponse(action="decline")
            return AcceptElicitationResponse(action="accept")

        async def complete_elicitation(self, elicitation_id, **kwargs) -> None:
            pass

        async def auth_status_update(self, state, accounts=None, **kwargs) -> None:
            pass

        async def session_update(self, session_id, update, **kwargs) -> None:
            pass

        async def request_permission(self, session_id, tool_call, options, **kwargs):
            raise acp.RequestError.method_not_found("session/request_permission")

        async def ext_notification(self, method, params) -> None:
            pass

        async def ext_method(self, method, params):
            raise acp.RequestError.method_not_found(method)

    found = credentials(agent)
    env = environment(agent, found._replace(using=None))
    for name in agent.withheld:
        env.pop(name, None)
    # Its stderr is not kept: a harness may print the code there.
    async with acp.spawn_agent_process(
            Client(), argv[0], *argv[1:], env=env, use_unstable_protocol=True,
            transport_kwargs={"stderr": asyncio.subprocess.DEVNULL}) as (conn, _):
        answer = await conn.initialize(
            protocol_version=acp.PROTOCOL_VERSION,
            client_capabilities=ClientCapabilities(elicitation=ElicitationCapabilities(
                form=ElicitationFormCapabilities(), url=ElicitationUrlCapabilities())),
            client_info=Implementation(name="gc-agents", version="1"))
        offered = {getattr(method, "id", None) or getattr(getattr(method, "root", None), "id", None)
                   for method in answer.auth_methods or []}
        if agent.login_method not in offered:
            raise LoginFailed(f"{agent.title} in this image has no {agent.account} login")
        signing = asyncio.ensure_future(conn.authenticate(method_id=agent.login_method))
        try:
            await asyncio.wait({signing, refused}, return_when=asyncio.FIRST_COMPLETED)
            if refused.done():
                refused.result()
            await signing
        finally:
            signing.cancel()
            if not refused.done():
                refused.cancel()
            await asyncio.gather(signing, return_exceptions=True)


class _Terminal:
    """A command on a terminal of its own, as its login needs, and what it printed."""

    def __init__(self):
        self.text = ""
        self.proc: "asyncio.subprocess.Process | None" = None
        self._fd = -1
        self._more = asyncio.Event()

    async def start(self, argv: "list[str]", env: "dict[str, str]") -> None:
        self._fd, slave = pty.openpty()
        try:
            # Wide, so that a link is one line.
            fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 8000, 0, 0))
            os.set_blocking(self._fd, False)
            self.proc = await asyncio.create_subprocess_exec(
                *argv, stdin=slave, stdout=slave, stderr=slave, env={**env, "TERM": "dumb"}, start_new_session=True)
        finally:
            os.close(slave)
        asyncio.get_running_loop().add_reader(self._fd, self._read)

    def _read(self) -> None:
        try:
            data = os.read(self._fd, 65536)
        except BlockingIOError:
            return
        except OSError:   # the other end is closed
            data = b""
        if data:
            self.text = (self.text + data.decode(errors="replace"))[-262144:]
        else:
            asyncio.get_running_loop().remove_reader(self._fd)
        self._more.set()

    async def until(self, pattern: "re.Pattern") -> "re.Match | None":
        """The first match in what it prints; None when it ended without one."""
        while True:
            found = pattern.search(ANSI.sub("", self.text))
            if found or self.proc.returncode is not None:
                return found
            self._more.clear()
            ended = asyncio.ensure_future(self.proc.wait())
            more = asyncio.ensure_future(self._more.wait())
            await asyncio.wait({ended, more}, return_when=asyncio.FIRST_COMPLETED)
            more.cancel()
            if ended.done():
                await asyncio.sleep(0.05)   # its last words
            else:
                ended.cancel()

    def type(self, text: str) -> None:
        data = text.encode()
        while data:
            data = data[os.write(self._fd, data[:1024]):]

    async def close(self) -> None:
        if self.proc is not None and self.proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                os.killpg(self.proc.pid, signal.SIGKILL)
            await self.proc.wait()
        if self._fd >= 0:
            asyncio.get_running_loop().remove_reader(self._fd)
            os.close(self._fd)
            self._fd = -1


async def paste_login(login: Login, argv: "list[str]") -> None:
    """The harness's own login command, on a terminal: its link shown, the person's code typed in."""
    agent = login.agent
    env = environment(agent, credentials(agent)._replace(using=None))
    for name in agent.withheld:
        env.pop(name, None)
    terminal = _Terminal()
    try:
        await terminal.start(argv, env)
        link = await terminal.until(LINK)
        if link is None:
            raise LoginFailed(f"{agent.title} did not start a sign-in")
        login.offer("code", link.group(1))
        code = await login.pasted()
        login.to("checking")
        terminal.text = ""
        terminal.type(code + "\r")
        if await asyncio.wait_for(terminal.proc.wait(), 90) != 0:
            raise LoginFailed(f"{agent.account} did not accept that code. Connect again for a new one: each works once")
    except asyncio.TimeoutError:
        raise LoginFailed(f"{agent.account} did not answer. Connect again") from None
    finally:
        await terminal.close()


async def run(login: Login, argv: "list[str]", explain: "Callable[[BaseException], str]") -> bool:
    """The whole login; True once the agent is signed in. A failure is left in `login` for the person to read."""
    agent = login.agent
    flow = device_login if agent.login == "device" else paste_login
    try:
        async with asyncio.timeout(max(login.until - time.time(), 0)):
            await flow(login, argv)
        if _login(agent) is None:
            raise LoginFailed(f"{agent.title} did not keep the sign-in")
        log.info("%s: connected", agent.name)
        return True
    except asyncio.CancelledError:
        raise
    except LoginFailed as failed:
        error = str(failed)
    except TimeoutError:
        error = "Nobody finished signing in within 15 minutes. Connect again"
    except Exception as exc:
        error = DEVICE_CODE.sub("***", LINK.sub("a link", explain(exc) + " ").strip())
    log.info("%s: not connected", agent.name)
    login.to("failed", error=error)
    return False


async def logout(agent: Agent) -> None:
    """Sign the agent out: with its harness's own command, which also tells the provider, and then for certain."""
    found = shutil.which(agent.logout_command[0]) if agent.logout_command else None
    if found:
        env = environment(agent, credentials(agent)._replace(using=None))
        try:
            proc = await asyncio.create_subprocess_exec(
                found, *agent.logout_command[1:], env=env, stdin=asyncio.subprocess.DEVNULL,
                stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.DEVNULL, start_new_session=True)
            try:
                await asyncio.wait_for(proc.wait(), LOGOUT_TIMEOUT)
            except asyncio.TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    os.killpg(proc.pid, signal.SIGKILL)
                await proc.wait()
        except OSError as exc:
            log.warning("%s: its logout did not run: %s", agent.name, type(exc).__name__)
    for path in login_files(agent):
        with contextlib.suppress(FileNotFoundError):
            os.unlink(path)
    log.info("%s: disconnected", agent.name)
