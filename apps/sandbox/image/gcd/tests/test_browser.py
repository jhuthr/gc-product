"""
browser.py without a browser: Playwright and Chromium's DevTools connection are faked.

What is here is the daemon's own logic: which frames go to whom and when
Chromium is let send the next, what a window costs while nobody looks at it,
how input reaches the page, what the page tells the window (address, cursor,
dialogs, downloads, menus), and when windows and Chromium are let go.
test_browser_live.py runs the same daemon against the image's real Chromium.

Ported from v1's test_browser.py. Dropped with the feature: v1's tests of the
agent state and of a person taking control from the agent.
"""
import asyncio
import os
import json
import struct
from base64 import b64encode
from collections import deque
from unittest.mock import AsyncMock, MagicMock

import pytest

from gcd import browser
from gcd.browser import (
    BrowserManager,
    BrowserSession,
    Client,
    Frame,
    _coalesce,
    _dispatch,
    _env_bool,
    _profile_dir,
    _unique_path,
    handle_browser,
    set_render_rate,
)


# ─── fakes ──────────────────────────────────────────────────────────────────

class FakeEmitter:
    def __init__(self):
        self.handlers = {}

    def on(self, event, handler):
        self.handlers.setdefault(event, []).append(handler)

    def emit(self, event, *args):
        for handler in self.handlers.get(event, []):
            handler(*args)


_target_ids = iter(range(1, 100_000))
_pages = {}  # targetId -> fake page


def fake_page(url="about:blank", opener=None):
    page = MagicMock()
    events = FakeEmitter()
    page.on = events.on
    page.emit = events.emit
    page.url = url
    page.info_title = ""    # the title Chromium gives for the target
    page.opener = AsyncMock(return_value=opener)
    page.close = AsyncMock()
    page.mouse.move = AsyncMock(); page.mouse.down = AsyncMock(); page.mouse.up = AsyncMock()
    page.keyboard.down = AsyncMock(); page.keyboard.up = AsyncMock()
    page.main_frame.child_frames = []
    page.main_frame.evaluate = AsyncMock(return_value=None)
    page.target_id = f"T{next(_target_ids)}"
    _pages[page.target_id] = page
    return page


class FakeCdp(FakeEmitter):
    """The daemon's connection to one page (gcd.cdp.Cdp): records what it is sent."""

    def __init__(self, page):
        super().__init__()
        self.page = page
        self.calls = []       # (method, params), in order, awaited or posted
        self.history = None   # what Page.getNavigationHistory answers, when not the page's one entry
        self.failing = set()  # methods Chromium refuses
        self.holding = {}     # method -> an event its answer waits for
        self.on_start = None  # called when a screencast starts
        self.closed = False

    async def send(self, method, params=None):
        self.calls.append((method, params or {}))
        return await self._answer(method)

    async def begin(self, method, params=None):
        self.calls.append((method, params or {}))
        return asyncio.ensure_future(self._answer(method))

    async def _answer(self, method):
        if method in self.holding:
            await self.holding[method].wait()
        if method in self.failing:
            raise RuntimeError(f"{method} refused")
        if method == "Target.getTargetInfo":
            return {"targetInfo": {"targetId": self.page.target_id, "title": self.page.info_title,
                                   "url": self.page.url}}
        if method == "Page.getNavigationHistory":
            return self.history or {"currentIndex": 0, "entries": [{"id": 1, "url": self.page.url}]}
        if method == "Browser.getWindowForTarget":
            return {"windowId": 7}
        if method == "Page.startScreencast" and self.on_start is not None:
            self.on_start()
        return {}

    def post(self, method, params=None):
        self.calls.append((method, params or {}))

    async def close(self):
        self.closed = True

    def methods(self):
        return [method for method, _ in self.calls]

    def sent(self, method):
        return [params for name, params in self.calls if name == method]

    def clear(self):
        self.calls.clear()


class FakeContext(FakeEmitter):
    def __init__(self):
        super().__init__()
        self.pages = [fake_page()]
        self.cdps = {}

        async def new_page():
            page = fake_page()
            self.pages.append(page)
            self.emit("page", page)  # Playwright fires "page" before new_page returns
            return page

        async def new_cdp_session(page):
            probe = MagicMock()
            probe.send = AsyncMock(return_value={"targetInfo": {"targetId": page.target_id}})
            probe.detach = AsyncMock()
            return probe

        self.new_page = AsyncMock(side_effect=new_page)
        self.new_cdp_session = AsyncMock(side_effect=new_cdp_session)
        self.expose_binding = AsyncMock()
        self.add_init_script = AsyncMock()
        self.close = AsyncMock()

    def cdp(self, page) -> FakeCdp:
        return self.cdps.setdefault(page, FakeCdp(page))


def fake_manager():
    """A manager whose Chromium is a FakeContext: (manager, context)."""
    mgr = BrowserManager()
    context = FakeContext()
    mgr._playwright = MagicMock()
    mgr._playwright.chromium.launch_persistent_context = AsyncMock(return_value=context)
    mgr._playwright.stop = AsyncMock()

    async def open_cdp(target_id):
        return context.cdp(_pages[target_id])

    mgr._open_cdp = open_cdp
    return mgr, context


class StubManager:
    """What a BrowserSession asks of its manager, for tests of one window by itself."""

    def __init__(self, dpr=1.0):
        self.dpr = dpr
        self.agents = 0
        self.loading = set()
        self.arranged = 0
        self.last_input_session = None
        self.holder = None

    async def bring_forward(self, page):
        pass

    def holder_back(self, session):
        pass

    def holder_left(self, session):
        pass

    def arrange_later(self):
        self.arranged += 1

    def is_loading(self, page):
        return page in self.loading


class FakeSocket:
    """A window's client: the test feeds it messages, it records what it is sent."""

    def __init__(self, stay_open=False):
        self.sent = []       # text messages, parsed
        self.frames = []     # binary messages: (kind, flags, width, height, seq, jpeg)
        self.closed = None
        self._incoming = asyncio.Queue()
        if not stay_open:
            self.end()

    def feed(self, message) -> None:
        self._incoming.put_nowait(message if isinstance(message, (str, bytes)) else json.dumps(message))

    def end(self) -> None:
        self._incoming.put_nowait(None)

    async def send(self, data):
        if isinstance(data, bytes):
            kind, flags, _, width, height, seq = struct.unpack(">BBHHHI", data[:12])
            self.frames.append((kind, flags, width, height, seq, data[12:]))
        else:
            self.sent.append(json.loads(data))

    def of(self, kind):
        return [m for m in self.sent if m.get("type") == kind]

    def __aiter__(self):
        return self

    async def __anext__(self):
        message = await self._incoming.get()
        if message is None:
            raise StopAsyncIteration
        return message

    async def close(self, code=1000, reason=""):
        self.closed = (code, reason)


def b64(text: str) -> str:
    return b64encode(text.encode()).decode()


def shot(n, width=1280, height=720):
    """Chromium's Page.screencastFrame number *n*."""
    return {"data": b64(f"jpeg{n}"), "sessionId": n, "metadata": {"deviceWidth": width, "deviceHeight": height}}


def jpegs(socket: FakeSocket):
    return [frame[5].decode() for frame in socket.frames]


async def settle(seconds: float = 0.0):
    if seconds:
        await asyncio.sleep(seconds)
    for _ in range(30):
        await asyncio.sleep(0)


async def window(dpr=1.0, version=2, page=None):
    """One window by itself with one viewer: (session, cdp, socket, client)."""
    page = page or fake_page("http://one/")
    cdp = FakeCdp(page)
    session = BrowserSession("s", StubManager(dpr), page, cdp)
    socket = FakeSocket(stay_open=True)
    client = Client(socket, version)
    await session.attach(client)
    await settle()
    return session, cdp, socket, client


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    """No frame-rate limit unless a test is about it, and no page followed in the background."""
    monkeypatch.setattr(browser, "FRAME_INTERVAL", 0.0)
    monkeypatch.setattr(browser, "FOLLOW_EVERY", 3600)
    monkeypatch.setattr(browser, "ECONOMY_FPS", 0.0)


# ─── settings ───────────────────────────────────────────────────────────────

def test_env_bool_uses_default_when_missing(monkeypatch):
    monkeypatch.delenv("BROWSER_HEADLESS", raising=False)

    assert _env_bool("BROWSER_HEADLESS", True) is True
    assert _env_bool("BROWSER_HEADLESS", False) is False


def test_env_bool_parses_false_values(monkeypatch):
    for value in ("0", "false", "no", "off"):
        monkeypatch.setenv("BROWSER_HEADLESS", value)
        assert _env_bool("BROWSER_HEADLESS", True) is False


def test_profile_dir_is_session_scoped_and_sanitized(monkeypatch, machine):
    """Machine state, not $HOME: it must survive with the disk and be nobody's dotfile."""
    monkeypatch.delenv("BROWSER_PROFILE_ROOT", raising=False)

    assert _profile_dir("browser/one") == str(machine / "browser" / "browser_one")


def test_profile_dir_honors_profile_root(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))

    assert _profile_dir("session-1") == str(tmp_path / "session-1")


def test_a_small_machine_draws_thirty_frames_a_second_unless_told(monkeypatch):
    monkeypatch.delenv("BROWSER_RENDER_FPS", raising=False)
    monkeypatch.setattr(browser, "machine_cpus", lambda: 1.0)
    assert browser._render_fps() == 30
    monkeypatch.setattr(browser, "machine_cpus", lambda: 8.0)
    assert browser._render_fps() == 60
    monkeypatch.setenv("BROWSER_RENDER_FPS", "30")
    assert browser._render_fps() == 30
    monkeypatch.setattr(browser, "machine_cpus", lambda: 1.0)
    monkeypatch.setenv("BROWSER_RENDER_FPS", "60")
    assert browser._render_fps() == 60
    monkeypatch.setenv("BROWSER_RENDER_FPS", "144")  # not a rate Chromium has: the machine's size decides
    assert browser._render_fps() == 30


def test_the_render_rate_is_chromiums_energy_saver_in_local_state(tmp_path):
    profile = tmp_path / "shared"
    set_render_rate(str(profile), 30)
    state = json.loads((profile / "Local State").read_text())
    assert state["performance_tuning"]["battery_saver_mode"]["state"] == 3

    # Chromium's own settings in the file are kept; only the one is changed.
    state["browser"] = {"enabled_labs_experiments": ["x"]}
    (profile / "Local State").write_text(json.dumps(state))
    set_render_rate(str(profile), 60)
    state = json.loads((profile / "Local State").read_text())
    assert state["performance_tuning"]["battery_saver_mode"]["state"] == 0
    assert state["browser"] == {"enabled_labs_experiments": ["x"]}


def test_a_broken_local_state_is_replaced_and_an_unwritable_one_is_survived(tmp_path):
    profile = tmp_path / "shared"
    profile.mkdir()
    (profile / "Local State").write_text("{not json")
    set_render_rate(str(profile), 30)
    assert json.loads((profile / "Local State").read_text())["performance_tuning"]["battery_saver_mode"]["state"] == 3

    blocked = tmp_path / "file"
    blocked.write_text("")
    set_render_rate(str(blocked / "under-a-file"), 30)  # does not raise: Chromium then draws 60


def test_a_download_never_overwrites_and_never_leaves_its_folder(tmp_path):
    (tmp_path / "report.csv").write_text("")
    (tmp_path / "report (1).csv").write_text("")
    assert _unique_path(str(tmp_path), "report.csv") == str(tmp_path / "report (2).csv")
    assert _unique_path(str(tmp_path), "../../etc/passwd") == str(tmp_path / "passwd")
    assert _unique_path(str(tmp_path), "..\\..\\boot.ini") == str(tmp_path / "boot.ini")
    assert _unique_path(str(tmp_path), ".bashrc") == str(tmp_path / "bashrc")
    assert _unique_path(str(tmp_path), "") == str(tmp_path / "download")


# ─── frames: what a client is sent ──────────────────────────────────────────

def test_a_frame_is_a_header_and_the_jpeg_for_protocol_2_and_json_for_older_clients():
    metadata = {"deviceWidth": 1280, "deviceHeight": 720, "offsetTop": 0}
    frame = Frame(b64("JPEG"), metadata, seq=7)

    data = frame.binary()
    assert struct.unpack(">BBHHHI", data[:12]) == (1, 0, 0, 1280, 720, 7)
    assert data[12:] == b"JPEG"
    assert json.loads(frame.text()) == {"type": "frame", "data": b64("JPEG"), "metadata": metadata}
    assert Frame(b64("x"), {}, seq=1).binary()[:12] == struct.pack(">BBHHHI", 1, 0, 0, 0, 0, 1)


def test_an_acking_client_gets_one_frame_in_flight_then_the_newest():
    async def run():
        fast, legacy = FakeSocket(stay_open=True), FakeSocket(stay_open=True)
        acking, plain = Client(fast, 2), Client(legacy, 0)
        acking.start(); plain.start()
        acking.acked()  # it has drawn a frame before: it says when it draws each
        for n in (1, 2, 3):
            frame = Frame(b64(f"jpeg{n}"), {}, n)
            acking.offer(frame); plain.offer(frame)
            await settle()
        assert jpegs(fast) == ["jpeg1"]
        assert [m["data"] for m in legacy.sent] == [b64("jpeg1"), b64("jpeg2"), b64("jpeg3")]
        acking.acked()  # drew 1 -> gets the newest, 3; 2 is never sent
        await settle()
        assert jpegs(fast) == ["jpeg1", "jpeg3"]
        acking.acked()  # nothing newer was missed
        await settle()
        assert len(fast.frames) == 2

    asyncio.run(run())


def test_a_client_whose_ack_was_lost_is_sent_the_next_frame_after_a_while(monkeypatch):
    monkeypatch.setattr(browser, "ACK_TIMEOUT", 0.03)

    async def run():
        socket = FakeSocket(stay_open=True)
        client = Client(socket, 2)
        client.start()
        client.acked()
        client.offer(Frame(b64("jpeg1"), {}, 1))
        await settle()
        client.offer(Frame(b64("jpeg2"), {}, 2))
        await settle()
        assert jpegs(socket) == ["jpeg1"]
        await asyncio.sleep(0.05)
        client.offer(Frame(b64("jpeg3"), {}, 3))
        await settle()
        assert jpegs(socket) == ["jpeg1", "jpeg3"]

    asyncio.run(run())


