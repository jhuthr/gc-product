"""
The browser daemon against the image's real Chromium.

Each test starts the daemon's server and CDP forwarder in its own loop with a
fresh profile, so each starts with no browser running (as a machine does).
The CDP scenarios are ported from v1's test_agent_integration.py; v1's
"take control" scenario is gone with the feature.

A View is a window's client. By default it speaks protocol 2, as the web view
does (binary frames, keys with their codes); `v=0` is a client from before it.
"""
import asyncio
import base64
import json
import os
import socket
import ssl
import struct
import subprocess
import time

import pytest
import websockets
from aiohttp import web

from gcd import browser, router
from gcd.cdp_forwarder import serve as serve_cdp
from helpers import eventually, free_port, load_gc_init

pytestmark = [
    pytest.mark.chromium,
    pytest.mark.skipif(browser.chromium_executable() is None, reason="needs the image's Chromium"),
]

# Chromium under CPU emulation (an amd64 image on an arm64 laptop) is slow.
WAIT = float(os.environ.get("GC_TEST_BROWSER_WAIT", "30"))

BOX = "position:fixed;left:{0}px;top:{1}px;width:{2}px;height:{3}px;margin:0"
PAGES = {
    "one": "<title>Page One</title><h1>one</h1><a id=next href='/two'>two</a>",
    "two": "<title>Page Two</title><h1>two</h1>",
    "count": f"""<title>0</title><body style="margin:0">
        <button id=add style="{BOX.format(20, 20, 200, 60)}"
                onclick="document.title = String(Number(document.title) + 1)">add</button>""",
    "form": """<title>Form</title>
        <input id=field autofocus style="position:fixed;left:20px;top:20px;width:300px;height:40px">
        <button id=button style="position:fixed;left:20px;top:100px;width:200px;height:60px"
                onclick="window.clicked = (window.clicked || 0) + 1"
                ondblclick="window.doubleClicked = true">press</button>
        <div style="height:5000px"></div>""",
    "moving": """<title>Moving</title><div id=box style="width:100px;height:100px;background:red"></div>
        <script>let n = 0; setInterval(() => {
            document.getElementById('box').style.marginLeft = (n++ % 200) + 'px'; }, 50);</script>""",
    "popup": f"<title>Opener</title><a id=open target=_blank href='/two' style='{BOX.format(20, 20, 200, 40)}'>open</a>",
    "retitled": "<title>Before</title><script>setTimeout(() => { document.title = 'After' }, 300)</script>",
    "text": f"""<title>Text</title>
        <textarea id=area style="{BOX.format(20, 20, 400, 120)}"></textarea>
        <form onsubmit="window.submitted = document.getElementById('line').value; return false">
          <input id=line style="{BOX.format(20, 180, 400, 40)}"></form>
        <script>window.events = [];
          for (const name of ['compositionstart', 'compositionend', 'keydown', 'keyup'])
            document.addEventListener(name, (e) => events.push(name + ':' + (e.key || e.data || '')), true);</script>""",
    "dialogs": f"""<title>Dialogs</title>
        <button style="{BOX.format(20, 20, 200, 40)}" onclick="window.result = confirm('Sure?')">confirm</button>
        <button style="{BOX.format(20, 80, 200, 40)}" onclick="window.result = prompt('Name?', 'Ada')">prompt</button>
        <button style="{BOX.format(20, 140, 200, 40)}" onclick="alert('Done'); window.result = 'alerted'">alert</button>""",
    "download": f"<title>Download</title><a href='/report.csv' style='{BOX.format(20, 20, 200, 40)}'>report</a>",
    "upload": f"""<title>Upload</title>
        <input id=file type=file multiple accept=".txt,.csv" style="{BOX.format(20, 20, 300, 40)}">
        <script>document.getElementById('file').onchange = async (event) => {{
          const read = [...event.target.files].map(async (file) => file.name + '=' + await file.text());
          window.got = (await Promise.all(read)).join('|');
        }};</script>""",
    "select": f"""<title>Select</title><body style="margin:0">
        <select id=pick style="{BOX.format(20, 20, 200, 40)}">
          <option>apple<option>banana<option disabled>cherry<optgroup label=Dried><option>date</optgroup></select>
        <script>window.events = [];
          for (const name of ['input', 'change'])
            document.getElementById('pick').addEventListener(name, (e) => events.push(name + ':' + e.target.value));</script>""",
    "hover": f"""<title>Hover</title><body style="margin:0">
        <a id=link href='/two' style="{BOX.format(20, 20, 200, 40)}">a link</a>
        <p style="{BOX.format(20, 100, 400, 40)}">some words to select</p>
        <div style="{BOX.format(20, 180, 200, 60)};cursor:grab"></div>
        <div id=hot style="{BOX.format(20, 280, 200, 60)};user-select:none"
             onmouseenter="window.hot = true" onmouseleave="window.hot = false"></div>""",
    "menu": f"""<title>Menu</title>
        <a href='/two' style="{BOX.format(20, 20, 200, 40)}">a link</a>
        <input id=field value="words" style="{BOX.format(20, 100, 300, 40)}">
        <div style="{BOX.format(20, 180, 200, 60)};background:#ccc"
             oncontextmenu="window.own = true; return false">its own menu</div>""",
    "burst": """<title>Burst</title><body style="margin:0"><script>
        function burst() {
          let n = 0;
          const step = () => {
            if (n < 12) { document.body.style.background = `hsl(${n++ * 30}, 80%, 50%)`; return setTimeout(step, 25); }
            // How it ends is a busy picture: many times the bytes of a plain colour.
            let words = '';
            for (let i = 0; i < 4000; i++) words += (i * 7919 % 9973).toString(36) + ' ';
            document.body.style.background = 'white';
            document.body.innerHTML = `<p style="font:11px monospace;margin:0;word-break:break-all">${words}</p>`;
            document.title = 'done';
          };
          step();
        }</script>""",
    "raf": """<title>Drawing</title><div id=n></div><script>
        window.ticks = 0; window.timers = 0;
        const draw = () => { window.ticks++; document.getElementById('n').textContent = window.ticks;
                             requestAnimationFrame(draw); };
        requestAnimationFrame(draw);
        setInterval(() => { window.timers++; }, 100);</script>""",
    "drag": f"""<title>Drag</title>
        <div id=item draggable=true style="{BOX.format(20, 20, 100, 100)};background:teal"
             ondragstart="event.dataTransfer.setData('text/plain', 'cargo')"></div>
        <div id=zone style="{BOX.format(300, 20, 200, 200)};background:#ddd"
             ondragover="event.preventDefault()"
             ondrop="event.preventDefault(); window.dropped = event.dataTransfer.getData('text/plain')"></div>""",
}
KEYS = {
    "Enter": ("Enter", 13), "Backspace": ("Backspace", 8), "Tab": ("Tab", 9), "Escape": ("Escape", 27),
    "ArrowLeft": ("ArrowLeft", 37), "ArrowRight": ("ArrowRight", 39), "Home": ("Home", 36), "End": ("End", 35),
    "Shift": ("ShiftLeft", 16), "Control": ("ControlLeft", 17), "ArrowDown": ("ArrowDown", 40), "F4": ("F4", 115),
}
ALT, CTRL, META, SHIFT = 1, 2, 4, 8


def jpeg_size(data: bytes) -> "tuple[int, int]":
    """(width, height) from a JPEG's start-of-frame segment."""
    assert data[:2] == b"\xff\xd8", "not a JPEG"
    i = 2
    while i < len(data):
        assert data[i] == 0xFF
        marker = data[i + 1]
        if marker in (0xC0, 0xC1, 0xC2):
            height, width = struct.unpack(">HH", data[i + 5:i + 9])
            return width, height
        i += 2 + struct.unpack(">H", data[i + 2:i + 4])[0]
    raise AssertionError("no frame header")


