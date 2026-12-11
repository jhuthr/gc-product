"""
mcp: the Playwright MCP server, for agents inside the machine and, through the
router, outside it.

    http://127.0.0.1:${BROWSER_MCP_PORT:-8931}/mcp    Streamable HTTP (/sse for older clients)

The port is the browser daemon's from the moment it starts, so an agent's
configuration can name it before anything runs. The server itself
(@playwright/mcp, a Node process of some 140 MB) is started by the first
request and pointed at the CDP forwarder (cdp_forwarder.py), which is the only
way to this machine's one Chromium: it can drive no other browser, and what it
does there is seen, shown in the windows and, when a person takes control,
refused. It is stopped when no client has been connected and nothing has been
asked of it for BROWSER_MCP_IDLE_S, and when Chromium exits; the next request
starts another. A client that keeps its stream open keeps its session: a
stream with nothing to say is sent a comment every STREAM_CHECK seconds, so
that every hop between here and the client learns when the client has gone.

While a person has taken control (held()), a tool that acts on a page is
answered here, with a message the agent can read, instead of being run. The
forwarder refuses the same one level down, for agents that speak CDP and for
whatever a tool does that this list does not know of.

Requests with an Origin header (a page in some browser) or a Host other than
this loopback address (DNS rebinding) are refused with 403, as the forwarder
refuses them: a page the sandbox's own browser has open must not be able to
drive that browser. The router reaches this port for the outside under the
target `mcp` (it drops the Origin, which GraphCore's proxy has judged), and
refuses it as an app port.
"""
import asyncio
import json
import logging
import os
import shlex
import shutil
import signal
import socket
import sys
from typing import Callable, Optional

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar, web

from . import CDP_PORT, MCP_PORT, mcp_process_port_file, state_dir
from .cdp_forwarder import HELD_MESSAGE

log = logging.getLogger("mcp")

DEFAULT_PORT = int(os.environ.get("BROWSER_MCP_PORT") or MCP_PORT)
NOT_INSTALLED = (
    "The Playwright MCP server is not installed in this machine's image. Install it with "
    "`npm install -g @playwright/mcp` (it needs Node), or use an image that has it."
)
START_TIMEOUT = 30.0
STOP_GRACE = 3.0
# One MCP message; a file is given by its path in the machine, never in the message.
MAX_BODY = 16 * 1024 * 1024
# How long a stream with nothing to say goes before its listener is checked for.
STREAM_CHECK = 15.0
# What an event stream is sent then: a comment, which a client ignores and a dead connection fails on.
STREAM_COMMENT = b": \n\n"
# The tools that only read. Every other one, known here or new, waits while a person has control.
READING_TOOLS = frozenset({
    "browser_snapshot", "browser_take_screenshot", "browser_console_messages", "browser_network_requests",
    "browser_network_request", "browser_wait_for", "browser_find",
})
_HOP_BY_HOP = frozenset({
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailer",
    "transfer-encoding", "upgrade", "host", "content-length",
})


class NotInstalled(Exception):
    pass


class StartFailed(Exception):
    pass


def idle_seconds() -> float:
    try:
        return float(os.environ["BROWSER_MCP_IDLE_S"])
    except (KeyError, ValueError):
        return 600.0


def command() -> "Optional[list[str]]":
    """How the server is started: BROWSER_MCP_COMMAND (shell words), else `playwright-mcp` on PATH."""
    given = os.environ.get("BROWSER_MCP_COMMAND")
    if given:
        return shlex.split(given)
    found = shutil.which("playwright-mcp") or shutil.which("mcp-server-playwright")
    return [found] if found else None


def output_dir() -> str:
    """Where the server writes what a tool saves (a screenshot, a page snapshot): machine state, not
    the workspace, which is the person's."""
    root = os.environ.get("BROWSER_PROFILE_ROOT") or os.path.join(state_dir(), "browser")
    return os.path.join(root, "mcp")


def reads_only(tool: object, arguments: object) -> bool:
    if tool == "browser_tabs":
        return isinstance(arguments, dict) and arguments.get("action") == "list"
    return tool in READING_TOOLS


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def _note_process_port(port: Optional[int]) -> None:
    """Say which port the server's own process listens on (None: none does), where the router and
    `gc-run status` read it (private_ports): reached as an app's port it would let whoever may look at a
    preview drive the browser, past the sign-in and the permission this server is reached with."""
    path = mcp_process_port_file()
    try:
        if port is None:
            os.unlink(path)
            return
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path + ".new", "w") as f:
            f.write(f"{port}\n")
        os.replace(path + ".new", path)
    except FileNotFoundError:
        pass