def test_messages_keep_their_order_and_a_client_too_far_behind_is_dropped(monkeypatch):
    monkeypatch.setattr(browser, "MAX_QUEUED", 3)

    async def run():
        socket = FakeSocket(stay_open=True)
        client = Client(socket, 2)
        client.start()
        for n in range(3):
            client.say(json.dumps({"type": "nav", "n": n}))
        await settle()
        assert [m["n"] for m in socket.sent] == [0, 1, 2]

        stuck = FakeSocket(stay_open=True)
        behind = Client(stuck, 2)  # never started: nothing drains what it is owed
        for n in range(4):
            behind.say(json.dumps({"type": "nav", "n": n}))
        await settle()
        assert behind.closed and stuck.closed == (1013, "too far behind")

    asyncio.run(run())


def test_a_screencast_chromium_would_not_start_is_asked_for_again_until_it_starts(monkeypatch):
    """Chromium refuses a screencast of a page between two renderers, as it navigates. Nothing else would ask
    again: the window would stay blank until its viewer resized it or looked away and back."""
    monkeypatch.setattr(browser, "CAST_RETRY", (0.01, 0.02))

    async def run():
        page = fake_page("http://one/")
        cdp = FakeCdp(page)
        cdp.failing.add("Page.startScreencast")
        session = BrowserSession("s", StubManager(1.0), page, cdp)
        await session.attach(Client(FakeSocket(stay_open=True), 2))
        await settle(0.06)
        assert not session.casting
        assert len(cdp.sent("Page.startScreencast")) >= 3   # asked again, and again

        cdp.failing.discard("Page.startScreencast")
        await settle(0.05)
        assert session.casting and session.mode == "live"
        asked = len(cdp.sent("Page.startScreencast"))
        await settle(0.06)
        assert len(cdp.sent("Page.startScreencast")) == asked   # started: asked no more

    asyncio.run(run())


def test_a_window_nobody_watches_any_more_does_not_ask_for_its_screencast_again(monkeypatch):
    monkeypatch.setattr(browser, "CAST_RETRY", (0.02,))

    async def run():
        page = fake_page("http://one/")
        cdp = FakeCdp(page)
        cdp.failing.add("Page.startScreencast")
        session = BrowserSession("s", StubManager(1.0), page, cdp)
        client = Client(FakeSocket(stay_open=True), 2)
        await session.attach(client)
        await settle()
        await session.detach(client)
        asked = len(cdp.sent("Page.startScreencast"))
        await settle(0.08)
        assert len(cdp.sent("Page.startScreencast")) == asked
        session.close()

    asyncio.run(run())


def test_chromium_sends_its_next_frame_only_when_a_viewer_has_drawn_the_last():
    async def run():
        session, cdp, socket, client = await window()
        assert cdp.methods() == ["Emulation.setDeviceMetricsOverride", "Page.startScreencast"]
        assert cdp.sent("Page.startScreencast")[0] == {
            "format": "jpeg", "quality": browser.JPEG_QUALITY, "maxWidth": 1280, "maxHeight": 720, "everyNthFrame": 1,
        }
        acks = lambda: [p["sessionId"] for p in cdp.sent("Page.screencastFrameAck")]

        session.take_frame(shot(1))
        await settle()
        assert acks() == [1] and jpegs(socket) == ["jpeg1"]  # a new client is not waited for
        client.acked(); session.pump()

        session.take_frame(shot(2))  # the client is free: Chromium may go on while this one travels
        await settle()
        assert acks() == [1, 2] and jpegs(socket) == ["jpeg1", "jpeg2"]

        session.take_frame(shot(3))  # the client is still drawing 2: Chromium waits
        await settle()
        assert acks() == [1, 2] and jpegs(socket) == ["jpeg1", "jpeg2"]

        client.acked(); session.pump()
        await settle()
        assert acks() == [1, 2, 3] and jpegs(socket) == ["jpeg1", "jpeg2", "jpeg3"]

    asyncio.run(run())


def test_frames_are_let_through_no_faster_than_the_frame_rate(monkeypatch):
    monkeypatch.setattr(browser, "FRAME_INTERVAL", 0.06)

    async def run():
        session, cdp, socket, client = await window(version=0)  # never acks: only the rate holds it
        session.take_frame(shot(1))
        session.take_frame(shot(2))
        await settle()
        assert len(cdp.sent("Page.screencastFrameAck")) == 1
        await settle(0.09)
        assert len(cdp.sent("Page.screencastFrameAck")) == 2

    asyncio.run(run())


def test_a_frame_chromium_may_have_skipped_is_asked_for_when_none_follows(monkeypatch):
    monkeypatch.setattr(browser, "SETTLE_MIN", 0.02)
    monkeypatch.setattr(browser, "SETTLE_MAX", 0.02)

    async def held_window():
        session, cdp, socket, client = await window()
        session.take_frame(shot(1)); await settle()
        client.acked(); session.pump()
        session.take_frame(shot(2)); await settle()   # in flight to the client
        session.take_frame(shot(3))
        session.take_frame(shot(4))                   # two held: Chromium is at its limit and may be skipping
        assert session.skipped
        cdp.clear()
        client.acked(); session.pump()
        return session, cdp

    async def nothing_follows():
        session, cdp = await held_window()
        await settle(0.06)
        # The screencast is started over, which always sends the picture as it is.
        assert cdp.methods()[-3:] == ["Page.stopScreencast", "Emulation.setDeviceMetricsOverride",
                                      "Page.startScreencast"]
        assert not session.skipped and not session.pending

    async def a_frame_follows():
        session, cdp = await held_window()
        await settle()
        session.pending.clear()
        session.take_frame(shot(5))  # the page was still changing: this is how it is
        await settle(0.06)
        assert "Page.startScreencast" not in cdp.methods()

    asyncio.run(nothing_follows())
    asyncio.run(a_frame_follows())


def test_a_window_nobody_looks_at_is_not_captured():
    async def run():
        session, cdp, socket, client = await window()
        session.take_frame(shot(1)); await settle()
        cdp.clear()

        client.visible = False   # its tab went to the background
        await session.watch_changed()
        assert cdp.methods() == ["Page.stopScreencast"] and session.mode == "off"
        assert session.manager.arranged == 1
        session.take_frame(shot(2))  # nothing is offered to a client that cannot see it
        await settle()
        assert jpegs(socket) == ["jpeg1"]

        cdp.clear()
        client.visible = True
        await session.watch_changed()
        assert cdp.methods() == ["Emulation.setDeviceMetricsOverride", "Page.startScreencast"]
        assert session.mode == "live"

        cdp.clear()
        await session.detach(client)  # its last viewer left
        assert "Page.stopScreencast" in cdp.methods() and session.mode == "off"

    asyncio.run(run())


def test_one_viewer_looking_keeps_the_window_captured_for_them_alone():
    async def run():
        session, cdp, socket, client = await window()
        other_socket = FakeSocket(stay_open=True)
        other = Client(other_socket, 2)
        await session.attach(other)
        other.visible = False
        await session.watch_changed()
        assert session.casting
        session.take_frame(shot(1)); await settle()
        assert jpegs(socket) == ["jpeg1"] and other_socket.frames == []

    asyncio.run(run())


def test_a_resize_starts_the_screencast_over_at_the_new_size():
    async def run():
        session, cdp, socket, client = await window()
        cdp.clear()
        await _dispatch(session, {"type": "resize", "width": 800, "height": 600})
        assert cdp.methods() == ["Page.stopScreencast", "Emulation.setDeviceMetricsOverride", "Page.startScreencast"]
        assert cdp.sent("Emulation.setDeviceMetricsOverride")[0] == {
            "width": 800, "height": 600, "deviceScaleFactor": 0, "mobile": False,
        }
        assert cdp.sent("Page.startScreencast")[0]["maxWidth"] == 800
        cdp.clear()
        await _dispatch(session, {"type": "resize", "width": 800, "height": 600})   # the same: nothing to do
        await _dispatch(session, {"type": "resize", "width": 0, "height": 600})     # not a size
        await _dispatch(session, {"type": "resize", "width": 99999, "height": 600})
        assert cdp.methods() == [] and session.viewport == {"width": 800, "height": 600}

    asyncio.run(run())


def test_a_resize_while_nobody_watches_lays_the_page_out_and_captures_nothing():
    async def run():
        session, cdp, socket, client = await window()
        client.visible = False
        await session.watch_changed()
        cdp.clear()
        await _dispatch(session, {"type": "resize", "width": 800, "height": 600})
        assert cdp.methods() == ["Emulation.setDeviceMetricsOverride"]

    asyncio.run(run())


def test_above_1x_a_scroll_is_captured_at_css_size_and_sharp_again_at_rest(monkeypatch):
    monkeypatch.setattr(browser, "MOTION_REST", 0.03)

    async def run():
        session, cdp, socket, client = await window(dpr=2.0)
        assert cdp.sent("Page.startScreencast")[-1]["maxWidth"] == 2560
        await _dispatch(session, {"type": "wheel", "dx": 0, "dy": 40})
        await settle()
        soft = cdp.sent("Page.startScreencast")[-1]
        assert (soft["maxWidth"], soft["maxHeight"], soft["quality"]) == (1280, 720, browser.MOTION_QUALITY)
        starts = len(cdp.sent("Page.startScreencast"))
        await _dispatch(session, {"type": "wheel", "dx": 0, "dy": 40})  # still turning: nothing starts over
        await settle()
        assert len(cdp.sent("Page.startScreencast")) == starts
        await settle(0.06)
        sharp = cdp.sent("Page.startScreencast")[-1]
        assert (sharp["maxWidth"], sharp["quality"]) == (2560, browser.JPEG_QUALITY)

    async def at_1x():
        session, cdp, socket, client = await window(dpr=1.0)
        await _dispatch(session, {"type": "wheel", "dx": 0, "dy": 40})
        await settle()
        assert len(cdp.sent("Page.startScreencast")) == 1  # nothing to save: the capture is CSS size already

    asyncio.run(run())
    asyncio.run(at_1x())


# ─── economy: a page that animates while nobody touches it ───────────────────

def economy(monkeypatch, fps=200.0):
    monkeypatch.setattr(browser, "ECONOMY_FPS", fps)
    monkeypatch.setattr(browser, "ATTEND", 0.05)
    monkeypatch.setattr(browser, "ECONOMY_WINDOW", 0.08)
    monkeypatch.setattr(browser, "ECONOMY_BUSY", 4)


async def animate(session, frames=12, every=0.01, start=1):
    for n in range(start, start + frames):
        if session.mode != "live":
            break
        session.take_frame(shot(n))
        await asyncio.sleep(every)


def test_a_page_that_animates_unattended_is_sampled_instead_of_screencast(monkeypatch):
    economy(monkeypatch)

    async def run():
        session, cdp, socket, client = await window(version=0)
        loop = asyncio.get_running_loop()
        samples = iter(range(100, 10_000))
        cdp.on_start = lambda: session.mode == "economy" and loop.call_soon(session.take_frame, shot(next(samples)))

        await animate(session, frames=4)          # somebody just did something here: every frame
        assert session.mode == "live"
        await asyncio.sleep(0.06)                 # ... and then nothing, while the page goes on
        await animate(session, frames=30, start=10)
        await settle(0.05)
        assert session.mode == "economy"
        acked = len(cdp.sent("Page.screencastFrameAck"))
        cdp.clear()
        await settle(0.1)
        # Each sample is a screencast started for one frame and stopped: nothing runs between them.
        methods = cdp.methods()
        assert methods[:2] == ["Page.startScreencast", "Page.stopScreencast"]
        assert set(methods) == {"Page.startScreencast", "Page.stopScreencast"}
        assert [m["data"] for m in socket.of("frame")][-1] in {b64(f"jpeg{n}") for n in range(100, 200)}

        session.touched()                         # a move, a key, a click: live again
        await settle(0.02)
        assert session.mode == "live" and session.casting
        assert cdp.methods()[-1] == "Page.startScreencast"
        assert acked  # (the live frames before were acked as usual)

    asyncio.run(run())


def test_sampling_ends_by_itself_when_the_page_stops_changing(monkeypatch):
    economy(monkeypatch)

    async def run():
        session, cdp, socket, client = await window(version=0)
        loop = asyncio.get_running_loop()
        cdp.on_start = lambda: session.mode == "economy" and loop.call_soon(session.take_frame, shot(7))
        await asyncio.sleep(0.06)
        await animate(session, frames=30)
        await settle(0.2)   # the same picture three times over: it has stopped
        assert session.mode == "live" and session.casting

    asyncio.run(run())


def test_a_page_somebody_is_using_is_never_sampled(monkeypatch):
    economy(monkeypatch)

    async def run():
        session, cdp, socket, client = await window(version=0)
        for n in range(1, 30):
            session.touched()
            session.take_frame(shot(n))
            await asyncio.sleep(0.01)
        assert session.mode == "live"

    asyncio.run(run())


# ─── input ──────────────────────────────────────────────────────────────────

def key(kind, key, code, key_code, **more):
    return {"type": "key", "kind": kind, "key": key, "code": code, "keyCode": key_code, **more}


def test_a_key_reaches_the_page_as_the_viewers_keyboard_made_it():
    async def run():
        session, cdp, socket, client = await window()
        cdp.clear()
        await _dispatch(session, key("down", "é", "KeyE", 69, text="é", mods=1))
        await _dispatch(session, key("up", "é", "KeyE", 69, mods=1))
        down, up = cdp.sent("Input.dispatchKeyEvent")
        assert down == {
            "type": "keyDown", "key": "é", "code": "KeyE", "windowsVirtualKeyCode": 69, "modifiers": 1,
            "location": 0, "isKeypad": False, "autoRepeat": False, "text": "é", "unmodifiedText": "é",
        }
        assert up["type"] == "keyUp" and "text" not in up
        assert not session.raw_keys

    asyncio.run(run())


