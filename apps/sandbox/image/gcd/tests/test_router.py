"""
The router (router.py) against fake daemons and app ports on loopback.

One real router per test, four fake daemons behind it (terminal, browser,
editor, agents) and as many app ports as the test starts. Clients talk to the router
the way GraphCore's proxy does: every request names its destination in
X-GC-Target.
"""
import asyncio
import gzip
import html
import json
import os
import re
import socket
import time
import zlib

import aiohttp
import pytest
from aiohttp import WSMsgType, web
from multidict import CIMultiDict
from yarl import URL

from gcd import router
from helpers import eventually, free_port

T = "X-GC-Target"
DOC = {"Sec-Fetch-Dest": "document", "Sec-Fetch-Mode": "navigate", "Accept": "text/html,application/xhtml+xml"}
TAG = b'<script src="/__gc/activity.js"></script>'


async def echo(request: web.Request) -> web.Response:
    """What the upstream was sent, as JSON."""
    body = await request.read()
    return web.json_response({
        "method": request.method,
        "path": request.raw_path,
        "host": request.headers.get("Host"),
        "headers": [[k, v] for k, v in request.headers.items()],
        "body": body.decode("latin-1"),
    })


def header(sent: dict, name: str) -> "list[str]":
    return [v for k, v in sent["headers"] if k.lower() == name.lower()]


@pytest.fixture
async def backend():
    """Start loopback HTTP servers: `port = await backend(handler)`."""
    runners = []

    async def start(handler, host: str = "127.0.0.1") -> int:
        app = web.Application(client_max_size=1024 ** 3)
        app.router.add_route("*", "/{tail:.*}", handler)
        runner = web.AppRunner(app, access_log=None, handler_cancellation=True,
                               max_line_size=router.MAX_HEADER, max_field_size=router.MAX_HEADER)
        await runner.setup()
        port = free_port(host)
        await web.TCPSite(runner, host, port).start()
        runners.append(runner)
        return port

    yield start
    for runner in runners:
        await runner.cleanup()


class Machine:
    def __init__(self, url, ports, handlers, session):
        self.url = url
        self.ports = ports          # daemon name -> port
        self.handlers = handlers    # daemon name -> handler, replaceable by a test
        self.session = session

    def at(self, path: str) -> URL:
        # encoded=True: the client must not tidy the path either, or the tests prove nothing about it.
        return URL(self.url + path, encoded=True)

    async def call(self, method: str, path: str, target: "str | None", **kwargs):
        """One request through the router: (status, headers, raw body)."""
        headers = CIMultiDict(kwargs.pop("headers", None) or {})
        if target is not None:
            headers[T] = target
        async with self.session.request(method, self.at(path), headers=headers,
                                        allow_redirects=False, **kwargs) as response:
            return response.status, response.headers, await response.read()

    async def get(self, path: str, target: "str | None", **kwargs):
        return await self.call("GET", path, target, **kwargs)

    async def sent(self, method: str, path: str, target: str, **kwargs) -> dict:
        """What the upstream received (the upstream must be `echo`)."""
        status, _, body = await self.call(method, path, target, **kwargs)
        assert status == 200, body
        return json.loads(body)

    def ws(self, path: str, target: str, **kwargs):
        headers = {T: target, **(kwargs.pop("headers", None) or {})}
        return self.session.ws_connect(self.at(path), headers=headers, **kwargs)


@pytest.fixture
async def gc(backend, machine, tmp_path, monkeypatch):
    handlers = {"terminal": echo, "browser": echo, "editor": echo, "agents": echo}

    def daemon(name):
        async def handler(request):
            return await handlers[name](request)
        return handler

    ports = {name: await backend(daemon(name)) for name in handlers}
    monkeypatch.setenv("GC_DOCKER_SOCKET", str(tmp_path / "no-docker.sock"))
    port = free_port()
    runner = await router.serve("127.0.0.1", port, daemon_ports=ports)
    # Raw bytes on the client side: what the router sent is what the test sees.
    session = aiohttp.ClientSession(auto_decompress=False, timeout=aiohttp.ClientTimeout(total=30))
    yield Machine(f"http://127.0.0.1:{port}", ports, handlers, session)
    await session.close()
    await runner.cleanup()


# ─── targeting ──────────────────────────────────────────────────────────────

async def test_missing_target_is_400_bad_target(gc):
    status, headers, body = await gc.get("/", None)
    assert status == 400
    assert json.loads(body) == {"code": "bad_target"}
    assert headers["Content-Type"].startswith("application/json")


@pytest.mark.parametrize("value", [
    "", "nope", "editor2", "Terminal", "port", "port:", "port:abc", "port:0", "port:-1", "port:65536",
    "port:99999", "port:123456", "port:03000", "port:3000x", "port:30 00", "Port:3000", "port:3000,port:3001",
    "http://127.0.0.1:3000", "port:3000/../", "7781",
])
async def test_malformed_target_is_400(gc, value):
    status, _, body = await gc.get("/", value)
    assert status == 400, value
    assert json.loads(body) == {"code": "bad_target"}


@pytest.mark.parametrize("port", [7780, 7781, 7782, 7783, 7784, 2280, 2281, 22220])
async def test_reserved_ports_are_refused(gc, port):
    """The daemons are reached by name only, and the platform's ports never."""
    status, _, body = await gc.get("/", f"port:{port}")
    assert status == 400
    assert json.loads(body) == {"code": "bad_target"}


async def test_the_browsers_debugging_ports_are_refused(gc, tmp_path):
    """Neither the agents' CDP endpoint nor Chromium's own port is an app port."""
    shared = tmp_path / "browser" / "shared"
    shared.mkdir(parents=True)
    (shared / "DevToolsActivePort").write_text("45678\n/devtools/browser/abc\n")
    # Nor is the port the Playwright MCP server's own process listens on, behind the one agents use.
    (tmp_path / "browser" / "mcp.port").write_text("45679\n")
    for port in (9222, 45678, 45679):
        status, _, body = await gc.get("/json/version", f"port:{port}")
        assert status == 400, port
        assert json.loads(body) == {"code": "bad_target"}