class View:
    """A browser window's client, as the web view is: records what it is sent, acks frames."""

    def __init__(self, ws, ack: bool, version: int):
        self.ws = ws
        self.version = version
        self.messages: list[dict] = []   # everything but frames
        # Each frame: jpeg, width and height (CSS px), and for protocol 2 seq; before it, metadata.
        self.frames: list[dict] = []
        self._ack = ack
        self._reader = asyncio.ensure_future(self._read())

    @classmethod
    async def open(cls, daemon, window: str = "1", url: "str | None" = None, ack: bool = True, v: int = 2,
                   **query) -> "View":
        params = {"s": window, **({"url": url} if url else {}), **({"v": v} if v else {}), **query}
        qs = "&".join(f"{k}={v}" for k, v in params.items())
        return cls(await websockets.connect(f"{daemon.url}/?{qs}", max_size=None, open_timeout=WAIT * 3), ack, v)

    async def _read(self) -> None:
        try:
            async for raw in self.ws:
                if isinstance(raw, bytes):
                    assert self.version >= 2, "binary frames are for clients that asked for protocol 2"
                    kind, flags, reserved, width, height, seq = struct.unpack(">BBHHHI", raw[:12])
                    assert (kind, flags, reserved) == (1, 0, 0)
                    self.frames.append({"jpeg": raw[12:], "width": width, "height": height, "seq": seq})
                else:
                    msg = json.loads(raw)
                    if msg.get("type") != "frame":
                        self.messages.append(msg)
                        continue
                    assert self.version < 2, "protocol 2 frames are binary"
                    meta = msg["metadata"]
                    self.frames.append({"jpeg": base64.b64decode(msg["data"]), "width": meta["deviceWidth"],
                                        "height": meta["deviceHeight"], "metadata": meta, "message": msg})
                if self._ack and (isinstance(raw, bytes) or msg.get("type") == "frame"):
                    await self.ack()
        except websockets.exceptions.ConnectionClosed:
            pass

    async def wait_for(self, predicate, timeout: float = WAIT) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for msg in self.messages:
                if predicate(msg):
                    return msg
            await asyncio.sleep(0.05)
        raise AssertionError(f"no matching message; got {self.messages[-5:]}")

    async def nav(self, url: str, timeout: float = WAIT) -> dict:
        """The page at *url*, loaded."""
        return await self.wait_for(
            lambda m: m.get("type") == "nav" and m.get("url") == url and not m.get("loading"), timeout)

    def navs(self, url: str) -> "list[dict]":
        return [m for m in self.messages if m.get("type") == "nav" and m.get("url") == url]

    def of(self, kind: str) -> "list[dict]":
        return [m for m in self.messages if m.get("type") == kind]

    async def frame(self, predicate=lambda f: True, timeout: float = WAIT) -> dict:
        deadline = time.monotonic() + timeout
        seen = 0
        while time.monotonic() < deadline:
            for frame in self.frames[seen:]:
                if predicate(frame):
                    return frame
            seen = len(self.frames)
            await asyncio.sleep(0.05)
        raise AssertionError(f"no matching frame among {len(self.frames)}")

    async def send(self, **msg) -> None:
        await self.ws.send(json.dumps(msg))

    async def ack(self) -> None:
        await self.send(type="ack")

    async def click(self, x: float, y: float, button: str = "left") -> None:
        await self.send(type="mouse", kind="move", x=x, y=y)
        await self.send(type="mouse", kind="down", x=x, y=y, button=button)
        await self.send(type="mouse", kind="up", x=x, y=y, button=button)

    async def key(self, key: str, code: "str | None" = None, key_code: "int | None" = None,
                  text: "str | None" = None, mods: int = 0, kinds=("down", "up")) -> None:
        """One key as protocol 2 carries it: what the viewer's own browser said of it."""
        if code is None:
            code, key_code = KEYS.get(key) or (f"Key{key.upper()}", ord(key.upper()))
        if text is None and len(key) == 1 and not mods & (CTRL | META):
            text = key
        for kind in kinds:
            extra = {"text": text} if text and kind == "down" else {}
            await self.send(type="key", kind=kind, key=key, code=code, keyCode=key_code, mods=mods, **extra)

    async def type(self, text: str) -> None:
        for char in text:
            await self.key(char)

    async def close(self) -> None:
        self._reader.cancel()
        await self.ws.close()


class Daemon:
    def __init__(self, url, cdp_url, mgr, site):
        self.url = url            # ws://127.0.0.1:<port>
        self.cdp_url = cdp_url    # the agents' endpoint
        self.mgr = mgr
        self.site = site          # http://127.0.0.1:<port>, serving PAGES
        self.lan = None           # the same site by the machine's own address (not loopback), when it has one
        self.hits: list[str] = []

    def page(self, window: str = "1"):
        """The Playwright page a window shows: the test's eyes inside the browser."""
        return self.mgr.get(window).page


def chromium_pids() -> "list[str]":
    return subprocess.run(["pgrep", "-f", "chromium.*--remote-debugging-port=0"],
                          capture_output=True, text=True).stdout.split()


@pytest.fixture
async def daemon():
    hits: list[str] = []
    closing = asyncio.Event()

    async def serve_page(request):
        hits.append(request.path)
        name = request.match_info["name"] or "one"
        if name == "slow":
            await closing.wait()  # a site that does not answer
            return web.Response(text="<title>Slow</title>", content_type="text/html")
        if name == "report.csv":
            return web.Response(text="a,b\n1,2\n", content_type="text/csv",
                                headers={"Content-Disposition": 'attachment; filename="report.csv"'})
        if name not in PAGES:
            raise web.HTTPNotFound()
        return web.Response(text=f"<!DOCTYPE html><html><head>{PAGES[name]}</head></html>"
                            if name in ("one", "two") else f"<!DOCTYPE html>{PAGES[name]}", content_type="text/html")

    app = web.Application()
    app.router.add_get("/{name:.*}", serve_page)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    site_port = free_port()
    await web.TCPSite(runner, "127.0.0.1", site_port).start()
    lan = None
    try:
        address = socket.gethostbyname(socket.gethostname())
        if not address.startswith("127."):
            await web.TCPSite(runner, address, site_port).start()
            lan = f"http://{address}:{site_port}"
    except OSError:
        pass

    mgr = browser.BrowserManager()
    forwarder = browser.forwarder_for(mgr, port=free_port())  # as the daemon wires it
    cdp = await serve_cdp(forwarder)
    async with browser.start(mgr, "127.0.0.1", 0) as server:
        port = server.sockets[0].getsockname()[1]
        d = Daemon(f"ws://127.0.0.1:{port}", f"ws://127.0.0.1:{forwarder.port}/devtools/browser", mgr,
                   f"http://127.0.0.1:{site_port}")
        d.hits = hits
        d.lan = lan
        yield d
        await mgr.close()
    await cdp.cleanup()
    closing.set()
    await runner.cleanup()


async def eventually_async(read, expected, timeout: float = WAIT):
    deadline = time.monotonic() + timeout
    value = None
    while time.monotonic() < deadline:
        value = await read()
        if value == expected:
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"expected {expected!r}, last saw {value!r}")


def field(page, element: str = "field"):
    return lambda: page.evaluate(f"document.getElementById('{element}').value")


# ─── a window ───────────────────────────────────────────────────────────────

