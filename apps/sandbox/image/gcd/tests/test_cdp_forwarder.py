"""
cdp_forwarder.py against a fake Chromium (ported from v1).

How a refusal reaches an agent through Playwright, and through the Playwright
MCP server, is test_browser_live.py's and the project's integration specs'.
"""
import asyncio
import json

import pytest
from aiohttp import ClientSession, WSMsgType, WSServerHandshakeError, web
from aiohttp.test_utils import TestServer

from gcd.cdp_forwarder import (
    CLOSE_MESSAGE, HELD_MESSAGE, NO_BROWSER_MESSAGE, VIEWPORT_MESSAGE, Forwarder, first_the_preferred, serve,
)
from helpers import free_port


class FakeChromium:
    """Answers every command with an empty result and records what it received."""

    def __init__(self):
        self.received: list[dict] = []
        self.sockets: list[web.WebSocketResponse] = []
        self.pages: list[str] = []   # what a client that attaches to every page is told of, in this order
        app = web.Application()
        app.router.add_get("/json/version", self.version)
        app.router.add_get("/json/list", self.list)
        app.router.add_get("/devtools/{kind}/{id}", self.ws)
        self.server = TestServer(app, host="127.0.0.1")

    def url(self, path: str) -> str:
        return f"ws://127.0.0.1:{self.server.port}{path}"

    async def version(self, request):
        return web.json_response({"Browser": "Chrome", "webSocketDebuggerUrl": self.url("/devtools/browser/xyz")})

    async def list(self, request):
        return web.json_response([{"id": "P1", "webSocketDebuggerUrl": self.url("/devtools/page/P1")}])

    async def ws(self, request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        self.sockets.append(ws)
        async for msg in ws:
            command = json.loads(msg.data)
            self.received.append({**command, "path": request.path})
            if command.get("method") == "Target.setAutoAttach" and "sessionId" not in command:
                for target in self.pages:
                    await ws.send_str(json.dumps({"method": "Target.attachedToTarget", "params": {
                        "sessionId": f"S-{target}", "targetInfo": {"targetId": target, "type": "page"},
                        "waitingForDebugger": False}}))
            reply = {"id": command["id"], "result": {}}
            if "sessionId" in command:
                reply["sessionId"] = command["sessionId"]
            await ws.send_str(json.dumps(reply))
        return ws


@pytest.fixture
async def chromium():
    fake = FakeChromium()
    await fake.server.start_server()
    yield fake
    await fake.server.close()


@pytest.fixture
async def forwarder(chromium):
    state = {"endpoint": (chromium.server.port, "/devtools/browser/xyz"), "actions": []}
    fwd = Forwarder(lambda: state["endpoint"], state["actions"].append, port=free_port())
    runner = await serve(fwd)
    state["base"] = f"127.0.0.1:{fwd.port}"
    async with ClientSession() as client:
        state["client"] = client
        yield state
    await runner.cleanup()


@pytest.fixture
async def counted(chromium):
    """A forwarder that reports agents' connections, as the browser daemon's does: yields its state."""
    state = {"endpoint": (chromium.server.port, "/devtools/browser/xyz"), "events": []}

    async def connected():
        state["events"].append("connected")

    fwd = Forwarder(lambda: state["endpoint"], lambda target: state["events"].append(("action", target)),
                    port=free_port(), on_connect=connected, on_disconnect=lambda: state["events"].append("gone"))
    runner = await serve(fwd)
    state["base"] = f"127.0.0.1:{fwd.port}"
    async with ClientSession() as client:
        state["client"] = client
        yield state
    await runner.cleanup()


async def command(ws, id_, method, **extra):
    await ws.send_str(json.dumps({"id": id_, "method": method, **extra}))
    return json.loads((await ws.receive()).data)


async def test_json_version_points_back_at_the_forwarder(forwarder):
    for path in ("/json/version", "/json/version/"):
        async with forwarder["client"].get(f"http://{forwarder['base']}{path}") as resp:
            body = await resp.json()
        assert resp.status == 200
        assert body["webSocketDebuggerUrl"] == f"ws://{forwarder['base']}/devtools/browser/xyz"
    async with forwarder["client"].get(f"http://{forwarder['base']}/json/list") as resp:
        assert (await resp.json())[0]["webSocketDebuggerUrl"] == f"ws://{forwarder['base']}/devtools/page/P1"


async def test_foreign_host_and_any_origin_are_refused(forwarder):
    url = f"http://{forwarder['base']}/json/version"
    async with forwarder["client"].get(url, headers={"Host": "evil.example"}) as resp:
        assert resp.status == 403
    async with forwarder["client"].get(url, headers={"Origin": "http://localhost:3000"}) as resp:
        assert resp.status == 403
    with pytest.raises(WSServerHandshakeError) as exc:
        await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/browser",
                                             headers={"Origin": "http://evil.example"})
    assert exc.value.status == 403