async def test_the_playwright_mcp_port_is_reached_by_its_name_and_never_as_an_app_port(gc, backend, monkeypatch):
    """As an app port it would belong to anyone who may look at a preview; `mcp` is asked of GraphCore's
    proxy, which lets in only who may use a terminal."""
    port = await backend(echo)
    monkeypatch.setenv("BROWSER_MCP_PORT", str(port))
    status, _, body = await gc.get("/mcp", f"port:{port}")
    assert (status, json.loads(body)) == (400, {"code": "bad_target"})
    status, _, body = await gc.get("/mcp", "port:8931")  # where it listens unless the machine says otherwise
    assert status == 502, "not reserved once the server is elsewhere: just a port nothing listens on"

    sent = await gc.sent("POST", "/mcp?x=1", "mcp", data=b'{"jsonrpc":"2.0"}', headers={
        "Origin": "https://claude.example", "Host": "mcp-abc.sbx.example.dev", "Mcp-Session-Id": "s1",
        "Content-Type": "application/json"})
    assert sent["method"] == "POST" and sent["path"] == "/mcp?x=1" and sent["body"] == '{"jsonrpc":"2.0"}'
    # The server answers its loopback name and no page in a browser: both are the router's to put right.
    assert sent["host"] == f"127.0.0.1:{port}"
    assert header(sent, "Origin") == [] and header(sent, "X-GC-Target") == []
    assert header(sent, "Mcp-Session-Id") == ["s1"]


async def test_with_no_other_word_the_playwright_mcp_port_is_8931(gc):
    status, _, body = await gc.get("/mcp", "port:8931")
    assert (status, json.loads(body)) == (400, {"code": "bad_target"})
    assert router.parse_target("mcp") == router.Target("mcp", "mcp", 8931)


async def test_what_an_outside_agent_asks_of_the_browser_is_activity_and_its_open_stream_is_not(gc, backend, stamps,
                                                                                               monkeypatch):
    monkeypatch.setenv("BROWSER_MCP_PORT", str(await backend(echo)))
    stamps.reset()
    await gc.sent("GET", "/mcp", "mcp")
    assert not stamps.stamped, "a stream held open is nobody using the machine"
    await gc.sent("POST", "/mcp", "mcp", data=b"{}")
    assert stamps.stamped


async def test_two_target_headers_are_refused(gc):
    headers = CIMultiDict([(T, "terminal"), (T, "editor")])
    async with gc.session.get(gc.url + "/", headers=headers) as response:
        assert response.status == 400


@pytest.mark.parametrize("name", ["terminal", "browser", "editor", "agents"])
async def test_named_targets_reach_their_daemon(gc, name):
    async def who(request):
        return web.Response(text=f"I am {name}")

    gc.handlers[name] = who
    status, _, body = await gc.get("/", name)
    assert (status, body) == (200, f"I am {name}".encode())


async def test_port_target_reaches_that_port(gc, backend):
    async def app_a(request):
        return web.Response(text="app a")

    async def app_b(request):
        return web.Response(text="app b")

    a, b = await backend(app_a), await backend(app_b)
    assert (await gc.get("/", f"port:{a}"))[2] == b"app a"
    assert (await gc.get("/", f"port:{b}"))[2] == b"app b"


async def test_target_header_tolerates_surrounding_spaces(gc, backend):
    port = await backend(echo)
    status, _, _ = await gc.get("/", f"  port:{port} ")
    assert status == 200


async def test_app_port_listening_on_ipv6_loopback_only_is_reached(gc, backend):
    """Dev servers (Vite on recent Node) bind ::1 and not 127.0.0.1."""
    try:
        port = await backend(echo, host="::1")
    except OSError:
        pytest.skip("no IPv6 loopback here")
    sent = await gc.sent("GET", "/v6", f"port:{port}")
    assert sent["path"] == "/v6"


# ─── what the upstream receives ─────────────────────────────────────────────

async def test_target_header_is_stripped(gc, backend):
    port = await backend(echo)
    for target in ("editor", "terminal", f"port:{port}"):
        sent = await gc.sent("GET", "/", target)
        assert header(sent, T) == [], target


async def test_path_and_query_are_forwarded_byte_for_byte(gc, backend):
    port = await backend(echo)
    path = "/a%2Fb/c%20d/%E6%97%A5/~user/a;b=c?x=1&x=2&y=a+b&z=%26&empty=&u=caf%C3%A9&p=%2Fworkspace%2Fx&q=a%20b&r=%3F"
    sent = await gc.sent("GET", path, f"port:{port}")
    assert sent["path"] == path


async def test_app_port_sees_localhost_host_and_the_outside_host_forwarded(gc, backend):
    port = await backend(echo)
    sent = await gc.sent("GET", "/", f"port:{port}", headers={"Host": "3000-abc.machines.example"})
    assert sent["host"] == f"localhost:{port}"
    assert header(sent, "X-Forwarded-Host") == ["3000-abc.machines.example"]
    assert header(sent, "X-Forwarded-Proto") == ["https"]


async def test_forwarded_headers_from_graphcores_proxy_are_kept(gc, backend):
    port = await backend(echo)
    sent = await gc.sent("GET", "/", f"port:{port}", headers={
        "Host": "internal-hop", "X-Forwarded-Host": "app.example.com", "X-Forwarded-Proto": "http",
        "X-Forwarded-For": "203.0.113.9"})
    assert sent["host"] == f"localhost:{port}"
    assert header(sent, "X-Forwarded-Host") == ["app.example.com"]
    assert header(sent, "X-Forwarded-Proto") == ["http"]
    assert header(sent, "X-Forwarded-For") == ["203.0.113.9"]


async def test_daemons_get_the_host_header_unchanged(gc):
    sent = await gc.sent("GET", "/", "editor", headers={"Host": "editor-abc.machines.example"})
    assert sent["host"] == "editor-abc.machines.example"
    assert header(sent, "X-Forwarded-Host") == []


async def test_the_agents_daemon_gets_its_loopback_name_and_no_origin(gc, stamps):
    """It answers its own address only, and no page in a browser: the Agents window's page was judged by
    GraphCore's proxy, which let it in with a ticket, so the router puts both right. The daemon stamps
    activity for itself."""
    sent = await gc.sent("POST", "/v1/list?x=1", "agents", data=b"{}", headers={
        "Host": "agents-abc.sbx.example.dev", "Origin": "https://agents-abc.sbx.example.dev"})
    assert sent["host"] == f"127.0.0.1:{gc.ports['agents']}"
    assert header(sent, "Origin") == [] and sent["path"] == "/v1/list?x=1" and sent["body"] == "{}"
    assert not stamps.stamped