def test_keys_that_type_nothing_are_raw_and_enter_breaks_the_line():
    async def run():
        session, cdp, socket, client = await window()
        cdp.clear()
        await _dispatch(session, key("down", "ArrowLeft", "ArrowLeft", 37, mods=8, repeat=True))
        await _dispatch(session, key("down", "Enter", "Enter", 13))
        await _dispatch(session, key("down", "Enter", "NumpadEnter", 13, mods=2, location=3))
        await _dispatch(session, key("down", "Shift", "ShiftRight", 16, location=2))  # (through Playwright: below)
        arrow, enter, ctrl_enter = cdp.sent("Input.dispatchKeyEvent")
        assert arrow["type"] == "rawKeyDown" and arrow["modifiers"] == 8 and arrow["autoRepeat"] is True
        assert enter["type"] == "keyDown" and enter["text"] == "\r"
        assert ctrl_enter["type"] == "rawKeyDown" and "text" not in ctrl_enter and ctrl_enter["isKeypad"] is True

    asyncio.run(run())


def test_modifiers_and_keys_without_a_code_go_through_playwrights_keyboard():
    async def run():
        session, cdp, socket, client = await window()
        page = session.page
        cdp.clear()
        await _dispatch(session, key("down", "Shift", "ShiftLeft", 16))   # so a click is a shift+click
        page.keyboard.down.assert_awaited_once_with("Shift")
        assert session.pressed_keys == {"Shift"}
        await _dispatch(session, key("up", "Shift", "ShiftLeft", 16))
        page.keyboard.up.assert_awaited_once_with("Shift")
        await _dispatch(session, {"type": "key", "kind": "down", "key": "a"})  # a client from before protocol 2
        assert page.keyboard.down.await_args.args == ("a",)
        assert cdp.sent("Input.dispatchKeyEvent") == []

    asyncio.run(run())


def test_escape_ends_a_drag():
    async def run():
        session, cdp, socket, client = await window()
        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 5, "y": 5})
        cdp.clear()
        await _dispatch(session, key("down", "Escape", "Escape", 27))
        session.page.keyboard.down.assert_awaited_once_with("Escape")
        assert cdp.sent("Input.dispatchKeyEvent") == []

    asyncio.run(run())


def test_text_from_no_key_is_inserted_and_an_input_methods_text_is_composed():
    async def run():
        session, cdp, socket, client = await window()
        cdp.clear()
        await _dispatch(session, {"type": "compose", "text": "にほ", "start": 2, "end": 2})
        assert session.composing
        await _dispatch(session, {"type": "compose", "text": "ab", "start": 9, "end": -4})  # clamped to the text
        await _dispatch(session, {"type": "insert", "text": "日本"})
        assert not session.composing
        assert cdp.calls == [
            ("Input.imeSetComposition", {"text": "にほ", "selectionStart": 2, "selectionEnd": 2}),
            ("Input.imeSetComposition", {"text": "ab", "selectionStart": 2, "selectionEnd": 2}),
            ("Input.insertText", {"text": "日本"}),
        ]

    asyncio.run(run())


def test_the_mouse_hovers_through_cdp_and_presses_through_playwright():
    async def run():
        session, cdp, socket, client = await window()
        page = session.page
        cdp.clear()
        await _dispatch(session, {"type": "mouse", "kind": "move", "x": 10, "y": 20, "mods": 8})
        assert cdp.calls == [("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": 10.0, "y": 20.0, "modifiers": 8})]
        page.mouse.move.assert_not_awaited()

        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 10, "y": 20, "button": "right", "clickCount": 2})
        page.mouse.down.assert_awaited_once_with(button="right", click_count=2)
        assert session.pressed_buttons == {"right"}
        cdp.clear()
        await _dispatch(session, {"type": "mouse", "kind": "move", "x": 30, "y": 40})  # a drag: Playwright's
        assert page.mouse.move.await_args.args == (30.0, 40.0) and cdp.calls == []
        await _dispatch(session, {"type": "mouse", "kind": "leave"})                   # mid-drag: still held
        assert cdp.calls == []
        await _dispatch(session, {"type": "mouse", "kind": "up", "x": 30, "y": 40, "button": "right"})
        page.mouse.up.assert_awaited_once_with(button="right", click_count=1)
        assert not session.pressed_buttons

        await _dispatch(session, {"type": "mouse", "kind": "leave"})                   # off the page: nothing is hovered
        assert cdp.calls == [("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": -1, "y": -1, "modifiers": 0})]
        downs = page.mouse.down.await_count
        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 1, "y": 1, "button": "back"})
        assert page.mouse.down.await_count == downs  # not a button a page has

    asyncio.run(run())


def test_a_wheel_turns_where_the_pointer_is_and_a_pinch_holds_ctrl():
    async def run():
        session, cdp, socket, client = await window()
        await _dispatch(session, {"type": "mouse", "kind": "move", "x": 300, "y": 200})
        cdp.clear()
        await _dispatch(session, {"type": "wheel", "dx": 1, "dy": -5, "mods": 8})
        await _dispatch(session, {"type": "wheel", "dx": 0, "dy": 2, "ctrl": True})
        assert cdp.sent("Input.dispatchMouseEvent") == [
            {"type": "mouseWheel", "x": 300.0, "y": 200.0, "modifiers": 8, "deltaX": 1.0, "deltaY": -5.0},
            {"type": "mouseWheel", "x": 300.0, "y": 200.0, "modifiers": 2, "deltaX": 0.0, "deltaY": 2.0},
        ]

    asyncio.run(run())


def test_release_inputs_lifts_everything_held():
    async def run():
        session, cdp, socket, client = await window()
        page = session.page
        await _dispatch(session, key("down", "a", "KeyA", 65, text="a"))
        await _dispatch(session, key("down", "Meta", "MetaLeft", 91))
        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 1, "y": 1})
        await _dispatch(session, {"type": "compose", "text": "に"})
        cdp.clear()
        await _dispatch(session, {"type": "release"})
        assert cdp.sent("Input.dispatchKeyEvent")[0]["type"] == "keyUp"
        assert cdp.sent("Input.dispatchKeyEvent")[0]["code"] == "KeyA"
        assert cdp.sent("Input.imeSetComposition") == [{"text": "", "selectionStart": 0, "selectionEnd": 0}]
        page.keyboard.up.assert_awaited_once_with("Meta")
        page.mouse.up.assert_awaited_once_with(button="left")
        assert not (session.raw_keys or session.pressed_keys or session.pressed_buttons or session.composing)

    asyncio.run(run())


def test_the_last_viewer_leaving_lifts_what_was_held():
    async def run():
        session, cdp, socket, client = await window()
        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 1, "y": 1})
        await session.detach(client)
        session.page.mouse.up.assert_awaited_once_with(button="left")

    asyncio.run(run())


def test_coalesce_keeps_latest_move_and_sums_wheels_in_order():
    m = lambda **kw: kw
    q = deque([
        m(type="mouse", kind="move", x=2, y=2),
        m(type="mouse", kind="move", x=3, y=3),
        m(type="mouse", kind="down", x=3, y=3),
        m(type="mouse", kind="move", x=4, y=4),
    ])
    assert _coalesce(m(type="mouse", kind="move", x=1, y=1), q)["x"] == 3
    assert q[0]["kind"] == "down"  # clicks are never merged away

    q = deque([m(type="wheel", dx=1, dy=2), m(type="wheel", dx=1, dy=3, ctrl=True)])
    merged = _coalesce(m(type="wheel", dx=1, dy=1), q)
    assert (merged["dx"], merged["dy"]) == (2, 3)
    assert len(q) == 1  # a pinch (ctrl) wheel is not merged into a plain scroll

    q = deque([m(type="mouse", kind="move", x=2, y=2, mods=8)])
    assert _coalesce(m(type="mouse", kind="move", x=1, y=1), q)["x"] == 1  # shift went down between them
    q = deque([m(type="key", kind="down", key="a")])
    assert _coalesce(m(type="key", kind="down", key="b"), q)["key"] == "b" and len(q) == 1


def test_moves_and_wheels_reach_the_page_no_oftener_than_frames_go_out(monkeypatch):
    monkeypatch.setattr(browser, "FRAME_INTERVAL", 0.05)

    async def run():
        mgr, context = fake_manager()
        socket = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": ["2"]}))
        await settle()
        cdp = context.cdp(mgr.get("w").page)
        cdp.clear()
        for n in range(1, 9):                  # eight wheel events in 40 ms, as a trackpad sends them
            socket.feed({"type": "wheel", "dx": 0, "dy": 10})
            await asyncio.sleep(0.005)
        await settle(0.08)
        wheels = cdp.sent("Input.dispatchMouseEvent")
        assert len(wheels) <= 3 and sum(w["deltaY"] for w in wheels) == 80  # fewer events, the same distance

        cdp.clear()
        socket.feed({"type": "wheel", "dx": 0, "dy": 10})
        socket.feed({"type": "wheel", "dx": 0, "dy": 10})
        socket.feed({"type": "key", "kind": "down", "key": "a", "code": "KeyA", "keyCode": 65, "text": "a"})
        await settle(0.01)
        # A key behind a wheel is not kept waiting for the frame rate, and stays behind it.
        assert cdp.methods() == ["Input.dispatchMouseEvent", "Input.dispatchKeyEvent"]
        assert cdp.sent("Input.dispatchMouseEvent")[0]["deltaY"] == 20
        socket.end()
        await handler

    asyncio.run(run())


# ─── clipboard ──────────────────────────────────────────────────────────────

async def clipboard_window(clipboard_text="", no_clipboard=False, selected=""):
    """A window whose page has one frame holding a fake clipboard."""
    session, cdp, socket, client = await window()
    state = {"clipboard": ""}

    async def evaluate(js, arg=None):
        if "writeText" in js:
            if no_clipboard:
                raise RuntimeError("navigator.clipboard is undefined")
            state["clipboard"] = arg if arg is not None else ""
            return None
        if "readText" in js:
            return state["clipboard"]
        if "selectionStart" in js:
            return selected
        return None

    session.page.main_frame.evaluate = AsyncMock(side_effect=evaluate)
    real_send = cdp.send

    async def send(method, params=None):
        # A copy/cut command makes the page put its selection on the clipboard.
        if (params or {}).get("commands") in (["copy"], ["cut"]):
            state["clipboard"] = clipboard_text
        return await real_send(method, params)

    cdp.send = send
    cdp.clear()
    return session, cdp, socket, client, state


def commands(cdp):
    return [params["commands"][0] for _, params in cdp.calls if "commands" in params]


def test_copy_runs_a_copy_command_and_replies_to_requester_only():
    async def run():
        session, cdp, socket, client, _ = await clipboard_window("hello")
        other = FakeSocket(stay_open=True)
        await session.attach(Client(other, 2))
        await _dispatch(session, {"type": "copy"}, client)
        await settle()
        assert commands(cdp) == ["copy"]
        assert socket.of("clipboard") == [{"type": "clipboard", "text": "hello"}]
        assert other.of("clipboard") == []
        # Meta, never Ctrl: Ctrl+C would interrupt a terminal.
        assert all(p["modifiers"] == 4 for p in cdp.sent("Input.dispatchKeyEvent"))

    asyncio.run(run())


def test_copy_with_nothing_selected_sends_empty_not_stale_text():
    async def run():
        session, cdp, socket, client, state = await clipboard_window("")
        state["clipboard"] = "stale text from an earlier copy"
        await _dispatch(session, {"type": "copy"}, client)
        await settle()
        assert socket.of("clipboard") == [{"type": "clipboard", "text": ""}]

    asyncio.run(run())


def test_cut_runs_a_cut_command():
    async def run():
        session, cdp, socket, client, _ = await clipboard_window("cut me")
        await _dispatch(session, {"type": "cut"}, client)
        await settle()
        assert commands(cdp) == ["cut"]
        assert socket.of("clipboard") == [{"type": "clipboard", "text": "cut me"}]

    asyncio.run(run())


def test_copy_on_a_page_without_a_clipboard_sends_its_selection():
    """navigator.clipboard exists only on https and localhost: a plain http page still copies."""
    async def run():
        session, cdp, socket, client, _ = await clipboard_window(no_clipboard=True, selected="picked")
        await _dispatch(session, {"type": "cut"}, client)
        await settle()
        assert commands(cdp) == ["cut"]  # the page's own cut still runs: the text leaves the field
        assert socket.of("clipboard") == [{"type": "clipboard", "text": "picked"}]

    asyncio.run(run())


def test_paste_sets_remote_clipboard_then_runs_a_paste_command():
    async def run():
        session, cdp, socket, client, state = await clipboard_window()
        await _dispatch(session, {"type": "text", "value": "pasted"}, client)
        assert state["clipboard"] == "pasted"
        assert commands(cdp) == ["paste"]

    asyncio.run(run())


def test_paste_falls_back_to_insert_text_without_clipboard_api():
    async def run():
        session, cdp, socket, client, _ = await clipboard_window(no_clipboard=True)
        await _dispatch(session, {"type": "text", "value": "pasted"}, client)
        assert cdp.calls == [("Input.insertText", {"text": "pasted"})]

    asyncio.run(run())


def test_focused_frame_descends_to_the_deepest_focused_iframe():
    from gcd.browser import _focused_frame

    def frame(has_focus, children=()):
        f = MagicMock()
        f.evaluate = AsyncMock(return_value=has_focus)
        f.child_frames = list(children)
        return f

    deepest = frame(True)
    page = MagicMock()
    page.main_frame = frame(True, [frame(False), frame(True, [deepest])])

    assert asyncio.run(_focused_frame(page)) is deepest


# ─── one Chromium, windows as page stacks ───────────────────────────────────

def test_sessions_share_one_browser_as_pages():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        b = await mgr.spawn("b", "about:blank")
        await settle()
        mgr._playwright.chromium.launch_persistent_context.assert_awaited_once()
        context.new_page.assert_awaited_once()
        assert a.page is context.pages[0] and b.page is context.pages[1]
        assert a.cdp is not b.cdp
        assert await mgr.spawn("a", "about:blank") is a
        assert not mgr.unassigned_pages  # b's own page is not adopted as a popup

    asyncio.run(run())


def test_launch_uses_the_shared_profile_and_a_loopback_debug_port(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))

    async def run():
        mgr, _ = fake_manager()
        await mgr.spawn("a", "about:blank")
        call = mgr._playwright.chromium.launch_persistent_context.await_args
        assert call.args[0] == str(tmp_path / "shared")
        assert "--remote-debugging-port=0" in call.kwargs["args"]

    asyncio.run(run())


