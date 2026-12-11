"""cdp.py against a fake Chromium page socket."""
import asyncio
import json

import pytest
from websockets.asyncio.server import serve

from gcd.cdp import Cdp, CdpError


class FakePage:
    """One /devtools/page/<id> socket: answers commands, and sends what the test tells it to."""

    def __init__(self):
        self.received: list[dict] = []
        self.paths: list[str] = []
        self.socket = None
        self.hold = asyncio.Event()   # cleared: answers wait
        self.hold.set()

    async def handle(self, websocket) -> None:
        self.socket = websocket
        self.paths.append(websocket.request.path)
        async for raw in websocket:
            command = json.loads(raw)
            self.received.append(command)
            asyncio.ensure_future(self.answer(websocket, command))

    async def answer(self, websocket, command) -> None:
        if command["method"] == "Slow.answer":
            await self.hold.wait()
        if command["method"] == "Page.refused":
            reply = {"id": command["id"], "error": {"code": -32000, "message": "Not allowed"}}
        else:
            reply = {"id": command["id"], "result": {"echo": command["params"]}}
        try:
            await websocket.send(json.dumps(reply))
        except Exception:
            pass

    async def emit(self, method: str, params: dict) -> None:
        await self.socket.send(json.dumps({"method": method, "params": params}))


@pytest.fixture
async def chromium():
    page = FakePage()
    async with serve(page.handle, "127.0.0.1", 0) as server:
        page.port = server.sockets[0].getsockname()[1]
        yield page


async def test_a_command_is_answered_and_a_refusal_raises(chromium):
    cdp = await Cdp.connect(chromium.port, "TARGET")
    assert chromium.paths == ["/devtools/page/TARGET"]
    assert await cdp.send("Page.navigate", {"url": "http://one/"}) == {"echo": {"url": "http://one/"}}
    assert await cdp.send("Page.enable") == {"echo": {}}
    with pytest.raises(CdpError, match="Not allowed"):
        await cdp.send("Page.refused")
    assert [c["method"] for c in chromium.received] == ["Page.navigate", "Page.enable", "Page.refused"]
    assert len({c["id"] for c in chromium.received}) == 3
    await cdp.close()


async def test_events_reach_their_handlers_and_a_bad_handler_ends_nothing(chromium):
    cdp = await Cdp.connect(chromium.port, "T")
    seen = []
    cdp.on("Page.screencastFrame", lambda params: 1 / 0)
    cdp.on("Page.screencastFrame", seen.append)
    await cdp.send("Page.enable")
    await chromium.emit("Page.screencastFrame", {"sessionId": 1})
    await chromium.emit("Page.other", {})
    await chromium.emit("Page.screencastFrame", {"sessionId": 2})
    assert await cdp.send("Page.enable") == {"echo": {}}   # still connected, and in order behind the events
    assert seen == [{"sessionId": 1}, {"sessionId": 2}]
    await cdp.close()


async def test_commands_go_in_the_order_begun_whoever_waits_for_which_answer(chromium):
    cdp = await Cdp.connect(chromium.port, "T")
    chromium.hold.clear()
    slow = await cdp.begin("Slow.answer")              # a navigation a site takes its time over
    assert await cdp.send("Page.stopLoading") == {"echo": {}}
    assert [c["method"] for c in chromium.received] == ["Slow.answer", "Page.stopLoading"]
    assert not slow.done()
    chromium.hold.set()
    assert await slow == {"echo": {}}
    cdp.post("Page.screencastFrameAck", {"sessionId": 3})   # nobody waits for this one, and it is sent all the same
    await asyncio.sleep(0)
    await cdp.send("Page.enable")
    assert {"sessionId": 3} in [c["params"] for c in chromium.received]
    await cdp.close()


async def test_a_closed_connection_fails_what_waits_and_refuses_what_comes(chromium):
    cdp = await Cdp.connect(chromium.port, "T")
    chromium.hold.clear()
    waiting = asyncio.ensure_future(cdp.send("Slow.answer"))
    await asyncio.sleep(0.05)
    await chromium.socket.close()                      # the page closed, or Chromium exited
    with pytest.raises(CdpError):
        await asyncio.wait_for(waiting, 5)
    assert cdp.closed
    with pytest.raises(CdpError):
        await cdp.send("Page.enable")
    cdp.post("Page.screencastFrameAck", {"sessionId": 1})   # raises nothing, now or later
    await asyncio.sleep(0)
    await cdp.close()
    await cdp.close()