async def test_the_agents_windows_socket_gets_its_loopback_name_and_no_origin(gc):
    seen = {}
    gc.handlers["agents"] = ws_upstream(seen)
    async with gc.ws("/", "agents", headers={"Host": "agents-abc.sbx.example.dev", "X-GC-Owner": "1",
                                             "Origin": "https://agents-abc.sbx.example.dev"}) as ws:
        await ws.send_str("x")
        assert (await ws.receive(timeout=3)).data == "echo:x"
    assert seen["headers"]["Host"] == f"127.0.0.1:{gc.ports['agents']}"
    assert "Origin" not in seen["headers"]
    assert seen["headers"]["X-GC-Owner"] == "1"  # whose window it is, as the proxy says


async def test_end_to_end_headers_pass_and_hop_by_hop_headers_do_not(gc, backend):
    port = await backend(echo)
    sent = await gc.sent("POST", "/", f"port:{port}", data=b"{}", headers={
        "Authorization": "Bearer placeholder", "Cookie": "a=1; b=2", "Content-Type": "application/json",
        "X-Custom": "kept", "Accept-Language": "fr", "User-Agent": "test-agent/1",
        "Connection": "keep-alive, X-Per-Hop", "X-Per-Hop": "dropped", "Keep-Alive": "timeout=5",
        "Proxy-Authorization": "Basic placeholder", "TE": "trailers",
    })
    assert header(sent, "Authorization") == ["Bearer placeholder"]
    assert header(sent, "Cookie") == ["a=1; b=2"]
    assert header(sent, "Content-Type") == ["application/json"]
    assert header(sent, "X-Custom") == ["kept"]
    assert header(sent, "Accept-Language") == ["fr"]
    assert header(sent, "User-Agent") == ["test-agent/1"]
    for dropped in ("X-Per-Hop", "Keep-Alive", "Proxy-Authorization", "TE"):
        assert header(sent, dropped) == [], dropped
    assert sent["body"] == "{}"


async def test_the_router_adds_no_headers_of_its_own_to_a_daemon_request(gc):
    sent = await gc.sent("GET", "/", "terminal", headers={"User-Agent": "ua", "Accept": "*/*"},
                         skip_auto_headers=["Accept-Encoding"])
    names = sorted(k.lower() for k, _ in sent["headers"])
    assert names == ["accept", "host", "user-agent"]


