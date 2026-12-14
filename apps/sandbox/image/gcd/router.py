"""
gcd.router: the only port the outside reaches, 0.0.0.0:7780.

HTTP and WebSocket, streamed in both directions, nothing buffered. GraphCore's
proxy (never a browser) names the destination in one header:

    X-GC-Target: terminal | browser | editor | agents | mcp | port:<n>

The router strips the header and forwards the request, otherwise unchanged, to
127.0.0.1:7781 / 7782 / 7783 / 7784, to the Playwright MCP port the browser
daemon holds (8931), or to the app listening on <n>. The contract
(status codes, /__gc/ paths, activity rules) is PROTOCOL.md; keep the two in
step.

What it adds to plain forwarding:
  - app ports see Host: localhost:<n> (dev servers check it), with the outside
    host and scheme in X-Forwarded-Host / X-Forwarded-Proto
  - app ports' absolute redirects to themselves (http://localhost:<n>/x)
    become /x, since Host rewriting is what made them point at loopback
  - the editor's HTML documents get <script src="/__gc/activity.js"></script>,
    and the machine's editor settings as VS Code's defaults (`with_editor_defaults`)
  - activity stamps for app ports (navigations and writes) and for the editor
    (POST /__gc/activity from that script); see `counts_as_activity`

No authentication: whoever reaches this port was let through by GraphCore.
"""
import argparse
import asyncio
import html as htmllib
import json
import logging
import os
import re
import socket
import zlib
from typing import NamedTuple, Optional
from urllib.parse import urlsplit, urlunsplit

from aiohttp import (
    ClientConnectorError,
    ClientError,
    ClientSession,
    ClientTimeout,
    DummyCookieJar,
    TCPConnector,
    WSMsgType,
    WSServerHandshakeError,
    web,
)
from aiohttp.abc import AbstractResolver
from multidict import CIMultiDict
from yarl import URL

from . import (DAEMON_PORTS, RESERVED_PORTS, ROUTER_PORT, activity, daemon_ports, editor_settings, health, mcp_port,
               private_ports)

log = logging.getLogger("gcd.router")

TARGET_HEADER = "X-GC-Target"
# The Playwright MCP server the browser daemon holds a port for (mcp.py).
MCP_TARGET = "mcp"
HEALTH_PATH = "/__gc/health"
ACTIVITY_PATH = "/__gc/activity"
ACTIVITY_SCRIPT_PATH = "/__gc/activity.js"
ACTIVITY_TAG = b'<script src="/__gc/activity.js"></script>'
_ACTIVITY_SCRIPT_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "activity.js")

HOP_BY_HOP = frozenset({
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
})
# Recreated by the client library when the upstream WebSocket is opened.
WS_HANDSHAKE = frozenset({
    "sec-websocket-key", "sec-websocket-version", "sec-websocket-extensions",
    "sec-websocket-protocol", "sec-websocket-accept",
})
# Requests that only read. Anything else to an app port is a person (or their
# page) doing something.
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})
# Sec-Fetch-Dest values that are a person going to a page. Not "iframe": see PROTOCOL.md.
NAVIGATION_DESTS = frozenset({"document"})
# HTML documents larger than this are streamed as they are, without the script.
INJECT_LIMIT = 8 * 1024 * 1024
MAX_HEADER = 64 * 1024  # long cookies and query strings are common behind a proxy
_LOOPBACK_NAMES = frozenset({"localhost", "127.0.0.1", "0.0.0.0", "::1"})
_PORT_TARGET = re.compile(r"^port:([1-9][0-9]{0,4})$")
_HEAD_END = re.compile(rb"</head\s*>", re.IGNORECASE)
_WEB_CONFIGURATION = re.compile(rb'<meta\b[^>]*\bid="vscode-workbench-web-configuration"[^>]*>', re.IGNORECASE)
_DATA_SETTINGS = re.compile(rb'\bdata-settings="([^"]*)"')
# Content-Encodings the standard library can undo (see _decode).
_DECODABLE = frozenset({"", "identity", "gzip", "x-gzip", "deflate"})

SESSION = web.AppKey("session", ClientSession)
PORTS = web.AppKey("ports", dict)


class Target(NamedTuple):
    label: str   # the header value, echoed in errors: "editor", "port:3000"
    kind: str    # "terminal" | "browser" | "editor" | "agents" | "mcp" | "port"
    port: int


# ─── targeting ──────────────────────────────────────────────────────────────