async def test_it_listens_on_loopback_only(forwarder):
    import socket

    port = int(forwarder["base"].rsplit(":", 1)[1])
    address = socket.gethostbyname(socket.gethostname())
    if address.startswith("127."):
        pytest.skip("this host has no other address")
    with pytest.raises(OSError):
        socket.create_connection((address, port), timeout=1).close()


async def test_unknown_paths_are_not_found(forwarder):
    async with forwarder["client"].get(f"http://{forwarder['base']}/json/new") as resp:
        assert resp.status == 404


async def test_without_a_browser_agents_are_told_to_ask_for_one(forwarder):
    forwarder["endpoint"] = None
    async with forwarder["client"].get(f"http://{forwarder['base']}/json/version/") as resp:
        assert resp.status == 503
        assert (await resp.json())["error"] == NO_BROWSER_MESSAGE
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/browser")
    reply = await command(ws, 1, "Browser.getVersion")
    assert reply == {"id": 1, "error": {"code": -32000, "message": NO_BROWSER_MESSAGE}}
    assert (await ws.receive()).type in (WSMsgType.CLOSE, WSMsgType.CLOSED)


async def test_a_stale_endpoint_is_no_browser_too(forwarder):
    """Chromium died and left its DevToolsActivePort file behind."""
    forwarder["endpoint"] = (free_port(), "/devtools/browser/gone")
    async with forwarder["client"].get(f"http://{forwarder['base']}/json/version") as resp:
        assert resp.status == 503
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/browser")
    assert (await command(ws, 1, "Browser.getVersion"))["error"]["message"] == NO_BROWSER_MESSAGE


async def test_frames_pipe_both_ways_and_sessions_are_tracked(forwarder, chromium):
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/browser")
    assert (await command(ws, 1, "Target.setAutoAttach"))["id"] == 1
    attached = {"method": "Target.attachedToTarget",
                "params": {"sessionId": "S1", "targetInfo": {"targetId": "T1", "type": "page"}}}
    child = {"method": "Target.attachedToTarget", "sessionId": "S1",
             "params": {"sessionId": "S2", "targetInfo": {"targetId": "F1", "type": "iframe"}}}
    for event in (attached, child):
        await chromium.sockets[0].send_str(json.dumps(event))
        assert json.loads((await ws.receive()).data) == event

    await command(ws, 2, "Page.navigate", sessionId="S1", params={"url": "about:blank"})
    await command(ws, 3, "Input.dispatchMouseEvent", sessionId="S2")
    await command(ws, 4, "Runtime.evaluate", sessionId="S1")
    await command(ws, 5, "Target.closeTarget", params={"targetId": "T9"})
    await command(ws, 6, "Target.createTarget", params={"url": "about:blank"})
    assert forwarder["actions"] == ["T1", "T1", "T9", None]  # mutating methods only
    assert [c["method"] for c in chromium.received][-5:] == [
        "Page.navigate", "Input.dispatchMouseEvent", "Runtime.evaluate", "Target.closeTarget", "Target.createTarget"]


async def test_a_page_socket_reports_its_own_target(forwarder, chromium):
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/page/P7")
    assert (await command(ws, 1, "DOM.getDocument"))["result"] == {}
    assert forwarder["actions"] == [], "reads are not reported"
    await command(ws, 2, "Input.dispatchKeyEvent")
    assert forwarder["actions"] == ["P7"]
    assert [c["path"] for c in chromium.received] == ["/devtools/page/P7"] * 2


async def test_refusals_carry_the_session_id(forwarder):
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/browser")
    await command(ws, 1, "Target.setAutoAttach")
    reply = await command(ws, 2, "Emulation.setDeviceMetricsOverride", sessionId="S1")
    assert reply == {"id": 2, "sessionId": "S1", "error": {"code": -32000, "message": VIEWPORT_MESSAGE}}