def test_launch_flags_suit_root_in_a_container_and_trust_no_stale_lock(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))
    monkeypatch.setattr(browser, "RENDER_FPS", 30)
    shared = tmp_path / "shared"
    shared.mkdir()
    # Left by a Chromium that ran under the machine's previous hostname (snapshot restore).
    for name in ("SingletonLock", "SingletonCookie", "SingletonSocket"):
        (shared / name).symlink_to("old-hostname-12345")

    async def run():
        mgr, context = fake_manager()
        await mgr.spawn("a", "about:blank", 2.0)
        context.expose_binding.assert_awaited_once()
        context.add_init_script.assert_awaited_once_with(browser.PAGE_SCRIPT)
        return mgr._playwright.chromium.launch_persistent_context.await_args

    call = asyncio.run(run())
    args = call.kwargs["args"]
    for flag in ("--no-sandbox", "--disable-dev-shm-usage", "--force-device-scale-factor=2.0",
                 "--remote-debugging-port=0", "--disk-cache-size=134217728",
                 "--js-flags=--no-battery-saver-mode", "--disable-quic", "--ssl-version-max=tls1.2"):
        assert flag in args, flag
    assert call.kwargs["headless"] is True
    assert call.kwargs["no_viewport"] is True
    assert not list(shared.glob("Singleton*"))
    # Thirty frames a second, by the only switch Chromium has for it.
    assert json.loads((shared / "Local State").read_text())["performance_tuning"]["battery_saver_mode"]["state"] == 3


def test_at_sixty_frames_a_second_chromium_is_left_as_shipped(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))
    monkeypatch.setattr(browser, "RENDER_FPS", 60)

    async def run():
        mgr, _ = fake_manager()
        await mgr.spawn("a", "about:blank")
        return mgr._playwright.chromium.launch_persistent_context.await_args.kwargs["args"]

    assert not [flag for flag in asyncio.run(run()) if flag.startswith("--js-flags")]
    assert json.loads((tmp_path / "shared" / "Local State").read_text()
                      )["performance_tuning"]["battery_saver_mode"]["state"] == 0


def test_debug_endpoint_reads_devtools_active_port(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))

    async def run():
        mgr, _ = fake_manager()
        (tmp_path / "shared").mkdir()
        (tmp_path / "shared" / "DevToolsActivePort").write_text("41234\n/devtools/browser/abc\n")
        assert mgr.debug_endpoint() is None  # a stale file before launch means nothing
        await mgr.spawn("a", "about:blank")
        assert mgr.debug_endpoint() == (41234, "/devtools/browser/abc")
        (tmp_path / "shared" / "DevToolsActivePort").unlink()
        assert mgr.debug_endpoint() is None

    asyncio.run(run())


def test_browser_exit_clears_every_session():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        await mgr.spawn("b", "about:blank")
        cdp = a.cdp
        context.emit("close")
        await settle()
        assert mgr.get("a") is None and mgr.get("b") is None
        assert mgr.debug_endpoint() is None
        assert cdp.closed
        await mgr.spawn("a", "about:blank")
        assert mgr._playwright.chromium.launch_persistent_context.await_count == 2

    asyncio.run(run())


def test_close_stops_chromium_and_the_driver():
    async def run():
        mgr, context = fake_manager()
        playwright = mgr._playwright
        await mgr.spawn("a", "about:blank")
        await mgr.close()
        context.close.assert_awaited_once()
        playwright.stop.assert_awaited_once()
        assert mgr.get("a") is None
        await mgr.close()  # twice is fine

    asyncio.run(run())


def test_a_new_window_goes_to_its_address_without_being_waited_for():
    async def run():
        mgr, context = fake_manager()
        cdp = context.cdp(context.pages[0])
        cdp.holding["Page.navigate"] = asyncio.Event()  # a site that takes its time to answer
        session = await asyncio.wait_for(mgr.spawn("a", "https://slow.example/", 1.0, {"width": 900, "height": 500}), 1)
        await settle()
        assert session.viewport == {"width": 900, "height": 500}
        assert cdp.sent("Page.navigate") == [{"url": "https://slow.example/"}]
        assert session.fresh
        cdp.holding["Page.navigate"].set()
        await settle()
        # The blank page it started on is nowhere to go back to.
        assert "Page.resetNavigationHistory" in cdp.methods() and not session.fresh

    asyncio.run(run())


def test_show_moves_the_screencast_to_the_new_page():
    async def run():
        session, cdp1, socket, client = await window()
        page2 = fake_page("http://two/")
        cdp2 = FakeCdp(page2)
        session.set_cursor("pointer")
        cdp1.clear()
        await session.show(page2, cdp2, opener=session.page)  # a link opened it
        await settle()
        assert cdp1.methods() == ["Page.stopScreencast"]
        assert cdp2.methods()[:2] == ["Emulation.setDeviceMetricsOverride", "Page.startScreencast"]
        assert session.page is page2 and session.cdp is cdp2
        assert socket.of("nav")[-1]["url"] == "http://two/"
        assert socket.of("nav")[-1]["canGoBack"] is True     # back to the page it was opened from
        assert socket.of("cursor")[-1]["value"] == "default"  # the new page has not said
        page3 = fake_page("http://three/")
        await session.show(page3, FakeCdp(page3))             # a tab of its own: no page to go back to
        await settle()
        assert socket.of("nav")[-1]["canGoBack"] is False

    asyncio.run(run())


def test_popup_joins_its_openers_session_and_is_shown():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        await mgr.spawn("b", "about:blank")
        await a.attach(Client(FakeSocket(stay_open=True), 2))
        popup = fake_page("http://popup/", opener=a.page)
        context.emit("page", popup)
        await settle()
        assert a.page is popup and len(a.pages) == 2
        assert "Page.startScreencast" in context.cdp(popup).methods()

    asyncio.run(run())


def test_closing_the_shown_page_shows_the_previous_then_removes_the_session():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        socket = FakeSocket(stay_open=True)
        await a.attach(Client(socket, 2))
        first = a.page
        popup = fake_page(opener=first)
        context.emit("page", popup)
        await settle()
        popup_cdp = context.cdp(popup)
        context.cdp(first).clear()
        popup.emit("close")
        await settle()
        assert a.page is first and mgr.get("a") is a
        assert popup_cdp.closed
        assert "Page.startScreencast" in context.cdp(first).methods()
        first.emit("close")
        await settle()
        assert mgr.get("a") is None
        assert socket.closed is not None  # its client reconnects and gets a new page

    asyncio.run(run())


def test_back_on_a_page_a_link_opened_closes_it():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        first = a.page
        popup = fake_page("http://popup/", opener=first)
        context.emit("page", popup)
        await settle()
        await _dispatch(a, {"type": "back"})
        popup.close.assert_awaited_once()
        first.close.assert_not_awaited()

    asyncio.run(run())


def test_agent_action_brings_its_page_forward_and_assigns_unassigned_tabs():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        first = a.page
        popup = fake_page(opener=first)
        context.emit("page", popup)
        await settle()
        mgr.on_agent_action(first.target_id)  # lower in a's stack
        await settle()
        assert a.page is first

        tab = fake_page()  # no opener, and the agent has acted in a: joins a
        context.emit("page", tab)
        await settle()
        assert a.page is tab

        b = await mgr.spawn("b", "about:blank")
        mgr._last_agent_session = None
        orphan = fake_page()
        context.emit("page", orphan)
        await settle()
        assert orphan in mgr.unassigned_pages
        mgr.last_connected_session = "b"
        mgr.on_agent_action(orphan.target_id)
        await settle()
        assert b.page is orphan and not mgr.unassigned_pages

    asyncio.run(run())


def test_input_goes_to_the_newly_shown_page():
    async def run():
        mgr, context = fake_manager()
        a = await mgr.spawn("a", "about:blank")
        popup = fake_page(opener=a.page)
        context.emit("page", popup)
        await settle()
        await _dispatch(a, {"type": "mouse", "kind": "down", "x": 1, "y": 1})
        await _dispatch(a, key("down", "a", "KeyA", 65, text="a"))
        popup.mouse.down.assert_awaited_once()
        assert len(context.cdp(popup).sent("Input.dispatchKeyEvent")) == 1
        context.pages[0].mouse.down.assert_not_awaited()
        assert context.cdp(context.pages[0]).sent("Input.dispatchKeyEvent") == []

    asyncio.run(run())


# ─── tabs ───────────────────────────────────────────────────────────────────

def closing(*pages):
    """Pages whose close() closes them, as Playwright's does: their close event follows."""
    for page in pages:
        page.close = AsyncMock(side_effect=lambda *_, page=page, **__: page.emit("close"))


def tabs_of(socket):
    """The last `tabs` a client was told: ([target ids, in order], the active one)."""
    last = socket.of("tabs")[-1]
    return [tab["id"] for tab in last["tabs"]], last["active"]


async def tabbed_window():
    """A window of its own manager, with a viewer: (mgr, context, session, socket)."""
    mgr, context = fake_manager()
    session = await mgr.spawn("a", "about:blank")
    session.page.url = "http://one/"
    await session.publish_nav()
    socket = FakeSocket(stay_open=True)
    await session.attach(Client(socket, 2))
    await settle()
    return mgr, context, session, socket


def test_the_tab_shown_when_the_shown_one_closes_is_the_next_to_its_right_else_its_left():
    neighbour = BrowserSession.neighbour
    assert neighbour(["a", "b", "c"], "a") == "b"
    assert neighbour(["a", "b", "c"], "b") == "c"
    assert neighbour(["a", "b", "c"], "c") == "b"
    assert neighbour(["a"], "a") is None


def test_a_window_says_its_tabs_on_connect_after_its_nav():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        assert socket.of("tabs")[-1] == {
            "type": "tabs", "tabs": [{"id": first.target_id, "url": "http://one/", "title": ""}],
            "active": first.target_id,
        }
        late = FakeSocket(stay_open=True)
        await session.attach(Client(late, 2))
        await settle()
        assert [m["type"] for m in late.sent[:3]] == ["hello", "nav", "tabs"]
        old = FakeSocket(stay_open=True)
        await session.attach(Client(old, 0))          # a client from before tabs is not told of them
        await settle()
        assert not old.of("tabs")

    asyncio.run(run())


def test_a_tab_opened_is_the_last_and_shown_and_switching_keeps_the_order():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        await _dispatch(session, {"type": "tab_open", "url": "https://two.example/"})
        await settle()
        second = session.page
        assert second is not first and session.pages == [first, second]
        assert not mgr.unassigned_pages                  # the window's own, not a tab to place
        assert context.cdp(second).sent("Page.navigate") == [{"url": "https://two.example/"}]
        assert "Page.startScreencast" in context.cdp(second).methods()
        assert tabs_of(socket) == ([first.target_id, second.target_id], second.target_id)

        await _dispatch(session, {"type": "tab_open"})   # a blank one: nowhere to go
        await settle()
        third = session.page
        assert context.cdp(third).sent("Page.navigate") == []
        assert socket.of("tabs")[-1]["tabs"][2] == {"id": third.target_id, "url": "about:blank", "title": ""}

        await _dispatch(session, {"type": "tab_switch", "id": first.target_id})
        await settle()
        assert session.page is first
        # Open order, not the order they were last shown in.
        assert tabs_of(socket) == ([first.target_id, second.target_id, third.target_id], first.target_id)
        assert socket.of("nav")[-1]["url"] == "http://one/"

        await _dispatch(session, {"type": "tab_switch", "id": "no-such-tab"})
        await _dispatch(session, {"type": "tab_close", "id": "no-such-tab"})
        await _dispatch(session, {"type": "tab_switch"})
        await settle()
        assert session.page is first and len(session.pages) == 3

    asyncio.run(run())


def test_closing_the_shown_tab_shows_the_one_to_its_right_else_its_left():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        for _ in range(2):
            await _dispatch(session, {"type": "tab_open"})
            await settle()
        a, b, c = session.pages
        closing(a, b, c)
        await _dispatch(session, {"type": "tab_switch", "id": b.target_id})
        await settle()

        await _dispatch(session, {"type": "tab_close", "id": b.target_id})
        await settle()
        assert session.pages == [a, c] and session.page is c
        assert tabs_of(socket) == ([a.target_id, c.target_id], c.target_id)

        await _dispatch(session, {"type": "tab_close", "id": c.target_id})   # the last on the right
        await settle()
        assert session.pages == [a] and session.page is a
        assert tabs_of(socket) == ([a.target_id], a.target_id)

        await _dispatch(session, {"type": "tab_open"})
        await settle()
        d = session.page
        closing(d)
        await _dispatch(session, {"type": "tab_close", "id": a.target_id})   # one not shown
        await settle()
        assert session.pages == [d] and session.page is d
        assert tabs_of(socket) == ([d.target_id], d.target_id)

    asyncio.run(run())


def test_closing_the_last_tab_opens_a_blank_one_and_the_window_stays():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        only = session.page
        closing(only)
        await _dispatch(session, {"type": "tab_close", "id": only.target_id})
        await settle()
        assert mgr.get("a") is session and socket.closed is None
        assert len(session.pages) == 1 and session.page is not only
        only.close.assert_awaited_once()
        blank = session.page
        assert socket.of("tabs")[-1] == {
            "type": "tabs", "tabs": [{"id": blank.target_id, "url": "about:blank", "title": ""}],
            "active": blank.target_id,
        }

    asyncio.run(run())


def test_popups_and_an_agents_tabs_join_as_tabs():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        popup = fake_page("http://popup/", opener=first)
        context.emit("page", popup)
        await settle()
        mgr.on_agent_action(first.target_id)
        await settle()
        agents = fake_page("http://agent/")            # no opener: the window the agent last acted in
        context.emit("page", agents)
        await settle()
        assert session.pages == [first, popup, agents] and session.page is agents
        assert tabs_of(socket) == ([first.target_id, popup.target_id, agents.target_id], agents.target_id)
        assert [tab["url"] for tab in socket.of("tabs")[-1]["tabs"]] == ["http://one/", "http://popup/", "http://agent/"]

    asyncio.run(run())