def parse_target(value: Optional[str], daemon_ports: "dict[str, int]" = DAEMON_PORTS) -> Optional[Target]:
    """The destination a header value names, or None if it names none we serve."""
    if value is None:
        return None
    if value in daemon_ports:
        return Target(value, value, daemon_ports[value])
    if value == MCP_TARGET:
        return Target(value, "mcp", mcp_port())
    match = _PORT_TARGET.match(value)
    if not match:
        return None
    port = int(match.group(1))
    if port > 65535 or port in RESERVED_PORTS or port in private_ports():
        return None
    return Target(value, "port", port)


def counts_as_activity(target: Target, request: web.Request) -> bool:
    """Whether this forwarded request is a person using the machine.

    App ports are judged here: a page navigation, or any request that
    writes. Background GETs (polling, assets) and WebSocket traffic never
    count, so an open, untouched page keeps the machine awake for nobody.
    So is the Playwright MCP server: what an agent outside the machine asks
    of it (a POST) is that agent's person using the machine, and the stream
    it listens on (a GET) is not. An agent inside reaches the server without
    the router, and keeps the machine on as its run does.
    The terminal, browser and agents daemons stamp for themselves; the editor
    stamps through POST /__gc/activity.
    """
    if target.kind == "mcp":
        return request.method == "POST"
    if target.kind != "port":
        return False
    if request.method not in SAFE_METHODS:
        return True
    if request.method != "GET" or _is_websocket(request):
        return False
    dest = request.headers.get("Sec-Fetch-Dest")
    if dest is not None:
        return dest.strip().lower() in NAVIGATION_DESTS
    return request.headers.get("Accept", "").lstrip().lower().startswith("text/html")


# ─── headers ────────────────────────────────────────────────────────────────

def _connection_tokens(headers) -> "set[str]":
    return {t.strip().lower() for v in headers.getall("Connection", []) for t in v.split(",") if t.strip()}


def _is_websocket(request: web.Request) -> bool:
    return (
        request.headers.get("Upgrade", "").lower() == "websocket"
        and "upgrade" in _connection_tokens(request.headers)
    )


def upstream_headers(request: web.Request, target: Target, websocket: bool = False) -> CIMultiDict:
    """The request's headers as the upstream gets them: end-to-end headers
    untouched, hop-by-hop ones (and any the Connection header names) dropped."""
    skip = HOP_BY_HOP | _connection_tokens(request.headers) | {TARGET_HEADER.lower(), "expect"}
    if websocket:
        skip |= WS_HANDSHAKE
    headers = CIMultiDict((k, v) for k, v in request.headers.items() if k.lower() not in skip)
    if target.kind in ("mcp", "agents"):
        # The server answers its own loopback address only, and no page in a browser: whoever comes
        # this way has been let in by GraphCore's proxy, with a credential no page elsewhere holds.
        # (The Agents window's socket comes from a page, so it carries an Origin the proxy has judged.)
        headers["Host"] = f"127.0.0.1:{target.port}"
        headers.popall("Origin", None)
    if target.kind == "port":
        # Dev servers refuse hosts they do not know (Vite, webpack, Django).
        outside_host = request.headers.get("Host", "")
        headers["Host"] = f"localhost:{target.port}"
        # GraphCore's proxy knows the host the browser used; keep its word.
        headers.setdefault("X-Forwarded-Host", outside_host)
        headers.setdefault("X-Forwarded-Proto", "https")
    return headers


def relative_location(location: str, port: int) -> str:
    """An app's absolute redirect to itself on loopback, as a path on the same origin."""
    parts = urlsplit(location)
    if parts.scheme not in ("http", "https") or parts.hostname not in _LOOPBACK_NAMES:
        return location
    try:
        target_port = parts.port or (443 if parts.scheme == "https" else 80)
    except ValueError:
        return location
    if target_port != port:
        return location
    return urlunsplit(("", "", parts.path or "/", parts.query, parts.fragment))


def downstream_headers(headers, target: Target) -> CIMultiDict:
    skip = HOP_BY_HOP | _connection_tokens(headers)
    out = CIMultiDict()
    for k, v in headers.items():
        lk = k.lower()
        if lk in skip:
            continue
        if lk == "location" and target.kind == "port":
            v = relative_location(v, target.port)
        out.add(k, v)
    return out


# ─── the editor's activity script ───────────────────────────────────────────

def inject_activity_script(html: bytes) -> bytes:
    """Insert the activity script just before </head>; unchanged if there is none."""
    match = _HEAD_END.search(html)
    if match is None:
        return html
    return html[:match.start()] + ACTIVITY_TAG + html[match.start():]