async def test_window_loads_a_page_and_sends_frames(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    nav = await view.wait_for(lambda m: m.get("type") == "nav" and m.get("title") == "Page One" and not m["loading"])
    # The blank page a window starts on is not history: there is nowhere to go back to.
    assert nav == {"type": "nav", "url": f"{daemon.site}/one", "title": "Page One",
                   "canGoBack": False, "canGoForward": False, "loading": False}
    assert view.messages[0] == {"type": "hello", "v": 2, "dpr": 1.0, "fps": browser.MAX_FPS, "upload": browser.MAX_UPLOAD}
    # (A window's very first frames can be caught mid-layout, in another shape.)
    frame = await view.frame(lambda f: jpeg_size(f["jpeg"]) == (1280, 720))
    assert (frame["width"], frame["height"]) == (1280, 720)
    assert frame["seq"] >= 1
    await view.close()


async def test_a_window_opens_at_the_size_its_client_has(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one", w=1000, h=600)
    # The blank page the window starts on is drawn at that size too: the page asked of is there first.
    await view.nav(f"{daemon.site}/one")
    frame = await view.frame(lambda f: jpeg_size(f["jpeg"]) == (1000, 600))
    assert (frame["width"], frame["height"]) == (1000, 600)
    assert await daemon.page().evaluate("[innerWidth, innerHeight]") == [1000, 600]
    await view.close()


async def test_a_client_from_before_protocol_2_gets_json_frames_and_no_hello(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one", v=0)
    await view.nav(f"{daemon.site}/one")
    frame = await view.frame(lambda f: jpeg_size(f["jpeg"]) == (1280, 720))
    assert set(frame["message"]) == {"type", "data", "metadata"}
    for key in ("offsetTop", "pageScaleFactor", "scrollOffsetX", "scrollOffsetY", "timestamp"):
        assert key in frame["metadata"], key
    assert not view.of("hello")
    await view.close()


async def test_a_title_the_page_sets_itself_reaches_the_window(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/retitled")
    await view.wait_for(lambda m: m.get("type") == "nav" and m.get("title") == "Before")
    nav = await view.wait_for(lambda m: m.get("type") == "nav" and m.get("title") == "After")
    assert nav["url"] == f"{daemon.site}/retitled"
    await view.close()


async def test_default_window_is_1_on_about_blank(daemon):
    ws = await websockets.connect(daemon.url, max_size=None, open_timeout=WAIT * 3)
    await eventually(lambda: daemon.mgr.get("1"), timeout=WAIT)
    await eventually(lambda: daemon.mgr.get("1").last_nav, timeout=WAIT)
    assert json.loads(daemon.mgr.get("1").last_nav)["url"] == "about:blank"
    await ws.close()


async def test_navigate_back_forward_reload(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    await view.send(type="navigate", url=f"{daemon.site}/two")
    await view.wait_for(lambda m: m.get("title") == "Page Two" and m.get("canGoBack") is True)

    view.messages.clear()
    await view.send(type="back")
    back = await view.wait_for(lambda m: m.get("title") == "Page One" and m.get("canGoForward") is True)
    assert back["canGoBack"] is False
    view.messages.clear()
    await view.send(type="forward")
    await view.wait_for(lambda m: m.get("title") == "Page Two" and m.get("canGoForward") is False)

    before = daemon.hits.count("/two")
    await view.send(type="reload")
    await eventually(lambda: daemon.hits.count("/two") > before, timeout=WAIT)
    # Frames keep coming after navigations.
    seen = len(view.frames)
    await view.send(type="navigate", url=f"{daemon.site}/moving")
    await eventually(lambda: len(view.frames) > seen + 2, timeout=WAIT)
    await view.close()


async def test_an_address_that_cannot_be_reached_stays_in_the_address_bar(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    dead = f"http://127.0.0.1:{free_port()}/"
    await view.send(type="navigate", url=dead)
    # Chromium's error page has an address of its own; the window says the one that was asked for.
    failed = await view.nav(dead)
    assert failed["canGoBack"] is True
    await view.send(type="navigate", url="not an address at all")       # refused by Chromium: nothing breaks
    await view.send(type="navigate", url=f"{daemon.site}/two")
    await view.wait_for(lambda m: m.get("title") == "Page Two")
    await view.close()


async def test_a_page_that_is_loading_says_so_and_can_be_stopped(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    view.messages.clear()
    started = time.monotonic()
    await view.send(type="navigate", url=f"{daemon.site}/slow")
    await view.wait_for(lambda m: m.get("type") == "nav" and m.get("loading") is True)
    # The window is not waiting for the site: it is the person's to use, and to stop.
    await view.send(type="stop")
    await view.wait_for(lambda m: m.get("type") == "nav" and m.get("loading") is False)
    assert time.monotonic() - started < WAIT, "the window waited for a site that never answered"
    # Chromium keeps its "Loading …" title for the stopped navigation a moment after it says it stopped.
    await eventually_async(lambda: daemon.page().title(), "Page One")
    await view.send(type="navigate", url=f"{daemon.site}/two")
    await view.wait_for(lambda m: m.get("title") == "Page Two")
    await view.close()


# ─── input ──────────────────────────────────────────────────────────────────

async def test_keyboard_and_mouse_reach_the_page(daemon):
    """As a client from before protocol 2 sends them: keys by name, on a US layout."""
    view = await View.open(daemon, url=f"{daemon.site}/form", v=0)
    await view.nav(f"{daemon.site}/form")
    page = daemon.page()
    await view.send(type="mouse", kind="down", x=100, y=40)   # click into the field
    await view.send(type="mouse", kind="up", x=100, y=40)
    for key in ("h", "i", "Shift", "!"):
        await view.send(type="key", kind="down", key=key)
    for key in ("h", "i", "!", "Shift"):
        await view.send(type="key", kind="up", key=key)
    await eventually_async(field(page), "hi!")

    await view.send(type="mouse", kind="move", x=100, y=130)
    await view.send(type="mouse", kind="down", x=100, y=130)
    await view.send(type="mouse", kind="up", x=100, y=130)
    await eventually_async(lambda: page.evaluate("window.clicked"), 1)
    for clicks in (1, 2):   # a double click is two clicks with rising counts
        await view.send(type="mouse", kind="down", x=100, y=130, clickCount=clicks)
        await view.send(type="mouse", kind="up", x=100, y=130, clickCount=clicks)
    await eventually_async(lambda: page.evaluate("window.doubleClicked"), True)
    await view.close()


async def test_keys_type_what_the_viewers_keyboard_makes_of_them(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/text")
    await view.nav(f"{daemon.site}/text")
    page = daemon.page()
    await view.click(100, 60)
    await view.type("hi")
    await view.key("é", "KeyE", 69)                              # a French layout's key
    await view.key("ß", "Minus", 219)                            # a German one's
    await view.key("€", "KeyE", 69)                              # AltGr+E: the client sends what it typed
    await view.key("Ω", "KeyZ", 90, mods=ALT)                    # Option+Z on a Mac
    await view.key("Enter")
    await view.key("A", "KeyA", 65, mods=SHIFT)
    await eventually_async(field(page, "area"), "hiéß€Ω\nA")

    # Shift+arrows select, and what is typed next replaces the selection.
    await view.key("Shift", kinds=("down",))
    await view.key("ArrowLeft", mods=SHIFT)
    await view.key("ArrowLeft", mods=SHIFT)
    await view.key("Shift", kinds=("up",))
    await view.key("x")
    await eventually_async(field(page, "area"), "hiéß€Ωx")
    await view.key("Backspace")
    await view.key("Home")
    await view.key("y")
    await eventually_async(field(page, "area"), "yhiéß€Ω")

    # Ctrl+A selects everything, without typing an "a".
    await view.key("Control", kinds=("down",))
    await view.key("a", mods=CTRL)
    await view.key("Control", kinds=("up",))
    await view.key("z")
    await eventually_async(field(page, "area"), "z")

    # Tab moves on, and Enter in a form's field submits it.
    await view.key("Tab")
    await view.type("go")
    await view.key("Enter")
    await eventually_async(lambda: page.evaluate("window.submitted"), "go")
    # A held key repeats as one keydown after another, and one keyup.
    events = await page.evaluate("window.events.length = 0")
    await view.key("q", kinds=("down",))
    await view.send(type="key", kind="down", key="q", code="KeyQ", keyCode=81, text="q", repeat=True)
    await view.key("q", kinds=("up",))
    await eventually_async(field(page, "line"), "goqq")
    assert await page.evaluate("window.events") == ["keydown:q", "keydown:q", "keyup:q"]
    await view.close()


async def test_an_input_methods_text_is_composed_in_the_page_then_committed(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/text")
    await view.nav(f"{daemon.site}/text")
    page = daemon.page()
    await view.click(100, 60)
    await view.send(type="compose", text="に", start=1, end=1)
    await eventually_async(field(page, "area"), "に")              # shown as it is composed, like any field
    await view.send(type="compose", text="にほん", start=3, end=3)
    await eventually_async(field(page, "area"), "にほん")
    await view.send(type="insert", text="日本")                    # the commit replaces what was composed
    await eventually_async(field(page, "area"), "日本")
    events = await page.evaluate("window.events")
    assert events[0] == "compositionstart:" and events[-1] == "compositionend:日本"

    await view.send(type="insert", text="ü")                      # a dead key's letter, an emoji from a picker
    await view.send(type="insert", text="👍")
    await eventually_async(field(page, "area"), "日本ü👍")

    await view.send(type="compose", text="ab")                    # abandoned: the window lost focus
    await view.send(type="release")
    await eventually_async(field(page, "area"), "日本ü👍")
    await view.close()


async def test_wheel_scrolls_and_frames_report_the_offset(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/form", v=0)
    await view.nav(f"{daemon.site}/form")
    await view.send(type="mouse", kind="move", x=600, y=400)
    await view.send(type="wheel", dx=0, dy=700)
    await eventually_async(lambda: daemon.page().evaluate("window.scrollY > 300"), True)
    await view.frame(lambda f: f["metadata"]["scrollOffsetY"] > 300)
    await view.close()


async def test_a_burst_of_wheel_events_scrolls_as_far_as_they_add_up_to(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/form")
    await view.nav(f"{daemon.site}/form")
    await view.send(type="mouse", kind="move", x=600, y=400)
    for _ in range(40):                                            # a trackpad: many small turns, faster than frames
        await view.send(type="wheel", dx=0, dy=25)
        await asyncio.sleep(0.004)
    await eventually_async(lambda: daemon.page().evaluate("window.scrollY"), 1000)
    await view.close()


async def test_above_1x_a_scroll_is_sent_at_css_size_and_sharp_when_it_rests(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/form", dpr="2")
    await view.nav(f"{daemon.site}/form")
    await view.frame(lambda f: jpeg_size(f["jpeg"]) == (2560, 1440))
    await view.send(type="mouse", kind="move", x=600, y=400)
    seen = len(view.frames)
    for _ in range(10):
        await view.send(type="wheel", dx=0, dy=60)
        await asyncio.sleep(0.03)
    await eventually(lambda: any(jpeg_size(f["jpeg"]) == (1280, 720) for f in view.frames[seen:]), timeout=WAIT)
    # A quarter of the pixels while it moves, for the same picture: the window scales it up.
    assert {(f["width"], f["height"]) for f in view.frames[seen:]} == {(1280, 720)}
    await eventually(lambda: jpeg_size(view.frames[-1]["jpeg"]) == (2560, 1440), timeout=WAIT)
    assert await daemon.page().evaluate("window.scrollY") == 600
    await view.close()


async def test_the_pointer_hovers_and_leaves(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/hover")
    await view.nav(f"{daemon.site}/hover")
    page = daemon.page()
    await view.send(type="mouse", kind="move", x=100, y=300)
    await eventually_async(lambda: page.evaluate("window.hot"), True)
    await view.send(type="mouse", kind="leave")                    # off the canvas: nothing is hovered any more
    await eventually_async(lambda: page.evaluate("window.hot"), False)
    await view.close()


async def test_the_window_is_told_which_cursor_the_page_asks_for(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/hover")
    await view.nav(f"{daemon.site}/hover")
    for (x, y), cursor in (((100, 40), "pointer"), ((100, 120), "text"), ((100, 210), "grab"), ((700, 500), "default")):
        view.messages.clear()
        await view.send(type="mouse", kind="move", x=x, y=y)
        told = await view.wait_for(lambda m: m.get("type") == "cursor")
        assert told == {"type": "cursor", "value": cursor}
    await view.close()


async def test_a_right_click_the_page_leaves_alone_is_the_windows_to_answer(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/menu")
    await view.nav(f"{daemon.site}/menu")
    page = daemon.page()
    await view.click(100, 40, button="right")
    assert await view.wait_for(lambda m: m.get("type") == "menu") == {
        "type": "menu", "link": f"{daemon.site}/two", "selection": False, "editable": False}
    view.messages.clear()
    await page.evaluate("document.getElementById('field').select()")
    await view.click(100, 120, button="right")
    assert await view.wait_for(lambda m: m.get("type") == "menu") == {
        "type": "menu", "link": "", "selection": True, "editable": True}
    view.messages.clear()
    await view.click(100, 210, button="right")                     # the page has a menu of its own here
    await eventually_async(lambda: page.evaluate("window.own"), True)
    await asyncio.sleep(0.3)
    assert not view.of("menu")
    await view.close()


async def test_a_drag_becomes_the_pages_drag_and_drop(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/drag")
    await view.nav(f"{daemon.site}/drag")
    await view.send(type="mouse", kind="move", x=70, y=70)
    await view.send(type="mouse", kind="down", x=70, y=70)
    for x in range(90, 400, 30):
        await view.send(type="mouse", kind="move", x=x, y=100)
        await asyncio.sleep(0.03)
    await view.send(type="mouse", kind="up", x=390, y=100)
    await eventually_async(lambda: daemon.page().evaluate("window.dropped"), "cargo")
    await view.close()


async def test_paste_in_and_copy_out(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/form")
    await view.nav(f"{daemon.site}/form")
    page = daemon.page()
    await view.send(type="mouse", kind="down", x=100, y=40)
    await view.send(type="mouse", kind="up", x=100, y=40)
    await view.send(type="text", value="pasted ünïcode text")
    await eventually_async(field(page), "pasted ünïcode text")

    await page.evaluate("document.getElementById('field').select()")
    await view.send(type="copy")
    reply = await view.wait_for(lambda m: m.get("type") == "clipboard")
    assert reply == {"type": "clipboard", "text": "pasted ünïcode text"}

    view.messages.clear()
    await view.send(type="cut")
    assert (await view.wait_for(lambda m: m.get("type") == "clipboard"))["text"] == "pasted ünïcode text"
    await eventually_async(field(page), "")
    await view.close()


async def test_copy_and_paste_work_on_a_plain_http_page(daemon):
    """A page that is not https or localhost has no navigator.clipboard: most of what runs in a preview."""
    if daemon.lan is None:
        pytest.skip("the machine has no address but loopback")
    view = await View.open(daemon, url=f"{daemon.lan}/form")
    await view.nav(f"{daemon.lan}/form")
    page = daemon.page()
    assert await page.evaluate("typeof navigator.clipboard") == "undefined"
    await view.click(100, 40)
    await view.send(type="text", value="pasted")
    await eventually_async(field(page), "pasted")
    await page.evaluate("document.getElementById('field').setSelectionRange(0, 4)")
    await view.send(type="copy")
    assert (await view.wait_for(lambda m: m.get("type") == "clipboard"))["text"] == "past"
    view.messages.clear()
    await view.send(type="cut")
    assert (await view.wait_for(lambda m: m.get("type") == "clipboard"))["text"] == "past"
    await eventually_async(field(page), "ed")
    await view.close()


async def test_copy_answers_only_the_client_that_asked(daemon):
    asker = await View.open(daemon, url=f"{daemon.site}/form")
    await asker.nav(f"{daemon.site}/form")
    watcher = await View.open(daemon)
    await daemon.page().evaluate("document.getElementById('field').value = 'secret'; "
                                 "document.getElementById('field').select()")
    await asker.send(type="copy")
    await asker.wait_for(lambda m: m.get("type") == "clipboard" and m.get("text") == "secret")
    await asyncio.sleep(0.3)
    assert not [m for m in watcher.messages if m.get("type") == "clipboard"]
    await asker.close()
    await watcher.close()


# ─── what the page asks and gives ───────────────────────────────────────────

def asked(view):
    return view.wait_for(lambda m: m.get("type") == "dialog" and not m.get("closed"))


async def test_a_pages_dialogs_are_asked_in_the_window_and_answered_from_it(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/dialogs")
    await view.nav(f"{daemon.site}/dialogs")
    page = daemon.page()

    await view.click(100, 40)
    assert await asked(view) == {"type": "dialog", "id": 1, "kind": "confirm", "message": "Sure?", "value": ""}
    await view.send(type="dialog", id=1, accept=True)
    await eventually_async(lambda: page.evaluate("window.result"), True)
    assert view.of("dialog")[-1] == {"type": "dialog", "id": 1, "closed": True}

    view.messages.clear()
    await view.click(100, 100)
    assert await asked(view) == {"type": "dialog", "id": 2, "kind": "prompt", "message": "Name?", "value": "Ada"}
    await view.send(type="dialog", id=2, accept=True, text="Grace")
    await eventually_async(lambda: page.evaluate("window.result"), "Grace")

    view.messages.clear()
    await view.click(100, 100)
    await asked(view)
    await view.send(type="dialog", id=3, accept=False)             # cancelled: prompt() gives null
    await eventually_async(lambda: page.evaluate("window.result"), None)

    view.messages.clear()
    await view.click(100, 160)
    assert (await asked(view))["kind"] == "alert"
    await view.send(type="dialog", id=4, accept=True)
    await eventually_async(lambda: page.evaluate("window.result"), "alerted")
    await view.close()


async def test_a_dialog_is_asked_of_whoever_comes_and_one_nobody_can_see_is_dismissed(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/dialogs")
    await view.nav(f"{daemon.site}/dialogs")
    page = daemon.page()
    await view.click(100, 40)
    await asked(view)
    late = await View.open(daemon)                                 # a second viewer is asked the same
    assert (await asked(late))["id"] == 1
    await late.send(type="dialog", id=1, accept=False)
    await eventually_async(lambda: page.evaluate("window.result"), False)
    await view.wait_for(lambda m: m.get("type") == "dialog" and m.get("closed"))
    await view.close()
    await late.close()
    await eventually(lambda: not daemon.mgr.get("1").clients, timeout=WAIT)

    # With nobody connected, a page must not wait for ever at a question nobody is asked.
    assert await asyncio.wait_for(page.evaluate("confirm('anyone?')"), WAIT) is False


async def test_a_download_is_kept_in_downloads_and_the_window_is_told(daemon, tmp_path, monkeypatch):
    monkeypatch.setenv("BROWSER_DOWNLOADS_DIR", str(tmp_path / "Downloads"))
    view = await View.open(daemon, url=f"{daemon.site}/download")
    await view.nav(f"{daemon.site}/download")
    await view.click(100, 40)
    told = await view.wait_for(lambda m: m.get("type") == "download")
    saved = tmp_path / "Downloads" / "report.csv"
    assert told == {"type": "download", "state": "saved", "name": "report.csv", "path": str(saved)}
    assert saved.read_text() == "a,b\n1,2\n"

    view.messages.clear()
    await view.click(100, 40)                                      # again: the first is not overwritten
    told = await view.wait_for(lambda m: m.get("type") == "download")
    assert told["name"] == "report (1).csv" and (tmp_path / "Downloads" / "report (1).csv").exists()
    assert (await view.nav(f"{daemon.site}/download"))["title"] == "Download"   # the window stayed on its page
    await view.close()


async def test_a_pages_file_field_is_given_files_from_the_viewers_computer(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/upload")
    await view.nav(f"{daemon.site}/upload")
    page = daemon.page()

    def wanted(m):
        return m.get("type") == "file" and not m.get("closed")

    await view.click(60, 40)                                       # the field's own button
    assert await view.wait_for(wanted) == {"type": "file", "id": 1, "multiple": True, "accept": ".txt,.csv"}
    await view.send(type="files", id=1, files=[{"name": "a.txt", "size": 5}, {"name": "b.csv", "size": 8}])
    for part in (b"hel", b"loa,b\n", b"1,2\n"):                     # cut where a sender might cut them
        await view.ws.send(part)
    assert await view.wait_for(lambda m: m.get("type") == "upload") == {"type": "upload", "id": 1, "state": "done"}
    await eventually_async(lambda: page.evaluate("window.got"), "a.txt=hello|b.csv=a,b\n1,2\n")
    assert view.of("file")[-1] == {"type": "file", "id": 1, "closed": True}

    # Chosen not to: the page keeps what it had, and the field can be clicked again.
    view.messages.clear()
    await view.click(60, 40)
    assert (await view.wait_for(wanted))["id"] == 2
    await view.send(type="files", id=2, files=[])
    await view.wait_for(lambda m: m.get("type") == "file" and m.get("closed"))
    await view.click(60, 40)
    assert (await view.wait_for(lambda m: wanted(m) and m["id"] == 3))["multiple"] is True
    assert await page.evaluate("window.got") == "a.txt=hello|b.csv=a,b\n1,2\n"
    await view.close()


async def test_a_drop_downs_list_is_drawn_by_the_window_and_chosen_from_there(daemon):
    # Chromium draws a <select>'s list in a popup widget outside the page, which a screencast never holds.
    view = await View.open(daemon, url=f"{daemon.site}/select")
    await view.nav(f"{daemon.site}/select")
    page = daemon.page()

    def listed(m):
        return m.get("type") == "select" and not m.get("closed")

    await view.click(100, 40)
    asked = await view.wait_for(listed)
    assert asked == {
        "type": "select", "id": 1, "x": 20, "y": 20, "width": 200, "height": 40, "selected": 0,
        "options": [
            {"label": "apple", "disabled": False, "group": ""}, {"label": "banana", "disabled": False, "group": ""},
            {"label": "cherry", "disabled": True, "group": ""}, {"label": "date", "disabled": False, "group": "Dried"},
        ],
    }
    await view.send(type="select", id=1, index=3)
    await eventually_async(lambda: page.evaluate("document.getElementById('pick').value"), "date")
    assert await page.evaluate("events") == ["input:date", "change:date"]    # as the browser's own list leaves them
    assert (await view.wait_for(lambda m: m.get("type") == "select" and m.get("closed")))["id"] == 1

    # A disabled option, an index that is none, and an answer to a list that is gone choose nothing.
    view.messages.clear()
    await view.click(100, 40)
    await view.wait_for(lambda m: listed(m) and m["id"] == 2)
    await view.send(type="select", id=2, index=2)
    await view.send(type="select", id=2, index=1)                          # closed already: too late
    await asyncio.sleep(0.3)
    assert await page.evaluate("events.length") == 2

    # Dismissed: the page keeps its value.
    await view.click(100, 40)
    await view.wait_for(lambda m: listed(m) and m["id"] == 3)
    await view.send(type="select", id=3)
    await view.wait_for(lambda m: m.get("type") == "select" and m.get("closed") and m["id"] == 3)
    assert await page.evaluate("document.getElementById('pick').value") == "date"
    await view.close()


async def test_a_drop_down_opens_from_the_keyboard_as_it_does_in_a_browser(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/select")
    await view.nav(f"{daemon.site}/select")
    page = daemon.page()
    await page.focus("#pick")

    await view.key("ArrowDown")                                           # plain arrows change the value, no list
    await eventually_async(lambda: page.evaluate("document.getElementById('pick').value"), "banana")
    assert not [m for m in view.of("select")]

    await view.key("ArrowDown", mods=ALT)                                   # Alt+Down opens the list
    assert (await view.wait_for(lambda m: m.get("type") == "select" and not m.get("closed")))["selected"] == 1
    await view.send(type="select", id=1)
    view.messages.clear()
    await view.key("F4")
    await view.wait_for(lambda m: m.get("type") == "select" and not m.get("closed") and m["id"] == 2)
    await view.send(type="select", id=2)
    view.messages.clear()
    await view.key(" ", "Space", 32)
    await view.wait_for(lambda m: m.get("type") == "select" and not m.get("closed") and m["id"] == 3)
    await view.close()


async def test_a_link_that_opens_a_tab_is_shown_in_the_window_and_back_returns(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/popup")
    await view.nav(f"{daemon.site}/popup")
    await view.click(100, 40)
    opened = await view.nav(f"{daemon.site}/two")
    assert opened["canGoBack"] is True                             # back to the page it was opened from
    assert len(daemon.mgr.get("1").pages) == 2
    view.messages.clear()
    await view.send(type="back")
    back = await view.nav(f"{daemon.site}/popup")
    assert back["canGoBack"] is False
    # The opener is shown before the tab closes, and the tab leaves the list on its close event, a moment later.
    await eventually(lambda: len(daemon.mgr.get("1").pages) == 1)
    await view.frame(lambda f: f["seq"] > 0)
    await view.close()


async def test_a_window_opens_switches_and_closes_tabs(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    first = (await view.wait_for(lambda m: m.get("type") == "tabs" and m["tabs"][0]["title"] == "Page One"))["active"]

    def tabs(*titles):
        return lambda m: m.get("type") == "tabs" and [tab["title"] for tab in m["tabs"]] == list(titles)

    await view.send(type="tab_open", url=f"{daemon.site}/two")
    opened = await view.wait_for(tabs("Page One", "Page Two"))
    second = opened["tabs"][1]["id"]
    assert opened["active"] == second and opened["tabs"][1]["url"] == f"{daemon.site}/two"
    assert (await view.nav(f"{daemon.site}/two"))["canGoBack"] is False   # its blank start is not history
    assert await daemon.page().evaluate("document.title") == "Page Two"
    assert await daemon.page().evaluate("[innerWidth, innerHeight]") == [1280, 720]

    view.messages.clear()
    await view.send(type="tab_switch", id=first)
    switched = await view.wait_for(lambda m: m.get("type") == "tabs" and m["active"] == first)
    assert [tab["id"] for tab in switched["tabs"]] == [first, second]       # the order they were opened in
    await view.nav(f"{daemon.site}/one")
    assert await daemon.page().evaluate("document.title") == "Page One"

    view.messages.clear()
    await view.send(type="tab_close", id=second)
    closed = await view.wait_for(lambda m: m.get("type") == "tabs" and len(m["tabs"]) == 1)
    assert closed["active"] == first and len(daemon.mgr.get("1").pages) == 1

    # The last one: a blank tab takes its place, and the window stays.
    await view.send(type="tab_close", id=first)
    blank = await view.wait_for(lambda m: m.get("type") == "tabs" and m["tabs"][0]["id"] != first)
    assert blank["tabs"] == [{"id": blank["active"], "url": "about:blank", "title": ""}]
    await view.nav("about:blank")
    assert daemon.mgr.get("1") is not None and len(daemon.mgr.get("1").pages) == 1
    await view.frame(lambda f: f["seq"] > 0)
    await view.close()


# ─── frames ─────────────────────────────────────────────────────────────────

async def test_resize_changes_the_viewport_and_the_frames(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/moving")
    await view.nav(f"{daemon.site}/moving")
    await view.frame(lambda f: f["width"] == 1280)
    await view.send(type="resize", width=800, height=600)
    # (The first frames after a resize can still have the old shape.)
    frame = await view.frame(lambda f: jpeg_size(f["jpeg"]) == (800, 600))
    assert (frame["width"], frame["height"]) == (800, 600)
    assert await daemon.page().evaluate("[innerWidth, innerHeight]") == [800, 600]
    await view.close()


async def test_device_pixel_ratio_scales_the_image_not_the_layout(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/moving", dpr="2")
    await view.nav(f"{daemon.site}/moving")
    frame = await view.frame(lambda f: jpeg_size(f["jpeg"]) == (2560, 1440))
    assert (frame["width"], frame["height"]) == (1280, 720)
    assert await daemon.page().evaluate("[innerWidth, devicePixelRatio]") == [1280, 2]
    assert (await view.wait_for(lambda m: m.get("type") == "hello"))["dpr"] == 2.0
    await view.close()


async def test_a_viewer_is_sent_the_next_frame_when_it_has_drawn_the_last(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/moving", ack=False)
    await view.frame()
    await view.ack()                                               # it draws, and says so: from here it is paced
    await asyncio.sleep(1.0)
    held = len(view.frames)
    await asyncio.sleep(1.0)
    assert len(view.frames) - held <= 1, "frames went to a viewer that had not drawn the last one"
    for _ in range(5):                                             # drawing again: one frame for each ack
        seen = len(view.frames)
        await view.ack()
        await eventually(lambda: len(view.frames) > seen, timeout=WAIT)
    await view.close()


async def test_a_slow_viewer_ends_with_the_page_as_it_ended(daemon):
    """Chromium stops sending while three of its frames are unacked, and what it skipped it never sends."""
    view = await View.open(daemon, url=f"{daemon.site}/burst", ack=False)
    await view.nav(f"{daemon.site}/burst")
    await view.frame()
    await view.ack()
    await asyncio.sleep(0.5)
    plain = len(view.frames[-1]["jpeg"])
    page = daemon.page()
    await page.evaluate("burst()")                                 # a dozen changes in a third of a second
    await eventually_async(page.title, "done")
    await asyncio.sleep(0.3)
    for _ in range(40):                                            # the viewer catches up, a frame at a time
        seen = len(view.frames)
        await view.ack()
        await asyncio.sleep(0.25)
        if len(view.frames) == seen:
            break
    assert len(view.frames[-1]["jpeg"]) > 3 * plain, "the last frame is not the page's last state"
    await view.close()


async def test_every_viewer_of_a_window_gets_its_frames(daemon):
    first = await View.open(daemon, url=f"{daemon.site}/moving")
    second = await View.open(daemon, ack=False, v=0)  # a client that never acks gets frames as fast as it takes them
    await eventually(lambda: len(first.frames) > 3 and len(second.frames) > 3, timeout=WAIT)
    await first.close()
    await second.close()


# ─── what nobody sees costs nothing ─────────────────────────────────────────

async def drawn(page, seconds: float) -> "tuple[int, int]":
    """(frames drawn, timers run) by the "raf" page in *seconds*."""
    before = await page.evaluate("[window.ticks, window.timers]")
    await asyncio.sleep(seconds)
    after = await page.evaluate("[window.ticks, window.timers]")
    return after[0] - before[0], after[1] - before[1]


@pytest.mark.parametrize("fps", [30, 60])
async def test_chromium_draws_at_the_machines_render_rate(daemon, monkeypatch, fps):
    monkeypatch.setattr(browser, "RENDER_FPS", fps)
    monkeypatch.setattr(browser, "BACKGROUND", False)              # kept in front, to see what it draws unwatched
    view = await View.open(daemon, url=f"{daemon.site}/raf")
    await view.nav(f"{daemon.site}/raf")
    await view.send(type="visible", value=False)                   # (a screencast makes Chromium draw 60 whatever)
    await eventually(lambda: not daemon.mgr.get("1").casting, timeout=WAIT)
    await asyncio.sleep(0.5)
    frames, _ = await drawn(daemon.page(), 2.0)
    assert (40 <= frames <= 80) if fps == 30 else frames >= 90, f"{frames / 2:.0f} frames a second"
    await view.close()


async def test_a_window_out_of_sight_is_not_captured_or_drawn_and_goes_on_running(daemon, monkeypatch):
    monkeypatch.setattr(browser, "BACKGROUND_AFTER", 0.3)
    view = await View.open(daemon, url=f"{daemon.site}/raf")
    await view.nav(f"{daemon.site}/raf")
    await view.frame()
    page = daemon.page()
    await view.send(type="visible", value=False)                   # the person looks at another tab
    await asyncio.sleep(1.5)
    seen = len(view.frames)
    frames, timers = await drawn(page, 2.0)
    assert frames <= 2, "a page nobody can see is still drawing"
    assert timers >= 1, "its scripts stopped"
    assert len(view.frames) == seen

    await view.send(type="visible", value=True)                    # and back: the picture, then the page as it is
    await eventually(lambda: len(view.frames) >= seen + 3, timeout=WAIT)
    frames, _ = await drawn(page, 1.0)
    assert frames >= 10
    await view.close()

    # The same when its last viewer leaves.
    await eventually(lambda: not daemon.mgr.get("1").clients, timeout=WAIT)
    await asyncio.sleep(1.5)
    frames, timers = await drawn(page, 2.0)
    assert frames <= 2 and timers >= 1


async def test_an_animation_nobody_touches_is_sampled_and_a_touch_brings_every_frame_back(daemon, monkeypatch):
    monkeypatch.setattr(browser, "ATTEND", 1.5)
    monkeypatch.setattr(browser, "ECONOMY_FPS", 4.0)
    view = await View.open(daemon, url=f"{daemon.site}/moving")
    await eventually(lambda: daemon.mgr.get("1") is not None and daemon.mgr.get("1").mode == "economy", timeout=WAIT)
    session = daemon.mgr.get("1")
    await asyncio.sleep(0.5)
    seen = len(view.frames)
    await asyncio.sleep(2.0)
    sampled = len(view.frames) - seen
    assert 3 <= sampled <= 10, f"{sampled} frames in two seconds at four a second"

    await view.send(type="mouse", kind="move", x=10, y=10)
    await eventually(lambda: session.mode == "live", timeout=WAIT)
    seen = len(view.frames)
    await asyncio.sleep(1.0)
    assert len(view.frames) - seen >= 10                           # the page changes twenty times a second
    await view.close()


async def test_an_idle_window_is_closed_chromium_exits_and_it_comes_back_where_it_was(daemon, monkeypatch):
    monkeypatch.setattr(browser, "IDLE_EXIT", 40.0)
    view = await View.open(daemon, "w", url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    await view.send(type="navigate", url=f"{daemon.site}/two")
    await view.nav(f"{daemon.site}/two")
    await daemon.mgr.tick(20)
    await daemon.mgr.tick(20)
    await daemon.mgr.tick(20)
    assert daemon.mgr.get("w") is not None and chromium_pids()     # somebody is connected: it stays
    await view.close()
    await eventually(lambda: not daemon.mgr.get("w").clients, timeout=WAIT)
    await daemon.mgr.tick(20)
    assert daemon.mgr.get("w") is not None
    await daemon.mgr.tick(20)
    assert daemon.mgr.get("w") is None and daemon.mgr.debug_endpoint() is None
    await eventually(lambda: not chromium_pids(), timeout=WAIT)

    again = await View.open(daemon, "w", url=f"{daemon.site}/one")  # the web view asks for where it first opened
    await again.wait_for(lambda m: m.get("title") == "Page Two", timeout=WAIT * 2)
    await again.frame()
    await again.close()


async def test_windows_are_separate_pages_of_one_chromium(daemon):
    a = await View.open(daemon, "a", url=f"{daemon.site}/one")
    b = await View.open(daemon, "b", url=f"{daemon.site}/form")
    await a.nav(f"{daemon.site}/one")
    await b.nav(f"{daemon.site}/form")
    assert len(daemon.mgr._context.pages) == 2
    browsers = [pid for pid in chromium_pids()
                if b"--type=" not in open(f"/proc/{pid}/cmdline", "rb").read()]
    assert len(browsers) == 1, "one Chromium for the machine"

    await b.send(type="mouse", kind="down", x=100, y=130)
    await b.send(type="mouse", kind="up", x=100, y=130)
    await eventually_async(lambda: daemon.page("b").evaluate("window.clicked"), 1)
    assert await daemon.page("a").evaluate("document.title") == "Page One"
    assert not a.navs(f"{daemon.site}/form")
    await a.close()
    await b.close()


async def test_window_outlives_its_client_and_replays_nav_and_frame(daemon):
    view = await View.open(daemon, "keep", url=f"{daemon.site}/form")
    await view.nav(f"{daemon.site}/form")
    await view.frame()
    await daemon.page("keep").evaluate("window.state = 'still here'")
    await view.close()
    await asyncio.sleep(0.5)

    # ?url= is only for a new window: this one keeps its page.
    again = await View.open(daemon, "keep", url=f"{daemon.site}/two")
    await eventually(lambda: len(again.messages) >= 2 and again.frames, timeout=WAIT)
    assert [m["type"] for m in again.messages[:2]] == ["hello", "nav"]
    assert again.messages[1]["url"] == f"{daemon.site}/form"
    assert jpeg_size(again.frames[0]["jpeg"]) == (1280, 720)
    assert await daemon.page("keep").evaluate("window.state") == "still here"
    await again.close()


async def test_closed_page_closes_its_clients_and_the_window_is_recreated(daemon):
    view = await View.open(daemon, "w", url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    await daemon.page("w").close()
    await asyncio.wait_for(view.ws.wait_closed(), timeout=WAIT)
    again = await View.open(daemon, "w", url=f"{daemon.site}/two")
    await again.wait_for(lambda m: m.get("title") == "Page Two")
    await again.close()


async def test_chromium_crash_is_survived(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    subprocess.run(["pkill", "-KILL", "-f", "chromium.*--remote-debugging-port=0"])
    await asyncio.wait_for(view.ws.wait_closed(), timeout=WAIT)
    # Reconnecting at once, as the web view does: the next window starts a new Chromium.
    again = await View.open(daemon, url=f"{daemon.site}/two")
    await again.wait_for(lambda m: m.get("title") == "Page Two", timeout=WAIT * 2)
    assert daemon.mgr.debug_endpoint() is not None
    await again.close()


def kill_renderers() -> None:
    """What the kernel's out-of-memory killer does to a page: its renderer ends, Chromium goes on."""
    subprocess.run(["pkill", "-KILL", "-f", "chromium.*--type=renderer"])


async def after(view, mark: int, predicate, timeout: float = WAIT) -> dict:
    """The first message from the *mark*th on that matches."""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        for msg in view.messages[mark:]:
            if predicate(msg):
                return msg
        await asyncio.sleep(0.05)
    raise AssertionError(f"no matching message; got {view.messages[mark:][-5:]}")


def titled(text):
    return lambda m: m.get("type") == "nav" and m.get("title") == text and not m.get("loading")


async def test_a_page_whose_renderer_dies_is_reopened_where_it_was_and_takes_clicks_again(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/count")
    await view.nav(f"{daemon.site}/count")
    await view.click(60, 40)
    await view.wait_for(titled("1"))
    browser_pid = min(chromium_pids(), key=int)      # Chromium's own process; the rest are its children

    kill_renderers()
    await view.wait_for(lambda m: m == {"type": "crash", "state": "reopening"})
    await view.wait_for(lambda m: m == {"type": "crash", "state": "none"})
    mark = len(view.messages)
    # The same address, in a page of its own, in the same Chromium.
    await after(view, mark, titled("0"))
    assert min(chromium_pids(), key=int) == browser_pid
    assert len(view.of("tabs")[-1]["tabs"]) == 1
    await view.click(60, 40)
    await after(view, mark, titled("1"))
    await view.close()


async def test_pages_that_keep_crashing_wait_for_the_person_to_reload(daemon, monkeypatch):
    monkeypatch.setattr(browser, "CRASH_REOPENS", 0)
    view = await View.open(daemon, url=f"{daemon.site}/count")
    await view.nav(f"{daemon.site}/count")

    kill_renderers()
    await view.wait_for(lambda m: m == {"type": "crash", "state": "crashed"})
    await view.click(60, 40)                         # dropped: nothing piles up in the log or the page
    await asyncio.sleep(0.3)
    await view.send(type="reload")
    await view.wait_for(lambda m: m == {"type": "crash", "state": "none"})
    mark = len(view.messages)
    await after(view, mark, titled("0"))
    await view.click(60, 40)
    await after(view, mark, titled("1"))
    await view.close()


async def test_a_person_restarts_the_browser_and_the_window_comes_back_where_it_was(daemon):
    view = await View.open(daemon, url=f"{daemon.site}/one")
    await view.nav(f"{daemon.site}/one")
    before = chromium_pids()

    await view.send(type="restart")
    await asyncio.wait_for(view.ws.wait_closed(), timeout=WAIT)
    # Reconnecting at once, as the web view does, with no address of its own: where it was.
    again = await View.open(daemon)
    await again.nav(f"{daemon.site}/one", timeout=WAIT * 2)
    assert chromium_pids() and not set(chromium_pids()) & set(before)
    await again.close()


# ─── activity ───────────────────────────────────────────────────────────────

async def test_untouched_browser_window_stamps_nothing_while_frames_flow(daemon, stamps):
    """An open window on a page that keeps repainting, with nobody at it."""
    view = await View.open(daemon, url=f"{daemon.site}/moving")       # opening is not input
    await view.send(type="resize", width=1000, height=700)             # the view measures itself
    await eventually(lambda: len(view.frames) > 5, timeout=WAIT)       # frames, each acked
    await view.send(type="release")                                    # the view loses focus
    await view.send(type="visible", value=False)                       # ... and its tab goes to the background
    await view.send(type="visible", value=True)
    watcher = await View.open(daemon)                                  # someone else looks too
    await eventually(lambda: len(watcher.frames) > 2, timeout=WAIT)
    await asyncio.sleep(1.2)
    assert not stamps.stamped

    await view.send(type="mouse", kind="move", x=10, y=10)             # now someone is there
    await eventually(lambda: stamps.stamped, timeout=WAIT)
    await view.close()
    await watcher.close()


# ─── agents: the CDP endpoint (ported from v1) ──────────────────────────────

def is_nav(url):
    return lambda m: m.get("type") == "nav" and m.get("url") == url


async def test_an_agent_alone_gets_a_browser_and_the_first_window_opens_on_what_it_is_doing(daemon):
    from playwright.async_api import async_playwright

    assert daemon.mgr.debug_endpoint() is None      # nobody has opened a window
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url, timeout=30_000)
        page = agent.contexts[0].pages[0]
        await page.goto(f"{daemon.site}/count")
        await page.click("#add")
        assert await page.title() == "1"

        # A person opens the Browser window, asking for some other page: they see the agent's.
        view = await View.open(daemon, url=f"{daemon.site}/two")
        nav = await view.nav(f"{daemon.site}/count")
        assert nav["title"] == "1"
        assert view.of("agent") == [{"type": "agent", "state": "driving"}]
        assert len(agent.contexts[0].pages) == 1    # the same page, not one more
        await page.click("#add")
        await view.wait_for(lambda m: m.get("type") == "nav" and m.get("title") == "2")
        await view.close()
        await agent.close()


async def test_a_person_takes_control_and_the_agent_is_refused_until_they_hand_it_back(daemon):
    from playwright.async_api import async_playwright
    from gcd.cdp_forwarder import HELD_MESSAGE

    def titled(text):
        return lambda m: m.get("type") == "nav" and m.get("title") == text

    view = await View.open(daemon, url=f"{daemon.site}/count")
    await view.nav(f"{daemon.site}/count")
    await view.click(60, 40)
    await view.wait_for(titled("1"))                # nobody but the person is here: the window is theirs

    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        page = agent.contexts[0].pages[0]
        await page.click("#add")
        await view.wait_for(titled("2"))
        # The window says an agent is using it, and where the agent pointed.
        assert view.of("agent") == [{"type": "agent", "state": "driving"}]
        down = await view.wait_for(lambda m: m.get("type") == "pointer" and m.get("kind") == "down")
        assert 20 <= down["x"] <= 220 and 20 <= down["y"] <= 80

        # What the person does meanwhile is not passed on to the page.
        await view.click(60, 40)
        await asyncio.sleep(0.4)
        assert await page.title() == "2"

        await view.send(type="takeover")
        await view.wait_for(lambda m: m == {"type": "agent", "state": "held"})
        with pytest.raises(Exception) as refused:
            await page.click("#add", timeout=5_000)
        assert HELD_MESSAGE in str(refused.value)   # in words the agent can read and pass on
        with pytest.raises(Exception) as refused:
            await page.goto(f"{daemon.site}/two", timeout=5_000)
        assert HELD_MESSAGE in str(refused.value)
        # The agent can still see what the person is doing with the page.
        assert await page.title() == "2"
        assert len(await page.screenshot()) > 1000
        await view.click(60, 40)
        await view.wait_for(titled("3"))

        await view.send(type="handback")
        await view.wait_for(lambda m: m == {"type": "agent", "state": "driving"})
        await page.click("#add")
        await view.wait_for(titled("4"))
        await agent.close()
    await view.wait_for(lambda m: m == {"type": "agent", "state": "none"})   # the agent left
    await view.click(60, 40)
    await view.wait_for(titled("5"))
    await view.close()


async def test_an_agent_starts_in_the_window_somebody_is_looking_at(daemon):
    from playwright.async_api import async_playwright

    views = []
    for name in ("a", "b", "c"):
        view = await View.open(daemon, name, url=f"{daemon.site}/one?{name}")
        await view.nav(f"{daemon.site}/one?{name}")
        views.append(view)
    for hidden in (views[0], views[2]):                 # b is the one on somebody's screen
        await hidden.send(type="visible", value=False)
    await asyncio.sleep(0.2)
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        pages = agent.contexts[0].pages
        assert len(pages) == 3
        assert pages[0].url == f"{daemon.site}/one?b"   # where a Playwright MCP server starts: the first page
        await agent.close()
    for view in views:
        await view.close()


async def test_agent_sees_each_window_as_a_tab(daemon):
    from playwright.async_api import async_playwright

    a = await View.open(daemon, "a")
    await a.nav("about:blank")
    b = await View.open(daemon, "b")
    await b.nav("about:blank")
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        pages = agent.contexts[0].pages
        assert len(pages) == 2
        # Tab order is the attach order, not the windows' order: each window
        # must show exactly one of the two pages.
        urls = ["data:text/html,tab-0", "data:text/html,tab-1"]
        for page, url in zip(pages, urls):
            await page.goto(url)
        await a.wait_for(lambda m: m.get("type") == "nav" and m.get("url") in urls)
        await b.wait_for(lambda m: m.get("type") == "nav" and m.get("url") in urls)
        await asyncio.sleep(0.3)
        seen_a = {u for u in urls if a.navs(u)}
        seen_b = {u for u in urls if b.navs(u)}
        assert len(seen_a) == 1 and len(seen_b) == 1 and seen_a != seen_b
        await agent.close()
    await a.close()
    await b.close()


async def test_agent_tab_is_shown_in_the_window_and_closing_it_shows_the_page_before(daemon):
    from playwright.async_api import async_playwright

    a = await View.open(daemon, "a")
    await a.nav("about:blank")
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        context = agent.contexts[0]
        first = "data:text/html,first"
        await context.pages[0].goto(first)
        await a.nav(first)
        tab = await context.new_page()
        await tab.goto("data:text/html,agent-tab")
        await a.nav("data:text/html,agent-tab")
        before = len(a.navs(first))
        await tab.close()
        await eventually(lambda: len(a.navs(first)) > before, timeout=WAIT)
        await agent.close()
    await a.close()


async def test_popup_joins_the_window_it_came_from(daemon):
    from playwright.async_api import async_playwright

    a = await View.open(daemon, "a", url=f"{daemon.site}/popup")
    await a.nav(f"{daemon.site}/popup")
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        page = agent.contexts[0].pages[0]
        async with page.expect_popup():
            await page.click("#open")
        await a.nav(f"{daemon.site}/two")
        await agent.close()
    await a.close()


async def test_agent_cannot_change_the_viewport(daemon):
    from playwright.async_api import async_playwright

    a = await View.open(daemon, "a")
    await a.nav("about:blank")
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        with pytest.raises(Exception) as exc:
            await agent.contexts[0].pages[0].set_viewport_size({"width": 400, "height": 300})
        assert "viewport belongs to the user" in str(exc.value)
        await agent.close()
    await a.close()


async def test_agent_actions_stamp_no_activity(daemon, stamps):
    from playwright.async_api import async_playwright

    a = await View.open(daemon, "a", url=f"{daemon.site}/form")
    await a.nav(f"{daemon.site}/form")
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        page = agent.contexts[0].pages[0]
        await page.click("#button")
        await page.goto(f"{daemon.site}/two")
        await a.nav(f"{daemon.site}/two")
        await agent.close()
    assert not stamps.stamped
    await a.close()


async def test_cdp_endpoint_refuses_web_pages(daemon):
    """A page in any browser must not be able to drive this one (Origin is set by browsers)."""
    view = await View.open(daemon)
    await view.nav("about:blank")
    with pytest.raises(websockets.exceptions.InvalidStatus) as exc:
        await websockets.connect(daemon.cdp_url, origin="http://evil.example")
    assert exc.value.response.status_code == 403
    await view.close()


async def test_an_agents_connection_brings_unwatched_pages_back_to_draw(daemon, monkeypatch):
    """An agent looks at pages too (a screenshot, a selector that waits for a frame)."""
    from playwright.async_api import async_playwright

    monkeypatch.setattr(browser, "BACKGROUND_AFTER", 0.3)
    a = await View.open(daemon, "a", url=f"{daemon.site}/raf")
    await a.nav(f"{daemon.site}/raf")
    await a.send(type="visible", value=False)
    await asyncio.sleep(1.5)
    assert (await drawn(daemon.page("a"), 1.0))[0] <= 2
    async with async_playwright() as p:
        agent = await p.chromium.connect_over_cdp(daemon.cdp_url)
        assert daemon.mgr.agents == 1
        page = agent.contexts[0].pages[0]
        assert (await drawn(daemon.page("a"), 1.0))[0] >= 10
        assert jpeg_size(await page.screenshot(type="jpeg"))[0] > 0
        await agent.close()
    await eventually(lambda: daemon.mgr.agents == 0, timeout=WAIT)
    await asyncio.sleep(1.5)
    assert (await drawn(daemon.page("a"), 1.0))[0] <= 2
    await a.close()


# ─── the editor's activity script, in a real browser ────────────────────────

EDITOR_PAGE = """<!DOCTYPE html><html><head><title>Fake editor</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self' 'unsafe-inline'; connect-src 'self'">
</head><body><textarea id=t autofocus style="width:600px;height:300px"></textarea>
<script>
  // Like the real editor: it swallows the events it handles.
  for (const type of ['keydown', 'pointerdown', 'wheel', 'paste'])
    document.addEventListener(type, e => e.stopPropagation(), true);
</script></body></html>"""


@pytest.fixture
async def editor(daemon, stamps):
    """A fake editor behind a real router, open in a window. Yields (page, posts)."""
    async def fake_editor(request):
        return web.Response(text=EDITOR_PAGE, content_type="text/html")

    app = web.Application()
    app.router.add_get("/{tail:.*}", fake_editor)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    editor_port = free_port()
    await web.TCPSite(runner, "127.0.0.1", editor_port).start()
    router_port = free_port()
    routing = await router.serve("127.0.0.1", router_port,
                                 daemon_ports={"terminal": 1, "browser": 1, "editor": editor_port})

    view = await View.open(daemon, "editor")
    await view.nav("about:blank")
    page = daemon.page("editor")
    # The test's stand-in for GraphCore's proxy: it adds the target header.
    await page.set_extra_http_headers({"X-GC-Target": "editor"})
    posts: list[str] = []
    page.on("request", lambda request: posts.append(request.url) if request.method == "POST" else None)
    await page.clock.install()
    await page.goto(f"http://127.0.0.1:{router_port}/?folder=/workspace")
    assert await page.evaluate("window.__gcActivity") is True, "the injected script ran under the page's CSP"
    await page.click("#t")   # focus; Playwright's own click is input too, so start counting after it
    await eventually(lambda: stamps.stamped, timeout=WAIT)
    await page.clock.fast_forward(20_000)
    posts.clear()
    stamps.reset()
    yield page, posts
    await view.close()
    await routing.cleanup()
    await runner.cleanup()


async def test_editor_script_posts_on_input_at_most_once_per_15_seconds(editor, stamps):
    page, posts = editor
    await asyncio.sleep(1.0)
    assert posts == [] and not stamps.stamped, "idle: nothing is sent"

    await page.keyboard.type("hello")
    await eventually(lambda: stamps.stamped and posts, timeout=WAIT)
    await asyncio.sleep(0.3)
    assert len(posts) == 1 and posts[0].endswith("/__gc/activity"), "five keys, one POST"

    stamps.reset()
    await page.clock.fast_forward(14_000)
    await page.keyboard.type("more")
    await asyncio.sleep(0.5)
    assert len(posts) == 1 and not stamps.stamped, "still inside the 15 s window"

    await page.clock.fast_forward(1_500)
    await page.keyboard.press("x")
    await eventually(lambda: stamps.stamped and len(posts) == 2, timeout=WAIT)

    stamps.reset()
    await page.clock.fast_forward(60_000)   # a minute with nobody there
    await asyncio.sleep(0.5)
    assert len(posts) == 2 and not stamps.stamped, "time passing sends nothing"


@pytest.mark.parametrize("act", ["key", "pointer", "wheel", "paste"])
async def test_editor_script_hears_each_kind_of_input(editor, stamps, act):
    page, posts = editor
    if act == "key":
        await page.keyboard.press("a")
    elif act == "pointer":
        await page.mouse.click(300, 150)
    elif act == "wheel":
        await page.mouse.wheel(0, 100)
    else:
        await page.evaluate("document.getElementById('t').dispatchEvent("
                            "new ClipboardEvent('paste', {bubbles: true, cancelable: true}))")
    await eventually(lambda: stamps.stamped and posts, timeout=WAIT)
    await asyncio.sleep(0.3)
    assert len(posts) == 1


# ─── the platform's CA ──────────────────────────────────────────────────────

def make_ca_and_server_cert(directory) -> "tuple[str, str, str]":
    """A private CA and a certificate for 127.0.0.1 signed by it: (ca.pem, cert.pem, key.pem)."""
    def openssl(*args):
        subprocess.run(["openssl", *args], check=True, capture_output=True, cwd=directory)

    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-keyout", "ca.key", "-out", "ca.pem",
            "-subj", "/CN=Test Platform Egress CA", "-addext", "basicConstraints=critical,CA:TRUE",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign")
    openssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "key.pem", "-out", "server.csr", "-subj", "/CN=127.0.0.1")
    (directory / "ext.cnf").write_text("subjectAltName=IP:127.0.0.1,DNS:localhost\nextendedKeyUsage=serverAuth\n")
    openssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
            "-days", "2", "-out", "cert.pem", "-extfile", "ext.cnf")
    return str(directory / "ca.pem"), str(directory / "cert.pem"), str(directory / "key.pem")


async def test_chromium_trusts_the_platform_ca_once_gc_init_installed_it(daemon, tmp_path, monkeypatch):
    """The egress proxy re-signs every TLS connection with the platform's CA."""
    if not (subprocess.run(["which", "openssl"], capture_output=True).stdout
            and subprocess.run(["which", "certutil"], capture_output=True).stdout):
        pytest.skip("needs openssl and certutil")
    gc_init = load_gc_init()
    if gc_init is None:
        pytest.skip("gc-init not found")
    ca, cert, key = make_ca_and_server_cert(tmp_path)

    async def hello(request):
        return web.Response(text="<title>Behind the proxy</title>", content_type="text/html")

    app = web.Application()
    app.router.add_get("/", hello)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(cert, key)
    port = free_port()
    await web.TCPSite(runner, "127.0.0.1", port, ssl_context=tls).start()
    url = f"https://127.0.0.1:{port}/"

    # A home of its own: Chromium reads $HOME/.pki/nssdb, and gc-init writes it there.
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("HOME", str(home))
    try:
        # Before: Chromium refuses the certificate.
        view = await View.open(daemon, url=url)
        await eventually(lambda: daemon.mgr.get("1") is not None and daemon.mgr.get("1").last_nav, timeout=WAIT)
        await asyncio.sleep(1.5)
        assert await daemon.page().title() != "Behind the proxy"
        await view.close()
        await daemon.mgr.close()

        # gc-init's own CA step, with its system-wide outputs pointed at the test's directory.
        monkeypatch.setattr(gc_init, "CA_STORE_DIR", str(tmp_path / "ca-store"))
        monkeypatch.setattr(gc_init, "CA_STAMP", str(tmp_path / "ca.stamp"))
        monkeypatch.setattr(gc_init, "LOG_DIR", str(tmp_path))
        assert gc_init.install_platform_ca(ca) is True
        assert gc_init.install_platform_ca(ca) is False, "running it again changes nothing"
        listed = subprocess.run(["certutil", "-d", f"sql:{home}/.pki/nssdb", "-L"], capture_output=True, text=True)
        assert "gc-platform-ca-0" in listed.stdout

        # After: a Chromium started now trusts it.
        view = await View.open(daemon, url=url)
        await view.wait_for(lambda m: m.get("title") == "Behind the proxy")
        await view.close()
    finally:
        await runner.cleanup()