async def test_viewport_and_browser_close_are_always_refused(forwarder, chromium):
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/browser")
    expected = {"Emulation.setDeviceMetricsOverride": VIEWPORT_MESSAGE, "Browser.setWindowBounds": VIEWPORT_MESSAGE,
                "Browser.close": CLOSE_MESSAGE}
    for i, (method, message) in enumerate(expected.items()):
        assert (await command(ws, i, method))["error"]["message"] == message
    assert chromium.received == []
    assert forwarder["actions"] == []


async def test_agent_commands_are_never_activity(forwarder, chromium, stamps):
    """An agent driving the browser is not a person using the machine."""
    ws = await forwarder["client"].ws_connect(f"ws://{forwarder['base']}/devtools/page/P1")
    await command(ws, 1, "Page.navigate", params={"url": "about:blank"})
    await command(ws, 2, "Input.dispatchMouseEvent")
    assert not stamps.stamped


async def test_an_agents_connection_is_reported_before_its_first_command_and_when_it_ends(counted, chromium):
    async with counted["client"].ws_connect(f"ws://{counted['base']}/devtools/browser") as ws:
        await command(ws, 1, "Page.navigate", sessionId="S")
        assert counted["events"] == ["connected", ("action", None)]
        async with counted["client"].ws_connect(f"ws://{counted['base']}/devtools/page/P1") as page:
            await command(page, 1, "Target.getTargets")
            assert counted["events"].count("connected") == 2
    for _ in range(100):
        if counted["events"].count("gone") == 2:
            break
        await asyncio.sleep(0.02)
    assert counted["events"].count("gone") == 2


async def test_a_connection_refused_for_want_of_a_browser_is_no_agent(counted):
    counted["endpoint"] = None
    async with counted["client"].ws_connect(f"ws://{counted['base']}/devtools/browser") as ws:
        reply = await command(ws, 1, "Target.getTargets")
        assert reply["error"]["message"] == NO_BROWSER_MESSAGE
    assert counted["events"] == []


# --- a person takes control -----------------------------------------------------------------------

@pytest.fixture
async def gated(chromium):
    """A forwarder wired as the browser daemon wires it: yields its state."""
    state = {"endpoint": (chromium.server.port, "/devtools/browser/xyz"), "actions": [], "held": False,
             "pointer": [], "busy": [], "commands": 0, "prefer": None, "launched": 0}

    def on_command():
        state["commands"] += 1
        return None

    fwd = Forwarder(
        lambda: state["endpoint"], state["actions"].append, port=free_port(),
        held=lambda: state["held"], on_command=on_command, on_busy=state["busy"].append,
        on_pointer=lambda *seen: state["pointer"].append(seen), prefer=lambda: state["prefer"])
    runner = await serve(fwd)
    state["forwarder"] = fwd
    state["base"] = f"127.0.0.1:{fwd.port}"
    async with ClientSession() as client:
        state["client"] = client
        yield state
    await runner.cleanup()


async def test_while_a_person_has_control_what_would_change_a_page_is_refused_and_reading_is_not(gated, chromium,
                                                                                               monkeypatch):
    from gcd import cdp_forwarder
    monkeypatch.setattr(cdp_forwarder, "_SAY_AGAIN", 0.2)
    async with gated["client"].ws_connect(f"ws://{gated['base']}/devtools/page/P1") as ws:
        gated["held"] = True
        for id_, method in enumerate(
                ("Input.dispatchMouseEvent", "Input.insertText", "Page.navigate", "Page.reload", "Target.createTarget",
                 "Page.handleJavaScriptDialog", "Page.bringToFront", "DOM.setFileInputFiles"), start=1):
            reply = await command(ws, id_, method)
            assert reply == {"id": id_, "error": {"code": -32000, "message": HELD_MESSAGE}}, method
        assert chromium.received == [] and gated["actions"] == []
        # The agent may still look: a snapshot, a screenshot, what the console said. (A moment later:
        # right after a refused click, its scripts are the click's retries and are told of the person.)
        await asyncio.sleep(0.25)
        for id_, method in enumerate(("Runtime.callFunctionOn", "Page.captureScreenshot", "Runtime.evaluate"), start=20):
            assert (await command(ws, id_, method)) == {"id": id_, "result": {}}
        assert [c["method"] for c in chromium.received] == [
            "Runtime.callFunctionOn", "Page.captureScreenshot", "Runtime.evaluate"]
        # The viewport is never the agent's, whoever has control.
        assert (await command(ws, 30, "Emulation.setDeviceMetricsOverride"))["error"]["message"] == VIEWPORT_MESSAGE

        gated["held"] = False
        assert (await command(ws, 40, "Input.insertText")) == {"id": 40, "result": {}}
        assert gated["actions"] == ["P1"]