def editor_defaults() -> dict:
    """The machine's editor settings; none if the file is missing or not plain JSON (VS Code allows comments)."""
    try:
        with open(editor_settings(), encoding="utf-8") as f:
            settings = json.load(f)
    except (OSError, ValueError):
        return {}
    return settings if isinstance(settings, dict) else {}


def with_editor_defaults(html: bytes, defaults: dict) -> bytes:
    """The editor's page with the machine's editor settings as VS Code's defaults.

    VS Code reads the machine's settings file only after it has chosen what to
    open and how to look, and a browser that never opened this editor has no
    copy of it yet. Its first visit would get the welcome walkthrough, the chat
    hints and the light theme the image turns off. The page's web configuration
    is read first, and `configurationDefaults` there are VS Code's defaults:
    anything the person sets still wins. The machine's settings win over the
    page's own defaults, as they do once VS Code has read them. Unchanged if
    the page has no web configuration.
    """
    tag = _WEB_CONFIGURATION.search(html) if defaults else None
    attribute = _DATA_SETTINGS.search(tag.group(0)) if tag else None
    if attribute is None:
        return html
    try:
        configuration = json.loads(htmllib.unescape(attribute.group(1).decode("utf-8")))
    except ValueError:  # UnicodeDecodeError is one
        return html
    if not isinstance(configuration, dict):
        return html
    own = configuration.get("configurationDefaults")
    configuration["configurationDefaults"] = {**(own if isinstance(own, dict) else {}), **defaults}
    value = htmllib.escape(json.dumps(configuration, separators=(",", ":")), quote=True).encode("utf-8")
    start, end = tag.start() + attribute.start(1), tag.start() + attribute.end(1)
    return html[:start] + value + html[end:]


def _decode(body: bytes, encoding: str) -> Optional[bytes]:
    """*body* without its Content-Encoding, or None if we cannot undo it."""
    if encoding in ("", "identity"):
        return body
    try:
        if encoding in ("gzip", "x-gzip"):
            return zlib.decompress(body, 16 + zlib.MAX_WBITS)
        if encoding == "deflate":
            try:
                return zlib.decompress(body)
            except zlib.error:
                return zlib.decompress(body, -zlib.MAX_WBITS)  # raw deflate, as some servers send
    except zlib.error:
        return None
    return None  # br, zstd: passed through as they are


# ─── errors ─────────────────────────────────────────────────────────────────

def _bad_target() -> web.Response:
    return web.json_response({"code": "bad_target"}, status=400)


def _not_listening(target: Target) -> web.Response:
    return web.json_response({"code": "not_listening", "target": target.label}, status=502)


def _upstream_error(target: Target) -> web.Response:
    return web.json_response({"code": "upstream_error", "target": target.label}, status=502)


# ─── handlers ───────────────────────────────────────────────────────────────

async def handle(request: web.Request) -> web.StreamResponse:
    path = request.path
    # The router's own paths, whatever the target (the editor's page calls
    # them on its own origin, so they arrive with X-GC-Target: editor).
    if path == ACTIVITY_PATH:
        if request.method != "POST":
            return web.Response(status=405, headers={"Allow": "POST"})
        activity.touch()
        return web.Response(status=204)
    if path == ACTIVITY_SCRIPT_PATH and request.method in ("GET", "HEAD"):
        return web.FileResponse(_ACTIVITY_SCRIPT_FILE, headers={
            "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache"})

    values = request.headers.getall(TARGET_HEADER, [])
    if not values:
        if path == HEALTH_PATH and request.method in ("GET", "HEAD"):
            daemons = await asyncio.to_thread(health.check_daemons, request.app[PORTS])
            return web.json_response({"ok": all(daemons.values()), "daemons": daemons})
        return _bad_target()
    target = parse_target(values[0].strip(), request.app[PORTS]) if len(values) == 1 else None
    if target is None:
        return _bad_target()

    if _is_websocket(request):
        return await proxy_websocket(request, target)
    if counts_as_activity(target, request):
        activity.touch()
    return await proxy_http(request, target)


def _upstream_url(request: web.Request, target: Target, scheme: str) -> URL:
    # "localhost" for app ports: the resolver below offers both loopbacks,
    # because dev servers often bind only ::1. Our own daemons bind 127.0.0.1.
    host = "localhost" if target.kind == "port" else "127.0.0.1"
    raw = request.raw_path if request.raw_path.startswith("/") else request.rel_url.raw_path_qs
    return URL(f"{scheme}://{host}:{target.port}{raw}", encoded=True)


