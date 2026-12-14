"""
cdp-forwarder: the loopback CDP endpoint for agents inside the machine.

An agent connects to ws://127.0.0.1:${BROWSER_CDP_PORT:-9222}/devtools/browser
and drives the same Chromium the browser windows show. The Playwright MCP
server this machine offers (mcp.py) is one such agent. Chromium itself listens
on a random loopback port (--remote-debugging-port=0, see browser.py); this
forwarder is the only way agents reach it, so it is where their commands are
seen:

  - commands that change a page (is_mutating) are reported with
    on_agent_action(target_id), so the window showing that page follows it and
    says an agent is using it; a mouse event is reported with on_pointer too,
    so the window can show where the agent points
  - while a person has taken control (held()), those commands are refused with
    a message the agent can read; reading the page still works
  - while a page is crashed (its renderer died), input to it is refused with
    what crashed() says (the browser daemon is reopening it, or waits for a
    person), in place of Chromium's bare "Target crashed"
  - a connection being open is reported with on_connect (awaited before its
    first command is forwarded) and on_disconnect; every command is reported
    with on_command before it is forwarded (what it returns is awaited: the
    browser daemon brings its pages back from the background there), and
    on_busy says when a connection starts and stops waiting for answers
  - with no browser running, launch() is awaited: an agent working alone gets
    one without anybody opening a window
  - a client that attaches to every page (Playwright does) hears first of the
    page prefer() names, the one a person is looking at, so that is the tab it
    starts in
  - viewport changes and Browser.close are always refused: the viewport and
    the browser belong to the people looking at the windows
  - target_id is resolved from the flattened sessionId (Target.attachedToTarget
    events), the /devtools/page/<id> path, or Target.closeTarget's params;
    browser-level commands such as Target.createTarget pass None

Endpoints, all on 127.0.0.1 only:
  GET /json/version, /json, /json/list (trailing slash allowed): proxied, with
      webSocketDebuggerUrl pointing back here; 503 when no browser can be had
  WS  /devtools/browser[/<id>], /devtools/page/<targetId>: piped to Chromium.
      When no browser can be had, the first command is answered with an error
      saying so, then closed.

Requests with an Origin header (web pages) or a Host other than this loopback
address (DNS rebinding) are refused with 403. The router refuses this port and
Chromium's own as app ports.
"""
import asyncio
import json
import logging
import os
import re
from typing import Awaitable, Callable, Optional

from aiohttp import ClientConnectorError, ClientSession, ClientTimeout, WSMsgType, WSServerHandshakeError, web

from . import CDP_PORT

log = logging.getLogger("cdp-forwarder")

DEFAULT_PORT = int(os.environ.get("BROWSER_CDP_PORT") or CDP_PORT)
NO_BROWSER_MESSAGE = (
    "No browser is running in this machine and one could not be started. Ask the "
    "user to open a Browser window, then retry."
)
HELD_MESSAGE = (
    "The user has taken control of the browser, so nothing can be done in it for now. "
    "Reading the page still works. Wait for them to hand control back, and tell them "
    "you are waiting rather than trying again and again."
)
VIEWPORT_MESSAGE = "The viewport belongs to the user's browser window and can't be changed by the agent."
CLOSE_MESSAGE = "The browser belongs to the user's browser windows and can't be closed by the agent."
REFUSED = {
    "Emulation.setDeviceMetricsOverride": VIEWPORT_MESSAGE,
    "Browser.setWindowBounds": VIEWPORT_MESSAGE,
    "Browser.close": CLOSE_MESSAGE,
}
MUTATING_METHODS = {
    "Page.navigate", "Page.reload", "Page.navigateToHistoryEntry", "Page.close",
    "Page.bringToFront", "Page.handleJavaScriptDialog",
    "Target.createTarget", "Target.closeTarget", "Target.activateTarget",
    "DOM.setFileInputFiles",
    *REFUSED,
}
_MOUSE_KINDS = {"mouseMoved": "move", "mousePressed": "down", "mouseReleased": "up"}
# Playwright takes a refused click or key for a passing fault and tries again until its time is up, so
# its caller would hear of a timeout and never of the person (or the crash). Each try starts by running a
# script in the page, after one it runs to tidy up and whose failure it ignores. So the next two scripts of
# a page whose input was just refused are answered as ones that threw the refusal, which Playwright does not
# retry and hands to its caller as it is. Only for a moment: after that a script is the agent looking at the
# page.
_SAY_AGAIN = 1.5
_SAY_AGAIN_TO = 2
_SCRIPT_METHODS = {"Runtime.callFunctionOn", "Runtime.evaluate"}
_JSON_PATHS = {"/json/version", "/json", "/json/list"}
_PAGE_PATH = re.compile(r"^/devtools/page/([^/]+)$")
_BROWSER_PATH = re.compile(r"^/devtools/browser(/[^/]*)?$")