async def test_an_agent_that_finds_no_browser_is_given_one(chromium):
    state = {"endpoint": None, "launched": 0}

    async def launch():
        state["launched"] += 1
        state["endpoint"] = (chromium.server.port, "/devtools/browser/xyz")

    fwd = Forwarder(lambda: state["endpoint"], lambda target: None, port=free_port(), launch=launch)
    runner = await serve(fwd)
    try:
        async with ClientSession() as client:
            async with client.get(f"http://127.0.0.1:{fwd.port}/json/version") as resp:
                assert resp.status == 200
            async with client.ws_connect(f"ws://127.0.0.1:{fwd.port}/devtools/browser") as ws:
                assert (await command(ws, 1, "Target.getTargets")) == {"id": 1, "result": {}}
        assert state["launched"] == 1  # once: the second comer found it running
    finally:
        await runner.cleanup()


async def test_a_browser_that_cannot_be_started_is_said_as_before(chromium):
    async def launch():
        raise RuntimeError("no display, no Chromium, nothing")

    fwd = Forwarder(lambda: None, lambda target: None, port=free_port(), launch=launch)
    runner = await serve(fwd)
    try:
        async with ClientSession() as client:
            async with client.get(f"http://127.0.0.1:{fwd.port}/json/version") as resp:
                assert resp.status == 503
            async with client.ws_connect(f"ws://127.0.0.1:{fwd.port}/devtools/browser") as ws:
                assert (await command(ws, 1, "Target.getTargets"))["error"]["message"] == NO_BROWSER_MESSAGE
    finally:
        await runner.cleanup()


async def test_where_the_agent_points_is_reported_with_the_page_it_points_in(gated, chromium):
    async with gated["client"].ws_connect(f"ws://{gated['base']}/devtools/page/P1") as ws:
        await command(ws, 1, "Input.dispatchMouseEvent", params={"type": "mouseMoved", "x": 12.5, "y": 40})
        await command(ws, 2, "Input.dispatchMouseEvent", params={"type": "mousePressed", "x": 12.5, "y": 40})
        await command(ws, 3, "Input.dispatchMouseEvent", params={"type": "mouseReleased", "x": 12.5, "y": 40})
        await command(ws, 4, "Input.dispatchMouseEvent", params={"type": "mouseWheel", "x": 1, "y": 2})
        await command(ws, 5, "Input.dispatchKeyEvent", params={"type": "keyDown"})
    assert gated["pointer"] == [("P1", "move", 12.5, 40.0), ("P1", "down", 12.5, 40.0), ("P1", "up", 12.5, 40.0)]
    # Not while a person has control: the agent's mouse went nowhere.
    gated["held"] = True
    async with gated["client"].ws_connect(f"ws://{gated['base']}/devtools/page/P1") as ws:
        await command(ws, 1, "Input.dispatchMouseEvent", params={"type": "mouseMoved", "x": 1, "y": 1})
    assert len(gated["pointer"]) == 3


async def test_every_command_is_announced_first_and_a_connection_says_when_it_waits(chromium):
    order: list = []

    async def wake():
        await asyncio.sleep(0.05)
        order.append("awake")

    def on_command():
        order.append("command")
        return wake() if len([o for o in order if o == "command"]) == 1 else None

    busy: list = []
    fwd = Forwarder(lambda: (chromium.server.port, "/devtools/browser/xyz"), lambda target: None, port=free_port(),
                    on_command=on_command, on_busy=busy.append)
    runner = await serve(fwd)
    try:
        async with ClientSession() as client:
            async with client.ws_connect(f"ws://127.0.0.1:{fwd.port}/devtools/page/P1") as ws:
                await command(ws, 1, "Runtime.evaluate")
                # What on_command returned was awaited before Chromium heard anything.
                assert order == ["command", "awake"] and len(chromium.received) == 1
                await command(ws, 2, "Runtime.evaluate")
                assert busy == [True, False, True, False]
                # A refused command is nobody waiting for anything.
                await command(ws, 3, "Browser.close")
                assert busy == [True, False, True, False] and order.count("command") == 2
    finally:
        await runner.cleanup()