class Server:
    """The port agents speak MCP to, and the Playwright MCP process behind it while one is wanted."""

    def __init__(self, cdp_port: int = int(os.environ.get("BROWSER_CDP_PORT") or CDP_PORT),
                 port: int = DEFAULT_PORT, held: Optional[Callable[[], bool]] = None,
                 find_command: Callable[[], "Optional[list[str]]"] = command,
                 idle: Optional[float] = None):
        self.cdp_port = cdp_port
        self.port = port
        self.held = held
        self.find_command = find_command
        self.idle = idle_seconds() if idle is None else idle
        self.proc: "Optional[asyncio.subprocess.Process]" = None
        self.child_port: Optional[int] = None
        self.open = 0           # requests not yet answered to the end: a call in flight, a client's stream
        self.used_at = 0.0
        self._lock = asyncio.Lock()
        self._watcher: "Optional[asyncio.Task]" = None
        self._http: Optional[ClientSession] = None

    @property
    def running(self) -> bool:
        return self.proc is not None and self.proc.returncode is None

    # --- the process ---------------------------------------------------------------

    def arguments(self, port: int) -> "list[str]":
        extra = shlex.split(os.environ.get("BROWSER_MCP_ARGS") or "")
        return [
            "--cdp-endpoint", f"http://127.0.0.1:{self.cdp_port}",
            "--host", "127.0.0.1", "--port", str(port),
            "--output-dir", output_dir(), "--file-paths", "absolute",
            *extra,
        ]

    async def ensure(self) -> int:
        """The running server's port, starting it if it is not running."""
        async with self._lock:
            if self.running:
                return self.child_port
            argv = self.find_command()
            if not argv:
                raise NotInstalled()
            port = _free_port()
            shutil.rmtree(output_dir(), ignore_errors=True)  # what the server before this one saved
            os.makedirs(output_dir(), exist_ok=True)
            _note_process_port(port)  # before anything listens there: it is never an app's port
            try:
                try:
                    proc = await asyncio.create_subprocess_exec(
                        *argv, *self.arguments(port), stdin=asyncio.subprocess.DEVNULL,
                        stdout=sys.stderr, stderr=sys.stderr, cwd=output_dir(), start_new_session=True)
                except OSError as exc:
                    raise StartFailed(f"The Playwright MCP server could not be started: {exc}")
                loop = asyncio.get_running_loop()
                deadline = loop.time() + START_TIMEOUT
                while True:
                    if proc.returncode is not None:
                        raise StartFailed(f"The Playwright MCP server exited as it started (code {proc.returncode}).")
                    try:
                        _, writer = await asyncio.open_connection("127.0.0.1", port)
                        writer.close()
                        break
                    except OSError:
                        pass
                    if loop.time() > deadline:
                        await self._end(proc)
                        raise StartFailed("The Playwright MCP server did not start listening in time.")
                    await asyncio.sleep(0.1)
            except StartFailed:
                _note_process_port(None)
                raise
            self.proc, self.child_port = proc, port
            self.used_at = loop.time()
            if self._watcher is None or self._watcher.done():
                self._watcher = asyncio.ensure_future(self._watch())
            log.info("Playwright MCP server started on %s", port)
            return port

    async def _watch(self) -> None:
        """Stop the server once nobody has been connected to it, or asked it anything, for a while."""
        loop = asyncio.get_running_loop()
        while self.running:
            await asyncio.sleep(min(5.0, max(0.05, self.idle / 4)) if self.idle > 0 else 5.0)
            if self.idle > 0 and not self.open and loop.time() - self.used_at >= self.idle:
                log.info("Playwright MCP server idle: stopped until it is asked for again")
                await self.stop()
                return
        if self.proc is not None and self.proc.returncode is not None:
            _note_process_port(None)  # it ended by itself: nothing of ours listens there now

    async def _end(self, proc) -> None:
        if proc.returncode is not None:
            return
        for sig, wait in ((signal.SIGTERM, STOP_GRACE), (signal.SIGKILL, STOP_GRACE)):
            try:
                os.killpg(proc.pid, sig)  # its own process group (start_new_session): npm wrappers and all
            except (ProcessLookupError, PermissionError):
                pass
            try:
                await asyncio.wait_for(proc.wait(), wait)
                return
            except asyncio.TimeoutError:
                continue

    async def stop(self) -> None:
        async with self._lock:
            proc, self.proc, self.child_port = self.proc, None, None
            if proc is not None:
                await self._end(proc)
                _note_process_port(None)
        watcher = self._watcher
        if watcher is not None and watcher is not asyncio.current_task():
            watcher.cancel()
            self._watcher = None

    def stop_soon(self) -> None:
        """For a caller that cannot wait (the browser has just gone)."""
        if self.proc is not None:
            asyncio.ensure_future(self.stop())

    async def close(self) -> None:
        await self.stop()
        if self._http is not None:
            await self._http.close()
            self._http = None

    # --- requests --------------------------------------------------------------------

    def check(self, request: web.Request) -> Optional[web.Response]:
        if request.host not in (f"127.0.0.1:{self.port}", f"localhost:{self.port}"):
            return web.Response(status=403, text="mcp: Host must be loopback\n")
        if "Origin" in request.headers:
            return web.Response(status=403, text="mcp: Origin not allowed\n")
        return None

    def answer_held(self, request: web.Request, body: bytes) -> Optional[web.Response]:
        """While a person has control: the answer to a tool that would act on a page, else None."""
        if request.path != "/mcp" or self.held is None or not self.held():
            return None
        try:
            message = json.loads(body)
        except ValueError:
            return None
        if not isinstance(message, dict) or message.get("method") != "tools/call" or "id" not in message:
            return None
        params = message.get("params") if isinstance(message.get("params"), dict) else {}
        if reads_only(params.get("name"), params.get("arguments")):
            return None
        return web.json_response({
            "jsonrpc": "2.0", "id": message["id"],
            "result": {"content": [{"type": "text", "text": HELD_MESSAGE}], "isError": True},
        })

    async def handle(self, request: web.Request) -> web.StreamResponse:
        denied = self.check(request)
        if denied is not None:
            return denied
        body = await request.read() if request.body_exists else b""
        if request.method == "POST":
            held = self.answer_held(request, body)
            if held is not None:
                return held
        loop = asyncio.get_running_loop()
        # Counted from before the server is started: one that is wanted is not stopped for being idle.
        self.open += 1
        try:
            try:
                port = await self.ensure()
            except NotInstalled:
                return web.json_response({"error": NOT_INSTALLED}, status=503)
            except StartFailed as exc:
                log.warning("%s", exc)
                return web.json_response({"error": str(exc)}, status=502)
            self.used_at = loop.time()
            return await self.forward(request, body, port)
        finally:
            self.open -= 1
            self.used_at = loop.time()

    async def forward(self, request: web.Request, body: bytes, port: int) -> web.StreamResponse:
        if self._http is None:
            self._http = ClientSession(
                cookie_jar=DummyCookieJar(), auto_decompress=False,
                timeout=ClientTimeout(total=None, sock_connect=5),
                skip_auto_headers=("User-Agent", "Accept-Encoding", "Accept"))
        headers = {k: v for k, v in request.headers.items() if k.lower() not in _HOP_BY_HOP}
        headers["Host"] = f"127.0.0.1:{port}"
        response: Optional[web.StreamResponse] = None
        try:
            async with self._http.request(
                request.method, f"http://127.0.0.1:{port}{request.raw_path}", headers=headers,
                data=body if body else None, allow_redirects=False,
            ) as upstream:
                response = web.StreamResponse(status=upstream.status, reason=upstream.reason)
                for name, value in upstream.headers.items():
                    if name.lower() not in _HOP_BY_HOP:
                        response.headers.add(name, value)
                await response.prepare(request)
                events = upstream.headers.get("Content-Type", "").lower().startswith("text/event-stream")
                chunks = upstream.content.iter_any()  # as they come: a stream of events stays one
                waiting: "Optional[asyncio.Future]" = None
                try:
                    while True:
                        if waiting is None:
                            waiting = asyncio.ensure_future(chunks.__anext__())
                        done, _ = await asyncio.wait({waiting}, timeout=STREAM_CHECK)
                        if not done:
                            # Nothing to say for a while: carry on only for somebody who is still there.
                            if request.transport is None or request.transport.is_closing():
                                break
                            if events:
                                await response.write(STREAM_COMMENT)
                            continue
                        chunk, waiting = waiting, None
                        try:
                            await response.write(chunk.result())
                        except StopAsyncIteration:
                            break
                finally:
                    if waiting is not None:
                        waiting.cancel()
                await response.write_eof()
                return response
        except (ClientError, ConnectionError, asyncio.TimeoutError) as exc:
            if response is not None and response.prepared:
                return response  # the stream ended with its server, or its listener
            return web.json_response(
                {"error": f"The Playwright MCP server is not answering ({type(exc).__name__})."}, status=502)


def make_app(server: Server) -> web.Application:
    app = web.Application(client_max_size=MAX_BODY)
    app.router.add_route("*", "/{tail:.*}", server.handle)

    async def close(_app: web.Application) -> None:
        await server.close()

    app.on_cleanup.append(close)
    return app


async def serve(server: Server) -> web.AppRunner:
    """Start listening on 127.0.0.1:<server.port>; the caller keeps the runner."""
    _note_process_port(None)  # a daemon that was killed left its server's port noted, and no server
    runner = web.AppRunner(make_app(server), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", server.port).start()
    return runner