async def proxy_http(request: web.Request, target: Target) -> web.StreamResponse:
    """Stream one request to the target and its response back."""
    headers = upstream_headers(request, target)
    inject = target.kind == "editor" and request.method == "GET"
    if inject and "text/html" in request.headers.get("Accept", "").lower():
        headers["Accept-Encoding"] = "identity"  # a document: ask for bytes we can edit

    response: Optional[web.StreamResponse] = None
    try:
        async with request.app[SESSION].request(
            request.method,
            _upstream_url(request, target, "http"),
            headers=headers,
            data=request.content if request.body_exists else None,
            allow_redirects=False,
        ) as upstream:
            out = downstream_headers(upstream.headers, target)
            chunks = upstream.content.iter_any()  # bytes as they arrive: SSE, chunked, large files
            head = b""

            if inject and upstream.status == 200 and upstream.content_type == "text/html":
                encoding = upstream.headers.get("Content-Encoding", "").strip().lower()
                length = upstream.content_length
                if encoding in _DECODABLE and (length is None or length <= INJECT_LIMIT):
                    buffered = bytearray()
                    async for chunk in chunks:
                        buffered += chunk
                        if len(buffered) > INJECT_LIMIT:
                            break
                    else:
                        html = _decode(bytes(buffered), encoding)
                        if html is not None:
                            # web.Response sets the new Content-Length; the body is no longer encoded.
                            for name in ("Content-Length", "Content-Encoding"):
                                out.popall(name, None)
                            html = with_editor_defaults(html, await asyncio.to_thread(editor_defaults))
                            return web.Response(body=inject_activity_script(html), status=200,
                                                reason=upstream.reason, headers=out)
                    head = bytes(buffered)  # too large or undecodable: forward untouched

            response = web.StreamResponse(status=upstream.status, reason=upstream.reason, headers=out)
            await response.prepare(request)
            if head:
                await response.write(head)
            async for chunk in chunks:
                await response.write(chunk)
            await response.write_eof()
            return response
    except ClientConnectorError:
        return _not_listening(target)
    except (ClientError, asyncio.TimeoutError) as exc:
        if response is not None and response.prepared:
            # Mid-body: the status is gone. Drop the connection so the client
            # sees a broken transfer, not a complete one.
            log.warning("%s: upstream failed mid-response: %r", target.label, exc)
            if request.transport is not None:
                request.transport.close()
            return response
        log.warning("%s: upstream failed: %r", target.label, exc)
        return _upstream_error(target)


def _wire_code(code: Optional[int], fallback: int) -> int:
    """A close code that may be sent in a frame (1005/1006/1015 are local-only)."""
    if code is None or code in (0, 1005):
        return 1000
    if code in (1006, 1015) or code < 1000:
        return fallback
    return code


async def _pump(src, dst) -> "tuple[Optional[int], str]":
    """Relay *src* to *dst* until *src* closes; returns its close code and reason."""
    while True:
        msg = await src.receive()
        kind = msg.type
        if kind == WSMsgType.TEXT:
            await dst.send_str(msg.data)
        elif kind == WSMsgType.BINARY:
            await dst.send_bytes(msg.data)
        elif kind == WSMsgType.PING:
            await dst.ping(msg.data)
        elif kind == WSMsgType.PONG:
            await dst.pong(msg.data)
        elif kind == WSMsgType.CLOSE:
            return msg.data, msg.extra or ""
        else:  # CLOSING, CLOSED, ERROR: gone without a close frame we can relay
            return src.close_code if kind != WSMsgType.ERROR else 1006, ""