def test_a_tab_behind_that_goes_somewhere_is_said_without_being_shown():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        await _dispatch(session, {"type": "tab_open"})
        await settle()
        first.url, first.info_title = "http://elsewhere/", "Elsewhere"
        context.cdp(first).emit("Page.frameNavigated", {"frame": {"id": first.target_id}})
        await settle()
        assert socket.of("tabs")[-1]["tabs"][0] == {"id": first.target_id, "url": "http://elsewhere/",
                                                    "title": "Elsewhere"}
        assert socket.of("tabs")[-1]["active"] == session.page.target_id
        assert socket.of("nav")[-1]["url"] == "about:blank"   # the shown tab's, as it was

        first.info_title = "(1) Elsewhere"                    # a title changed by the page itself
        await session.follow_page()
        await settle()
        assert socket.of("tabs")[-1]["tabs"][0]["title"] == "(1) Elsewhere"

    asyncio.run(run())


def test_back_on_a_popup_returns_to_its_opener_and_never_closes_a_tab_of_its_own():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        await _dispatch(session, {"type": "tab_open"})
        await settle()
        own = session.page
        popup = fake_page("http://popup/", opener=first)
        closing(popup)
        context.emit("page", popup)
        await settle()
        assert session.pages == [first, own, popup] and socket.of("nav")[-1]["canGoBack"] is True
        await _dispatch(session, {"type": "back"})
        await settle()
        assert session.pages == [first, own] and session.page is first  # where the link was, not beside it

        await _dispatch(session, {"type": "tab_switch", "id": own.target_id})
        await settle()
        assert socket.of("nav")[-1]["canGoBack"] is False
        own.close = AsyncMock()
        await _dispatch(session, {"type": "back"})
        own.close.assert_not_awaited()

    asyncio.run(run())


def test_while_a_dialog_waits_the_window_stays_on_its_tab():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        await _dispatch(session, {"type": "tab_open"})
        await settle()
        second = session.page
        second.emit("dialog", fake_dialog())
        await settle()
        await _dispatch(session, {"type": "tab_switch", "id": first.target_id})
        await _dispatch(session, {"type": "tab_open"})
        await settle()
        assert session.page is second and len(session.pages) == 2
        closing(second)
        await _dispatch(session, {"type": "tab_close", "id": second.target_id})   # closing it is fine
        await settle()
        assert session.page is first and session.dialog is None

    asyncio.run(run())


# ─── what the page tells the window ─────────────────────────────────────────

def test_the_address_is_the_one_asked_for_also_when_it_could_not_be_reached():
    async def run():
        page = fake_page("chrome-error://chromewebdata/")
        page.info_title = "unreachable.test"
        session, cdp, socket, client = await window(page=page)
        cdp.history = {"currentIndex": 1, "entries": [{"id": 1, "url": "http://one/"},
                                                      {"id": 2, "url": "http://unreachable.test/"}]}
        await session.publish_nav()
        await settle()
        assert socket.of("nav")[-1] == {
            "type": "nav", "url": "http://unreachable.test/", "title": "unreachable.test",
            "canGoBack": True, "canGoForward": False, "loading": False,
        }
        cdp.clear()
        await _dispatch(session, {"type": "back"})
        assert cdp.sent("Page.navigateToHistoryEntry") == [{"entryId": 1}]
        await _dispatch(session, {"type": "forward"})  # nothing ahead
        assert len(cdp.sent("Page.navigateToHistoryEntry")) == 1
        cdp.history["currentIndex"] = 0
        await _dispatch(session, {"type": "forward"})
        assert cdp.sent("Page.navigateToHistoryEntry")[-1] == {"entryId": 2}
        await _dispatch(session, {"type": "back"})     # nothing behind, and no page under this one
        assert len(cdp.sent("Page.navigateToHistoryEntry")) == 2
        session.page.close.assert_not_awaited()

    asyncio.run(run())


def test_a_blank_page_has_no_title_and_the_same_state_is_said_once():
    async def run():
        page = fake_page("about:blank")
        page.info_title = "about:blank"
        session, cdp, socket, client = await window(page=page)
        await session.publish_nav()
        await session.publish_nav()
        await settle()
        assert socket.of("nav") == [{"type": "nav", "url": "about:blank", "title": "", "canGoBack": False,
                                     "canGoForward": False, "loading": False}]

    asyncio.run(run())


def test_loading_is_said_the_moment_it_starts_and_when_it_ends():
    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        socket = FakeSocket(stay_open=True)
        await session.attach(Client(socket, 2))
        await session.publish_nav()
        await settle()
        page, cdp = session.page, session.cdp
        before = len(socket.of("nav"))

        cdp.emit("Page.frameStartedLoading", {"frameId": "an-iframe"})  # not the page's own frame
        await settle()
        assert len(socket.of("nav")) == before

        cdp.holding["Target.getTargetInfo"] = asyncio.Event()           # Chromium is busy with the navigation
        cdp.emit("Page.frameStartedLoading", {"frameId": page.target_id})
        await settle()
        assert socket.of("nav")[-1]["loading"] is True                  # said at once, from what is known
        cdp.holding.pop("Target.getTargetInfo").set()

        page.url, page.info_title = "http://one/", "One"
        cdp.emit("Page.frameNavigated", {"frame": {"id": page.target_id}})
        cdp.emit("Page.frameStoppedLoading", {"frameId": page.target_id})
        await settle()
        assert socket.of("nav")[-1] == {"type": "nav", "url": "http://one/", "title": "One", "canGoBack": False,
                                        "canGoForward": False, "loading": False}

    asyncio.run(run())


def test_navigation_is_not_waited_for_and_can_be_stopped():
    async def run():
        session, cdp, socket, client = await window()
        cdp.holding["Page.navigate"] = asyncio.Event()
        cdp.holding["Page.reload"] = asyncio.Event()
        cdp.clear()
        await asyncio.wait_for(_dispatch(session, {"type": "navigate", "url": "https://slow.example/"}), 1)
        await asyncio.wait_for(_dispatch(session, {"type": "reload"}), 1)
        await asyncio.wait_for(_dispatch(session, {"type": "stop"}), 1)
        await settle()
        assert cdp.methods() == ["Page.navigate", "Page.reload", "Page.stopLoading"]
        assert cdp.sent("Page.navigate") == [{"url": "https://slow.example/"}]
        for held in cdp.holding.values():
            held.set()
        await settle()

    asyncio.run(run())


def test_a_title_the_shown_page_sets_itself_reaches_the_window():
    """A script or an app's router changes the title without navigating, and Chromium sends no event for it."""
    async def run():
        session, cdp, socket, client = await window()
        await session.publish_nav()
        await settle()
        before = len(socket.of("nav"))

        await session.follow_page()
        await settle()
        assert len(socket.of("nav")) == before                       # nothing changed: nothing sent
        session.page.info_title = "Typed"
        await session.follow_page()
        await settle()
        assert [m["title"] for m in socket.of("nav")[before:]] == ["Typed"]
        await session.follow_page()
        await settle()
        assert len(socket.of("nav")) == before + 1

    asyncio.run(run())


def test_a_window_is_followed_only_while_someone_views_it(monkeypatch):
    monkeypatch.setattr(browser, "FOLLOW_EVERY", 0)

    async def run():
        session, cdp, socket, client = await window()
        session.follow_page = AsyncMock()
        session.follow()
        session.follow()                                              # a second viewer: still one follower
        await settle()
        assert session.follow_page.await_count > 0
        client.visible = False
        await settle()
        assert session._following.done()

    asyncio.run(run())


def test_the_page_says_which_cursor_and_when_a_right_click_is_the_browsers():
    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        socket = FakeSocket(stay_open=True)
        await session.attach(Client(socket, 2))
        page = session.page
        mgr._on_report({"page": page}, "cursor", "pointer")
        mgr._on_report({"page": page}, "cursor", "pointer")           # said once
        mgr._on_report({"page": page}, "cursor", "url(evil), auto")   # not a cursor a window can wear
        mgr._on_report({"page": page}, "menu", {"link": "http://one/next", "selection": 1, "editable": False})
        mgr._on_report({"page": fake_page()}, "cursor", "wait")       # not this window's page
        mgr._on_report({"page": page}, "menu", "not a menu")
        mgr._on_report("nonsense", "cursor", "wait")
        await settle()
        assert [m["value"] for m in socket.of("cursor")] == ["pointer", "default"]
        assert socket.of("menu") == [{"type": "menu", "link": "http://one/next", "selection": True, "editable": False}]

        late = FakeSocket(stay_open=True)                             # a second viewer is told the cursor as it is
        mgr._on_report({"page": page}, "cursor", "text")
        await session.attach(Client(late, 2))
        await settle()
        assert [m["value"] for m in late.of("cursor")] == ["text"]

    asyncio.run(run())


# ─── dialogs ────────────────────────────────────────────────────────────────

def fake_dialog(kind="confirm", message="Sure?", default=""):
    dialog = MagicMock()
    dialog.type = kind
    dialog.message = message
    dialog.default_value = default
    dialog.accept = AsyncMock()
    dialog.dismiss = AsyncMock()
    return dialog


async def dialog_window(agents=0, viewers=1):
    mgr, context = fake_manager()
    mgr.agents = agents
    session = await mgr.spawn("a", "about:blank")
    socket = FakeSocket(stay_open=True)
    client = Client(socket, 2)
    if viewers:
        await session.attach(client)
    await settle()
    return mgr, session, socket, client


def test_a_pages_dialog_is_asked_of_its_viewers_and_holds_the_pages_input():
    async def run():
        mgr, session, socket, client = await dialog_window()
        dialog = fake_dialog("confirm", "Leave?")
        session.page.emit("dialog", dialog)
        await settle()
        assert socket.of("dialog") == [{"type": "dialog", "id": 1, "kind": "confirm", "message": "Leave?", "value": ""}]

        session.cdp.clear()
        await _dispatch(session, key("down", "a", "KeyA", 65, text="a"))   # the page is stopped: it could not take it
        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 1, "y": 1})
        assert session.cdp.calls == [] and session.page.mouse.down.await_count == 0

        late = FakeSocket(stay_open=True)                                  # whoever comes now is asked too
        await session.attach(Client(late, 2))
        await settle()
        assert late.of("dialog") == socket.of("dialog")

        await session.answer_dialog(1, True)
        await settle()
        dialog.accept.assert_awaited_once_with()
        assert socket.of("dialog")[-1] == {"type": "dialog", "id": 1, "closed": True}
        assert late.of("dialog")[-1] == {"type": "dialog", "id": 1, "closed": True}
        await session.answer_dialog(1, False)                              # the other viewer's answer came second
        dialog.dismiss.assert_not_awaited()
        await _dispatch(session, key("down", "a", "KeyA", 65, text="a"))
        assert len(session.cdp.sent("Input.dispatchKeyEvent")) == 1

    asyncio.run(run())


def test_a_prompt_is_answered_with_text_and_a_dismissal_dismisses():
    async def run():
        mgr, session, socket, client = await dialog_window()
        prompt = fake_dialog("prompt", "Name?", "Ada")
        session.page.emit("dialog", prompt)
        await settle()
        assert socket.of("dialog")[-1] == {"type": "dialog", "id": 1, "kind": "prompt", "message": "Name?", "value": "Ada"}
        await session.answer_dialog(1, True, "Grace")
        prompt.accept.assert_awaited_once_with("Grace")

        alert = fake_dialog("alert", "x" * 10_000)
        session.page.emit("dialog", alert)
        await settle()
        assert socket.of("dialog")[-1]["id"] == 2 and len(socket.of("dialog")[-1]["message"]) == browser.MAX_DIALOG_TEXT
        await session.answer_dialog(2, False)
        alert.dismiss.assert_awaited_once()

    asyncio.run(run())


# ─── a file for the page ────────────────────────────────────────────────────

def fake_chooser(multiple=False, accept=None):
    chooser = MagicMock()
    chooser.is_multiple = MagicMock(return_value=multiple)
    chooser.element.get_attribute = AsyncMock(return_value=accept)
    chooser.set_files = AsyncMock()
    return chooser


async def upload_window(version=2):
    """A window with one viewer, served by the daemon's own handler: (manager, session, socket, handler)."""
    mgr, context = fake_manager()
    socket = FakeSocket(stay_open=True)
    handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": [str(version)]} if version else {}))
    await settle()
    return mgr, mgr.get("w"), socket, handler


async def hang_up(socket, handler):
    socket.end()
    await handler


def test_a_pages_file_field_asks_its_viewers_and_is_given_the_files_one_of_them_sends():
    async def run():
        mgr, session, socket, handler = await upload_window()
        chooser = fake_chooser(multiple=True, accept=".csv,.txt")
        session.page.emit("filechooser", chooser)
        await settle()
        assert socket.of("file") == [{"type": "file", "id": 1, "multiple": True, "accept": ".csv,.txt"}]

        late = FakeSocket(stay_open=True)                                  # whoever comes now is asked too
        await session.attach(Client(late, 2))
        await settle()
        assert late.of("file") == socket.of("file")

        # Names and sizes first, then the bytes, in order and cut wherever the sender cut them.
        socket.feed({"type": "files", "id": 1, "files": [
            {"name": "a.csv", "size": 5}, {"name": "empty.txt", "size": 0}, {"name": "../b.txt", "size": 3}]})
        await settle()
        assert late.of("file")[-1] == {"type": "file", "id": 1, "closed": True}    # answered: nobody else is asked
        chooser.set_files.assert_not_awaited()
        for part in (b"a,", b"b\n1b", b"in"):
            socket.feed(part)
        await settle()

        (paths,), _ = chooser.set_files.await_args
        assert [os.path.basename(path) for path in paths] == ["a.csv", "empty.txt", "b.txt"]
        assert [open(path, "rb").read() for path in paths] == [b"a,b\n1", b"", b"bin"]
        assert all(os.path.dirname(os.path.dirname(path)) == browser.uploads_dir() for path in paths)
        assert socket.of("upload") == [{"type": "upload", "id": 1, "state": "done"}]
        assert not late.of("upload")

        socket.feed(b"more")                                               # bytes nobody announced go nowhere
        await settle()
        assert chooser.set_files.await_count == 1
        await hang_up(socket, handler)
        assert all(os.path.exists(path) for path in paths)                 # the page reads them when it wants them

    asyncio.run(run())