@pytest.mark.parametrize("method", ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
async def test_methods_and_bodies_are_forwarded(gc, backend, method):
    port = await backend(echo)
    body = None if method in ("GET", "OPTIONS") else b"payload \x00\xff"
    sent = await gc.sent(method, "/thing", f"port:{port}", data=body)
    assert sent["method"] == method
    assert sent["body"] == (body or b"").decode("latin-1")


async def test_head_is_forwarded_without_a_body(gc, backend):
    async def handler(request):
        return web.Response(text="twelve bytes", headers={"X-Method": request.method})

    port = await backend(handler)
    status, headers, body = await gc.call("HEAD", "/", f"port:{port}")
    assert (status, body) == (200, b"")
    assert headers["X-Method"] == "HEAD"
    assert headers["Content-Length"] == "12"


async def test_cookies_are_never_shared_between_clients(gc, backend):
    async def handler(request):
        response = web.json_response({"cookie": request.headers.get("Cookie")})
        response.set_cookie("session", "first-client")
        return response

    port = await backend(handler)
    await gc.get("/", f"port:{port}")
    async with aiohttp.ClientSession() as other:
        async with other.get(gc.url + "/", headers={T: f"port:{port}"}) as response:
            assert (await response.json()) == {"cookie": None}


# ─── what the client receives ───────────────────────────────────────────────

async def test_status_reason_headers_and_body_come_back_unchanged(gc, backend):
    async def handler(request):
        response = web.Response(status=418, reason="Teapot Indeed", body=b"short and stout",
                                content_type="text/x-tea")
        response.headers.add("Set-Cookie", "a=1; Path=/")
        response.headers.add("Set-Cookie", "b=2; Path=/; HttpOnly")
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Content-Security-Policy"] = "default-src 'self'"
        response.headers["ETag"] = '"abc"'
        return response

    port = await backend(handler)
    async with gc.session.get(gc.url + "/", headers={T: f"port:{port}"}) as response:
        assert (response.status, response.reason) == (418, "Teapot Indeed")
        assert await response.read() == b"short and stout"
        assert response.headers.getall("Set-Cookie") == ["a=1; Path=/", "b=2; Path=/; HttpOnly"]
        assert response.headers["X-Frame-Options"] == "DENY"
        assert response.headers["Content-Security-Policy"] == "default-src 'self'"
        assert response.headers["ETag"] == '"abc"'
        assert response.headers["Content-Type"] == "text/x-tea"


async def test_redirects_are_passed_on_not_followed(gc, backend):
    async def handler(request):
        raise web.HTTPFound("https://elsewhere.example/login?next=/")

    port = await backend(handler)
    status, headers, _ = await gc.get("/", f"port:{port}")
    assert status == 302
    assert headers["Location"] == "https://elsewhere.example/login?next=/"


async def test_an_apps_absolute_redirect_to_itself_becomes_a_path(gc, backend):
    """Host is rewritten to localhost:<n>, so apps build redirects to it."""
    port = 0

    async def handler(request):
        return web.Response(status=302, headers={"Location": request.query["to"].replace("PORT", str(port))})

    port = await backend(handler)
    cases = {
        "http://localhost:PORT/next?a=1#frag": "/next?a=1#frag",
        "http://127.0.0.1:PORT": "/",
        "http://localhost:1/other-port": "http://localhost:1/other-port",
        "/relative": "/relative",
        "https://example.com/x": "https://example.com/x",
    }
    for location, expected in cases.items():
        _, headers, _ = await gc.get("/", f"port:{port}", params={"to": location})
        assert headers["Location"] == expected.replace("PORT", str(port)), location


async def test_compressed_responses_pass_through_untouched(gc, backend):
    packed = gzip.compress(b"x" * 10000)

    async def handler(request):
        return web.Response(body=packed, headers={"Content-Encoding": "gzip", "Content-Type": "text/css"})

    port = await backend(handler)
    status, headers, body = await gc.get("/app.css", f"port:{port}", headers={"Accept-Encoding": "gzip, br"})
    assert status == 200
    assert headers["Content-Encoding"] == "gzip"
    assert body == packed


async def test_accept_encoding_is_not_invented_or_changed_for_app_ports(gc, backend):
    port = await backend(echo)
    sent = await gc.sent("GET", "/", f"port:{port}", headers={"Accept-Encoding": "br, zstd", "Accept": "text/html"})
    assert header(sent, "Accept-Encoding") == ["br, zstd"]
    sent = await gc.sent("GET", "/", f"port:{port}", skip_auto_headers=["Accept-Encoding"])
    assert header(sent, "Accept-Encoding") == []


# ─── upstream not there ─────────────────────────────────────────────────────

async def test_dead_app_port_is_502_not_listening_at_once(gc):
    port = free_port()
    started = time.monotonic()
    status, headers, body = await gc.get("/", f"port:{port}")
    assert time.monotonic() - started < 1.0
    assert status == 502
    assert json.loads(body) == {"code": "not_listening", "target": f"port:{port}"}
    assert headers["Content-Type"].startswith("application/json")


async def test_dead_daemon_is_502_naming_the_daemon(gc):
    dead = free_port()  # the fixture's daemons are alive: a second router, its editor not started
    port = free_port()
    runner = await router.serve("127.0.0.1", port, daemon_ports={**gc.ports, "editor": dead})
    try:
        async with gc.session.get(f"http://127.0.0.1:{port}/", headers={T: "editor"}) as response:
            assert response.status == 502
            assert await response.json() == {"code": "not_listening", "target": "editor"}
    finally:
        await runner.cleanup()


async def test_websocket_to_a_dead_port_is_502_not_listening(gc):
    port = free_port()
    with pytest.raises(aiohttp.WSServerHandshakeError) as refused:
        await gc.ws("/", f"port:{port}")
    assert refused.value.status == 502
    status, _, body = await gc.get("/", f"port:{port}", headers={
        "Connection": "Upgrade", "Upgrade": "websocket", "Sec-WebSocket-Version": "13",
        "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ=="})
    assert status == 502
    assert json.loads(body) == {"code": "not_listening", "target": f"port:{port}"}


async def test_post_to_a_dead_port_is_502_too(gc):
    port = free_port()
    status, _, body = await gc.call("POST", "/api", f"port:{port}", data=b"x" * 100_000)
    assert status == 502
    assert json.loads(body)["code"] == "not_listening"


async def test_upstream_that_hangs_up_is_502_upstream_error(gc):
    async def slam(reader, writer):
        await reader.read(100)
        writer.close()

    server = await asyncio.start_server(slam, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        status, _, body = await gc.get("/", f"port:{port}")
    finally:
        server.close()
    assert status == 502
    assert json.loads(body) == {"code": "upstream_error", "target": f"port:{port}"}


# ─── streaming ──────────────────────────────────────────────────────────────

async def test_response_is_streamed_as_it_is_produced(gc, backend):
    """An event stream: each event reaches the client before the next exists."""
    proceed = asyncio.Event()

    async def events(request):
        response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
        await response.prepare(request)
        await response.write(b"data: one\n\n")
        await asyncio.wait_for(proceed.wait(), timeout=5)
        await response.write(b"data: two\n\n")
        return response

    port = await backend(events)
    async with gc.session.get(gc.url + "/events", headers={T: f"port:{port}"}) as response:
        assert response.headers["Content-Type"] == "text/event-stream"
        first = await asyncio.wait_for(response.content.readany(), timeout=2)
        assert first == b"data: one\n\n"
        proceed.set()
        assert await asyncio.wait_for(response.content.read(), timeout=2) == b"data: two\n\n"


async def test_request_body_is_streamed_as_it_is_sent(gc, backend):
    """The upstream reads the first part of an upload while the client still holds the rest."""
    first_part_seen = asyncio.Event()
    received = []

    async def upload(request):
        async for chunk in request.content.iter_any():
            received.append(chunk)
            first_part_seen.set()
        return web.Response(text=str(sum(len(c) for c in received)))

    async def body():
        yield b"a" * 1000
        await asyncio.wait_for(first_part_seen.wait(), timeout=5)
        yield b"b" * 1000

    port = await backend(upload)
    status, _, text = await gc.call("POST", "/upload", f"port:{port}", data=body())
    assert (status, text) == (200, b"2000")


async def test_client_going_away_ends_the_upstream_request(gc, backend):
    upstream_ended = asyncio.Event()

    async def forever(request):
        response = web.StreamResponse()
        await response.prepare(request)
        try:
            while True:
                await response.write(b"tick\n")
                await asyncio.sleep(0.05)
        finally:
            upstream_ended.set()

    port = await backend(forever)
    response = await gc.session.get(gc.url + "/", headers={T: f"port:{port}"})
    assert await response.content.readany()
    response.close()
    await asyncio.wait_for(upstream_ended.wait(), timeout=3)


async def test_upstream_dying_mid_body_does_not_look_like_a_complete_response(gc, backend):
    async def half(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\nonly this much")
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(half, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        with pytest.raises(aiohttp.ClientError):
            await gc.get("/", f"port:{port}")
    finally:
        server.close()


async def test_long_headers_are_accepted(gc, backend):
    port = await backend(echo)
    cookie = "session=" + "c" * 20000
    sent = await gc.sent("GET", "/?q=" + "q" * 20000, f"port:{port}", headers={"Cookie": cookie})
    assert header(sent, "Cookie") == [cookie]


# ─── websockets ─────────────────────────────────────────────────────────────

def ws_upstream(seen: dict, protocols=()):
    """An upstream WebSocket that echoes, and records the handshake and the close."""

    async def handler(request):
        seen["headers"] = dict(request.headers)
        seen["path"] = request.raw_path
        ws = web.WebSocketResponse(protocols=protocols, autoping=False, max_msg_size=0)
        await ws.prepare(request)
        async for msg in ws:
            if msg.type == WSMsgType.TEXT:
                if msg.data.startswith("close:"):
                    await ws.close(code=int(msg.data[6:]), message=b"upstream says bye")
                    break
                await ws.send_str("echo:" + msg.data)
            elif msg.type == WSMsgType.BINARY:
                await ws.send_bytes(msg.data[::-1])
            elif msg.type == WSMsgType.PING:
                seen["ping"] = msg.data
                await ws.pong(b"pong:" + msg.data)
        seen["close"] = (ws.close_code, getattr(ws, "_gc_reason", None))
        return ws

    return handler


async def test_websocket_relays_text_and_binary_both_ways(gc, backend):
    seen = {}
    port = await backend(ws_upstream(seen))
    async with gc.ws("/socket?token=abc%2F1", f"port:{port}") as ws:
        await ws.send_str("hello")
        assert (await ws.receive(timeout=3)).data == "echo:hello"
        await ws.send_bytes(b"\x00\x01\x02")
        message = await ws.receive(timeout=3)
        assert (message.type, message.data) == (WSMsgType.BINARY, b"\x02\x01\x00")
    assert seen["path"] == "/socket?token=abc%2F1"
    assert T not in seen["headers"]
    assert seen["headers"]["Host"] == f"localhost:{port}"


@pytest.mark.parametrize("name", ["terminal", "browser", "editor", "agents"])
async def test_websocket_reaches_each_daemon(gc, name):
    seen = {}
    gc.handlers[name] = ws_upstream(seen)
    async with gc.ws("/?s=7", name) as ws:
        await ws.send_str("x")
        assert (await ws.receive(timeout=3)).data == "echo:x"
    assert seen["path"] == "/?s=7"


async def test_websocket_subprotocol_chosen_by_the_upstream_reaches_the_client(gc, backend):
    seen = {}
    port = await backend(ws_upstream(seen, protocols=("second", "third")))
    async with gc.ws("/", f"port:{port}", protocols=("first", "second")) as ws:
        assert ws.protocol == "second"
    assert seen["headers"]["Sec-WebSocket-Protocol"].replace(" ", "") == "first,second"


async def test_websocket_without_a_common_subprotocol_has_none(gc, backend):
    port = await backend(ws_upstream({}, protocols=("other",)))
    async with gc.ws("/", f"port:{port}", protocols=("first",)) as ws:
        assert ws.protocol is None


async def test_websocket_close_code_and_reason_from_the_upstream_reach_the_client(gc, backend):
    port = await backend(ws_upstream({}))
    async with gc.ws("/", f"port:{port}", autoclose=False) as ws:
        await ws.send_str("close:4321")
        message = await ws.receive(timeout=3)
        assert message.type == WSMsgType.CLOSE
        assert (message.data, message.extra) == (4321, "upstream says bye")


async def test_websocket_close_code_and_reason_from_the_client_reach_the_upstream(gc, backend):
    closed = asyncio.get_running_loop().create_future()

    async def handler(request):
        ws = web.WebSocketResponse(autoclose=False)
        await ws.prepare(request)
        message = await ws.receive()
        closed.set_result((message.type, message.data, message.extra))
        await ws.close()
        return ws

    port = await backend(handler)
    ws = await gc.ws("/", f"port:{port}")
    await ws.close(code=4002, message=b"client is done")
    assert await asyncio.wait_for(closed, timeout=3) == (WSMsgType.CLOSE, 4002, "client is done")


async def test_websocket_ping_and_pong_are_relayed_end_to_end(gc, backend):
    seen = {}
    port = await backend(ws_upstream(seen))
    async with gc.ws("/", f"port:{port}", autoping=False) as ws:
        await ws.ping(b"are you there")
        message = await ws.receive(timeout=3)
        assert (message.type, message.data) == (WSMsgType.PONG, b"pong:are you there")
    assert seen["ping"] == b"are you there"


async def test_websocket_ping_from_the_upstream_reaches_the_client(gc, backend):
    ponged = asyncio.get_running_loop().create_future()

    async def handler(request):
        ws = web.WebSocketResponse(autoping=False)
        await ws.prepare(request)
        await ws.ping(b"server ping")
        async for msg in ws:
            if msg.type == WSMsgType.PONG and not ponged.done():
                ponged.set_result(msg.data)
        return ws

    port = await backend(handler)
    async with gc.ws("/", f"port:{port}", autoping=False) as ws:
        message = await ws.receive(timeout=3)
        assert (message.type, message.data) == (WSMsgType.PING, b"server ping")
        await ws.pong(b"client pong")
        assert await asyncio.wait_for(ponged, timeout=3) == b"client pong"


async def test_websocket_large_message_is_relayed_whole(gc, backend):
    port = await backend(ws_upstream({}))
    payload = os.urandom(6 * 1024 * 1024)
    async with gc.ws("/", f"port:{port}", max_msg_size=0) as ws:
        await ws.send_bytes(payload)
        message = await ws.receive(timeout=20)
    assert message.data == payload[::-1]


async def test_websocket_refused_by_the_upstream_keeps_its_status(gc, backend):
    async def handler(request):
        return web.Response(status=403, text="no sockets here")

    port = await backend(handler)
    with pytest.raises(aiohttp.WSServerHandshakeError) as refused:
        await gc.ws("/", f"port:{port}")
    assert refused.value.status == 403


async def test_client_vanishing_closes_the_upstream_websocket(gc, backend):
    seen = {}
    done = asyncio.Event()
    inner = ws_upstream(seen)

    async def handler(request):
        try:
            return await inner(request)
        finally:
            done.set()

    port = await backend(handler)
    ws = await gc.ws("/", f"port:{port}")
    await ws.send_str("x")
    await ws.receive(timeout=3)
    ws._response.close()  # no close frame: the connection just dies
    await asyncio.wait_for(done.wait(), timeout=5)


# ─── the router's own paths ─────────────────────────────────────────────────

async def fake_docker(path: str, status: bytes = b"200 OK"):
    async def answer(reader, writer):
        await reader.readuntil(b"\r\n\r\n")
        writer.write(b"HTTP/1.0 " + status + b"\r\nContent-Length: 2\r\n\r\nOK")
        await writer.drain()
        writer.close()

    return await asyncio.start_unix_server(answer, path)


async def test_health_reports_every_daemon(gc, tmp_path, monkeypatch):
    sock = str(tmp_path / "docker.sock")
    docker = await fake_docker(sock)
    monkeypatch.setenv("GC_DOCKER_SOCKET", sock)
    try:
        status, headers, body = await gc.get("/__gc/health", None)
    finally:
        docker.close()
    assert status == 200
    assert headers["Content-Type"].startswith("application/json")
    assert json.loads(body) == {
        "ok": True, "daemons": {"terminal": True, "browser": True, "editor": True, "agents": True, "docker": True}}


async def test_health_says_which_daemon_is_down(gc):
    """Still 200: the router answered. The body says what is not up (docker, here)."""
    status, _, body = await gc.get("/__gc/health", None)
    assert status == 200
    assert json.loads(body) == {
        "ok": False, "daemons": {"terminal": True, "browser": True, "editor": True, "agents": True, "docker": False}}


async def test_health_with_a_dead_daemon(gc, tmp_path, monkeypatch):
    port = free_port()
    runner = await router.serve("127.0.0.1", port, daemon_ports={**gc.ports, "browser": free_port()})
    try:
        async with gc.session.get(f"http://127.0.0.1:{port}/__gc/health") as response:
            body = await response.json()
    finally:
        await runner.cleanup()
    assert body["ok"] is False
    assert body["daemons"]["browser"] is False and body["daemons"]["terminal"] is True


async def test_health_path_with_a_target_belongs_to_the_target(gc, backend):
    port = await backend(echo)
    sent = await gc.sent("GET", "/__gc/health", f"port:{port}")
    assert sent["path"] == "/__gc/health"


async def test_activity_post_is_204_and_stamps(gc, stamps):
    for target in ("editor", None):
        stamps.reset()
        status, _, body = await gc.call("POST", "/__gc/activity", target)
        assert (status, body) == (204, b"")
        assert stamps.stamped, target


async def test_activity_post_never_reaches_the_editor(gc):
    reached = []

    async def editor(request):
        reached.append(request.path)
        return web.Response()

    gc.handlers["editor"] = editor
    await gc.call("POST", "/__gc/activity", "editor")
    await gc.get("/__gc/activity.js", "editor")
    assert reached == []


async def test_activity_get_is_405_and_stamps_nothing(gc, stamps):
    status, headers, _ = await gc.get("/__gc/activity", "editor")
    assert status == 405
    assert headers["Allow"] == "POST"
    assert not stamps.stamped


async def test_activity_script_is_served(gc, stamps):
    for target in ("editor", None):
        status, headers, body = await gc.get("/__gc/activity.js", target)
        assert status == 200
        assert headers["Content-Type"].startswith("text/javascript")
        script = body.decode()
        for needed in ("keydown", "pointerdown", "wheel", "paste", "capture: true", "15000",
                       "'/__gc/activity'", "method: 'POST'"):
            assert needed in script, needed
    assert not stamps.stamped, "fetching the script is not activity"


# ─── editor: the injected script ────────────────────────────────────────────

PAGE = b"<!DOCTYPE html><html><head><meta charset=utf-8><title>Editor</title></head><body>workbench</body></html>"
INJECTED = PAGE.replace(b"</head>", TAG + b"</head>")


def page(body: bytes = PAGE, **headers):
    async def handler(request):
        handler.requests.append(request)
        return web.Response(body=body, headers={"Content-Type": "text/html; charset=utf-8", **headers})

    handler.requests = []
    return handler


async def test_editor_html_gets_the_script_before_head_end(gc):
    gc.handlers["editor"] = page(**{"Content-Security-Policy": "script-src 'self'", "Set-Cookie": "vscode-tkn=x"})
    status, headers, body = await gc.get("/?folder=/workspace", "editor", headers=DOC)
    assert status == 200
    assert body == INJECTED
    assert body.count(TAG) == 1
    assert int(headers["Content-Length"]) == len(INJECTED)
    assert headers["Content-Type"] == "text/html; charset=utf-8"
    assert headers["Content-Security-Policy"] == "script-src 'self'"
    assert headers["Set-Cookie"] == "vscode-tkn=x"
    assert "Content-Encoding" not in headers


def workbench_page(configuration: dict) -> bytes:
    """openvscode-server's page: its web configuration is HTML-escaped JSON in a meta tag."""
    settings = html.escape(json.dumps(configuration), quote=True)
    return (f'<!DOCTYPE html><html><head><meta charset="utf-8"><meta id="vscode-workbench-web-configuration" '
            f'data-settings="{settings}"><title>Editor</title></head><body></body></html>').encode()


def web_configuration(body: bytes) -> dict:
    found = re.search(rb'id="vscode-workbench-web-configuration" data-settings="([^"]*)"', body)
    return json.loads(html.unescape(found.group(1).decode()))


async def test_the_editor_page_gets_the_machines_editor_settings_as_vscodes_defaults(gc):
    # A browser's first visit: VS Code decides what to open and how to look before it reads the settings file.
    settings = {"workbench.startupEditor": "none", "chat.disableAIFeatures": True,
                "editor.fontFamily": "\"Fira Code\", <mono> & 'co'"}
    with open(os.environ["GC_EDITOR_SETTINGS"], "w") as f:
        json.dump(settings, f)
    own = {"remoteAuthority": "127.0.0.1:7783", "folderUri": {"$mid": 1, "path": "/workspace"},
           "configurationDefaults": {"chat.disableAIFeatures": False, "files.autoSave": "off"}}
    gc.handlers["editor"] = page(workbench_page(own))

    status, headers, body = await gc.get("/?folder=/workspace", "editor", headers=DOC)

    assert status == 200 and body.count(TAG) == 1
    assert int(headers["Content-Length"]) == len(body)
    assert web_configuration(body) == {
        **own, "configurationDefaults": {"files.autoSave": "off", **settings},
    }


@pytest.mark.parametrize("settings", [None, "// a comment, as VS Code allows\n{}", "[]"])
async def test_the_editor_page_is_left_as_it_is_without_settings_it_can_read(gc, settings):
    if settings is not None:
        with open(os.environ["GC_EDITOR_SETTINGS"], "w") as f:
            f.write(settings)
    original = workbench_page({"remoteAuthority": "127.0.0.1:7783"})
    gc.handlers["editor"] = page(original)

    _, _, body = await gc.get("/", "editor", headers=DOC)

    assert body == original.replace(b"</head>", TAG + b"</head>")


async def test_a_page_without_a_web_configuration_gets_only_the_script(gc):
    with open(os.environ["GC_EDITOR_SETTINGS"], "w") as f:
        json.dump({"workbench.startupEditor": "none"}, f)
    gc.handlers["editor"] = page()

    _, _, body = await gc.get("/", "editor", headers=DOC)

    assert body == INJECTED


async def test_editor_documents_are_requested_uncompressed(gc):
    handler = page()
    gc.handlers["editor"] = handler
    await gc.get("/", "editor", headers={**DOC, "Accept-Encoding": "gzip, deflate, br, zstd"})
    assert handler.requests[0].headers["Accept-Encoding"] == "identity"


@pytest.mark.parametrize("encoding, pack", [
    ("gzip", gzip.compress),
    ("deflate", zlib.compress),
])
async def test_editor_html_compressed_anyway_is_unpacked_injected_and_relabelled(gc, encoding, pack):
    gc.handlers["editor"] = page(pack(PAGE), **{"Content-Encoding": encoding})
    status, headers, body = await gc.get("/", "editor", headers=DOC)
    assert status == 200
    assert body == INJECTED
    assert "Content-Encoding" not in headers
    assert int(headers["Content-Length"]) == len(INJECTED)


async def test_editor_html_in_an_encoding_we_cannot_undo_passes_untouched(gc):
    opaque = b"\x1b\x03pretend-brotli" + PAGE[::-1]
    gc.handlers["editor"] = page(opaque, **{"Content-Encoding": "br"})
    status, headers, body = await gc.get("/", "editor", headers=DOC)
    assert status == 200
    assert body == opaque
    assert headers["Content-Encoding"] == "br"


async def test_editor_html_sent_in_chunks_is_injected(gc):
    async def chunked(request):
        response = web.StreamResponse(headers={"Content-Type": "text/html"})
        await response.prepare(request)
        for i in range(0, len(PAGE), 7):
            await response.write(PAGE[i:i + 7])
            await asyncio.sleep(0)
        return response

    gc.handlers["editor"] = chunked
    status, headers, body = await gc.get("/", "editor", headers=DOC)
    assert body == INJECTED
    assert int(headers["Content-Length"]) == len(INJECTED)
    assert "Transfer-Encoding" not in headers


async def test_editor_html_head_tag_is_matched_whatever_its_case(gc):
    gc.handlers["editor"] = page(b"<HTML><HEAD><TITLE>x</TITLE></HEAD ><BODY></BODY></HTML>")
    _, _, body = await gc.get("/", "editor", headers=DOC)
    assert body == b"<HTML><HEAD><TITLE>x</TITLE>" + TAG + b"</HEAD ><BODY></BODY></HTML>"


async def test_editor_html_without_a_head_is_left_alone(gc):
    gc.handlers["editor"] = page(b"<p>fragment</p>")
    _, headers, body = await gc.get("/", "editor", headers=DOC)
    assert body == b"<p>fragment</p>"
    assert headers["Content-Length"] == "15"


async def test_editor_html_too_large_to_hold_is_streamed_untouched(gc, monkeypatch):
    monkeypatch.setattr(router, "INJECT_LIMIT", 64)
    gc.handlers["editor"] = page()
    _, headers, body = await gc.get("/", "editor", headers=DOC)
    assert body == PAGE
    assert int(headers["Content-Length"]) == len(PAGE)

    async def chunked(request):
        response = web.StreamResponse(headers={"Content-Type": "text/html"})
        await response.prepare(request)
        for i in range(0, len(PAGE), 16):
            await response.write(PAGE[i:i + 16])
        return response

    gc.handlers["editor"] = chunked
    _, _, body = await gc.get("/", "editor", headers=DOC)
    assert body == PAGE


async def test_editor_responses_that_are_not_html_pass_byte_for_byte(gc):
    payload = b'{"html": "<html><head></head></html>"}'

    async def handler(request):
        return web.Response(body=payload, content_type=request.query["type"])

    gc.handlers["editor"] = handler
    for content_type in ("application/json", "text/javascript", "text/plain", "application/xhtml+xml", "image/svg+xml"):
        _, headers, body = await gc.get("/x", "editor", params={"type": content_type})
        assert body == payload, content_type
        assert headers["Content-Type"].startswith(content_type)


async def test_editor_html_that_is_not_a_200_get_is_left_alone(gc):
    async def not_found(request):
        return web.Response(status=404, body=PAGE, content_type="text/html")

    gc.handlers["editor"] = not_found
    assert (await gc.get("/missing", "editor", headers=DOC))[2] == PAGE
    gc.handlers["editor"] = page()
    assert (await gc.call("POST", "/", "editor", data=b"x"))[2] == PAGE
    status, headers, body = await gc.call("HEAD", "/", "editor")
    assert (status, body) == (200, b"")
    assert int(headers["Content-Length"]) == len(PAGE)


async def test_html_from_everything_but_the_editor_is_never_touched(gc, backend):
    port = await backend(page())
    gc.handlers["terminal"] = page()
    gc.handlers["browser"] = page()
    for target in (f"port:{port}", "terminal", "browser"):
        _, headers, body = await gc.get("/", target, headers=DOC)
        assert body == PAGE, target
        assert int(headers["Content-Length"]) == len(PAGE)


# ─── activity ───────────────────────────────────────────────────────────────

@pytest.fixture
async def app(gc, backend):
    """An app port; returns its target value."""
    return f"port:{await backend(echo)}"


async def test_app_document_navigation_stamps(gc, app, stamps):
    await gc.get("/", app, headers=DOC)
    assert stamps.stamped


async def test_app_navigation_without_fetch_metadata_is_judged_by_accept(gc, app, stamps):
    """Older browsers and plain HTTP clients send no Sec-Fetch-Dest."""
    await gc.get("/", app, headers={"Accept": "application/json, text/html"})
    assert not stamps.stamped, "text/html must come first"
    await gc.get("/", app, headers={"Accept": "*/*"})
    assert not stamps.stamped
    await gc.get("/", app)
    assert not stamps.stamped
    await gc.get("/", app, headers={"Accept": "text/html,application/xhtml+xml,*/*;q=0.8"})
    assert stamps.stamped


@pytest.mark.parametrize("dest", ["empty", "script", "style", "image", "font", "worker", "iframe", "frame",
                                  "manifest", "audio", "video", "embed", "object", "serviceworker", ""])
async def test_app_get_that_is_not_a_document_navigation_stamps_nothing(gc, app, stamps, dest):
    """When the browser says what the request is for, its word decides (Accept does not)."""
    await gc.get("/thing", app, headers={"Sec-Fetch-Dest": dest, "Accept": "text/html"})
    assert not stamps.stamped


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
async def test_app_write_stamps(gc, app, stamps, method):
    await gc.call(method, "/api/thing", app, data=b"{}", headers={"Sec-Fetch-Dest": "empty"})
    assert stamps.stamped


@pytest.mark.parametrize("method", ["HEAD", "OPTIONS"])
async def test_app_head_and_options_stamp_nothing(gc, app, stamps, method):
    await gc.call(method, "/", app, headers=DOC)
    assert not stamps.stamped


async def test_app_websocket_stamps_nothing(gc, backend, stamps):
    port = await backend(ws_upstream({}))
    async with gc.ws("/hmr", f"port:{port}", headers={"Accept": "text/html"}) as ws:
        await ws.send_str("from the page")
        await ws.receive(timeout=3)
    assert not stamps.stamped


async def test_untouched_app_port_window_stamps_nothing(gc, backend, stamps):
    """A page left open: polling, assets, an event stream, HMR chatter, preflights."""
    events_open = asyncio.Event()

    async def dev_server(request):
        if request.headers.get("Upgrade", "").lower() == "websocket":
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await ws.send_str('{"type":"connected"}')
            async for msg in ws:
                await ws.send_str('{"type":"pong"}')
            return ws
        if request.path == "/events":
            response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
            await response.prepare(request)
            events_open.set()
            for _ in range(3):
                await response.write(b"data: tick\n\n")
                await asyncio.sleep(0.05)
            return response
        return web.Response(body=PAGE, content_type="text/html")

    target = f"port:{await backend(dev_server)}"
    await gc.get("/", target, headers=DOC)          # the person opens the page: that is activity
    assert stamps.stamped
    stamps.reset()

    # From here on nobody touches it.
    fetch = {"Sec-Fetch-Dest": "empty", "Sec-Fetch-Mode": "cors", "Accept": "*/*"}
    for _ in range(3):
        await gc.get("/api/status", target, headers=fetch)                              # polling
    await gc.get("/src/main.js", target, headers={"Sec-Fetch-Dest": "script", "Accept": "*/*"})
    await gc.get("/logo.png", target, headers={"Sec-Fetch-Dest": "image", "Accept": "image/*"})
    await gc.get("/app.css", target, headers={"Sec-Fetch-Dest": "style", "Accept": "text/css"})
    await gc.get("/events", target, headers={**fetch, "Accept": "text/event-stream"})   # event stream
    await gc.call("OPTIONS", "/api/save", target, headers={"Access-Control-Request-Method": "POST"})
    await gc.call("HEAD", "/", target)
    async with gc.ws("/", target, protocols=("vite-hmr",)) as ws:                       # HMR socket
        await ws.receive(timeout=3)
        await ws.send_str('{"type":"ping"}')
        await ws.receive(timeout=3)
        await ws.ping()
    assert events_open.is_set()
    assert not stamps.stamped


async def test_untouched_editor_window_stamps_nothing(gc, stamps):
    """An editor left open: its document, assets, sockets and its own POSTs.

    Only POST /__gc/activity, which the injected script sends on real input,
    counts for the editor.
    """
    async def editor(request):
        if request.headers.get("Upgrade", "").lower() == "websocket":
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            async for msg in ws:
                await ws.send_bytes(b"\x00ack")
            return ws
        if request.path == "/":
            return web.Response(body=PAGE, content_type="text/html")
        return web.Response(body=b"{}", content_type="application/json")

    gc.handlers["editor"] = editor
    _, _, body = await gc.get("/?folder=/workspace", "editor", headers=DOC)   # opening the window
    assert TAG in body
    await gc.get("/__gc/activity.js", "editor", headers={"Sec-Fetch-Dest": "script"})
    await gc.get("/stable-abc/static/out/vs/workbench/workbench.web.main.js", "editor",
                 headers={"Sec-Fetch-Dest": "script"})
    await gc.get("/stable-abc/vscode-remote-resource?path=%2Fworkspace%2Fa.png", "editor",
                 headers={"Sec-Fetch-Dest": "image"})
    await gc.call("POST", "/stable-abc/some/editor/endpoint", "editor", data=b"{}")   # the editor's own writes
    await gc.call("PUT", "/stable-abc/settings", "editor", data=b"{}")
    async with gc.ws("/stable-abc?reconnectionToken=t&skipWebSocketFrames=false", "editor") as ws:
        for _ in range(3):
            await ws.send_bytes(b"\x01keepalive")
            await ws.receive(timeout=3)
        await ws.ping()
    assert not stamps.stamped

    await gc.call("POST", "/__gc/activity", "editor")   # a key was pressed
    assert stamps.stamped


@pytest.mark.parametrize("name", ["terminal", "browser"])
async def test_router_never_stamps_for_terminal_or_browser_traffic(gc, stamps, name):
    """Those daemons stamp for themselves, on input only."""
    gc.handlers[name] = ws_upstream({})
    async with gc.ws("/?s=1", name) as ws:
        await ws.send_bytes(b"typed")
        await ws.receive(timeout=3)
        await ws.send_str('{"type":"resize","cols":80,"rows":24}')
        await ws.receive(timeout=3)
    gc.handlers[name] = echo
    await gc.get("/", name, headers=DOC)
    await gc.call("POST", "/", name, data=b"x")
    assert not stamps.stamped


async def test_health_checks_stamp_nothing(gc, stamps):
    for _ in range(3):
        await gc.get("/__gc/health", None)
    assert not stamps.stamped


async def test_bad_targets_stamp_nothing(gc, stamps):
    await gc.call("POST", "/", "port:7781", data=b"x")
    await gc.call("POST", "/", None, data=b"x")
    await gc.get("/", "port:0", headers=DOC)
    assert not stamps.stamped


# ─── the daemon as the image runs it ────────────────────────────────────────

async def test_router_process_listens_on_all_interfaces_and_stops_on_sigterm(machine):
    from helpers import start_module, stop_process, wait_for_port

    port = free_port("0.0.0.0")
    proc = start_module("gcd.router", "--port", str(port))
    try:
        await asyncio.to_thread(wait_for_port, port)
        # Not just loopback: the platform's proxy comes in over the machine's own address.
        address = socket.gethostbyname(socket.gethostname())
        async with aiohttp.ClientSession() as session:
            async with session.get(f"http://{address}:{port}/__gc/health") as response:
                body = await response.json()
        assert set(body["daemons"]) == {"terminal", "browser", "editor", "agents", "docker"}
    finally:
        code = await asyncio.to_thread(stop_process, proc)
    assert code == 0


def test_accepted_connections_inherit_keepalive_and_the_user_timeout():
    """What closes the outside connections a restored machine is left holding."""
    listener = router.listening_socket("127.0.0.1", 0)
    client = socket.create_connection(listener.getsockname())
    try:
        listener.setblocking(True)
        accepted, _ = listener.accept()
        try:
            assert accepted.getsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE) == 1
            assert accepted.getsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPIDLE) == 30
            assert accepted.getsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPINTVL) == 10
            assert accepted.getsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPCNT) == 3
            assert accepted.getsockopt(socket.IPPROTO_TCP, socket.TCP_USER_TIMEOUT) == 60_000
        finally:
            accepted.close()
    finally:
        client.close()
        listener.close()