Endpoint = Callable[[], Optional[tuple[int, str]]]


def is_mutating(method: str) -> bool:
    return method.startswith("Input.") or method in MUTATING_METHODS


def _error_reply(msg: dict, message: str) -> str:
    reply = {"id": msg.get("id"), "error": {"code": -32000, "message": message}}
    if "sessionId" in msg:
        reply["sessionId"] = msg["sessionId"]  # flattened sessions route replies by it
    return json.dumps(reply)


def _thrown_reply(msg: dict, message: str) -> str:
    """The answer to a script that threw an Error saying *message*."""
    thrown = {"type": "object", "subtype": "error", "className": "Error", "description": f"Error: {message}"}
    reply = {"id": msg.get("id"), "result": {"result": thrown, "exceptionDetails": {
        "exceptionId": 1, "text": "Uncaught", "lineNumber": 0, "columnNumber": 0, "exception": thrown}}}
    if "sessionId" in msg:
        reply["sessionId"] = msg["sessionId"]
    return json.dumps(reply)


class Forwarder:
    def __init__(self, endpoint: Endpoint, on_agent_action: Callable[[Optional[str]], None],
                 port: int = DEFAULT_PORT,
                 on_connect: Optional[Callable[[], Awaitable[None]]] = None,
                 on_disconnect: Optional[Callable[[], None]] = None,
                 launch: Optional[Callable[[], Awaitable[None]]] = None,
                 held: Optional[Callable[[], bool]] = None,
                 on_command: Optional[Callable[[], Optional[Awaitable[None]]]] = None,
                 on_busy: Optional[Callable[[bool], None]] = None,
                 on_pointer: Optional[Callable[[Optional[str], str, float, float], None]] = None,
                 prefer: Optional[Callable[[], Optional[str]]] = None,
                 crashed: Optional[Callable[[Optional[str]], Optional[str]]] = None):
        self.endpoint = endpoint
        self.on_agent_action = on_agent_action
        self.port = port
        self.on_connect = on_connect
        self.on_disconnect = on_disconnect
        self.launch = launch
        self.held = held
        self.on_command = on_command
        self.on_busy = on_busy
        self.on_pointer = on_pointer
        self.prefer = prefer
        self.crashed = crashed

    async def browser(self) -> Optional[tuple[int, str]]:
        """Where Chromium listens, started first if it is not running and can be."""
        endpoint = self.endpoint()
        if endpoint is None and self.launch is not None:
            try:
                await self.launch()
            except Exception:
                log.exception("no browser could be started for the agent")
            endpoint = self.endpoint()
        return endpoint

    def check(self, request: web.Request) -> Optional[web.Response]:
        if request.host not in (f"127.0.0.1:{self.port}", f"localhost:{self.port}"):
            return web.Response(status=403, text="cdp-forwarder: Host must be loopback\n")
        if "Origin" in request.headers:
            return web.Response(status=403, text="cdp-forwarder: Origin not allowed\n")
        return None

    def screen(self, msg: dict, target: Optional[str]) -> Optional[str]:
        """Refusal message for a client command, or None to forward it."""
        method = msg.get("method") or ""
        if method in REFUSED:
            return REFUSED[method]
        if not is_mutating(method):
            return None
        if self.held is not None and self.held():
            return HELD_MESSAGE
        if method.startswith("Input.") and self.crashed is not None:
            crash = self.crashed(target)
            if crash is not None:
                return crash
        self.on_agent_action(target)
        if method == "Input.dispatchMouseEvent" and self.on_pointer is not None:
            params = msg.get("params") or {}
            kind = _MOUSE_KINDS.get(params.get("type"))
            try:
                if kind is not None:
                    self.on_pointer(target, kind, float(params.get("x", 0)), float(params.get("y", 0)))
            except (TypeError, ValueError):
                pass
        return None

    def still_refused(self, said: str, target: Optional[str]) -> bool:
        """Whether what an agent's input was just refused for still holds: the person's hold, or the crash."""
        if said is HELD_MESSAGE:
            return self.held is not None and self.held()
        return self.crashed is not None and self.crashed(target) is not None

    async def handle(self, request: web.Request) -> web.StreamResponse:
        denied = self.check(request)
        if denied is not None:
            return denied
        path = request.path.rstrip("/") or "/"
        if path in _JSON_PATHS and request.method == "GET":
            return await self.handle_json(request, path)
        page = _PAGE_PATH.match(request.path)
        if page or _BROWSER_PATH.match(request.path):
            return await self.handle_ws(request, page.group(1) if page else None)
        return web.Response(status=404, text="cdp-forwarder: not found\n")

    async def handle_json(self, request: web.Request, path: str) -> web.Response:
        endpoint = await self.browser()
        if endpoint is None:
            return web.json_response({"error": NO_BROWSER_MESSAGE}, status=503)
        try:
            async with ClientSession(timeout=ClientTimeout(total=10)) as client:
                async with client.get(f"http://127.0.0.1:{endpoint[0]}{path}") as upstream:
                    body = await upstream.json(content_type=None)
        except (ClientConnectorError, asyncio.TimeoutError, ValueError):
            return web.json_response({"error": NO_BROWSER_MESSAGE}, status=503)
        for item in body if isinstance(body, list) else [body]:
            url = item.get("webSocketDebuggerUrl")
            if url:
                item["webSocketDebuggerUrl"] = re.sub(r"^ws://[^/]+", f"ws://{request.host}", url)
        return web.json_response(body)

    async def handle_ws(self, request: web.Request, page_target: Optional[str]) -> web.WebSocketResponse:
        client = web.WebSocketResponse(max_msg_size=0)
        await client.prepare(request)
        endpoint = await self.browser()
        upstream_path = f"/devtools/page/{page_target}" if page_target else (endpoint[1] if endpoint else "")
        session = ClientSession()
        upstream = None
        if endpoint is not None:
            try:
                upstream = await session.ws_connect(f"ws://127.0.0.1:{endpoint[0]}{upstream_path}", max_msg_size=0)
            except (ClientConnectorError, WSServerHandshakeError, OSError):
                pass  # stale DevToolsActivePort: Chromium is gone
        if upstream is None:
            await self.refuse_all(client)
            await session.close()
            return client
        sessions: dict = {}  # flattened sessionId -> page targetId
        try:
            if self.on_connect is not None:
                try:
                    await self.on_connect()
                except Exception:
                    log.exception("on_connect failed")
            await self.pipe(client, upstream, page_target, sessions)
        finally:
            if self.on_disconnect is not None:
                try:
                    self.on_disconnect()
                except Exception:
                    log.exception("on_disconnect failed")
            await upstream.close()
            await session.close()
            if not client.closed:
                await client.close()
        return client

    async def refuse_all(self, client: web.WebSocketResponse) -> None:
        async for msg in client:
            if msg.type != WSMsgType.TEXT:
                break
            try:
                command = json.loads(msg.data)
            except ValueError:
                continue
            await client.send_str(_error_reply(command, NO_BROWSER_MESSAGE))
            break
        await client.close()

    async def pipe(self, client, upstream, page_target: Optional[str], sessions: dict) -> None:
        unanswered: set = set()   # ids of the commands Chromium has not answered
        # A client that attaches to every page: the events between its request and the answer, held
        # so the page a person is looking at can be told of first.
        attaching: dict = {"id": None, "held": None}
        refused: dict = {}        # sessionId -> (until when, how many, why) of its scripts are told why its input was refused
        loop = asyncio.get_running_loop()

        def busy(now: bool) -> None:
            if self.on_busy is not None:
                try:
                    self.on_busy(now)
                except Exception:
                    log.exception("on_busy failed")

        async def to_upstream() -> None:
            async for msg in client:
                if msg.type != WSMsgType.TEXT:
                    break
                try:
                    command = json.loads(msg.data)
                except ValueError:
                    continue
                method, session_id = command.get("method") or "", command.get("sessionId")
                target = command_target(command, page_target, sessions)
                if refused and method in _SCRIPT_METHODS and session_id in refused:
                    until, left, said = refused.pop(session_id)
                    if until > loop.time() and self.still_refused(said, target):
                        if left > 1:
                            refused[session_id] = (until, left - 1, said)
                        await client.send_str(_thrown_reply(command, said))
                        continue
                refusal = self.screen(command, target)
                if refusal is not None:
                    if method.startswith("Input.") and refusal not in REFUSED.values():
                        refused[session_id] = (loop.time() + _SAY_AGAIN, _SAY_AGAIN_TO, refusal)
                    await client.send_str(_error_reply(command, refusal))
                    continue
                if self.on_command is not None:
                    waiting = self.on_command()
                    if waiting is not None:
                        await waiting
                if "id" in command:
                    if not unanswered:
                        busy(True)
                    unanswered.add(command["id"])
                if (self.prefer is not None and command.get("method") == "Target.setAutoAttach"
                        and "sessionId" not in command and attaching["held"] is None):
                    attaching["id"], attaching["held"] = command.get("id"), []
                await upstream.send_str(msg.data)

        async def to_client() -> None:
            async for msg in upstream:
                if msg.type != WSMsgType.TEXT:
                    break
                data = msg.data
                if data.startswith('{"id":'):
                    answered = _answer_id(data)
                    if answered in unanswered:
                        unanswered.discard(answered)
                        if not unanswered:
                            busy(False)
                    if attaching["held"] is not None and answered == attaching["id"]:
                        held, attaching["held"] = attaching["held"], None
                        for event in first_the_preferred(held, self.prefer()):
                            await client.send_str(event)
                elif "Target.attachedToTarget" in data[:64] or "Target.detachedFromTarget" in data[:64]:
                    event = json.loads(data)
                    track_session(event, sessions)
                    if (attaching["held"] is not None and "sessionId" not in event
                            and event.get("method") == "Target.attachedToTarget"):
                        attaching["held"].append(data)
                        continue
                await client.send_str(data)

        tasks = {asyncio.ensure_future(to_upstream()), asyncio.ensure_future(to_client())}
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            if unanswered:
                busy(False)