def test_an_answer_of_no_files_closes_the_request_and_gives_the_page_nothing():
    async def run():
        mgr, session, socket, handler = await upload_window()
        chooser = fake_chooser()
        session.page.emit("filechooser", chooser)
        await settle()
        assert socket.of("file") == [{"type": "file", "id": 1, "multiple": False, "accept": ""}]

        socket.feed({"type": "files", "id": 1, "files": []})
        await settle()
        assert socket.of("file")[-1] == {"type": "file", "id": 1, "closed": True}
        chooser.set_files.assert_not_awaited()
        assert session.chooser is None and not socket.of("upload")

        socket.feed({"type": "files", "id": 1, "files": [{"name": "late.txt", "size": 1}]})   # asked no longer
        socket.feed(b"x")
        await settle()
        chooser.set_files.assert_not_awaited()
        await hang_up(socket, handler)

    asyncio.run(run())


def test_files_larger_than_the_machine_takes_are_refused_before_a_byte_is_kept(monkeypatch):
    async def run():
        monkeypatch.setattr(browser, "MAX_UPLOAD", 10)
        mgr, session, socket, handler = await upload_window()
        chooser = fake_chooser()
        session.page.emit("filechooser", chooser)
        await settle()
        socket.feed({"type": "files", "id": 1, "files": [{"name": "big.bin", "size": 11}]})
        socket.feed(b"x" * 11)
        await settle()
        assert socket.of("upload") == [{"type": "upload", "id": 1, "state": "failed", "reason": "too large"}]
        assert socket.of("file")[-1] == {"type": "file", "id": 1, "closed": True}
        chooser.set_files.assert_not_awaited()
        assert not os.path.exists(browser.uploads_dir()) or not os.listdir(browser.uploads_dir())
        await hang_up(socket, handler)

    asyncio.run(run())


def test_a_viewer_who_leaves_with_a_file_half_sent_leaves_nothing_behind():
    async def run():
        mgr, session, socket, handler = await upload_window()
        chooser = fake_chooser()
        session.page.emit("filechooser", chooser)
        await settle()
        socket.feed({"type": "files", "id": 1, "files": [{"name": "half.bin", "size": 8}]})
        socket.feed(b"1234")
        await settle()
        assert os.listdir(browser.uploads_dir())
        await hang_up(socket, handler)
        assert os.listdir(browser.uploads_dir()) == []
        chooser.set_files.assert_not_awaited()

    asyncio.run(run())


def test_a_page_that_left_while_its_files_were_coming_is_said_to_have():
    async def run():
        mgr, session, socket, handler = await upload_window()
        chooser = fake_chooser()
        chooser.set_files = AsyncMock(side_effect=RuntimeError("Target closed"))
        session.page.emit("filechooser", chooser)
        await settle()
        socket.feed({"type": "files", "id": 1, "files": [{"name": "a.txt", "size": 1}]})
        socket.feed(b"x")
        await settle()
        assert socket.of("upload") == [{"type": "upload", "id": 1, "state": "failed", "reason": "page gone"}]
        assert os.listdir(browser.uploads_dir()) == []
        await hang_up(socket, handler)

    asyncio.run(run())


def test_a_file_field_asks_nobody_when_nobody_watches_or_speaks_of_files_and_a_new_request_replaces_the_last():
    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        session.page.emit("filechooser", fake_chooser())                   # no viewer: an agent's own business
        await settle()
        assert session.chooser is None

        old = FakeSocket(stay_open=True)                                   # a client from before files were spoken of
        new = FakeSocket(stay_open=True)
        await session.attach(Client(old, 0))
        await session.attach(Client(new, 2))
        session.page.emit("filechooser", fake_chooser())
        await settle()
        session.page.emit("filechooser", fake_chooser(multiple=True))      # clicked again before an answer
        await settle()
        assert [m for m in new.of("file")] == [
            {"type": "file", "id": 1, "multiple": False, "accept": ""},
            {"type": "file", "id": 1, "closed": True},
            {"type": "file", "id": 2, "multiple": True, "accept": ""},
        ]
        assert [m for m in old.of("file") if not m.get("closed")] == []

    asyncio.run(run())


def test_the_window_answers_a_dialog_through_its_socket_and_not_through_the_input_queue():
    async def run():
        mgr, context = fake_manager()
        socket = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": ["2"]}))
        await settle()
        session = mgr.get("w")
        dialog = fake_dialog("prompt", "Name?")
        session.page.emit("dialog", dialog)
        await settle()
        socket.feed({"type": "dialog", "id": 1, "accept": True, "text": "Ada"})
        await settle()
        dialog.accept.assert_awaited_once_with("Ada")
        socket.end()
        await handler

    asyncio.run(run())


def test_a_dialog_an_agent_answers_is_closed_for_the_viewers():
    async def run():
        mgr, session, socket, client = await dialog_window(agents=1)
        dialog = fake_dialog()
        session.page.emit("dialog", dialog)
        await settle()
        session.cdp.emit("Page.javascriptDialogClosed", {"result": True})
        await settle()
        assert socket.of("dialog")[-1] == {"type": "dialog", "id": 1, "closed": True}
        assert session.dialog is None

    asyncio.run(run())


def test_a_dialog_is_not_asked_of_a_client_from_before_dialogs_were_spoken_of():
    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        old = FakeSocket(stay_open=True)
        await session.attach(Client(old, 0))
        await settle()
        unanswerable = fake_dialog("confirm", "Sure?")
        session.page.emit("dialog", unanswerable)
        await settle()
        unanswerable.dismiss.assert_awaited_once()                         # as it always was for that client
        assert session.dialog is None and not old.of("dialog")

    asyncio.run(run())


def test_a_dialog_nobody_can_answer_is_dismissed_unless_an_agent_is_there_to():
    async def run():
        mgr, session, socket, client = await dialog_window(viewers=0)
        unseen = fake_dialog()
        session.page.emit("dialog", unseen)
        await settle()
        unseen.dismiss.assert_awaited_once()

        mgr, session, socket, client = await dialog_window(agents=1, viewers=0)
        agents = fake_dialog()
        session.page.emit("dialog", agents)
        await settle()
        agents.dismiss.assert_not_awaited()

    asyncio.run(run())


def test_a_dialog_goes_with_its_page():
    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        socket = FakeSocket(stay_open=True)
        await session.attach(Client(socket, 2))
        popup = fake_page(opener=session.page)
        context.emit("page", popup)
        await settle()
        popup.emit("dialog", fake_dialog())
        await settle()
        assert session.dialog is not None
        popup.emit("close")
        await settle()
        assert session.dialog is None and socket.of("dialog")[-1]["closed"] is True

    asyncio.run(run())


# ─── downloads ──────────────────────────────────────────────────────────────

def test_a_download_is_kept_in_the_users_downloads_and_the_window_is_told(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_DOWNLOADS_DIR", str(tmp_path / "Downloads"))

    async def run():
        mgr, session, socket, client = await dialog_window()
        download = MagicMock()
        download.suggested_filename = "report.csv"
        download.save_as = AsyncMock()
        download.delete = AsyncMock()
        (tmp_path / "Downloads").mkdir()
        (tmp_path / "Downloads" / "report.csv").write_text("an earlier one")
        session.page.emit("download", download)
        await settle()
        target = str(tmp_path / "Downloads" / "report (1).csv")
        download.save_as.assert_awaited_once_with(target)
        download.delete.assert_awaited_once()  # Playwright's own copy
        assert socket.of("download") == [{"type": "download", "state": "saved", "name": "report (1).csv", "path": target}]

        download.save_as = AsyncMock(side_effect=RuntimeError("canceled"))
        session.page.emit("download", download)
        await settle()
        assert socket.of("download")[-1] == {"type": "download", "state": "failed", "name": "report.csv"}

    asyncio.run(run())


def test_a_download_from_a_tab_that_closed_is_said_where_the_person_is(monkeypatch, tmp_path):
    monkeypatch.setenv("BROWSER_DOWNLOADS_DIR", str(tmp_path))

    async def run():
        mgr, session, socket, client = await dialog_window()
        mgr.last_input_session = "a"
        download = MagicMock()
        download.suggested_filename = "a.zip"
        download.save_as = AsyncMock()
        download.delete = AsyncMock()
        await mgr._on_download(fake_page(), download)  # a tab a link opened to download in, gone already
        await settle()
        assert socket.of("download")[-1]["name"] == "a.zip"

    asyncio.run(run())


# ─── what nobody sees costs nothing ─────────────────────────────────────────

def window_states(cdp):
    return [params["bounds"]["windowState"] for params in cdp.sent("Browser.setWindowBounds")]


def test_a_page_nobody_watches_is_minimized_and_brought_back_to_be_seen(monkeypatch):
    monkeypatch.setattr(browser, "BACKGROUND_AFTER", 0.02)

    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        cdp = session.cdp
        client = Client(FakeSocket(stay_open=True), 2)
        await session.attach(client)
        await settle(0.04)
        assert window_states(cdp) == []           # watched: as it is

        client.visible = False
        await session.watch_changed()
        await settle()
        assert window_states(cdp) == []           # not at once: a viewer who looks away often looks back
        await settle(0.04)
        assert window_states(cdp) == ["minimized"]

        cdp.clear()
        client.visible = True
        await session.watch_changed()
        await settle()
        # In front before it is captured: a minimized page draws no frame to capture.
        methods = cdp.methods()
        assert window_states(cdp) == ["normal"]
        assert methods.index("Browser.setWindowBounds") < methods.index("Page.startScreencast")

    asyncio.run(run())


def test_a_page_covered_by_another_is_minimized_and_an_agent_keeps_every_page_in_front(monkeypatch):
    monkeypatch.setattr(browser, "BACKGROUND_AFTER", 0.02)

    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        first = session.page
        await session.attach(Client(FakeSocket(stay_open=True), 2))
        popup = fake_page(opener=first)
        context.emit("page", popup)
        await settle(0.05)
        assert window_states(context.cdp(first)) == ["minimized"]
        assert window_states(context.cdp(popup)) == []

        await mgr.agent_connected()               # an agent may look at any page
        assert window_states(context.cdp(first)) == ["minimized", "normal"]
        mgr.agent_disconnected()
        await settle(0.05)
        assert window_states(context.cdp(first)) == ["minimized", "normal", "minimized"]

    asyncio.run(run())


def test_an_agent_is_looking_only_while_it_asks_or_waits_for_an_answer(monkeypatch):
    monkeypatch.setattr(browser, "BACKGROUND_AFTER", 0.02)
    monkeypatch.setattr(browser, "AGENT_ATTEND", 0.06)

    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        first = session.page
        await session.attach(Client(FakeSocket(stay_open=True), 2))
        context.emit("page", fake_page(opener=first))
        await settle(0.05)
        covered = context.cdp(first)
        assert window_states(covered) == ["minimized"]

        await mgr.agent_connected()
        assert window_states(covered) == ["minimized", "normal"]
        # Connected and silent, as an agent is while its model thinks: nobody is looking.
        await settle(0.3)
        assert window_states(covered) == ["minimized", "normal", "minimized"]

        # Its next command waits for the pages to come back: a page in the background answers no wait.
        waiting = mgr.agent_command()
        assert waiting is not None
        await waiting
        assert window_states(covered)[-1] == "normal"
        assert mgr.agent_command() is None        # already looking: nothing to wait for

        # A command still unanswered (a wait inside the page) is the agent looking, however long it takes.
        mgr.agent_busy_changed(True)
        await settle(0.3)
        assert window_states(covered)[-1] == "normal"
        mgr.agent_busy_changed(False)
        await settle(0.3)
        assert window_states(covered)[-1] == "minimized"
        await mgr.close()

    asyncio.run(run())


def test_minimizing_can_be_turned_off(monkeypatch):
    monkeypatch.setattr(browser, "BACKGROUND_AFTER", 0.0)
    monkeypatch.setattr(browser, "BACKGROUND", False)

    async def run():
        mgr, context = fake_manager()
        session = await mgr.spawn("a", "about:blank")
        await mgr.arrange()
        assert window_states(session.cdp) == []

    asyncio.run(run())


def idle_exit(monkeypatch, seconds=60.0):
    monkeypatch.setattr(browser, "IDLE_EXIT", seconds)


def test_a_window_nobody_is_connected_to_is_closed_and_chromium_with_the_last(monkeypatch):
    idle_exit(monkeypatch)

    async def run():
        mgr, context = fake_manager()
        playwright = mgr._playwright
        used = await mgr.spawn("used", "about:blank")
        idle = await mgr.spawn("idle", "about:blank")
        idle.page.url = "http://one/docs"
        await idle.publish_nav()
        client = Client(FakeSocket(stay_open=True), 2)
        await used.attach(client)

        await mgr.tick(20); await mgr.tick(20)
        assert mgr.get("idle") is idle
        await mgr.tick(20)
        assert mgr.get("idle") is None and mgr.get("used") is used
        idle.page.close.assert_awaited_once()
        context.close.assert_not_awaited()        # a window is still in use

        await used.detach(client)
        for _ in range(3):
            await mgr.tick(20)
        assert mgr.get("used") is None
        context.close.assert_awaited_once()       # nothing left to show: Chromium and the driver exit
        playwright.stop.assert_awaited_once()

        # Whoever opens the window again finds it where it was.
        mgr2_playwright = MagicMock()
        again = FakeContext()
        mgr2_playwright.chromium.launch_persistent_context = AsyncMock(return_value=again)
        mgr._playwright = mgr2_playwright

        async def open_cdp(target_id):
            return again.cdp(_pages[target_id])

        mgr._open_cdp = open_cdp
        back = await mgr.spawn("idle", "https://first.example/")
        await settle()
        assert back.cdp.sent("Page.navigate") == [{"url": "http://one/docs"}]
        fresh = await mgr.spawn("used", "https://first.example/")   # was on a blank page: nothing to come back to
        await settle()
        assert fresh.cdp.sent("Page.navigate") == [{"url": "https://first.example/"}]

    asyncio.run(run())


def test_an_agents_connection_keeps_the_browser(monkeypatch):
    idle_exit(monkeypatch)

    async def run():
        mgr, context = fake_manager()
        await mgr.spawn("a", "about:blank")
        await mgr.agent_connected()
        for _ in range(5):
            await mgr.tick(20)
        assert mgr.get("a") is not None
        mgr.agent_disconnected()
        await mgr.tick(20); await mgr.tick(20)
        await mgr.agent_connected()               # an agent that connects for a moment at a time
        mgr.agent_disconnected()
        await mgr.tick(20); await mgr.tick(20)
        assert mgr.get("a") is not None
        await mgr.tick(20)
        assert mgr.get("a") is None
        context.close.assert_awaited_once()

    asyncio.run(run())


def test_idle_windows_are_kept_when_the_limit_is_off(monkeypatch):
    idle_exit(monkeypatch, 0)

    async def run():
        mgr, context = fake_manager()
        await mgr.spawn("a", "about:blank")
        for _ in range(500):
            await mgr.tick(20)
        assert mgr.get("a") is not None

    asyncio.run(run())


# ─── activity ───────────────────────────────────────────────────────────────

INPUTS = [
    {"type": "mouse", "kind": "move", "x": 5, "y": 5},
    {"type": "mouse", "kind": "down", "x": 5, "y": 5},
    {"type": "mouse", "kind": "up", "x": 5, "y": 5},
    {"type": "wheel", "dx": 0, "dy": 40},
    {"type": "key", "kind": "down", "key": "a"},
    {"type": "key", "kind": "up", "key": "a"},
    {"type": "key", "kind": "down", "key": "a", "code": "KeyA", "keyCode": 65, "text": "a"},
    {"type": "insert", "text": "é"},
    {"type": "compose", "text": "に"},
    {"type": "navigate", "url": "https://example.com/"},
    {"type": "back"},
    {"type": "forward"},
    {"type": "reload"},
    {"type": "stop"},
    {"type": "text", "value": "pasted"},
    {"type": "copy"},
    {"type": "cut"},
]
NOT_INPUTS = [
    {"type": "resize", "width": 800, "height": 600},
    {"type": "release"},
    {"type": "takeover"},
    {"type": "handback"},
    {"type": "something-new"},
    {},
]


def test_every_input_and_navigation_message_stamps_activity(stamps):
    async def run(message):
        session, cdp, socket, client = await window()
        await _dispatch(session, json.dumps(message), client)

    for message in INPUTS:
        stamps.reset()
        asyncio.run(run(message))
        assert stamps.stamped, message


def test_housekeeping_messages_stamp_nothing(stamps):
    async def run():
        session, cdp, socket, client = await window()
        for message in NOT_INPUTS:
            await _dispatch(session, json.dumps(message))
        await _dispatch(session, "not json")
        await _dispatch(session, "[1, 2]")

    asyncio.run(run())
    assert not stamps.stamped


def test_untouched_browser_window_stamps_nothing(stamps):
    """Connect, replay, frames arriving, acks, a resize, a tab hidden and shown, a blur: nobody did anything."""
    async def run():
        mgr, context = fake_manager()
        client = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(client, mgr, "w", {"url": ["https://example.com/"]}))
        await settle()
        session = mgr.get("w")
        cdp = context.cdp(session.page)
        client.feed({"type": "resize", "width": 1024, "height": 700})       # the view measures itself
        await settle()
        for n in range(3):                                                  # the page repaints by itself
            cdp.emit("Page.screencastFrame", shot(n))
            await settle()
            client.feed({"type": "ack"})                                    # the view drew it
            await settle()
        cdp.emit("Page.frameNavigated", {"frame": {"id": session.page.target_id}})  # the page redirects itself
        client.feed({"type": "visible", "value": False})                    # the person looks at another tab
        client.feed({"type": "visible", "value": True})
        client.feed({"type": "release"})                                    # the view lost focus
        client.feed(b"binary is ignored")
        client.feed("not json")
        client.feed("[]")
        await settle()
        client.end()
        await handler
        assert [m["data"] for m in client.of("frame")][:3] == [b64("jpeg0"), b64("jpeg1"), b64("jpeg2")]
        assert client.of("nav") and not client.of("hello")                  # an older client: JSON frames, no hello
        assert session.viewport == {"width": 1024, "height": 700}
        assert not session.clients

    asyncio.run(run())
    assert not stamps.stamped