async def proxy_websocket(request: web.Request, target: Target) -> web.StreamResponse:
    """Bridge a client WebSocket to the target: messages, pings and pongs both
    ways, the subprotocol the upstream chose, and the close code and reason of
    whichever side closes first."""
    protocols = [
        p.strip() for v in request.headers.getall("Sec-WebSocket-Protocol", []) for p in v.split(",") if p.strip()
    ]
    try:
        upstream = await request.app[SESSION].ws_connect(
            _upstream_url(request, target, "ws"),
            headers=upstream_headers(request, target, websocket=True),
            protocols=protocols,
            max_msg_size=0,
            autoping=False,   # pings and pongs are the endpoints' business
            autoclose=False,  # so is the close handshake
        )
    except ClientConnectorError:
        return _not_listening(target)
    except WSServerHandshakeError as exc:
        # The upstream answered, but not with a WebSocket: pass its verdict on.
        status = exc.status if 400 <= exc.status <= 599 else 502
        return web.json_response({"code": "websocket_refused", "target": target.label}, status=status)
    except (ClientError, asyncio.TimeoutError):
        return _upstream_error(target)

    client = web.WebSocketResponse(
        protocols=[upstream.protocol] if upstream.protocol else (),
        max_msg_size=0, autoping=False, autoclose=False,
    )
    try:
        await client.prepare(request)
        to_upstream = asyncio.ensure_future(_pump(client, upstream))
        to_client = asyncio.ensure_future(_pump(upstream, client))
        try:
            done, _ = await asyncio.wait({to_upstream, to_client}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in (to_upstream, to_client):
                task.cancel()
            await asyncio.gather(to_upstream, to_client, return_exceptions=True)

        # Who closed first decides the code; a relay that failed to send means
        # the other side is gone.
        first = to_client if to_client in done else to_upstream
        closer, other = (upstream, client) if first is to_client else (client, upstream)
        if first.cancelled() or first.exception() is not None:
            code, reason = 1006, ""
            closer, other = other, closer
        else:
            code, reason = first.result()
        fallback = 1011 if closer is upstream else 1001
        message = reason.encode()[:123]
        if not other.closed:
            await other.close(code=_wire_code(code, fallback), message=message)
        if not closer.closed:
            await closer.close(code=_wire_code(code, 1000), message=message)
    finally:
        if not upstream.closed:
            await upstream.close()
    return client


# ─── app ────────────────────────────────────────────────────────────────────

class LoopbackResolver(AbstractResolver):
    """Resolve the only upstream name, "localhost", to both loopbacks.

    127.0.0.1 first, then ::1: dev servers often listen on ::1 only (Vite on
    recent Node), and the default resolver drops ::1 in machines without a
    routable IPv6 address. A refused connection fails at once, so trying both
    costs nothing.
    """

    async def resolve(self, host: str, port: int = 0, family: int = socket.AF_UNSPEC):
        return [
            {"hostname": host, "host": addr, "port": port, "family": fam,
             "proto": 0, "flags": socket.AI_NUMERICHOST}
            for addr, fam in (("127.0.0.1", socket.AF_INET), ("::1", socket.AF_INET6))
        ]

    async def close(self) -> None:
        pass


def make_app(ports: "dict[str, int] | None" = None) -> web.Application:
    app = web.Application()
    app[PORTS] = dict(ports or daemon_ports())

    async def open_session(app: web.Application) -> None:
        app[SESSION] = ClientSession(
            connector=TCPConnector(limit=0, resolver=LoopbackResolver(), use_dns_cache=False),
            cookie_jar=DummyCookieJar(),  # never carry one client's cookies to another
            auto_decompress=False,        # bytes pass through with Content-Encoding intact
            timeout=ClientTimeout(total=None, sock_connect=5),
            skip_auto_headers=("User-Agent", "Accept-Encoding", "Accept"),
            max_line_size=MAX_HEADER,
            max_field_size=MAX_HEADER,
        )

    async def close_session(app: web.Application) -> None:
        await app[SESSION].close()

    app.on_startup.append(open_session)
    app.on_cleanup.append(close_session)
    app.router.add_route("*", "/{tail:.*}", handle)
    return app


def listening_socket(host: str, port: int) -> socket.socket:
    """The router's listening socket.

    TCP keepalive (inherited by accepted connections): when the machine is
    restored from a snapshot every outside connection is dead without a FIN,
    and an idle WebSocket would otherwise hold its upstream for hours. The
    user timeout does the same for a connection that is owed data, which
    keepalive does not cover: unacknowledged for a minute, it is closed.
    Nagle is off on every asyncio stream socket already.
    """
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
    for name, value in (("TCP_KEEPIDLE", 30), ("TCP_KEEPINTVL", 10), ("TCP_KEEPCNT", 3),
                        ("TCP_USER_TIMEOUT", 60_000)):
        option = getattr(socket, name, None)
        if option is not None:
            sock.setsockopt(socket.IPPROTO_TCP, option, value)
    sock.bind((host, port))
    sock.listen(1024)
    sock.setblocking(False)
    return sock


async def serve(host: str = "0.0.0.0", port: int = ROUTER_PORT,
                daemon_ports: "dict[str, int] | None" = None) -> web.AppRunner:
    """Start the router; the caller keeps the runner."""
    runner = web.AppRunner(
        make_app(daemon_ports),
        access_log=None,
        # A client that goes away cancels its handler, which closes the
        # upstream side at once (an idle event stream would never notice).
        handler_cancellation=True,
        max_line_size=MAX_HEADER,
        max_field_size=MAX_HEADER,
    )
    await runner.setup()
    await web.SockSite(runner, listening_socket(host, port)).start()
    return runner


async def _main(host: str, port: int) -> None:
    import signal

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
    parser = argparse.ArgumentParser(description="gcd router")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=ROUTER_PORT)
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    asyncio.run(_main(args.host, args.port))