async def test_a_connection_that_ends_while_waiting_is_no_longer_waiting(gated, chromium):
    async def silent(request):
        ws = web.WebSocketResponse()
        await ws.prepare(request)
        async for _ in ws:
            pass
        return ws

    app = web.Application()
    app.router.add_get("/devtools/{kind}/{id}", silent)
    mute = TestServer(app, host="127.0.0.1")
    await mute.start_server()
    try:
        gated["endpoint"] = (mute.port, "/devtools/browser/xyz")
        async with gated["client"].ws_connect(f"ws://{gated['base']}/devtools/page/P1") as ws:
            await ws.send_str(json.dumps({"id": 1, "method": "Runtime.evaluate"}))
            for _ in range(100):
                if gated["busy"]:
                    break
                await asyncio.sleep(0.02)
            assert gated["busy"] == [True]
        for _ in range(100):
            if len(gated["busy"]) == 2:
                break
            await asyncio.sleep(0.02)
        assert gated["busy"] == [True, False]
    finally:
        await mute.close()


async def test_an_agent_that_attaches_to_every_page_hears_first_of_the_one_a_person_is_looking_at(gated, chromium):
    chromium.pages = ["P1", "P2", "P3"]
    gated["prefer"] = "P3"
    async with gated["client"].ws_connect(f"ws://{gated['base']}/devtools/browser") as ws:
        await ws.send_str(json.dumps({"id": 1, "method": "Target.setAutoAttach", "params": {"flatten": True}}))
        seen = [json.loads((await ws.receive()).data) for _ in range(4)]
        assert [(e.get("params") or {}).get("targetInfo", {}).get("targetId") for e in seen[:3]] == ["P3", "P1", "P2"]
        assert seen[3] == {"id": 1, "result": {}}
        # The sessions are known whatever the order: a click in P2 is reported as P2's.
        await command(ws, 2, "Input.dispatchMouseEvent", sessionId="S-P2")
        assert gated["actions"] == ["P2"]


def test_with_nobody_looking_the_pages_come_in_the_order_they_came():
    events = [json.dumps({"method": "Target.attachedToTarget", "params": {"targetInfo": {"targetId": t}}})
              for t in ("A", "B", "C")]
    assert first_the_preferred(events, None) == events
    assert first_the_preferred(events, "Z") == events
    assert first_the_preferred(events, "B") == [events[1], events[0], events[2]]


async def test_a_refused_input_is_said_again_to_the_scripts_playwright_retries_with(gated, chromium, monkeypatch):
    """Playwright tries a refused click again and again, each time by first running a script in the page:
    those scripts are told of the person, as an error Playwright gives up on and passes to whoever called it."""
    from gcd import cdp_forwarder
    monkeypatch.setattr(cdp_forwarder, "_SAY_AGAIN", 0.2)

    def thrown(reply):
        return (reply["result"].get("exceptionDetails") or {}).get("exception", {}).get("description")

    async with gated["client"].ws_connect(f"ws://{gated['base']}/devtools/browser") as ws:
        gated["held"] = True
        assert (await command(ws, 1, "Runtime.callFunctionOn", sessionId="S1")) == {"id": 1, "result": {}, "sessionId": "S1"}
        await command(ws, 2, "Input.dispatchMouseEvent", sessionId="S1")
        # Another page's scripts are not the retry.
        assert thrown(await command(ws, 3, "Runtime.evaluate", sessionId="S2")) is None
        # The one Playwright tidies up with (and shrugs off), then the one its next try begins with.
        for id_ in (4, 5):
            reply = await command(ws, id_, "Runtime.callFunctionOn", sessionId="S1")
            assert reply["sessionId"] == "S1" and thrown(reply) == f"Error: {HELD_MESSAGE}"
        # Those two and no more: what the agent reads next (what the person is doing) is run.
        assert (await command(ws, 6, "Runtime.callFunctionOn", sessionId="S1")) == {"id": 6, "result": {}, "sessionId": "S1"}
        # And only for a moment: a script that comes later is not a retry of anything.
        await command(ws, 60, "Input.dispatchMouseEvent", sessionId="S1")
        await asyncio.sleep(0.25)
        assert (await command(ws, 61, "Runtime.evaluate", sessionId="S1")) == {"id": 61, "result": {}, "sessionId": "S1"}

        # And not once control is handed back: the retry is then the click the agent wanted.
        await command(ws, 7, "Input.dispatchKeyEvent", sessionId="S1")
        gated["held"] = False
        assert (await command(ws, 8, "Runtime.evaluate", sessionId="S1")) == {"id": 8, "result": {}, "sessionId": "S1"}