def test_answering_a_dialog_is_something_a_person_did(stamps):
    async def run():
        mgr, context = fake_manager()
        socket = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {}))
        await settle()
        mgr.get("w").page.emit("dialog", fake_dialog())
        await settle()
        assert not stamps.stamped
        socket.feed({"type": "dialog", "id": 1, "accept": False})
        await settle()
        socket.end()
        await handler

    asyncio.run(run())
    assert stamps.stamped


# ─── connecting ─────────────────────────────────────────────────────────────

def test_a_new_connection_is_told_the_protocol_then_the_page_as_it_is():
    async def run():
        mgr, _ = fake_manager()
        session = await mgr.spawn("w", "about:blank")
        await settle()
        session.last_nav = json.dumps({"type": "nav", "url": "https://example.com/", "title": "Example",
                                       "canGoBack": False, "canGoForward": False, "loading": False})
        session.frame = Frame(b64("jpeg"), {"deviceWidth": 1280, "deviceHeight": 720}, 5)
        client = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(client, mgr, "w", {"v": ["2"]}))
        await settle()
        assert [m["type"] for m in client.sent[:2]] == ["hello", "nav"]
        assert client.sent[0] == {"type": "hello", "v": 2, "dpr": 1.0, "fps": browser.MAX_FPS, "upload": browser.MAX_UPLOAD}
        assert client.frames == [(1, 0, 1280, 720, 5, b"jpeg")]             # the last picture, like scrollback
        assert mgr.last_connected_session == "w"
        client.end()
        await handler

    asyncio.run(run())


def test_window_parameters_default_and_clamp():
    async def run(params):
        mgr, _ = fake_manager()
        mgr.spawn = AsyncMock(wraps=mgr.spawn)
        await handle_browser(FakeSocket(), mgr, "w", params)
        return mgr.spawn.await_args.args

    assert asyncio.run(run({})) == ("w", "about:blank", 1.0, None)
    assert asyncio.run(run({"url": ["https://example.com/"], "dpr": ["2"], "w": ["900"], "h": ["500"]})) == (
        "w", "https://example.com/", 2.0, {"width": 900, "height": 500})
    assert asyncio.run(run({"dpr": ["9"]}))[2] == 2.0
    assert asyncio.run(run({"dpr": ["0.2"]}))[2] == 1.0
    assert asyncio.run(run({"dpr": ["retina"]}))[2] == 1.0
    assert asyncio.run(run({"w": ["900"]}))[3] is None
    assert asyncio.run(run({"w": ["99999"], "h": ["500"]}))[3] is None
    assert asyncio.run(run({"w": ["wide"], "h": ["500"]}))[3] is None


def test_a_client_that_looks_away_and_back_is_shown_the_picture_as_it_is():
    async def run():
        mgr, context = fake_manager()
        socket = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": ["2"]}))
        await settle()
        session = mgr.get("w")
        cdp = context.cdp(session.page)
        cdp.emit("Page.screencastFrame", shot(1))
        await settle()
        socket.feed({"type": "ack"})
        socket.feed({"type": "visible", "value": False})
        await settle()
        assert not session.casting and cdp.methods()[-1] == "Page.stopScreencast"
        socket.feed({"type": "visible", "value": True})
        await settle()
        assert session.casting
        assert jpegs(socket) == ["jpeg1", "jpeg1"]  # at once, what it last showed; Chromium's new frame follows
        socket.end()
        await handler

    asyncio.run(run())


# --- an agent in the window, and a person taking control -------------------------------------------------

async def agent_window(version=2):
    """A window with one viewer, and an agent connected to its browser: (manager, context, session, socket, handler)."""
    mgr, context = fake_manager()
    socket = FakeSocket(stay_open=True)
    handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": [str(version)]} if version else {}))
    await settle()
    await mgr.agent_connected()
    return mgr, context, mgr.get("w"), socket, handler


def moves(context, session):
    return context.cdp(session.page).sent("Input.dispatchMouseEvent")


MOVE = {"type": "mouse", "kind": "move", "x": 5, "y": 6}


def test_a_window_an_agent_acts_in_says_so_and_what_a_person_does_there_is_not_passed_on(stamps):
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        socket.feed(MOVE)
        await settle()
        assert len(moves(context, session)) == 1 and socket.of("agent") == []  # connected is not yet using it

        mgr.on_agent_action(session.page.target_id)
        await settle()
        assert socket.of("agent") == [{"type": "agent", "state": "driving"}]
        stamps.reset()
        context.cdp(session.page).clear()
        for message in (MOVE, {"type": "navigate", "url": "http://person/"}, {"type": "insert", "text": "x"},
                        {"type": "wheel", "x": 1, "y": 1, "dx": 0, "dy": 40}, {"type": "back"}):
            socket.feed(message)
        await settle()
        assert not [m for m in context.cdp(session.page).methods() if m.startswith(("Input.", "Page.navigate"))]
        assert not stamps.stamped  # watching an agent work is not a person using the machine

        # The window is still looked at as any other: a resize lays the page out.
        socket.feed({"type": "resize", "width": 900, "height": 600})
        await settle()
        assert session.viewport == {"width": 900, "height": 600}
        await hang_up(socket, handler)

    asyncio.run(run())


def test_a_page_question_can_be_answered_by_a_viewer_while_the_agent_works():
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        mgr.on_agent_action(session.page.target_id)
        dialog = fake_dialog("confirm", "Leave?")
        session.page.emit("dialog", dialog)
        await settle()
        asked = socket.of("dialog")[0]
        socket.feed({"type": "dialog", "id": asked["id"], "accept": True})
        await settle()
        dialog.accept.assert_awaited_once()

        # A file field the agent clicked is the agent's to fill: the viewers are not asked for a file.
        session.page.emit("filechooser", fake_chooser())
        await settle()
        assert socket.of("file") == []
        await hang_up(socket, handler)

    asyncio.run(run())


def test_the_window_is_the_persons_again_once_the_agent_has_done_nothing_in_it_for_a_while(monkeypatch):
    monkeypatch.setattr(browser, "AGENT_PRESENT", 0.05)

    async def run():
        mgr, context, session, socket, handler = await agent_window()
        mgr.on_agent_action(session.page.target_id)
        await settle(0.02)
        mgr.on_agent_action(session.page.target_id)   # each thing it does starts the while over
        await settle(0.04)
        assert socket.of("agent") == [{"type": "agent", "state": "driving"}]
        await settle(0.1)
        assert socket.of("agent")[-1] == {"type": "agent", "state": "none"}
        socket.feed(MOVE)
        await settle()
        assert len(moves(context, session)) == 1
        await hang_up(socket, handler)

    asyncio.run(run())


def test_the_window_is_the_persons_again_when_the_agent_disconnects():
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        mgr.on_agent_action(session.page.target_id)
        await settle()
        mgr.agent_disconnected()
        await settle()
        assert socket.of("agent")[-1] == {"type": "agent", "state": "none"}
        # An agent that connects again has not yet done anything here.
        await mgr.agent_connected()
        assert session.agent_state() == "none"
        await hang_up(socket, handler)

    asyncio.run(run())


def test_a_person_takes_control_and_has_the_window_until_they_hand_it_back(stamps):
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        mgr.on_agent_action(session.page.target_id)
        await settle()
        assert not mgr.held

        stamps.reset()
        socket.feed({"type": "takeover"})
        await settle()
        assert mgr.held and mgr.holder == "w"       # what the forwarder and the MCP port refuse an agent by
        assert socket.of("agent")[-1] == {"type": "agent", "state": "held"}
        assert stamps.stamped                        # taking control is a person using the machine
        socket.feed(MOVE)
        await settle()
        assert len(moves(context, session)) == 1

        # The agent trying meanwhile changes nothing of whose window it is (the forwarder refused it).
        socket.feed({"type": "handback"})
        await settle()
        assert not mgr.held
        # It was at work here a moment ago, and is again: the person watches.
        assert socket.of("agent")[-1] == {"type": "agent", "state": "driving"}
        socket.feed(MOVE)
        await settle()
        assert len(moves(context, session)) == 1
        await hang_up(socket, handler)

    asyncio.run(run())


def test_handing_back_lets_go_of_what_the_person_held_down():
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        socket.feed({"type": "takeover"})
        socket.feed({"type": "mouse", "kind": "down", "x": 5, "y": 6, "button": "left"})
        await settle()
        assert session.pressed_buttons == {"left"}
        socket.feed({"type": "handback"})
        await settle()
        session.page.mouse.up.assert_awaited_once()
        assert not session.pressed_buttons
        await hang_up(socket, handler)

    asyncio.run(run())


def test_only_the_window_of_the_person_who_took_control_says_it_holds_it():
    async def run():
        mgr, context, a, socket, handler = await agent_window()
        other = FakeSocket(stay_open=True)
        other_handler = asyncio.ensure_future(handle_browser(other, mgr, "b", {"v": ["2"]}))
        await settle()
        b = mgr.get("b")
        mgr.on_agent_action(b.page.target_id)        # the agent works in b
        await settle()
        assert other.of("agent") == [{"type": "agent", "state": "driving"}] and socket.of("agent") == []

        socket.feed({"type": "takeover"})            # the person in a stops it
        await settle()
        assert socket.of("agent")[-1] == {"type": "agent", "state": "held"}
        assert other.of("agent")[-1] == {"type": "agent", "state": "none"}   # b is nobody's but its viewer's now
        other.feed({"type": "handback"})             # not theirs to hand back
        await settle()
        assert mgr.holder == "w"
        await hang_up(socket, handler)
        await hang_up(other, other_handler)

    asyncio.run(run())


def test_a_holder_who_is_gone_for_good_has_handed_control_back(monkeypatch):
    monkeypatch.setattr(browser, "HOLD_GRACE", 0.15)

    async def run():
        mgr, context, session, socket, handler = await agent_window()
        socket.feed({"type": "takeover"})
        await settle()
        await hang_up(socket, handler)                # a tab closed, a laptop shut
        assert mgr.held                               # a dropped connection comes back in a moment

        again = FakeSocket(stay_open=True)
        back = asyncio.ensure_future(handle_browser(again, mgr, "w", {"v": ["2"]}))
        await settle(0.25)
        assert mgr.held and again.of("agent") == [{"type": "agent", "state": "held"}]

        await hang_up(again, back)
        await settle(0.3)
        assert not mgr.held                           # nobody came back: the agent may carry on

    asyncio.run(run())