def _answer_id(data: str):
    """The id of an answer Chromium wrote (`{"id":12,...`), or None."""
    end = 6
    while end < len(data) and data[end] not in ",}":
        end += 1
    try:
        return json.loads(data[6:end])
    except ValueError:
        return None


def first_the_preferred(events: "list[str]", target_id: Optional[str]) -> "list[str]":
    """Target.attachedToTarget events, the one for *target_id* first and the rest as they came."""
    def is_preferred(event: str) -> bool:
        return (json.loads(event).get("params") or {}).get("targetInfo", {}).get("targetId") == target_id

    if not target_id:
        return events
    return sorted(events, key=lambda event: not is_preferred(event))  # stable: the rest keep their order


def command_target(msg: dict, page_target: Optional[str], sessions: dict) -> Optional[str]:
    """The page targetId a client command acts on, or None for a browser-level command."""
    if msg.get("method") == "Target.closeTarget":
        return (msg.get("params") or {}).get("targetId")
    if "sessionId" in msg:
        return sessions.get(msg["sessionId"])
    return page_target


def track_session(event: dict, sessions: dict) -> None:
    """Map flattened sessionIds to their page's targetId; a child session (an
    iframe or worker attached through a page session) maps to that page."""
    params = event.get("params") or {}
    if event.get("method") == "Target.attachedToTarget":
        parent = event.get("sessionId")
        target = params.get("targetInfo", {}).get("targetId")
        sessions[params.get("sessionId")] = sessions.get(parent, target) if parent else target
    elif event.get("method") == "Target.detachedFromTarget":
        sessions.pop(params.get("sessionId"), None)


def make_app(forwarder: Forwarder) -> web.Application:
    app = web.Application()
    app.router.add_route("*", "/{tail:.*}", forwarder.handle)
    return app


async def serve(forwarder: Forwarder) -> web.AppRunner:
    """Start listening on 127.0.0.1:<forwarder.port>; the caller keeps the runner."""
    runner = web.AppRunner(make_app(forwarder), access_log=None)
    await runner.setup()
    await web.TCPSite(runner, "127.0.0.1", forwarder.port).start()
    return runner