def test_a_hold_ends_with_its_window():
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        socket.feed({"type": "takeover"})
        await settle()
        await mgr.remove("w")
        assert not mgr.held
        await hang_up(socket, handler)

    asyncio.run(run())


def test_a_hold_on_nothing_ends_by_itself_and_one_on_an_agent_that_comes_and_goes_does_not(monkeypatch):
    monkeypatch.setattr(browser, "AGENT_PRESENT", 0.15)

    async def run():
        mgr, context, session, socket, handler = await agent_window()
        mgr.on_agent_action(session.page.target_id)
        socket.feed({"type": "takeover"})
        await settle()
        # An agent that connects for each command: gone for a moment is not gone.
        mgr.agent_disconnected()
        await asyncio.sleep(0.08)
        await mgr.agent_connected()
        await asyncio.sleep(0.2)
        assert mgr.held and socket.of("agent")[-1] == {"type": "agent", "state": "held"}
        # Gone for good: there is nothing left to hold, and the window says so.
        mgr.agent_disconnected()
        await asyncio.sleep(0.3)
        assert not mgr.held and socket.of("agent")[-1] == {"type": "agent", "state": "none"}
        await hang_up(socket, handler)

    asyncio.run(run())


def test_whoever_opens_the_window_later_is_told_who_it_answers_to_and_an_older_client_is_not():
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        mgr.on_agent_action(session.page.target_id)
        await settle()
        late, old = FakeSocket(stay_open=True), FakeSocket(stay_open=True)
        await session.attach(Client(late, 2))
        await session.attach(Client(old, 0))
        await settle()
        assert late.of("agent") == [{"type": "agent", "state": "driving"}]
        assert old.of("agent") == [] and len(socket.of("agent")) == 1
        await hang_up(socket, handler)

    asyncio.run(run())


def test_where_the_agent_points_is_said_in_the_window_that_shows_that_page():
    async def run():
        mgr, context, session, socket, handler = await agent_window()
        first = session.page
        mgr.on_agent_pointer(first.target_id, "move", 10.04, 20)
        mgr.on_agent_pointer(first.target_id, "down", 10.04, 20)
        await settle()
        assert socket.of("pointer") == [
            {"type": "pointer", "kind": "move", "x": 10.0, "y": 20.0},
            {"type": "pointer", "kind": "down", "x": 10.0, "y": 20.0}]
        context.emit("page", fake_page(opener=first))   # a popup covers it
        await settle()
        mgr.on_agent_pointer(first.target_id, "move", 1, 1)
        mgr.on_agent_pointer("no-such-target", "move", 1, 1)
        await settle()
        assert len(socket.of("pointer")) == 2
        await hang_up(socket, handler)

    asyncio.run(run())


def test_an_agent_starts_in_the_page_a_person_is_looking_at():
    async def run():
        mgr, context = fake_manager()
        assert mgr.preferred_target() is None
        a = await mgr.spawn("a", "about:blank")
        b = await mgr.spawn("b", "about:blank")
        mgr.last_connected_session = "a"
        assert mgr.preferred_target() == a.page.target_id   # nobody looks: where somebody last was
        seen = Client(FakeSocket(stay_open=True), 2)
        await b.attach(seen)
        seen.visible = True
        assert mgr.preferred_target() == b.page.target_id
        await mgr.close()

    asyncio.run(run())


def test_an_agent_that_finds_no_browser_gets_one_and_the_first_window_opens_on_what_it_is_doing():
    async def run():
        mgr, context = fake_manager()
        await mgr.ensure_browser()
        await mgr.ensure_browser()
        mgr._playwright.chromium.launch_persistent_context.assert_awaited_once()
        first = context.pages[0]
        assert mgr.unassigned_pages == [first]
        await mgr.agent_connected()
        mgr.on_agent_action(first.target_id)            # no window yet: nothing to show it in
        await settle()

        socket = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": ["2"], "url": ["http://person/"]}))
        await settle()
        session = mgr.get("w")
        assert session.page is first and not mgr.unassigned_pages
        context.new_page.assert_not_awaited()
        assert not context.cdp(first).sent("Page.navigate")   # where the agent has it, not where the window would start
        assert socket.of("agent") == [{"type": "agent", "state": "driving"}]
        await hang_up(socket, handler)
        await mgr.close()

    asyncio.run(run())


def test_a_window_opened_on_the_page_of_an_agent_that_went_quiet_is_the_persons_until_the_agent_acts(monkeypatch):
    monkeypatch.setattr(browser, "AGENT_PRESENT", 0.1)

    async def run():
        mgr, context = fake_manager()
        await mgr.ensure_browser()
        first = context.pages[0]
        await mgr.agent_connected()
        mgr.on_agent_action(first.target_id)
        await asyncio.sleep(0.2)                         # connected still, and asking nothing

        socket = FakeSocket(stay_open=True)
        handler = asyncio.ensure_future(handle_browser(socket, mgr, "w", {"v": ["2"]}))
        await settle()
        session = mgr.get("w")
        assert session.page is first and socket.of("agent") == []
        socket.feed(MOVE)
        await settle()
        assert len(moves(context, session)) == 1         # the person uses it
        mgr.on_agent_action(first.target_id)             # and the agent, back at work, has it again
        await settle()
        assert socket.of("agent") == [{"type": "agent", "state": "driving"}]
        await hang_up(socket, handler)
        await mgr.close()

    asyncio.run(run())


def test_a_page_an_agent_left_behind_is_not_what_a_window_opens_on():
    async def run():
        mgr, context = fake_manager()
        await mgr.ensure_browser()
        session = await mgr.spawn("w", "http://person/")   # no agent is connected
        await settle()
        assert session.page is not context.pages[0]
        assert context.cdp(session.page).sent("Page.navigate") == [{"url": "http://person/"}]
        assert session.agent_state() == "none"
        await mgr.close()

    asyncio.run(run())


def test_pages_an_agent_opened_alone_wait_for_it_as_long_as_a_window_waits_for_its_viewer(monkeypatch):
    idle_exit(monkeypatch)

    async def run():
        mgr, context = fake_manager()
        await mgr.ensure_browser()
        await mgr.agent_connected()
        for _ in range(5):
            await mgr.tick(20)
        context.close.assert_not_awaited()
        mgr.agent_disconnected()                        # a script that connects for a moment at a time
        await mgr.tick(20); await mgr.tick(20)
        context.close.assert_not_awaited()
        await mgr.tick(20)
        context.close.assert_awaited_once()

    asyncio.run(run())


def test_the_playwright_mcp_server_is_told_when_its_browser_has_gone():
    async def run():
        mgr, context = fake_manager()
        gone = []
        mgr.on_browser_gone = lambda: gone.append(True)
        await mgr.spawn("a", "about:blank")
        context.emit("close")
        await settle()
        assert gone == [True]
        await mgr.spawn("a", "about:blank")
        await mgr.close()
        assert gone == [True, True]
        await mgr.close()                               # nothing was running: nothing has gone
        assert gone == [True, True]

    asyncio.run(run())


# ─── a page whose renderer died ─────────────────────────────────────────────

@pytest.fixture
def crash_now(monkeypatch):
    """A crashed page is reopened at once, not after a second."""
    monkeypatch.setattr(browser, "CRASH_DELAY", 0.0)


def crashes(socket):
    return [m["state"] for m in socket.of("crash")]


def test_a_crashed_page_is_reopened_at_its_address_in_its_place_and_the_window_says_so(crash_now):
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        await _dispatch(session, {"type": "tab_open", "url": "https://two.example/"})
        await settle()
        second = session.page
        await _dispatch(session, {"type": "tab_switch", "id": first.target_id})
        await settle()
        closing(first)

        first.emit("crash", first)
        await settle(0.01)

        fresh = session.page
        assert fresh not in (first, second)
        assert session.pages == [fresh, second]          # in the crashed one's place, not at the end
        assert context.cdp(fresh).sent("Page.navigate") == [{"url": "http://one/"}]
        assert "Page.startScreencast" in context.cdp(fresh).methods()
        first.close.assert_awaited_once()
        assert crashes(socket) == ["reopening", "none"]
        assert tabs_of(socket) == ([fresh.target_id, second.target_id], fresh.target_id)
        assert first.target_id not in mgr._targets and not session.crashed

    asyncio.run(run())


def test_a_crashed_tab_behind_is_reopened_without_being_shown(crash_now):
    async def run():
        mgr, context, session, socket = await tabbed_window()
        first = session.page
        await _dispatch(session, {"type": "tab_open", "url": "https://two.example/"})
        await settle()
        second = session.page
        second.url = "https://two.example/"
        await session.publish_nav()
        await _dispatch(session, {"type": "tab_switch", "id": first.target_id})
        await settle()
        closing(second)

        second.emit("crash", second)
        await settle(0.01)

        assert session.page is first and session.pages[0] is first
        fresh = session.pages[1]
        assert fresh is not second and len(session.pages) == 2
        assert context.cdp(fresh).sent("Page.navigate") == [{"url": "https://two.example/"}]
        assert crashes(socket) == []                     # the page in sight never crashed

    asyncio.run(run())


def test_pages_that_keep_crashing_wait_for_a_person_and_input_meanwhile_reaches_nothing(crash_now):
    async def run():
        mgr, context, session, socket = await tabbed_window()
        for _ in range(browser.CRASH_REOPENS):
            page = session.page
            closing(page)
            page.emit("crash", page)
            await settle(0.01)
        assert crashes(socket) == ["reopening", "none"] * browser.CRASH_REOPENS

        dead = session.page
        closing(dead)
        dead.emit("crash", dead)
        await settle(0.01)
        assert session.page is dead and crashes(socket)[-1] == "crashed"
        dead.close.assert_not_awaited()

        cdp = context.cdp(dead)
        cdp.clear()
        await _dispatch(session, {"type": "mouse", "kind": "down", "x": 5, "y": 5})
        await _dispatch(session, {"type": "key", "kind": "down", "key": "a", "code": "KeyA", "keyCode": 65, "text": "a"})
        await _dispatch(session, {"type": "back"})
        dead.mouse.down.assert_not_awaited()
        assert cdp.calls == []

        # A new viewer is told at once.
        late = FakeSocket(stay_open=True)
        await session.attach(Client(late, 2))
        await settle()
        assert crashes(late) == ["crashed"]

        # Reloading it is the person's to do, however many pages crashed before.
        await _dispatch(session, {"type": "reload"})
        await settle(0.01)
        assert session.page is not dead
        assert context.cdp(session.page).sent("Page.navigate") == [{"url": "http://one/"}]
        assert crashes(socket)[-1] == "none"

    asyncio.run(run())


def test_going_somewhere_from_a_crashed_page_reopens_it_there(monkeypatch, crash_now):
    monkeypatch.setattr(browser, "CRASH_REOPENS", 0)
    async def run():
        mgr, context, session, socket = await tabbed_window()
        dead = session.page
        closing(dead)
        dead.emit("crash", dead)
        await settle(0.01)
        assert crashes(socket) == ["crashed"]

        await _dispatch(session, {"type": "navigate", "url": "https://elsewhere.example/"})
        await settle(0.01)
        assert session.page is not dead
        assert context.cdp(session.page).sent("Page.navigate") == [{"url": "https://elsewhere.example/"}]

    asyncio.run(run())


def test_an_agents_tab_no_window_shows_is_closed_when_it_crashes():
    async def run():
        mgr, context = fake_manager()
        await mgr.ensure_browser()
        tab = mgr.unassigned_pages[0]
        tab.emit("crash", tab)
        await settle()
        tab.close.assert_awaited_once()
        assert tab not in mgr.unassigned_pages

    asyncio.run(run())


def test_an_agents_input_to_a_crashed_page_is_refused_in_plain_words(monkeypatch):
    monkeypatch.setattr(browser, "CRASH_DELAY", 3600)
    async def run():
        mgr, context, session, socket = await tabbed_window()
        page = session.page
        forwarder = browser.forwarder_for(mgr)
        click = {"method": "Input.dispatchMouseEvent", "params": {"type": "mousePressed", "x": 1, "y": 1}}
        assert forwarder.screen(click, page.target_id) is None

        page.emit("crash", page)
        assert forwarder.screen(click, page.target_id) == browser.REOPENING_MESSAGE
        assert "ran out of memory" in browser.REOPENING_MESSAGE
        # Reading it, or sending it somewhere, is not refused here.
        assert forwarder.screen({"method": "Runtime.evaluate"}, page.target_id) is None
        session.crashed[page] = "crashed"
        assert forwarder.screen(click, page.target_id) == browser.CRASHED_MESSAGE
        assert forwarder.still_refused(browser.CRASHED_MESSAGE, page.target_id)
        session.crashed.clear()
        assert not forwarder.still_refused(browser.CRASHED_MESSAGE, page.target_id)

    asyncio.run(run())


def test_restarting_the_browser_closes_chromium_and_its_windows_come_back_where_they_were():
    async def run():
        mgr, context, session, socket = await tabbed_window()
        launches = mgr._playwright.chromium.launch_persistent_context

        await handle_browser_restart(mgr, session)

        context.close.assert_awaited_once()
        assert mgr.get("a") is None and socket.closed is not None
        assert mgr._context is None
        # The window's client reconnects, and its page opens where it was.
        again = await mgr.spawn("a", "about:blank")
        await settle()
        assert launches.await_count == 2
        assert context.cdp(again.page).sent("Page.navigate") == [{"url": "http://one/"}]

    asyncio.run(run())


async def handle_browser_restart(mgr, session):
    """A window's client asks for a new browser, as the window's Restart browser does."""
    socket = FakeSocket(stay_open=True)
    socket.feed({"type": "restart"})
    reading = asyncio.ensure_future(handle_browser(socket, mgr, session.session_id, {"v": ["2"]}))
    for _ in range(50):
        await settle()
        if mgr._context is None:
            break
    socket.end()
    await asyncio.wait_for(reading, 2)
