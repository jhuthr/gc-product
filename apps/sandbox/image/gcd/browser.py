"""
gcd.browser: browser windows over WebSocket, on 127.0.0.1:7782.

Reached only through the router (X-GC-Target: browser), which is trusted:
there is no authentication here and the daemon listens on loopback only.

One headless Chromium per machine (Playwright persistent context on a fixed
user-data-dir), launched when the first window connects. Each window is a
BrowserSession keyed by ?s=<id> (default "1") and owns a stack of pages: the
top one is screencast to the window and receives its input. Like a terminal
session, a window outlives its clients and its frames go to every client
connected to it.

Agents drive the same Chromium through the CDP forwarder (cdp_forwarder.py),
most of them by way of the Playwright MCP server this daemon holds a port for
(mcp.py): a page an agent acts on is shown in its window, and popups and agent
tabs join the window they came from. A window an agent is using says so, and
what a person does in it is not passed on until they take control; the agent's
commands are then refused until they hand it back (BrowserManager.take_control).
An agent that finds no browser running gets one, and the first window opened
afterwards shows what it is doing.

What it costs is what somebody can see. A page is screencast only while a
client says its window is in sight; a page nobody watches is minimized, so it
keeps running its scripts and draws nothing; a window nobody has connected to
for BROWSER_IDLE_EXIT_S is closed and reopened on its address when someone
comes back, and Chromium exits with the last one. Chromium sends its next
frame only when a viewer has drawn the last (BrowserSession.pump), and a page
that keeps animating while nobody touches its window is sampled a few times a
second instead of screencast (BrowserSession._sample_loop).

The wire protocol is PROTOCOL.md's "Browser WebSocket". In short: frames go
out as binary messages (a 12-byte header, then the JPEG) to clients that ask
for protocol 2, everything else is one JSON object per text message. The one
thing that comes in as bytes is a file for a page's file field, which a
headless Chromium has no dialog for: the viewer's own computer supplies it.

A page whose renderer dies (the kernel's out-of-memory killer picks Chromium's
renderers first) cannot be used through Playwright again, even once Chromium has
reloaded it: every click and key fails with "Target crashed". So it is replaced
by a new page at the same address, in its place among its window's tabs
(BrowserManager.reopen), and the window says so meanwhile. A window's person can
also restart the whole browser (BrowserManager.restart).

Activity (activity.py) is stamped when a client sends input or a navigation
command (ACTIVITY_TYPES), never for frames, acks, resizes or an open socket.
"""
import argparse
import asyncio
import glob
import json
import os
import re
import shutil
import signal
import struct
import sys
import tempfile
import urllib.parse
from base64 import b64decode
from collections import deque
from pathlib import Path

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from . import BROWSER_PORT, activity, state_dir
from .cdp import Cdp
from .cdp_forwarder import Forwarder, serve as serve_cdp
from .mcp import Server as McpServer, serve as serve_mcp


def _env_bool(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() not in {"0", "false", "no", "off"}


def _env_number(name: str, default: float) -> float:
    try:
        return float(os.environ[name])
    except (KeyError, ValueError):
        return default


def machine_cpus() -> float:
    """How many CPUs this machine may use: its cgroup's limit where it has one."""
    try:
        with open("/sys/fs/cgroup/cpu.max") as f:
            quota, period = f.read().split()[:2]
        if quota != "max":
            return int(quota) / int(period)
    except (OSError, ValueError):
        pass
    try:
        with open("/sys/fs/cgroup/cpu/cpu.cfs_quota_us") as f:
            quota = int(f.read())
        with open("/sys/fs/cgroup/cpu/cpu.cfs_period_us") as f:
            period = int(f.read())
        if quota > 0 and period > 0:
            return quota / period
    except (OSError, ValueError):
        pass
    return float(os.cpu_count() or 1)


def _render_fps() -> int:
    asked = os.environ.get("BROWSER_RENDER_FPS", "").strip()
    if asked in ("30", "60"):
        return int(asked)
    return 60 if machine_cpus() >= 4 else 30


PROTOCOL_VERSION = 2
VIEWPORT = {"width": 1280, "height": 720}
MAX_SIDE = 8192
JPEG_QUALITY = int(_env_number("BROWSER_JPEG_QUALITY", 80))
DEFAULT_SESSION = "1"
MAX_MESSAGE = 8 * 1024 * 1024  # one paste
# Pixel density of the remote render: the client asks for its own (?dpr= on
# connect) up to this cap. It is a launch flag, so the first window to connect
# sets it for the browser's lifetime. 2x is sharp on Retina but costs ~4x the
# raster/encode CPU of 1x.
MAX_DPR = float(os.environ.get("BROWSER_MAX_DPR", "2"))
# How many frames a second Chromium draws: 60 as shipped, 30 with its energy
# saver on (set_render_rate). With a screencast running, Chromium copies every
# frame it draws whether or not it is sent, so this is what an animating page
# costs: half at 30. 30 on a machine with fewer than four CPUs.
RENDER_FPS = _render_fps()
# The most frames a second a window is sent.
MAX_FPS = max(1.0, min(_env_number("BROWSER_MAX_FPS", RENDER_FPS), 60.0))
FRAME_INTERVAL = 1.0 / MAX_FPS
# Chromium sends no new frame while this many of its frames are unacked (three,
# in page_handler.cc); one fewer is taken as the mark, so a change is never
# trusted to have been seen when it may not have been.
HELD_FRAMES = 2
# A client that acks is owed one frame at a time; one that has not acked for this
# long is sent the next anyway (a lost ack must not freeze its picture).
ACK_TIMEOUT = 2.0
# After a frame Chromium may have skipped, how long the next is waited for
# before the picture is asked for outright: three times what frames have been
# taking, within these bounds.
SETTLE_MIN, SETTLE_MAX = 0.1, 0.4
# Above 1x density, frames are captured at CSS size and this quality while a
# wheel turns, and sharp again MOTION_REST after it stops: a quarter of the
# pixels to copy and encode for each frame of a scroll.
MOTION = _env_bool("BROWSER_MOTION", True)
MOTION_QUALITY = 60
MOTION_REST = 0.25
# A page that animates by itself costs most of a CPU to screencast: with a
# screencast on it Chromium copies every frame it draws, sent or not. So when a
# window has had no input for ATTEND seconds and its page has kept sending
# frames all the while (ECONOMY_BUSY of them in ECONOMY_WINDOW seconds), the
# screencast stops and the picture is sampled instead: at most ECONOMY_FPS times
# a second, and taking at most a quarter of the time (ECONOMY_SHARE), however
# long this machine takes to draw one. Any input, or a page that has stopped
# changing, brings the screencast back. ECONOMY_FPS 0: never sampled.
ECONOMY_FPS = _env_number("BROWSER_IDLE_FPS", 10.0)
ATTEND = _env_number("BROWSER_ATTEND_S", 5.0)
ECONOMY_WINDOW = 2.0
ECONOMY_BUSY = 16
ECONOMY_SHARE = 0.25
ECONOMY_STILL = 3  # samples the same as the one before, after which the page is taken to have stopped
# A page nobody watches is minimized this long after its last viewer looked away.
BACKGROUND = _env_bool("BROWSER_BACKGROUND", True)
BACKGROUND_AFTER = 3.0
# A screencast Chromium would not start (a page between two renderers as it navigates is "not attached")
# is asked for again after these many seconds, then every last one for as long as the window is watched.
CAST_RETRY = (0.1, 0.25, 0.5, 1.0, 2.0)
# A window no client has been connected to for this long is closed and its
# address kept; Chromium exits when none is left. 0: never. Counted in ticks of
# the daemon's own (see BrowserManager.tick), so a machine restored from a
# snapshot does not find its windows timed out by the clock's jump.
IDLE_EXIT = _env_number("BROWSER_IDLE_EXIT_S", 1800.0)
TICK = 20.0
MAX_PARKED = 64
# An agent (cdp_forwarder.py) counts as looking at the pages for this long after its last command, and
# while a command of its is unanswered (a wait inside a page), though no longer than AGENT_BUSY_MAX after
# the last. Outside that the pages nobody watches go to the background as if no agent were connected.
AGENT_ATTEND = _env_number("BROWSER_AGENT_ATTEND_S", 15.0)
AGENT_BUSY_MAX = 120.0
# A window is the agent's for this long after the agent last did something in it: until then what a
# person does in it is not passed on to the page, unless they take control.
AGENT_PRESENT = _env_number("BROWSER_AGENT_PRESENT_S", 60.0)
# A person who took control and whose window has been gone this long is taken to have handed it back.
HOLD_GRACE = _env_number("BROWSER_HOLD_GRACE_S", 30.0)
# A page whose renderer died is reopened (BrowserManager.reopen) CRASH_DELAY seconds after: by itself at most
# CRASH_REOPENS times in CRASH_WINDOW seconds, across the browser, so a machine still short of memory is not
# sent round a loop of crashes. After that a crashed page waits for its window's person to reload it.
CRASH_DELAY = _env_number("BROWSER_CRASH_DELAY_S", 1.0)
CRASH_REOPENS = 2
CRASH_WINDOW = 60.0
# How long a dead page, or a Chromium being restarted, is given to close before it is let go of.
CLOSE_WAIT = 10.0
# What an agent's input to a crashed page is answered with (cdp_forwarder.py), in place of "Target crashed".
CRASH_WHY = (
    "The page crashed: Chromium's process for it died, most often because the machine ran out of memory."
)
REOPENING_MESSAGE = (
    f"{CRASH_WHY} The browser is reopening it at the same address in a new tab, which takes its place. "
    "List the tabs, select the new one, and try again."
)
CRASHED_MESSAGE = (
    f"{CRASH_WHY} Pages have crashed several times in the last minute, so it was not reopened by itself. "
    "Free some memory (stop what you started and no longer need), then open the address in a new tab."
)
# Messages a client is owed besides frames, before it is dropped as too far behind.
MAX_QUEUED = 512
SHARED_PROFILE = "shared"
# A page that asks for a file is given one from the viewer's own computer, sent over the window's
# socket. Together the files of one answer may be this large, and this many.
MAX_UPLOAD = int(_env_number("BROWSER_MAX_UPLOAD_MB", 200.0) * 1024 * 1024)
MAX_UPLOAD_FILES = 100
# How often a viewed window asks Chromium for its page's title and address. A page that sets its own title (a
# script, an app's router) navigates nowhere, and Chromium sends no event for it: a remote tab strip asks, as
# chrome://inspect does.
FOLLOW_EVERY = float(os.environ.get("BROWSER_FOLLOW_EVERY", "1"))
# What a person does in a window. Not here: resize (layout), visible, ack and
# release (the client's own housekeeping).
ACTIVITY_TYPES = frozenset({
    "navigate", "back", "forward", "reload", "stop", "mouse", "wheel", "key", "text", "insert", "compose",
    "copy", "cut", "dialog", "files", "select", "tab_open", "tab_switch", "tab_close",
})
# Input a page stopped at a dialog cannot take: Chromium would hold each until the dialog is answered.
_PAGE_INPUT = frozenset({"mouse", "wheel", "key", "text", "insert", "compose", "copy", "cut", "release", "select"})
# Nor does the window show another tab meanwhile: the dialog is the shown page's, and holds the window's input.
_AWAY = frozenset({"tab_open", "tab_switch"})
# What is still done while the shown page is crashed; reload and navigate reopen it, and the rest is dropped.
_WHILE_CRASHED = frozenset({"resize", "tab_open", "tab_switch", "tab_close"})
# Chromium as root in a container. Playwright adds its own defaults
# (--disable-dev-shm-usage, --no-first-run, --password-store=basic, ...).
CHROMIUM_ARGS = [
    # Root cannot use the setuid or namespace sandbox; the machine is the sandbox.
    "--no-sandbox",
    # /dev/shm is 64 MB in containers; a large page would crash the renderer.
    "--disable-dev-shm-usage",
    # No GPU in a machine: skip the probing and render in software.
    "--disable-gpu",
    # The HTTP cache grows with the disk's free space otherwise, on a disk that is the machine's whole allowance.
    "--disk-cache-size=134217728",
    # A machine with any secret has its HTTPS intercepted by the provider's egress proxy (its CA is installed by
    # gc-init). Chromium puts an Encrypted Client Hello extension in every TLS 1.3 handshake and the proxy refuses
    # any handshake that carries one, so every site fails while curl works; TLS 1.2 has no ECH. Daytona confirmed
    # this (2026-12-10) and found that --disable-features=EncryptedClientHello does not avoid it. UDP 443 is
    # blocked on purpose, so QUIC only costs a failed attempt before TCP. Always set, since a secret can be attached
    # to a running machine and Chromium reads its flags only at launch. Drop the TLS cap once Daytona's proxy
    # accepts ECH.
    "--disable-quic",
    "--ssl-version-max=tls1.2",
]
# With Chromium's energy saver on for its frame rate (set_render_rate), V8 would also
# run scripts in its own saving mode, about a quarter slower: this keeps it as it is.
SAVER_ARGS = ["--js-flags=--no-battery-saver-mode"]
# The header of a binary frame: kind, flags (none yet), reserved, the picture's
# width and height in CSS px, and a sequence number. The JPEG follows; how many
# pixels it has is its own to say (fewer while a wheel turns, see MOTION).
_FRAME_HEADER = struct.Struct(">BBHHHI")
FRAME_KIND = 1

_BINDING = "__gcd"
# Runs in every document, before its own scripts. A screencast is a picture: the
# mouse cursor over it and the menu a right-click opens are the viewer's own, so
# the page says which cursor the element under the pointer asks for, when that
# changes, and when a right-click was left for the browser to answer.
PAGE_SCRIPT = """(() => {
  const report = globalThis.%s;
  if (typeof report !== 'function') return;
  let last = null;
  const cursorOf = (el) => {
    if (!(el instanceof Element)) return 'default';
    let cursor = getComputedStyle(el).cursor || 'auto';
    if (cursor.includes('url(')) cursor = cursor.split(',').pop().trim();
    if (cursor !== 'auto') return cursor;
    if (el.isContentEditable) return 'text';
    for (const node of el.childNodes) {
      if (node.nodeType === 3 && node.nodeValue.trim()) return getComputedStyle(el).userSelect === 'none' ? 'default' : 'text';
    }
    return 'default';
  };
  const look = (event) => {
    const cursor = cursorOf(event.target);
    if (cursor !== last) { last = cursor; report('cursor', cursor); }
  };
  for (const name of ['mouseover', 'mousedown', 'mouseup']) addEventListener(name, look, { capture: true, passive: true });
  addEventListener('mouseout', (event) => { if (!event.relatedTarget) last = null; }, { capture: true, passive: true });
  // A right-click the page did nothing with. Heard last (the window, bubbling), so a page's own menu has had its say.
  addEventListener('contextmenu', (event) => {
    if (event.defaultPrevented) return;
    const el = event.target instanceof Element ? event.target : null;
    const link = el && el.closest('a[href]');
    const field = el && el.closest('input, textarea');
    const editable = !!el && (el.isContentEditable || (!!field && !field.readOnly && !field.disabled));
    let selection = String(getSelection() || '') !== '';
    try { if (field && field.selectionStart !== field.selectionEnd) selection = true; } catch (_) {}
    report('menu', { link: link ? String(link.href) : '', selection, editable });
  });
  // A drop-down <select>'s list is a popup widget of the browser, drawn outside the page and so missing from
  // a screencast. Its opening is taken over: the page says what the list holds and where, the window draws it
  // (as a picker of its own), and what is chosen comes back through __gcdPickSelect as the browser would
  // have set it. Opened as the browser opens it: a left press, Alt+Up/Down, F4, Space.
  let asked = null;
  const dropdown = (el) => el instanceof HTMLSelectElement && !el.multiple && !(el.size > 1) && !el.disabled;
  const ask = (el) => {
    const id = (asked ? asked.id : 0) + 1;
    asked = { id, el };
    const box = el.getBoundingClientRect();
    const options = [];
    for (const option of el.options) {
      const group = option.parentElement instanceof HTMLOptGroupElement ? option.parentElement : null;
      options.push({
        label: option.label || option.text, disabled: option.disabled || !!(group && group.disabled),
        group: group ? group.label : '',
      });
    }
    report('select', { id, x: box.left, y: box.top, width: box.width, height: box.height, selected: el.selectedIndex, options });
  };
  addEventListener('mousedown', (event) => {
    if (event.button !== 0 || event.defaultPrevented || !dropdown(event.target)) return;
    event.preventDefault();
    event.target.focus();
    ask(event.target);
  }, true);
  addEventListener('keydown', (event) => {
    const el = document.activeElement;
    if (event.defaultPrevented || !dropdown(el)) return;
    const alt = event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp');
    if (!(alt || event.key === 'F4' || (event.key === ' ' && !event.ctrlKey && !event.metaKey))) return;
    event.preventDefault();
    ask(el);
  }, true);
  Object.defineProperty(globalThis, '__gcdPickSelect', { value: (id, index) => {
    const el = asked && asked.id === id ? asked.el : null;
    asked = null;
    if (!el || !el.isConnected || !dropdown(el)) return false;
    el.focus();
    const option = el.options[index];
    if (!option || option.disabled || (option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled)) return false;
    if (el.selectedIndex !== index) {
      el.selectedIndex = index;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    return true;
  } });
})()""" % _BINDING
CURSORS = frozenset({
    "default", "none", "context-menu", "help", "pointer", "progress", "wait", "cell", "crosshair", "text",
    "vertical-text", "alias", "copy", "move", "no-drop", "not-allowed", "grab", "grabbing", "all-scroll",
    "col-resize", "row-resize", "n-resize", "e-resize", "s-resize", "w-resize", "ne-resize", "nw-resize",
    "se-resize", "sw-resize", "ew-resize", "ns-resize", "nesw-resize", "nwse-resize", "zoom-in", "zoom-out",
})
MAX_DIALOG_TEXT = 4000
MAX_OPTIONS = 2000   # what a drop-down's list may hold when it is sent to a window
MAX_OPTION = 300     # and how much of an option's label
MAX_LINK = 8192


def _log(message: str) -> None:
    print(f"[browser] {message}", file=sys.stderr)


def profile_root() -> str:
    """Where the browser's user-data-dir lives: machine state, not $HOME or /tmp."""
    return os.environ.get("BROWSER_PROFILE_ROOT") or os.path.join(state_dir(), "browser")


def _profile_dir(session_id: str) -> str:
    safe_session_id = re.sub(r"[^a-zA-Z0-9_.-]", "_", session_id)
    return str(Path(profile_root()) / safe_session_id)


def downloads_dir() -> str:
    """Where a file a page downloads is kept: the user's own Downloads, as a browser's are."""
    return os.environ.get("BROWSER_DOWNLOADS_DIR") or os.path.join(os.path.expanduser("~"), "Downloads")


def uploads_dir() -> str:
    """Where the files viewers give to pages are kept, for as long as Chromium runs.

    A page reads its file when it wants it (a form when it is submitted), not when it is chosen,
    so a file cannot go when it has been handed over: they all go when Chromium does.
    """
    return str(Path(profile_root()) / "uploads")


def _clear_uploads() -> None:
    shutil.rmtree(uploads_dir(), ignore_errors=True)


def chromium_executable() -> "str | None":
    """The system Chromium (the image installs Debian's); None lets Playwright
    use a browser of its own, for running outside the image."""
    for candidate in (os.environ.get("BROWSER_EXECUTABLE"), "/usr/bin/chromium"):
        if candidate and os.path.exists(candidate):
            return candidate
    return None


def read_devtools_port(profile_dir: str) -> "tuple[int, str] | None":
    """(port, browser WebSocket path) from Chromium's DevToolsActivePort file."""
    try:
        with open(os.path.join(profile_dir, "DevToolsActivePort")) as f:
            lines = f.read().splitlines()
        return int(lines[0]), lines[1]
    except (OSError, ValueError, IndexError):
        return None


def set_render_rate(profile_dir: str, fps: int) -> None:
    """Make the Chromium about to start in *profile_dir* draw *fps* frames a second (30 or 60).

    Chromium has one switch for this: its energy saver, which halves the rate of
    every page's frames and is kept in the profile's Local State. Written only
    while Chromium is not running, which owns the file otherwise. Never raises:
    without it Chromium draws 60.
    """
    path = os.path.join(profile_dir, "Local State")
    try:
        with open(path) as f:
            state = json.load(f)
    except (OSError, ValueError):
        state = {}
    if not isinstance(state, dict):
        state = {}
    tuning = state.get("performance_tuning")
    if not isinstance(tuning, dict):
        tuning = state["performance_tuning"] = {}
    saver = tuning.get("battery_saver_mode")
    if not isinstance(saver, dict):
        saver = tuning["battery_saver_mode"] = {}
    # BatterySaverModeState: 0 is off, 3 is always on.
    saver["state"] = 3 if fps <= 30 else 0
    try:
        os.makedirs(profile_dir, exist_ok=True)
        with open(f"{path}.tmp", "w") as f:
            json.dump(state, f)
        os.replace(f"{path}.tmp", path)
    except OSError as exc:
        _log(f"render rate not set: {exc}")


def _unique_path(directory: str, name: str) -> str:
    """A path in *directory* for a file called *name* that overwrites nothing: report.csv, report (1).csv, ..."""
    name = os.path.basename(name.replace("\\", "/")).strip().lstrip(".") or "download"
    stem, extension = os.path.splitext(name)
    candidate = os.path.join(directory, name)
    number = 0
    while os.path.lexists(candidate):
        number += 1
        candidate = os.path.join(directory, f"{stem} ({number}){extension}")
    return candidate


def _kill_chromium(profile: str) -> None:
    """End every Chromium process running on *profile* (one that would not close)."""
    mark = f"--user-data-dir={profile}".encode()
    for entry in os.listdir("/proc") if os.path.isdir("/proc") else ():
        if not entry.isdigit() or int(entry) == os.getpid():
            continue
        try:
            with open(f"/proc/{entry}/cmdline", "rb") as f:
                args = f.read().split(b"\0")
        except OSError:
            continue
        if mark in args:
            try:
                os.kill(int(entry), signal.SIGKILL)
            except OSError:
                pass


class Frame:
    """One screencast frame, in whichever form a client takes it."""

    __slots__ = ("data", "metadata", "seq", "_binary", "_text")

    def __init__(self, data: str, metadata: dict, seq: int):
        self.data = data            # base64, as Chromium sent it
        self.metadata = metadata    # CDP Page.screencastFrame's
        self.seq = seq
        self._binary: "bytes | None" = None
        self._text: "str | None" = None

    def binary(self) -> bytes:
        if self._binary is None:
            width = min(int(self.metadata.get("deviceWidth") or 0), 0xFFFF)
            height = min(int(self.metadata.get("deviceHeight") or 0), 0xFFFF)
            header = _FRAME_HEADER.pack(FRAME_KIND, 0, 0, width, height, self.seq & 0xFFFFFFFF)
            self._binary = header + b64decode(self.data)
        return self._binary

    def text(self) -> str:
        if self._text is None:
            self._text = json.dumps({"type": "frame", "data": self.data, "metadata": self.metadata})
        return self._text


class Client:
    """One viewer's socket, fed by a task of its own: a slow one holds up nobody else.

    It is owed its messages in order and, between them, the newest frame only.
    A client that acks frames is sent the next once it has drawn the last; one
    that never acks is sent them as fast as its connection takes them.
    """

    def __init__(self, websocket, version: int = 0):
        self.websocket = websocket
        self.version = version
        # Whether its window is in sight. A client that never says is taken to be.
        self.visible = True
        self.acks = False
        self.awaiting = False
        self.sent_at = 0.0
        self.closed = False
        # The files it is sending for a page's file field, while it is.
        self.upload: "_Upload | None" = None
        self._frame: "Frame | None" = None
        self._queue: deque = deque()
        self._wake = asyncio.Event()
        self._task: "asyncio.Task | None" = None

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.ensure_future(self._run())

    def say(self, text: str) -> None:
        if self.closed:
            return
        self._queue.append(text)
        if len(self._queue) > MAX_QUEUED:
            self.closed = True
            asyncio.ensure_future(self._drop())
            return
        self._wake.set()

    def offer(self, frame: Frame) -> None:
        self._frame = frame
        self._wake.set()

    def ready(self, now: float) -> bool:
        """Whether it can be sent a frame now."""
        return not self.acks or not self.awaiting or now - self.sent_at > ACK_TIMEOUT

    def acked(self) -> None:
        self.acks = True
        self.awaiting = False
        self._wake.set()

    def stop(self) -> None:
        self.closed = True
        if self._task is not None:
            self._task.cancel()

    async def _drop(self) -> None:
        try:
            await self.websocket.close(1013, "too far behind")
        except Exception:
            pass

    async def _run(self) -> None:
        loop = asyncio.get_running_loop()
        try:
            while not self.closed:
                await self._wake.wait()
                self._wake.clear()
                while self._queue:
                    await self.websocket.send(self._queue.popleft())
                frame = self._frame
                if frame is not None and self.visible and self.ready(loop.time()):
                    self._frame = None
                    self.awaiting = True
                    self.sent_at = loop.time()
                    await self.websocket.send(frame.binary() if self.version >= 2 else frame.text())
        except (ConnectionClosed, OSError):
            pass  # its reader ends the connection's stay
        finally:
            self.closed = True


class _Dialog:
    __slots__ = ("number", "page", "dialog", "payload")

    def __init__(self, number: int, page, dialog, payload: str):
        self.number = number
        self.page = page
        self.dialog = dialog
        self.payload = payload


class _Chooser:
    """A page's request for a file (its file field was clicked), until a viewer answers it."""

    __slots__ = ("number", "page", "chooser", "payload")

    def __init__(self, number: int, page, chooser, payload: str):
        self.number = number
        self.page = page
        self.chooser = chooser
        self.payload = payload


class _Select:
    """A page's drop-down list, open (its <select> was pressed), until a viewer chooses or it closes."""

    __slots__ = ("number", "script_id", "page", "frame", "payload", "count")

    def __init__(self, number: int, script_id: int, page, frame, payload: str, count: int):
        self.number = number
        self.script_id = script_id
        self.page = page
        self.frame = frame
        self.payload = payload
        self.count = count


class _Upload:
    """A viewer's answer on its way: the files' names and sizes were said, their bytes follow, in order."""

    def __init__(self, held: _Chooser, files: "list[tuple[str, int]]"):
        self.held = held
        self.files = files
        self.directory: "str | None" = None
        self.paths: "list[str]" = []
        self._left = 0
        self._handle = None

    def begin(self) -> None:
        os.makedirs(uploads_dir(), exist_ok=True)
        self.directory = tempfile.mkdtemp(dir=uploads_dir())
        self._next()

    def _next(self) -> None:
        """Open the next file with bytes to come; one with none is whole as soon as it is made."""
        while self._handle is None and len(self.paths) < len(self.files):
            name, size = self.files[len(self.paths)]
            path = _unique_path(self.directory, name)
            handle = open(path, "wb")
            self.paths.append(path)
            if size:
                self._handle, self._left = handle, size
            else:
                handle.close()

    @property
    def done(self) -> bool:
        return self._handle is None and len(self.paths) == len(self.files)

    def feed(self, data: bytes) -> None:
        view = memoryview(data)
        while len(view) and self._handle is not None:
            taken = view[:self._left]
            self._handle.write(taken)
            self._left -= len(taken)
            view = view[len(taken):]
            if not self._left:
                self._handle.close()
                self._handle = None
                self._next()

    def abandon(self) -> None:
        if self._handle is not None:
            self._handle.close()
            self._handle = None
        if self.directory is not None:
            shutil.rmtree(self.directory, ignore_errors=True)


class BrowserSession:
    def __init__(self, session_id: str, manager: "BrowserManager", page, cdp):
        self.session_id = session_id
        self.manager = manager
        self.pages: list = [page]       # the window's tabs, in the order they were opened
        self.shown = page               # the one of them that is screencast and takes input
        self.cdps: dict = {page: cdp}   # each page's CDP connection
        # A page a link opened -> the page that opened it (None once that one is closed).
        self.popups: dict = {}
        self.clients: "set[Client]" = set()
        self.viewport = dict(VIEWPORT)
        self.dpr = manager.dpr
        # --- the screencast ---
        self.mode = "off"               # off (nobody watches), live (a screencast) or economy (samples)
        self.casting = False            # Chromium is sending the shown page's frames
        self.motion = False             # a wheel is turning: above 1x, capture at CSS size
        self.frame: "Frame | None" = None  # the last one: replayed on reconnect, like scrollback
        self.seq = 0
        self.pending: deque = deque()   # frames Chromium has not been acked
        self.released_at = 0.0
        self.skipped = False            # Chromium was held at its limit since the last frame: the page may be newer
        self.lag = 0.03                 # how long a frame takes to come once Chromium may send it
        self._expecting = False
        self.input_at = asyncio.get_running_loop().time()  # when a person last did something here
        self.motion_at = 0.0            # when a move or a wheel was last passed to the page
        self._recent: deque = deque(maxlen=256)  # when the last frames came
        self._entering = False
        self._sampler: "asyncio.Task | None" = None
        self._sample_waiter: "asyncio.Future | None" = None
        self._cast_lock = asyncio.Lock()
        self._pump_timer: "asyncio.TimerHandle | None" = None
        self._settle_timer: "asyncio.TimerHandle | None" = None
        self._motion_timer: "asyncio.TimerHandle | None" = None
        self._cast_retry: "asyncio.TimerHandle | None" = None
        self._cast_failures = 0
        # --- what the window says of its page ---
        self.last_nav: "str | None" = None
        # The page's (title, url) as Chromium gave them when `last_nav` was read.
        self._nav_info: "tuple | None" = None
        self._nav_lock = asyncio.Lock()
        self._nav_task: "asyncio.Task | None" = None
        self._nav_again = False
        self._following: "asyncio.Task | None" = None
        # Pages whose first address has not yet replaced the blank page in their history.
        self._fresh: set = set()
        self._sent_to: dict = {}        # page -> the address it was first sent to (open)
        # --- its tabs ---
        self.last_tabs: "str | None" = None
        self._ids: dict = {}            # page -> its CDP target id, the tab's id
        self._tab_info: dict = {}       # page -> (title, url), as last read
        self.cursor = "default"
        self.dialog: "_Dialog | None" = None
        self._dialogs = 0
        self.chooser: "_Chooser | None" = None
        self._choosers = 0
        self.select: "_Select | None" = None   # a drop-down the viewers were asked to choose from
        self._selects = 0
        # --- input held down, so a client that vanishes mid-press cannot leave it stuck ---
        self.pressed_keys: "set[str]" = set()    # through Playwright's keyboard
        self.raw_keys: "dict[str, dict]" = {}    # through CDP, by code
        self.pressed_buttons: "set[str]" = set()
        self.pointer = (0.0, 0.0)
        self.composing = False
        # Seconds, in the manager's ticks, since a client was last connected.
        self.idle = 0.0
        # --- an agent in the window ---
        self.agent_at: "float | None" = None   # when an agent last did something in the shown page
        self.agent_said = "none"               # what the viewers were last told (see agent_state)
        self._agent_timer: "asyncio.TimerHandle | None" = None
        # --- pages whose renderer died ---
        self.crashed: dict = {}         # page -> "reopening" (being replaced) or "crashed" (waiting for a person)
        self.crash_said = "none"        # what the viewers were last told of the shown page (see publish_crash)

    @property
    def page(self):
        return self.shown

    @property
    def cdp(self):
        return self.cdps[self.page]

    @property
    def fresh(self) -> bool:
        """Whether the shown page's history still has the blank page it started on."""
        return self.page in self._fresh

    @property
    def watched(self) -> bool:
        """Whether anyone can see the window now."""
        return any(client.visible for client in self.clients)

    def broadcast(self, text: str) -> None:
        for client in self.clients:
            client.say(text)

    def say_new(self, text: str) -> None:
        """To the clients that know of what came with protocol 2; an older one would log it as unknown."""
        for client in self.clients:
            if client.version >= 2:
                client.say(text)

    # --- an agent in the window ------------------------------------------------

    def agent_state(self) -> str:
        """Who the window answers to. "driving": an agent is using its page, and what a person does here
        is not passed on. "held": the person here took control, and the agent's commands are refused.
        "none": the person's, as any window is."""
        manager = self.manager
        if manager.holder is not None:
            return "held" if manager.holder == self.session_id else "none"
        if (manager.agents and self.agent_at is not None
                and asyncio.get_running_loop().time() - self.agent_at < AGENT_PRESENT):
            return "driving"
        return "none"

    def agent_acted(self) -> None:
        """An agent did something in the shown page: the window is its own for a while."""
        loop = asyncio.get_running_loop()
        self.agent_at = loop.time()
        if self._agent_timer is not None:
            self._agent_timer.cancel()
        self._agent_timer = loop.call_later(AGENT_PRESENT + 0.05, self.publish_agent)
        self.publish_agent()

    def publish_agent(self) -> None:
        """Tell the viewers when who the window answers to has changed."""
        state = self.agent_state()
        if state == self.agent_said:
            return
        self.agent_said = state
        self.say_new(json.dumps({"type": "agent", "state": state}))
        if state == "driving":
            # What a person held down is let go, and a file the page asked them for is the agent's to give.
            self.close_chooser()
            self.close_select()
            if self.raw_keys or self.pressed_keys or self.pressed_buttons or self.composing:
                asyncio.ensure_future(self.release_inputs())

    # --- a page whose renderer died ------------------------------------------------

    def crash_state(self) -> str:
        """Whether the shown page has crashed: "reopening", "crashed", or "none"."""
        return self.crashed.get(self.shown, "none") if self.pages else "none"

    def publish_crash(self) -> None:
        """Tell the viewers when whether the shown page has crashed has changed."""
        state = self.crash_state()
        if state == self.crash_said:
            return
        self.crash_said = state
        self.say_new(json.dumps({"type": "crash", "state": state}))

    def page_crashed(self, page, state: str) -> None:
        """*page*'s renderer died: what it was drawing, what was held down in it and what it asked are gone with it."""
        if page not in self.pages:
            return
        self.crashed[page] = state
        if page is self.shown:
            self.casting = False
            self._cancel_frame_timers()
            self.pending.clear()
            self.pressed_keys.clear()
            self.raw_keys.clear()
            self.pressed_buttons.clear()
            self.composing = False
            self.set_cursor("default")
        self.close_dialog(page)
        self.close_chooser(page)
        self.close_select(page)
        self.publish_crash()

    def address_of(self, page) -> str:
        """Where *page* was, as last read (or, before it got anywhere, where it was sent): what it is reopened at."""
        url = self._tab_info.get(page, ("", ""))[1]
        if (not url or url.startswith("about:")) and page is self.shown and self.last_nav:
            try:
                url = json.loads(self.last_nav).get("url") or ""
            except ValueError:
                pass
        if not url or url.startswith("about:"):
            url = self._sent_to.get(page) or url
        return url

    def add_tab_after(self, page, fresh, cdp) -> None:
        """*fresh* takes *page*'s place: the tab right after it, opened by what opened it; not shown yet."""
        self.cdps[fresh] = cdp
        self.pages.insert(self.pages.index(page) + 1, fresh)
        if page in self.popups:
            self.popups[fresh] = self.popups[page]

    # --- clients ---------------------------------------------------------------

    async def attach(self, client: Client) -> None:
        self.clients.add(client)
        self.idle = 0.0
        if client.version >= 2:
            client.say(json.dumps({
                "type": "hello", "v": PROTOCOL_VERSION, "dpr": self.dpr, "fps": MAX_FPS, "upload": MAX_UPLOAD,
            }))
        if self.last_nav:
            client.say(self.last_nav)
        if self.last_tabs and client.version >= 2:
            client.say(self.last_tabs)
        if self.cursor != "default":
            client.say(json.dumps({"type": "cursor", "value": self.cursor}))
        if self.dialog is not None:
            client.say(self.dialog.payload)
        if self.chooser is not None and client.version >= 2:
            client.say(self.chooser.payload)
        if self.select is not None and client.version >= 2:
            client.say(self.select.payload)
        if self.crash_said != "none" and client.version >= 2:
            client.say(json.dumps({"type": "crash", "state": self.crash_said}))
        if self.agent_state() != self.agent_said:
            self.publish_agent()  # to this client too
        elif self.agent_said != "none" and client.version >= 2:
            client.say(json.dumps({"type": "agent", "state": self.agent_said}))
        self.manager.holder_back(self)
        if self.frame is not None:
            client.offer(self.frame)
        client.start()
        await self.watch_changed()

    async def detach(self, client: Client) -> None:
        self.clients.discard(client)
        client.stop()
        if not self.clients:
            await self.release_inputs()
            self.manager.holder_left(self)
        await self.watch_changed()
        self.pump()  # it may have been the one the next frame was waiting on

    async def watch_changed(self) -> None:
        """Someone came, went, looked away or looked back: capture only what is seen."""
        await self.sync_capture()
        if self.watched:
            self.follow()
        else:
            self.manager.arrange_later()

    # --- the screencast ----------------------------------------------------------

    async def apply_metrics(self) -> None:
        """Viewport in CSS px. deviceScaleFactor 0 keeps the launch-time density:
        an emulated one changes devicePixelRatio but not screencast resolution."""
        await self.cdp.send(
            "Emulation.setDeviceMetricsOverride",
            {**self.viewport, "deviceScaleFactor": 0, "mobile": False},
        )

    async def sync_capture(self) -> None:
        async with self._cast_lock:
            await self._sync()

    async def _sync(self) -> None:
        """Make the capture what the window's mode and viewers call for (the cast lock is held)."""
        if not self.watched:
            if self.casting:
                await self._stop()
            self.mode = "off"
        elif self.mode == "off":
            self.mode = "live"
            self._recent.clear()
            await self._start()
        elif self.mode == "live" and not self.casting:
            await self._start()

    def _cast_params(self) -> dict:
        scale = 1.0 if self.motion else self.dpr
        return {
            "format": "jpeg",
            "quality": MOTION_QUALITY if self.motion else JPEG_QUALITY,
            "maxWidth": round(self.viewport["width"] * scale),
            "maxHeight": round(self.viewport["height"] * scale),
            "everyNthFrame": 1,
        }

    async def _start(self) -> None:
        self.pending.clear()
        self.skipped = False
        self._expecting = False
        # Before the answer: Chromium's first frame can be read ahead of it, and on a page
        # that then stays as it is, it is the only one.
        self.casting = True
        try:
            await self.manager.bring_forward(self.page)
            await self.apply_metrics()
            await self.cdp.send("Page.startScreencast", self._cast_params())
        except Exception as exc:
            self.casting = False
            _log(f"screencast start error: {exc}")
            self._start_again_later()
            return
        self._cast_failures = 0

    def _start_again_later(self) -> None:
        """Ask for the screencast again in a moment: nothing else would, and the window would stay as it is
        until its viewer resized it or looked away and back."""
        if self._cast_retry is not None:
            return
        delay = CAST_RETRY[min(self._cast_failures, len(CAST_RETRY) - 1)]
        self._cast_failures += 1

        def again() -> None:
            self._cast_retry = None
            if self.watched and self.mode == "live" and not self.casting:
                asyncio.ensure_future(self.sync_capture())
            else:
                self._cast_failures = 0  # not wanted now: the next start that fails is asked for again soon

        self._cast_retry = asyncio.get_running_loop().call_later(delay, again)

    async def _stop(self) -> None:
        self.casting = False
        self._cancel_frame_timers()
        self.pending.clear()
        try:
            await self.cdp.send("Page.stopScreencast")
        except Exception:
            pass

    def _cancel_frame_timers(self) -> None:
        for name in ("_pump_timer", "_settle_timer"):
            timer = getattr(self, name)
            if timer is not None:
                timer.cancel()
                setattr(self, name, None)

    async def recast(self, viewport: "dict | None" = None) -> None:
        """Start the screencast over: at another size or sharpness, or for the picture as it is now.
        Chromium takes a screencast's settings only when one starts, and a start always sends a frame."""
        async with self._cast_lock:
            if viewport is not None:
                self.viewport = viewport
            if self.casting:
                await self._stop()
            elif viewport is not None:
                try:
                    await self.apply_metrics()  # nobody watches, but the page is laid out for the size it has
                except Exception as exc:
                    _log(f"resize error: {exc}")
            await self._sync()

    def take_frame(self, params: dict) -> None:
        """A frame from Chromium, of the shown page."""
        loop = asyncio.get_running_loop()
        now = loop.time()
        if self.mode == "economy":
            # A sample: the one frame its screencast is started for.
            waiter = self._sample_waiter
            if waiter is not None and not waiter.done():
                waiter.set_result(self._deliver(params))
            return
        self.pending.append(params.get("sessionId"))
        if self._expecting:
            self._expecting = False
            self.lag += (min(now - self.released_at, 1.0) - self.lag) * 0.25
        # This frame is the page as it is. Chromium sends nothing more until it is acked below its limit.
        self.skipped = len(self.pending) >= HELD_FRAMES
        if self._settle_timer is not None:
            self._settle_timer.cancel()
            self._settle_timer = None
        self._deliver(params)
        self.pump()
        recent = self._recent
        recent.append(now)
        while recent[0] < now - ECONOMY_WINDOW:
            recent.popleft()
        if (ECONOMY_FPS > 0 and not self._entering and len(recent) >= ECONOMY_BUSY
                and now - recent[0] > ECONOMY_WINDOW * 0.75 and now - self.input_at > ATTEND):
            self._entering = True
            asyncio.ensure_future(self._enter_economy())

    def _deliver(self, params: dict) -> Frame:
        self.seq += 1
        self.frame = frame = Frame(params["data"], params.get("metadata") or {}, self.seq)
        for client in self.clients:
            if client.visible:
                client.offer(frame)
        return frame

    def pump(self) -> None:
        """Let Chromium send its next frame: when a viewer can take one, and no sooner than the frame rate allows.

        Chromium encodes a frame only while fewer than three of its frames are
        unacked, so an ack held back is a frame not encoded. A frame it skips
        meanwhile is not sent later by itself: _settle asks for it.
        """
        if self._pump_timer is not None:
            self._pump_timer.cancel()
            self._pump_timer = None
        if not self.pending or not self.casting:
            return
        loop = asyncio.get_running_loop()
        now = loop.time()
        if not any(client.visible and client.ready(now) for client in self.clients):
            # Every viewer still has a frame to draw. The first that says it has calls this again.
            self._pump_timer = loop.call_later(ACK_TIMEOUT, self.pump)
            return
        wait = self.released_at + FRAME_INTERVAL - now
        if wait > 0.002:
            self._pump_timer = loop.call_later(wait, self.pump)
            return
        self.released_at = now
        self._expecting = True
        self.cdp.post("Page.screencastFrameAck", {"sessionId": self.pending.popleft()})
        if self.skipped and self._settle_timer is None:
            wait = min(max(self.lag * 3, SETTLE_MIN), SETTLE_MAX)
            self._settle_timer = loop.call_later(wait, self._settle)
        if self.pending:
            self._pump_timer = loop.call_later(FRAME_INTERVAL, self.pump)

    def _settle(self) -> None:
        """Chromium was free to send a frame and sent none: the page stopped changing while it was
        held, so what the viewers have may not be how it ended. Ask for the picture as it is."""
        self._settle_timer = None
        if self.skipped and self.casting:
            self.skipped = False
            asyncio.ensure_future(self.recast())

    def touched(self) -> None:
        """A person did something in the window: it gets every frame again."""
        self.input_at = asyncio.get_running_loop().time()
        if self.mode == "economy":
            asyncio.ensure_future(self._leave_economy())

    async def _enter_economy(self) -> None:
        try:
            async with self._cast_lock:
                loop = asyncio.get_running_loop()
                if self.mode != "live" or not self.casting or loop.time() - self.input_at <= ATTEND:
                    return
                await self._stop()
                self.mode = "economy"
                self._sampler = asyncio.ensure_future(self._sample_loop())
        finally:
            self._entering = False

    async def _leave_economy(self) -> None:
        async with self._cast_lock:
            if self.mode != "economy":
                return
            self.mode = "live"
            self._recent.clear()
            await self._sync()

    async def _sample_loop(self) -> None:
        """Economy: the page's picture a few times a second, while it keeps changing and nobody touches it."""
        loop = asyncio.get_running_loop()
        last = None
        still = 0
        while self.mode == "economy":
            started = loop.time()
            if not any(client.visible and client.ready(started) for client in self.clients):
                await asyncio.sleep(0.05)  # nobody has drawn the last one yet
                continue
            async with self._cast_lock:
                if self.mode != "economy" or not self.watched:
                    return
                frame = await self._sample()
            took = loop.time() - started
            if frame is not None:
                still = still + 1 if frame.data == last else 0
                last = frame.data
                if still >= ECONOMY_STILL:
                    # It stopped moving: a screencast of a page that does not change costs nothing.
                    asyncio.ensure_future(self._leave_economy())
                    return
            await asyncio.sleep(max(1.0 / ECONOMY_FPS, took / ECONOMY_SHARE) - took)

    async def _sample(self) -> "Frame | None":
        """One frame: a screencast started, its first frame taken, stopped (the cast lock is held)."""
        self._sample_waiter = waiter = asyncio.get_running_loop().create_future()
        self.casting = True
        try:
            await self.cdp.send("Page.startScreencast", self._cast_params())
            return await asyncio.wait_for(waiter, 1.0)
        except Exception:
            return None  # the page is busy, or going away: the next sample, or the window's end, says which
        finally:
            self.casting = False
            self._sample_waiter = None
            try:
                await self.cdp.send("Page.stopScreencast")
            except Exception:
                pass

    def scrolled(self) -> None:
        """A wheel turned: above 1x, capture at CSS size until it rests."""
        if not MOTION or self.dpr <= 1.0 or not self.casting:
            return
        loop = asyncio.get_running_loop()
        if self._motion_timer is not None:
            self._motion_timer.cancel()
        self._motion_timer = loop.call_later(MOTION_REST, self._rest)
        if not self.motion:
            self.motion = True
            asyncio.ensure_future(self.recast())

    def _rest(self) -> None:
        self._motion_timer = None
        if self.motion:
            self.motion = False
            asyncio.ensure_future(self.recast())

    # --- pages -------------------------------------------------------------------

    def add_tab(self, page, cdp, opener=None) -> None:
        """*page* is one of the window's tabs from now on, the last; not shown yet."""
        self.cdps[page] = cdp
        if page not in self.pages:
            self.pages.append(page)
        if opener is not None and opener in self.pages:
            self.popups[page] = opener

    async def show(self, page, cdp=None, opener=None) -> None:
        """Screencast *page*, adding it as the last tab if it is new (*opener*: the page whose link opened it)."""
        if cdp is not None or page not in self.pages:
            self.add_tab(page, cdp if cdp is not None else self.cdps[page], opener)
        if self.page is page:
            return
        await self.release_inputs()
        async with self._cast_lock:
            if self.page is page or page not in self.pages:
                return
            if self.casting:
                await self._stop()
            self.shown = page
            await self._display()
        self.publish_crash()
        self.manager.arrange_later()  # the page it covers is watched by nobody now
        await self.publish_nav()

    @staticmethod
    def neighbour(tabs: list, page):
        """The tab shown when *page*, the shown one, closes: the next to its right, else to its left."""
        index = tabs.index(page)
        if index + 1 < len(tabs):
            return tabs[index + 1]
        return tabs[index - 1] if index > 0 else None

    async def drop(self, page) -> bool:
        """Remove a closed page; when it was shown, its neighbour is. True when none are left."""
        if page not in self.pages:
            return not self.pages
        async with self._cast_lock:
            shown = self.page is page
            successor = self.neighbour(self.pages, page) if shown else None
            if shown:
                # Its screencast and whatever was held down in it went with it.
                self.casting = False
                self._cancel_frame_timers()
                self.pending.clear()
                self.pressed_keys.clear()
                self.raw_keys.clear()
                self.pressed_buttons.clear()
                self.composing = False
            self.pages.remove(page)
            self.cdps.pop(page, None)
            self._ids.pop(page, None)
            self._tab_info.pop(page, None)
            self._fresh.discard(page)
            self._sent_to.pop(page, None)
            self.crashed.pop(page, None)
            self.popups.pop(page, None)
            for popup, opener in self.popups.items():
                if opener is page:
                    self.popups[popup] = None
            self.close_dialog(page)
            self.close_chooser(page)
            self.close_select(page)
            if not self.pages:
                return True
            if shown:
                self.shown = successor
                await self._display()
        if shown:
            self.publish_crash()
            await self.publish_nav()
        else:
            self.publish_tabs()
        return False

    def tab(self, tab_id) -> "object | None":
        """The tab with that id, or None."""
        return next((page for page in self.pages if tab_id is not None and self._ids.get(page) == tab_id), None)

    async def switch_tab(self, tab_id) -> None:
        page = self.tab(tab_id)
        if page is not None:
            await self.show(page)

    async def close_tab(self, tab_id) -> None:
        """Close a tab. A window always has one: closing its last opens a blank one first."""
        page = self.tab(tab_id)
        if page is None:
            return
        if len(self.pages) == 1:
            await self.manager.open_tab(self)
            if len(self.pages) == 1:
                return  # none could be opened: the window keeps the one it has
        await page.close()  # the rest follows from its close event (BrowserManager._on_page_closed)

    def publish_tabs(self) -> None:
        """Tell the viewers the window's tabs, in the order they were opened, and which is shown."""
        tabs = []
        for page in self.pages:
            tab_id = self._ids.get(page)
            if tab_id is None:
                continue  # not read yet: said once it is
            title, url = self._tab_info.get(page, ("", ""))
            tabs.append({"id": tab_id, "url": url, "title": title})
        if not tabs:
            return
        message = json.dumps({"type": "tabs", "tabs": tabs, "active": self._ids.get(self.page)})
        if message == self.last_tabs:
            return
        self.last_tabs = message
        self.say_new(message)

    async def refresh_tab(self, page) -> None:
        """A tab not shown went somewhere, loaded, or may have changed its title: read it again."""
        if page is self.page:
            return  # the shown one is publish_nav's
        info = await self._target_info(page)
        if info is None or page not in self.pages or page is self.page:
            return
        title, url = info[0] or "", info[1] or ""
        self._tab_info[page] = ("" if url.startswith("about:") else title, url)
        self.publish_tabs()

    async def _display(self) -> None:
        """The shown page changed (the cast lock is held)."""
        self.set_cursor("default")
        self.close_select()
        if self.mode == "economy":
            self.mode = "live"
        self._recent.clear()
        if not self.watched:
            try:
                await self.apply_metrics()  # nobody watches, but the page is laid out for the window's size
            except Exception as exc:
                _log(f"screencast switch error: {exc}")
        await self._sync()

    def open(self, url: str, page=None) -> None:
        """Send a new window's page (or a new tab: *page*, default the shown one) to its first address, without
        waiting for it."""
        if not url or url == "about:blank":
            self.nav_changed()
            return
        page = self.page if page is None else page
        cdp = self.cdps[page]
        self._fresh.add(page)
        self._sent_to[page] = url

        async def first() -> None:
            try:
                await cdp.send("Page.navigate", {"url": url})
            except Exception as exc:
                _log(f"first navigation error: {exc}")
            # The blank page a window starts on is nowhere to go back to. Whether
            # Chromium kept it in the history depended on timing; now it never does.
            try:
                await self.cdp_soon("Page.resetNavigationHistory", cdp)
            except Exception as exc:
                _log(f"history reset error: {exc}")
            self._fresh.discard(page)
            self.nav_changed()

        asyncio.ensure_future(first())
        self.nav_changed()

    async def cdp_soon(self, method: str, cdp=None):
        """A CDP call on the shown page, asked again for a moment when it fails.

        Right after a navigation the page can be between two renderers, and
        Chromium answers "Not attached to an active page". v1 gave up at once,
        so its back and forward flags were sometimes wrong until the next
        navigation.
        """
        delay = 0.05
        while True:
            try:
                return await (cdp or self.cdp).send(method)
            except Exception:
                if delay > 0.4:
                    raise
                await asyncio.sleep(delay)
                delay *= 2

    async def _target_info(self, page=None) -> "tuple | None":
        """(title, url) of *page* (default: the shown one), as Chromium has them; its tab id is kept."""
        page = self.page if page is None else page
        try:
            info = (await self.cdps[page].send("Target.getTargetInfo"))["targetInfo"]
        except Exception:
            return None
        if info.get("targetId") and page in self.pages:
            self._ids[page] = info["targetId"]
        return info.get("title"), info.get("url")

    def follow(self) -> None:
        """While anyone views the window, send its page's title and address when they change by themselves."""
        if self._following is None or self._following.done():
            self._following = asyncio.ensure_future(self._follow())

    async def _follow(self) -> None:
        while self.watched:
            await asyncio.sleep(FOLLOW_EVERY)
            await self.follow_page()

    async def follow_page(self) -> None:
        info = await self._target_info()
        if info is not None and info != self._nav_info:
            await self.publish_nav()
        for page in list(self.pages):
            if page is not self.page:
                await self.refresh_tab(page)  # a tab behind changes its title too (a count of new mail)

    def say_loading(self) -> None:
        """The page started loading: said at once, from what is known, so the window shows it without a round trip."""
        try:
            nav = json.loads(self.last_nav) if self.last_nav else None
        except ValueError:
            nav = None
        if not nav or nav.get("loading"):
            return
        nav["loading"] = True
        self.last_nav = json.dumps(nav)
        self.broadcast(self.last_nav)

    def nav_changed(self) -> None:
        """The page went somewhere, or started or stopped loading: say so, once for however many events say it."""
        if self._nav_task is None or self._nav_task.done():
            self._nav_task = asyncio.ensure_future(self._publish_latest())
        else:
            self._nav_again = True

    async def _publish_latest(self) -> None:
        while True:
            self._nav_again = False
            await self.publish_nav()
            if not self._nav_again:
                return

    async def publish_nav(self) -> None:
        # One at a time, so the state kept for replay is the newest one read.
        async with self._nav_lock:
            if not self.pages:
                return
            page = self.page
            # Read before the history: a change between the two is then seen by the next follow_page.
            self._nav_info = info = await self._target_info(page)
            title, url = (info[0] or "", info[1] or "") if info else ("", "")
            can_go_back = can_go_forward = False
            try:
                history = await self.cdp_soon("Page.getNavigationHistory", self.cdps.get(page))
                index = history["currentIndex"]
                entries = history["entries"]
                can_go_back = index > 0 and page not in self._fresh
                can_go_forward = index < len(entries) - 1
                # The address asked for, also when it could not be reached: Chromium's error
                # page has an address of its own, which is nobody's to read.
                url = entries[index].get("url") or url
            except Exception as exc:
                _log(f"history error: {exc}")
            if url.startswith("about:"):
                title = ""
            if page in self.pages:
                self._tab_info[page] = (title, url)
            message = json.dumps({
                "type": "nav",
                "url": url,
                "title": title,
                # A page a link opened has nowhere to go back to but the page it was opened from.
                "canGoBack": can_go_back or self._closes_on_back(page),
                "canGoForward": can_go_forward,
                "loading": self.manager.is_loading(page),
            })
            if message != self.last_nav:
                self.last_nav = message
                self.broadcast(message)
            self.publish_tabs()

    def _closes_on_back(self, page) -> bool:
        """Whether back, with no history behind, closes *page*: a page a link opened, not the window's last tab."""
        return page in self.popups and len(self.pages) > 1

    async def back(self) -> None:
        history = await self.cdp.send("Page.getNavigationHistory")
        index = history["currentIndex"]
        if index > 0 and not self.fresh:
            await self.cdp.send("Page.navigateToHistoryEntry", {"entryId": history["entries"][index - 1]["id"]})
        elif self._closes_on_back(self.page):
            popup = self.page
            opener = self.popups.get(popup)
            if opener in self.pages:
                await self.show(opener)  # back where the link was, not to the tab beside it
            await popup.close()  # the rest follows from its close event (BrowserManager._on_page_closed)

    async def forward(self) -> None:
        history = await self.cdp.send("Page.getNavigationHistory")
        index = history["currentIndex"]
        if index < len(history["entries"]) - 1:
            await self.cdp.send("Page.navigateToHistoryEntry", {"entryId": history["entries"][index + 1]["id"]})

    def set_cursor(self, value: str) -> None:
        if value == self.cursor:
            return
        self.cursor = value
        self.broadcast(json.dumps({"type": "cursor", "value": value}))

    # --- dialogs -------------------------------------------------------------------

    def open_dialog(self, page, dialog) -> None:
        """The shown page stopped at alert(), confirm(), prompt() or a beforeunload question: ask the viewers."""
        self._dialogs += 1
        payload = json.dumps({
            "type": "dialog",
            "id": self._dialogs,
            "kind": str(dialog.type),
            "message": str(dialog.message or "")[:MAX_DIALOG_TEXT],
            "value": str(dialog.default_value or "")[:MAX_DIALOG_TEXT],
        })
        self.dialog = _Dialog(self._dialogs, page, dialog, payload)
        self.broadcast(payload)

    def close_dialog(self, page=None) -> "_Dialog | None":
        """The dialog was answered (by anyone) or went with its page."""
        held = self.dialog
        if held is None or (page is not None and held.page is not page):
            return None
        self.dialog = None
        self.broadcast(json.dumps({"type": "dialog", "id": held.number, "closed": True}))
        return held

    async def answer_dialog(self, number, accept: bool, text: "str | None" = None) -> None:
        held = self.dialog
        if held is None or held.number != number:
            return
        self.close_dialog()
        try:
            if not accept:
                await held.dialog.dismiss()
            elif text is not None and held.dialog.type == "prompt":
                await held.dialog.accept(str(text))
            else:
                await held.dialog.accept()
        except Exception:
            pass  # an agent answered it first, or its page is gone

    # --- a drop-down of the page's ---------------------------------------------------

    async def open_select(self, page, frame, value: dict) -> None:
        """The shown page's <select> was pressed. Its list is drawn by Chromium outside the page, where a
        screencast does not reach: the viewers are given its options and where it is, and draw it themselves."""
        try:
            options = [
                {"label": str(each.get("label", ""))[:MAX_OPTION], "disabled": bool(each.get("disabled")),
                 "group": str(each.get("group") or "")[:MAX_OPTION]}
                for each in value["options"][:MAX_OPTIONS]
            ]
            rect = {key: max(float(value[key]), 0.0) if key in ("width", "height") else float(value[key])
                    for key in ("x", "y", "width", "height")}
            selected = int(value["selected"])
            script_id = int(value["id"])
        except (KeyError, TypeError, ValueError, AttributeError):
            return
        if frame is not page.main_frame:
            # A frame's own coordinates start at its own corner: the page's start at the page's.
            try:
                owner = await asyncio.wait_for(frame.frame_element(), _PAGE_TIMEOUT)
                box = await asyncio.wait_for(owner.bounding_box(), _PAGE_TIMEOUT)
            except Exception:
                box = None
            if box is None:
                return
            rect["x"] += box["x"]
            rect["y"] += box["y"]
        if self.shown is not page or self.agent_state() == "driving":
            return
        self.close_select()
        self._selects += 1
        payload = json.dumps({"type": "select", "id": self._selects, **rect, "selected": selected, "options": options})
        self.select = _Select(self._selects, script_id, page, frame, payload, len(options))
        for client in self.clients:
            if client.version >= 2:
                client.say(payload)

    def close_select(self, page=None) -> None:
        """Its list is no longer open (chosen from, opened again, or its page went): say so."""
        held = self.select
        if held is None or (page is not None and held.page is not page):
            return
        self.select = None
        self.broadcast(json.dumps({"type": "select", "id": held.number, "closed": True}))

    async def choose_select(self, msg: dict) -> None:
        """A viewer's answer: the option it chose, or none (it dismissed the list)."""
        held = self.select
        if held is None or held.number != msg.get("id"):
            return
        self.close_select()
        index = msg.get("index")
        if not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < held.count:
            return  # dismissed: the page keeps its value
        try:
            await asyncio.wait_for(held.frame.evaluate("([id, index]) => __gcdPickSelect(id, index)", [held.script_id, index]), _PAGE_TIMEOUT)
        except Exception as exc:
            _log(f"select answer error: {exc}")

    # --- a file for the page -------------------------------------------------------

    def open_chooser(self, page, chooser, accept: str) -> None:
        """The shown page's file field was clicked: ask the viewers for a file of theirs."""
        self.close_chooser()
        self._choosers += 1
        payload = json.dumps({
            "type": "file", "id": self._choosers, "multiple": bool(chooser.is_multiple()), "accept": accept[:MAX_LINK],
        })
        self.chooser = _Chooser(self._choosers, page, chooser, payload)
        for client in self.clients:
            if client.version >= 2:
                client.say(payload)

    def close_chooser(self, page=None) -> "_Chooser | None":
        """Its request is no longer open (answered, asked again, or its page went): say so. Returns it."""
        held = self.chooser
        if held is None or (page is not None and held.page is not page):
            return None
        self.chooser = None
        self.broadcast(json.dumps({"type": "file", "id": held.number, "closed": True}))
        return held

    async def begin_upload(self, client: Client, msg: dict) -> None:
        """A viewer's answer to the page's request: the files it will send, or none (it chose not to)."""
        self.end_upload(client)
        held = self.chooser
        if held is None or held.number != msg.get("id"):
            return
        try:
            files = [(str(each["name"]), int(each["size"])) for each in (msg.get("files") or [])]
        except (KeyError, TypeError, ValueError):
            return
        self.close_chooser()
        if not files:
            return  # the page is told nothing, as when a file dialog is cancelled
        if len(files) > MAX_UPLOAD_FILES or any(size < 0 for _, size in files) or sum(size for _, size in files) > MAX_UPLOAD:
            client.say(json.dumps({"type": "upload", "id": held.number, "state": "failed", "reason": "too large"}))
            return
        upload = _Upload(held, files)
        try:
            upload.begin()
        except OSError as exc:
            _log(f"upload error: {exc}")
            upload.abandon()
            client.say(json.dumps({"type": "upload", "id": held.number, "state": "failed", "reason": "not kept"}))
            return
        client.upload = upload
        if upload.done:
            await self._give(client)

    async def feed_upload(self, client: Client, data: bytes) -> None:
        upload = client.upload
        if upload is None:
            return
        try:
            upload.feed(data)
        except OSError as exc:
            _log(f"upload error: {exc}")
            self.end_upload(client)
            client.say(json.dumps({"type": "upload", "id": upload.held.number, "state": "failed", "reason": "not kept"}))
            return
        if upload.done:
            await self._give(client)

    async def _give(self, client: Client) -> None:
        """Every byte is here: hand the files to the page's field."""
        upload, client.upload = client.upload, None
        number = upload.held.number
        try:
            await asyncio.wait_for(upload.held.chooser.set_files(upload.paths), _PAGE_TIMEOUT)
        except Exception as exc:  # the page went, or took another turn, while the files were coming
            _log(f"upload not given: {exc}")
            upload.abandon()
            client.say(json.dumps({"type": "upload", "id": number, "state": "failed", "reason": "page gone"}))
            return
        client.say(json.dumps({"type": "upload", "id": number, "state": "done"}))

    def end_upload(self, client: Client) -> None:
        """Whatever the client was sending is dropped: it left, or started over."""
        upload, client.upload = client.upload, None
        if upload is not None:
            upload.abandon()

    # --- input ---------------------------------------------------------------------

    async def release_inputs(self) -> None:
        if not self.pages:
            return
        page, cdp = self.page, self.cdp
        for event in list(self.raw_keys.values()):
            try:
                await cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", **event})
            except Exception:
                pass
        for key in list(self.pressed_keys):
            try:
                await page.keyboard.up(key)
            except Exception:
                pass
        for button in list(self.pressed_buttons):
            try:
                await page.mouse.up(button=button)
            except Exception:
                pass
        if self.composing:
            try:
                await cdp.send("Input.imeSetComposition", {"text": "", "selectionStart": 0, "selectionEnd": 0})
            except Exception:
                pass
        self.raw_keys.clear()
        self.pressed_keys.clear()
        self.pressed_buttons.clear()
        self.composing = False

    def close(self) -> None:
        """Stop everything the window had running; its pages are the manager's to close."""
        self._cancel_frame_timers()
        if self._cast_retry is not None:
            self._cast_retry.cancel()
            self._cast_retry = None
        if self._motion_timer is not None:
            self._motion_timer.cancel()
            self._motion_timer = None
        if self._agent_timer is not None:
            self._agent_timer.cancel()
            self._agent_timer = None
        for task in (self._following, self._nav_task, self._sampler):
            if task is not None:
                task.cancel()
        self.casting = False
        self.mode = "off"


class BrowserManager:
    def __init__(self):
        self._sessions: "dict[str, BrowserSession]" = {}
        self._playwright = None
        self._context = None
        self.dpr = 1.0
        self._lock = asyncio.Lock()
        self._page_cdp: dict = {}        # every known page -> its CDP connection
        self._targets: dict = {}         # CDP targetId -> page
        self._loading: set = set()       # pages whose main frame is loading
        self._front: dict = {}           # page -> whether its window is in front (not minimized)
        self._windows: dict = {}         # page -> Chromium's window id
        self._place_lock = asyncio.Lock()
        self._arrange_timer: "asyncio.TimerHandle | None" = None
        self._keeper: "asyncio.Task | None" = None
        self._parked: "dict[str, str]" = {}  # windows closed for idleness -> where they were
        self.agents = 0                  # CDP connections agents have open
        self.agent_at = 0.0              # when an agent's command was last passed on, or answered
        self.agent_busy = 0              # agent connections waiting for an answer
        self._attend_timer: "asyncio.TimerHandle | None" = None
        self._agent_gone = 0.0           # seconds, in ticks, an agent's own pages have waited with no agent
        self.holder: "str | None" = None  # the window whose person has taken control from the agent
        self.on_browser_gone = None      # called when Chromium has exited (the MCP server goes with it)
        self._hold_timer: "asyncio.TimerHandle | None" = None
        # Runs out when a person holds control and no agent has been connected for a while.
        self._lapse_timer: "asyncio.TimerHandle | None" = None
        self.unassigned_pages: list = []  # agent tabs no window has shown yet
        self.last_agent_target: "str | None" = None
        self._last_agent_session: "str | None" = None
        self.last_connected_session: "str | None" = None
        self.last_input_session: "str | None" = None
        self._crashes: deque = deque()   # when crashed pages were last reopened by themselves (CRASH_WINDOW)
        self._reopening: set = set()     # crashed pages being replaced now

    def get(self, session_id: str) -> "BrowserSession | None":
        return self._sessions.get(session_id)

    def session_for_page(self, page) -> "BrowserSession | None":
        for session in self._sessions.values():
            if page in session.pages:
                return session
        return None

    def session_for_target(self, target_id: "str | None") -> "BrowserSession | None":
        page = self._targets.get(target_id)
        return self.session_for_page(page) if page is not None else None

    def is_loading(self, page) -> bool:
        return page in self._loading

    def debug_endpoint(self) -> "tuple[int, str] | None":
        """(port, browser WebSocket path) of the running Chromium, or None before launch."""
        if self._context is None:
            return None
        return read_devtools_port(_profile_dir(SHARED_PROFILE))

    async def spawn(self, session_id: str, url: str, dpr: float = 1.0,
                    viewport: "dict | None" = None) -> BrowserSession:
        async with self._lock:
            if session_id in self._sessions:
                return self._sessions[session_id]
            page = None
            adopted = False
            if self._context is not None and self.agents and self.unassigned_pages:
                # An agent is at work with nobody watching: the window opens on what it is doing.
                last = self._targets.get(self.last_agent_target)
                page = last if last in self.unassigned_pages else self.unassigned_pages[0]
                self.unassigned_pages.remove(page)
                adopted = True
            elif self._context is not None:
                try:
                    page = await self._context.new_page()
                except Exception as exc:
                    # Chromium died and its close event has not reached us yet
                    # (a client reconnects the moment its window is closed).
                    _log(f"Chromium is gone ({exc}); starting a new one")
                    await self._on_context_closed(self._context)
            if self._context is None:
                await self._launch(dpr)
                page = self._context.pages[0] if self._context.pages else await self._context.new_page()
            cdp = await self._track(page)
            session = BrowserSession(session_id, self, page, cdp)
            if viewport:
                session.viewport = dict(viewport)
            self._sessions[session_id] = session
            # A window closed for idleness comes back where it was, not where it first opened.
            url = self._parked.pop(session_id, None) or url
        try:
            await session.apply_metrics()
        except Exception as exc:
            _log(f"metrics error: {exc}")
        if adopted:
            # Where the agent has it, not where the window would have started. It is the agent's to drive
            # only if the agent is at it: one that asked nothing for a while left a page a person may use.
            self._last_agent_session = session_id
            if asyncio.get_running_loop().time() - self.agent_at < AGENT_PRESENT:
                session.agent_acted()
            session.nav_changed()
        else:
            # Not waited for: the window shows the page as it loads, as a browser does.
            session.open(url)
        return session

    async def ensure_browser(self) -> None:
        """An agent wants the browser and no window has started it: it is started, at 1x, and the page it
        starts with waits for the agent, and for the first window somebody opens."""
        async with self._lock:
            if self._context is not None:
                return
            await self._launch(1.0)
            for page in list(self._context.pages):
                try:
                    await self._track(page)
                except Exception as exc:
                    _log(f"first page not tracked: {exc}")
                    continue
                self.unassigned_pages.append(page)

    async def _launch(self, dpr: float) -> None:
        if self._playwright is None:
            # Imported lazily: the driver process starts only when a window is opened.
            from playwright.async_api import async_playwright

            self._playwright = await async_playwright().start()
        profile = _profile_dir(SHARED_PROFILE)
        # This daemon runs the machine's only Chromium, so a lock left in the
        # profile is stale: from a crash, or written under the hostname the
        # machine had before it was restored from a snapshot, which Chromium
        # would refuse as "in use on another computer".
        for stale in glob.glob(os.path.join(profile, "Singleton*")):
            try:
                os.unlink(stale)
            except OSError:
                pass
        set_render_rate(profile, RENDER_FPS)
        _clear_uploads()  # what the Chromium before this one was given
        options = {}
        executable = chromium_executable()
        if executable:
            options["executable_path"] = executable
        context = await self._playwright.chromium.launch_persistent_context(
            profile,
            headless=_env_bool("BROWSER_HEADLESS", True),
            args=[
                *CHROMIUM_ARGS,
                *(SAVER_ARGS if RENDER_FPS <= 30 else ()),
                f"--force-device-scale-factor={dpr}",
                # Loopback only; agents reach it through cdp_forwarder.py, the daemon through cdp.py.
                "--remote-debugging-port=0",
            ],
            # Device metrics (size + pixel density) are set per client via CDP.
            no_viewport=True,
            # navigator.clipboard is how copy/paste is bridged (see _copy / _paste).
            permissions=["clipboard-read", "clipboard-write"],
            timeout=float(os.environ.get("BROWSER_LAUNCH_TIMEOUT_MS", "60000")),
            **options,
        )
        self._context = context
        self.dpr = dpr
        context.on("page", lambda page: asyncio.ensure_future(self._adopt(page)))
        context.on("close", lambda: asyncio.ensure_future(self._on_context_closed(context)))
        try:
            await context.expose_binding(_BINDING, self._on_report)
            await context.add_init_script(PAGE_SCRIPT)
        except Exception as exc:  # windows work without it; the cursor stays an arrow
            _log(f"page script not installed: {exc}")
        if self._keeper is None or self._keeper.done():
            self._keeper = asyncio.ensure_future(self._keep())

    async def _target_id(self, page) -> str:
        probe = await self._context.new_cdp_session(page)
        try:
            return (await probe.send("Target.getTargetInfo"))["targetInfo"]["targetId"]
        finally:
            try:
                await probe.detach()
            except Exception:
                pass

    async def _open_cdp(self, target_id: str):
        """The daemon's own connection to a page (cdp.py)."""
        endpoint = self.debug_endpoint()
        delay = 0.05
        while endpoint is None and delay < 2:  # Chromium writes its port as it starts
            await asyncio.sleep(delay)
            delay *= 2
            endpoint = self.debug_endpoint()
        if endpoint is None:
            raise RuntimeError("Chromium's debugging port is not known")
        return await Cdp.connect(endpoint[0], target_id)

    async def _track(self, page):
        """Connect to *page* and register its handlers (once per page)."""
        if page in self._page_cdp:
            return self._page_cdp[page]
        target_id = await self._target_id(page)
        cdp = await self._open_cdp(target_id)
        self._page_cdp[page] = cdp
        self._targets[target_id] = page
        self._front[page] = True
        cdp.on("Page.screencastFrame", lambda params: self._on_frame(page, params))
        cdp.on("Page.frameStartedLoading", lambda params: self._on_loading(page, params.get("frameId") == target_id, True))
        cdp.on("Page.frameStoppedLoading", lambda params: self._on_loading(page, params.get("frameId") == target_id, False))
        cdp.on("Page.frameNavigated", lambda params: self._on_nav(page, not (params.get("frame") or {}).get("parentId")))
        cdp.on("Page.navigatedWithinDocument", lambda params: self._on_nav(page, params.get("frameId") == target_id))
        cdp.on("Page.javascriptDialogClosed", lambda params: self._on_dialog_closed(page))
        try:
            await cdp.send("Page.enable")
        except Exception as exc:
            _log(f"page events not enabled: {exc}")
        page.on("close", lambda *_: asyncio.ensure_future(self._on_page_closed(page)))
        page.on("dialog", lambda dialog: self._on_dialog(page, dialog))
        page.on("download", lambda download: asyncio.ensure_future(self._on_download(page, download)))
        page.on("filechooser", lambda chooser: asyncio.ensure_future(self._on_file_chooser(page, chooser)))
        page.on("crash", lambda *_: self._on_page_crashed(page))
        return cdp

    async def _adopt(self, page) -> None:
        """A page opened after launch: a popup joins its opener's window, an
        agent tab the window the agent last acted in; others wait unassigned."""
        async with self._lock:
            if self._context is None or self.session_for_page(page) is not None:
                return  # a window's own page (spawn holds the lock while creating it)
            try:
                cdp = await self._track(page)
                opener = await page.opener()
            except Exception:
                return  # closed already
            owner = self.session_for_page(opener) if opener is not None else None
            if owner is None:
                opener = None
                owner = self._sessions.get(self._last_agent_session)
            if owner is None:
                self.unassigned_pages.append(page)
                self.arrange_later()
                return
        await owner.show(page, cdp, opener)

    async def open_tab(self, session: BrowserSession, url: str = "") -> None:
        """A person opened a tab in *session*'s window: a new page, its last tab, shown, at *url* if given."""
        async with self._lock:
            # Held while the page is made, so _adopt finds it is this window's and not a tab to place.
            if self._context is None or self._sessions.get(session.session_id) is not session:
                return
            try:
                page = await self._context.new_page()
            except Exception as exc:
                _log(f"new tab error: {exc}")
                return
            try:
                cdp = await self._track(page)
            except Exception as exc:
                _log(f"new tab not tracked: {exc}")
                await _quietly(page.close())
                return
            session.add_tab(page, cdp)
        await session.show(page)
        if session.page is page:
            session.open(url)

    # --- a page whose renderer died ----------------------------------------------------

    def _on_page_crashed(self, page) -> None:
        """*page*'s renderer died. Chromium keeps the tab, but through Playwright the page is dead for good
        ("Target crashed"), even once Chromium reloads it: it is replaced by a new one (reopen), by itself
        if pages have not been crashing over and over, else when its window's person reloads it."""
        session = self.session_for_page(page)
        _log(f"a page crashed (its renderer died){' in window ' + session.session_id if session else ''}")
        if session is None:
            # An agent's tab that no window shows: closed, and the agent opens another.
            if page in self.unassigned_pages:
                self.unassigned_pages.remove(page)
            asyncio.ensure_future(self._close_dead(page))
            return
        loop = asyncio.get_running_loop()
        now = loop.time()
        while self._crashes and now - self._crashes[0] > CRASH_WINDOW:
            self._crashes.popleft()
        if len(self._crashes) >= CRASH_REOPENS:
            _log("pages keep crashing: this one waits for its window's person to reload it")
            session.page_crashed(page, "crashed")
            return
        self._crashes.append(now)
        session.page_crashed(page, "reopening")
        loop.call_later(CRASH_DELAY, lambda: asyncio.ensure_future(self.reopen(session, page)))

    def crash_refusal(self, target_id: "str | None") -> "str | None":
        """What an agent's input to the page *target_id* is answered with while that page is crashed, or None."""
        page = self._targets.get(target_id)
        session = self.session_for_page(page) if page is not None else None
        state = session.crashed.get(page) if session is not None else None
        if state is None:
            return None
        return REOPENING_MESSAGE if state == "reopening" else CRASHED_MESSAGE

    async def reopen(self, session: BrowserSession, page, url: "str | None" = None) -> None:
        """Replace *page*, whose renderer died, by a new page at *url* (default: where it was), in its place
        among the window's tabs and shown if it was; then close the dead one."""
        if (page in self._reopening or page not in session.crashed
                or self._sessions.get(session.session_id) is not session):
            return
        self._reopening.add(page)
        try:
            if url is None:
                url = session.address_of(page)
            session.page_crashed(page, "reopening")
            async with self._lock:
                # Held while the page is made, so _adopt finds it is this window's and not a tab to place.
                if self._context is None or page not in session.pages:
                    return
                fresh = None
                try:
                    fresh = await self._context.new_page()
                    cdp = await self._track(fresh)
                except Exception as exc:
                    _log(f"crashed page not reopened: {exc}")
                    if fresh is not None:
                        await _quietly(fresh.close())
                    session.page_crashed(page, "crashed")
                    return
                session.add_tab_after(page, fresh, cdp)
            if session.page is page:
                await session.show(fresh)
            session.open(url, fresh)
            await self._close_dead(page)
        finally:
            self._reopening.discard(page)

    async def _close_dead(self, page) -> None:
        """Close a page whose renderer died; one that will not close is forgotten all the same."""
        try:
            await asyncio.wait_for(page.close(), CLOSE_WAIT)
        except Exception as exc:
            _log(f"crashed page not closed: {exc!r}")
            await self._on_page_closed(page)

    async def restart(self) -> None:
        """A person asked for a new browser: Chromium is closed, and every window reconnects to a new one, at
        the address its shown page had (its other tabs are not kept)."""
        context = self._context
        if context is None:
            return
        _log("restarting the browser, as a person asked")
        for session in list(self._sessions.values()):
            url = session.address_of(session.page) if session.pages else ""
            if url and not url.startswith("about:"):
                self._parked.pop(session.session_id, None)
                self._parked[session.session_id] = url
        try:
            await asyncio.wait_for(context.close(), CLOSE_WAIT)
        except Exception as exc:
            # A Chromium that will not close is ended: two on one profile would fight over it.
            _log(f"browser not closed ({exc!r}); ending its processes")
            _kill_chromium(_profile_dir(SHARED_PROFILE))
        await self._on_context_closed(context)

    # --- agents ----------------------------------------------------------------------

    def on_agent_action(self, target_id: "str | None") -> None:
        """The forwarder saw an agent command that changes *target_id* (None: a
        browser-level command such as opening a tab)."""
        if target_id:
            self.last_agent_target = target_id
        page = self._targets.get(target_id or self.last_agent_target)
        if page is None:
            return
        session = self.session_for_page(page)
        if session is not None and session.page is page:
            session.agent_acted()  # at once: what a person does there next is not passed on
        asyncio.ensure_future(self._focus(page))

    def on_agent_pointer(self, target_id: "str | None", kind: str, x: float, y: float) -> None:
        """The agent moved, pressed or released its mouse in a page: the window showing it says where."""
        page = self._targets.get(target_id)
        session = self.session_for_page(page) if page is not None else None
        if session is not None and session.page is page and session.clients:
            session.say_new(json.dumps({"type": "pointer", "kind": kind, "x": round(x, 1), "y": round(y, 1)}))

    async def agent_connected(self) -> None:
        """An agent opened a CDP connection: every page is its to look at, so none stays minimized."""
        self.agents += 1
        self.agent_at = asyncio.get_running_loop().time()
        self._forget_lapse_timer()
        self._attend_later()
        for session in self._sessions.values():
            session.idle = 0.0  # an agent that connects for a moment at a time is using the browser too
        await self.arrange()

    def agent_disconnected(self) -> None:
        self.agents = max(0, self.agents - 1)
        if not self.agents:
            self.agent_busy = 0
            for session in self._sessions.values():
                session.agent_at = None  # a window it was using is the person's again
            self.publish_agents()
            self._lapse_later()
        self.arrange_later()

    def agent_attending(self) -> bool:
        """Whether an agent is looking at the pages now: one is connected, and asked something a moment
        ago or is still waiting for an answer."""
        if not self.agents:
            return False
        since = asyncio.get_running_loop().time() - self.agent_at
        return since < AGENT_ATTEND or (self.agent_busy > 0 and since < AGENT_BUSY_MAX)

    def agent_command(self):
        """The forwarder is about to pass on an agent's command. What this returns is awaited first: the
        pages come back from the background, where a page neither draws nor answers a wait."""
        dozing = not self.agent_attending()
        self.agent_at = asyncio.get_running_loop().time()
        self._attend_later()
        return self.arrange() if dozing and BACKGROUND and self.agents else None

    def agent_busy_changed(self, busy: bool) -> None:
        """An agent connection started waiting for answers, or has them all."""
        self.agent_busy = max(0, self.agent_busy + (1 if busy else -1))
        self.agent_at = asyncio.get_running_loop().time()

    def _attend_later(self) -> None:
        if self._attend_timer is None and BACKGROUND:
            loop = asyncio.get_running_loop()
            self._attend_timer = loop.call_later(AGENT_ATTEND + 0.1, self._attend_check)

    def _attend_check(self) -> None:
        self._attend_timer = None
        if self._context is None:
            return
        if self.agent_attending():
            # Look again when its last command will have been a while ago; a wait still unanswered by
            # then is looked at once more after as long.
            loop = asyncio.get_running_loop()
            since = loop.time() - self.agent_at
            wait = AGENT_ATTEND - since if since < AGENT_ATTEND else AGENT_ATTEND
            self._attend_timer = loop.call_later(max(0.02, wait) + 0.01, self._attend_check)
        else:
            asyncio.ensure_future(self.arrange())  # the agent went quiet: nobody is looking

    def preferred_target(self) -> "str | None":
        """The page an agent starts in when it is given every page at once: the one a person is looking
        at, else the one a person last used."""
        watched = [session for session in self._sessions.values() if session.watched]
        session = (max(watched, key=lambda each: each.input_at, default=None)
                   or self._sessions.get(self.last_input_session)
                   or self._sessions.get(self.last_connected_session))
        if session is None:
            return None
        return next((target for target, page in self._targets.items() if page is session.page), None)

    async def _focus(self, page) -> None:
        session = self.session_for_page(page)
        if session is None:
            if page not in self.unassigned_pages:
                return
            session = (self._sessions.get(self._last_agent_session)
                       or self._sessions.get(self.last_connected_session))
            if session is None:
                return
            self.unassigned_pages.remove(page)
            await session.show(page, self._page_cdp[page])
        elif session.page is not page:
            await session.show(page)
        self._last_agent_session = session.session_id
        if session.page is page:
            session.agent_acted()

    # --- a person takes control ------------------------------------------------------

    @property
    def held(self) -> bool:
        """Whether a person has taken control: the forwarder refuses what an agent would change."""
        return self.holder is not None

    async def take_control(self, session: BrowserSession) -> None:
        """The person in *session* takes the browser from the agent, until they hand it back."""
        if self.holder == session.session_id:
            return
        self.holder = session.session_id
        self._forget_hold_timer()
        self.publish_agents()
        self._lapse_later()

    async def hand_back(self, session: "BrowserSession | None" = None) -> None:
        """Control goes back to the agent: the holder says so, or (None) is gone."""
        if self.holder is None or (session is not None and self.holder != session.session_id):
            return
        holder = self._sessions.get(self.holder)
        self.holder = None
        self._forget_hold_timer()
        self._forget_lapse_timer()
        if holder is not None:
            await holder.release_inputs()  # nothing of the person's stays held down under the agent
        self.publish_agents()

    def publish_agents(self) -> None:
        for session in self._sessions.values():
            session.publish_agent()

    def holder_left(self, session: BrowserSession) -> None:
        """The holder's window has no viewer: unless one comes back, control returns to the agent."""
        if self.holder == session.session_id and self._hold_timer is None:
            loop = asyncio.get_running_loop()
            self._hold_timer = loop.call_later(HOLD_GRACE, lambda: asyncio.ensure_future(self.hand_back()))

    def holder_back(self, session: BrowserSession) -> None:
        if self.holder == session.session_id:
            self._forget_hold_timer()

    def _forget_hold_timer(self) -> None:
        if self._hold_timer is not None:
            self._hold_timer.cancel()
            self._hold_timer = None

    def _lapse_later(self) -> None:
        """A hold with no agent connected is a hold on nothing. It outlasts an agent that connects for a
        moment at a time, and ends by itself once none has come back for a while."""
        if self.holder is None or self.agents or self._lapse_timer is not None:
            return

        def lapse() -> None:
            self._lapse_timer = None
            if self.holder is not None and not self.agents:
                asyncio.ensure_future(self.hand_back())

        self._lapse_timer = asyncio.get_running_loop().call_later(AGENT_PRESENT, lapse)

    def _forget_lapse_timer(self) -> None:
        if self._lapse_timer is not None:
            self._lapse_timer.cancel()
            self._lapse_timer = None

    # --- what is in front ------------------------------------------------------------

    def in_front(self, page) -> bool:
        """Whether *page* has to draw: an agent may look at any page; a person sees a watched window's top one."""
        if not BACKGROUND or self.agent_attending():
            return True
        session = self.session_for_page(page)
        return session is not None and session.page is page and session.watched

    async def arrange(self) -> None:
        """Minimize the pages nobody can see, and bring back the ones somebody can.

        A minimized page runs its scripts and timers as before and draws no
        frames, which is most of what an idle page costs.
        """
        for page in list(self._page_cdp):
            async with self._place_lock:
                if page in self._page_cdp and self._front.get(page, True) != self.in_front(page):
                    await self._place(page, self.in_front(page))

    async def bring_forward(self, page) -> None:
        async with self._place_lock:
            if not self._front.get(page, True):
                await self._place(page, True)

    def arrange_later(self) -> None:
        """Not at once: a viewer who looks away often looks back (another tab, a reconnect)."""
        if self._arrange_timer is not None:
            self._arrange_timer.cancel()
        loop = asyncio.get_running_loop()
        self._arrange_timer = loop.call_later(BACKGROUND_AFTER, lambda: asyncio.ensure_future(self.arrange()))

    async def _place(self, page, front: bool) -> None:
        cdp = self._page_cdp.get(page)
        if cdp is None:
            return
        try:
            window = self._windows.get(page)
            if window is None:
                window = self._windows[page] = (await cdp.send("Browser.getWindowForTarget"))["windowId"]
            await cdp.send("Browser.setWindowBounds", {
                "windowId": window, "bounds": {"windowState": "normal" if front else "minimized"},
            })
            self._front[page] = front
        except Exception as exc:
            _log(f"window state error: {exc}")

    # --- idle windows ------------------------------------------------------------------

    async def _keep(self) -> None:
        while self._context is not None:
            await asyncio.sleep(TICK)
            try:
                await self.tick(TICK)
            except Exception as exc:
                _log(f"housekeeping error: {exc!r}")

    async def tick(self, seconds: float) -> None:
        """Close the windows nobody has been connected to for IDLE_EXIT, and Chromium after the last."""
        if IDLE_EXIT <= 0 or self._context is None:
            return
        for session in list(self._sessions.values()):
            if session.clients or self.agents:
                session.idle = 0.0
                continue
            session.idle += seconds
            if session.idle >= IDLE_EXIT:
                await self.park(session)
        if self._sessions or self.agents:
            self._agent_gone = 0.0
            return
        # Pages an agent opened by itself wait for it as long as a window waits for its viewer.
        self._agent_gone += seconds
        if not self.unassigned_pages or self._agent_gone >= IDLE_EXIT:
            _log("no window is in use: Chromium exits until one is opened")
            await self.close()

    async def park(self, session: BrowserSession) -> None:
        """Close a window nobody uses, keeping where it was for whoever opens it next."""
        info = await session._target_info()
        url = (info[1] if info else "") or ""
        try:
            url = json.loads(session.last_nav or "{}").get("url") or url
        except ValueError:
            pass
        if url and not url.startswith("about:"):
            self._parked.pop(session.session_id, None)
            self._parked[session.session_id] = url
            while len(self._parked) > MAX_PARKED:
                del self._parked[next(iter(self._parked))]
        await self.remove(session.session_id)

    # --- endings -----------------------------------------------------------------------

    async def remove(self, session_id: str) -> None:
        session = self._sessions.pop(session_id, None)
        if session is None:
            return
        session.close()
        if self.holder == session_id:
            # The window of the person who took control is gone: so is their hold.
            self.holder = None
            self._forget_hold_timer()
            self._forget_lapse_timer()
            self.publish_agents()
        for client in list(session.clients):
            client.stop()
            try:
                await client.websocket.close()
            except Exception:
                pass
        for page in list(session.pages):
            try:
                await page.close()
            except Exception:
                pass

    async def _on_page_closed(self, page) -> None:
        cdp = self._page_cdp.pop(page, None)
        for target_id, known in list(self._targets.items()):
            if known is page:
                del self._targets[target_id]
        self._loading.discard(page)
        self._front.pop(page, None)
        self._windows.pop(page, None)
        if page in self.unassigned_pages:
            self.unassigned_pages.remove(page)
        if cdp is not None:
            await cdp.close()
        session = self.session_for_page(page)
        if session is not None and await session.drop(page):
            # Its client reconnects and gets a new page.
            await self.remove(session.session_id)

    async def _forget_pages(self) -> None:
        cdps = list(self._page_cdp.values())
        self._page_cdp.clear()
        self._targets.clear()
        self._loading.clear()
        self._front.clear()
        self._windows.clear()
        self.unassigned_pages.clear()
        for cdp in cdps:
            await cdp.close()

    def _browser_gone(self) -> None:
        if self.on_browser_gone is not None:
            try:
                self.on_browser_gone()
            except Exception as exc:
                _log(f"on_browser_gone failed: {exc!r}")

    async def _on_context_closed(self, context) -> None:
        """Chromium exited: forget everything so the next window relaunches it."""
        if context is not self._context:
            return
        self._context = None
        self.agent_busy = 0
        self._browser_gone()
        _clear_uploads()
        await self._forget_pages()
        for session_id in list(self._sessions):
            await self.remove(session_id)

    async def close(self) -> None:
        """Stop Chromium and the Playwright driver (daemon shutdown, or nothing left to show)."""
        context, self._context = self._context, None
        if context is not None:
            self._browser_gone()
        playwright, self._playwright = self._playwright, None
        if self._arrange_timer is not None:
            self._arrange_timer.cancel()
            self._arrange_timer = None
        if self._attend_timer is not None:
            self._attend_timer.cancel()
            self._attend_timer = None
        self._forget_hold_timer()
        self._forget_lapse_timer()
        self.holder = None
        keeper, self._keeper = self._keeper, None
        if keeper is not None and keeper is not asyncio.current_task():
            keeper.cancel()
        for session_id in list(self._sessions):
            await self.remove(session_id)
        await self._forget_pages()
        for closing in (context.close if context is not None else None,
                        playwright.stop if playwright is not None else None):
            if closing is None:
                continue
            try:
                await asyncio.wait_for(closing(), timeout=10)
            except Exception:
                pass  # the process group is signalled next; nothing to save here
        _clear_uploads()

    # --- what a page tells us ----------------------------------------------------------

    def _on_frame(self, page, params: dict) -> None:
        session = self.session_for_page(page)
        if session is None or session.page is not page or not session.casting:
            return  # a frame from before the window switched pages, or after its last viewer left
        session.take_frame(params)

    def _on_nav(self, page, main_frame: bool = True) -> None:
        session = self.session_for_page(page)
        if not main_frame or session is None:
            return
        if session.page is page:
            session.close_select(page)  # a list open over a page that has gone elsewhere
            session.nav_changed()
        else:
            asyncio.ensure_future(session.refresh_tab(page))  # a tab behind: its title and address

    def _on_loading(self, page, main_frame: bool, loading: bool) -> None:
        if not main_frame:
            return
        if loading:
            self._loading.add(page)
            session = self.session_for_page(page)
            if session is not None and session.page is page:
                session.say_loading()
        else:
            self._loading.discard(page)
        self._on_nav(page)

    def _on_report(self, source, kind=None, value=None) -> None:
        """PAGE_SCRIPT, from one of a page's documents."""
        page = source.get("page") if isinstance(source, dict) else None
        session = self.session_for_page(page)
        if session is None or session.page is not page:
            return
        if kind == "cursor":
            session.set_cursor(value if value in CURSORS else "default")
        elif kind == "menu" and isinstance(value, dict):
            # The page has no menu of its own for this right-click: the window shows the browser's.
            link = value.get("link")
            session.broadcast(json.dumps({
                "type": "menu",
                "link": link[:MAX_LINK] if isinstance(link, str) else "",
                "selection": bool(value.get("selection")),
                "editable": bool(value.get("editable")),
            }))
        elif kind == "select" and isinstance(value, dict):
            # Only for a viewer that can answer, and not for an agent's click: its page is its own.
            if any(c.version >= 2 for c in session.clients):
                asyncio.ensure_future(session.open_select(page, source.get("frame") or page.main_frame, value))

    def _on_dialog(self, page, dialog) -> None:
        session = self.session_for_page(page)
        # Asked only of a client that can answer: one from before dialogs were spoken of cannot,
        # and its page would wait for ever.
        shown = session is not None and session.page is page and any(c.version >= 2 for c in session.clients)
        if shown and session.dialog is None:
            session.open_dialog(page, dialog)
        elif not self.agents:
            # Nobody to ask, and nobody else who might answer: the page must not wait for ever.
            # (An agent connected over CDP sees the dialog too, and answers it its own way.)
            asyncio.ensure_future(_quietly(dialog.dismiss()))

    async def _on_file_chooser(self, page, chooser) -> None:
        """A page's file field was clicked. A headless Chromium has no dialog to show for it: the
        window's viewers are asked for a file of their own. With nobody watching, nothing is given."""
        session = self.session_for_page(page)
        if session is None or session.page is not page or not any(c.version >= 2 for c in session.clients):
            return
        if session.agent_state() == "driving":
            return  # the agent clicked the field: the file is its own to give
        accept = ""
        try:
            accept = await asyncio.wait_for(chooser.element.get_attribute("accept"), _PAGE_TIMEOUT) or ""
        except Exception:
            pass  # any file, then
        if session.page is page:
            session.open_chooser(page, chooser, accept)

    def _on_dialog_closed(self, page) -> None:
        session = self.session_for_page(page)
        if session is not None:
            session.close_dialog(page)

    async def _on_download(self, page, download) -> None:
        """Keep a file a page downloads (Playwright's own copy has a random name and goes with Chromium)."""
        name = "download"
        try:
            name = download.suggested_filename or name
            directory = downloads_dir()
            os.makedirs(directory, exist_ok=True)
            target = _unique_path(directory, name)
            await download.save_as(target)
            message = {"type": "download", "state": "saved", "name": os.path.basename(target), "path": target}
        except Exception as exc:
            _log(f"download error: {exc}")
            message = {"type": "download", "state": "failed", "name": os.path.basename(name)}
        try:
            await download.delete()
        except Exception:
            pass
        # A link that opens a tab to download in closes it again: say it where the person is.
        session = (self.session_for_page(page) or self._sessions.get(self.last_input_session)
                   or self._sessions.get(self.last_connected_session))
        if session is not None:
            session.broadcast(json.dumps(message))


async def _quietly(coro) -> None:
    """Run something whose failure is somebody else's news: the page went away, an agent got there first."""
    try:
        await coro
    except Exception as exc:
        _log(f"{getattr(coro, '__qualname__', 'call')}: {exc}")


def _later(answer: "asyncio.Future", what: str) -> None:
    """An answer nobody waits for (Cdp.begin): its failure is logged, not raised."""
    def done(future: "asyncio.Future") -> None:
        if not future.cancelled() and future.exception() is not None:
            _log(f"{what}: {future.exception()}")

    answer.add_done_callback(done)


# Meta, not Ctrl: Ctrl+C reaches a terminal (xterm) as an interrupt, while the
# editing `commands` below make Chromium run a real copy/cut/paste in whichever
# frame has focus, firing the clipboard events that Monaco, xterm and plain
# inputs listen for. (Reading window.getSelection() would miss Monaco, xterm and
# text fields, whose selections are not DOM selections.)
_CLIPBOARD_KEYS = {
    "copy": ("c", "KeyC", 67),
    "cut": ("x", "KeyX", 88),
    "paste": ("v", "KeyV", 86),
}
_ALT, _CTRL, _META, _SHIFT = 1, 2, 4, 8
# Keys Playwright's keyboard presses, so its mouse sends them with a click.
_MODIFIER_KEYS = frozenset({"Shift", "Control", "Alt", "Meta"})
# What the focused element has selected, where a page has no clipboard to read
# (navigator.clipboard exists only on https and localhost).
_SELECTED = """() => {
  const el = document.activeElement;
  if (el && typeof el.value === 'string' && typeof el.selectionStart === 'number') {
    return el.type === 'password' ? '' : el.value.slice(el.selectionStart, el.selectionEnd);
  }
  return String(getSelection() || '');
}"""
_PAGE_TIMEOUT = 3.0  # a script in a page that does not answer must not hold the window's input


async def _focused_frame(page):
    """The deepest frame whose document has focus (VS Code lives in nested iframes)."""
    frame = page.main_frame
    while True:
        for child in frame.child_frames:
            try:
                if await asyncio.wait_for(child.evaluate("document.hasFocus()"), _PAGE_TIMEOUT):
                    frame = child
                    break
            except Exception:
                continue
        else:
            return frame


async def _editing_command(session: BrowserSession, command: str) -> None:
    key, code, vk = _CLIPBOARD_KEYS[command]
    event = {"key": key, "code": code, "windowsVirtualKeyCode": vk, "modifiers": _META}
    await session.cdp.send(
        "Input.dispatchKeyEvent", {"type": "rawKeyDown", "commands": [command], **event}
    )
    await session.cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", **event})


async def _copy(session: BrowserSession, client, cut: bool) -> None:
    """Run copy/cut in the focused frame and send what it copied to the requester.

    The headless browser's clipboard is unreachable from the user's machine, so
    the text is returned and the client writes its own clipboard. The remote
    clipboard is emptied first so that copying with nothing selected sends an
    empty string instead of stale text from an earlier copy. A page without a
    clipboard of its own (plain http) gives its selection instead.
    """
    frame = await _focused_frame(session.page)
    selected = None
    try:
        await asyncio.wait_for(frame.evaluate("navigator.clipboard.writeText('')"), _PAGE_TIMEOUT)
    except Exception:
        selected = await asyncio.wait_for(frame.evaluate(_SELECTED), _PAGE_TIMEOUT)
    await _editing_command(session, "cut" if cut else "copy")
    if selected is None:
        await asyncio.sleep(0.1)  # let page-side copy handlers finish
        frame = await _focused_frame(session.page)  # focus may have moved (e.g. a cut)
        selected = await asyncio.wait_for(frame.evaluate("navigator.clipboard.readText()"), _PAGE_TIMEOUT)
    reply = json.dumps({"type": "clipboard", "text": selected or ""})
    if hasattr(client, "say"):
        client.say(reply)
    else:
        await client.send(reply)


async def _paste(session: BrowserSession, text: str) -> None:
    """Put the user's clipboard text on the remote clipboard and paste it.

    Going through a real paste (not Input.insertText) fires the `paste` event
    that terminals and editors handle themselves, e.g. bracketed paste.
    """
    frame = await _focused_frame(session.page)
    try:
        await asyncio.wait_for(frame.evaluate("(t) => navigator.clipboard.writeText(t)", text), _PAGE_TIMEOUT)
    except Exception:
        await session.cdp.send("Input.insertText", {"text": text})  # no clipboard API in this frame
        return
    await _editing_command(session, "paste")


async def _key(session: BrowserSession, msg: dict) -> None:
    """One key going down or up, as the viewer's own browser reported it.

    The key is carried with its DOM `key`, `code` and `keyCode`, so it is the
    viewer's keyboard layout that decides what a key types, not a table here:
    `text`, when the key types something, is what it types.
    """
    key = str(msg["key"])
    down = msg["kind"] == "down"
    page = session.page
    # Playwright's keyboard: a modifier, so its mouse sends it with a click (shift+click); Escape
    # while a button is held, which ends its drag; and a client from before keys carried a code,
    # which gets a US layout.
    if "code" not in msg or key in _MODIFIER_KEYS or (key == "Escape" and session.pressed_buttons):
        if down:
            session.pressed_keys.add(key)
            await page.keyboard.down(key)
        else:
            session.pressed_keys.discard(key)
            await page.keyboard.up(key)
        return
    code = str(msg.get("code") or "")
    mods = int(msg.get("mods") or 0) & 15
    location = int(msg.get("location") or 0)
    event = {
        "key": key,
        "code": code,
        "windowsVirtualKeyCode": int(msg.get("keyCode") or 0) & 0xFFFF,
        "modifiers": mods,
        "location": location if location in (1, 2) else 0,
        "isKeypad": location == 3,
    }
    held = code or key
    if not down:
        session.raw_keys.pop(held, None)
        await session.cdp.send("Input.dispatchKeyEvent", {"type": "keyUp", **event})
        return
    text = msg.get("text")
    text = text if isinstance(text, str) else ""
    if not text and key == "Enter" and not mods & (_ALT | _CTRL | _META):
        text = "\r"  # what makes Enter a line break or a form's submit, and not only a keydown
    params = {"type": "keyDown" if text else "rawKeyDown", **event, "autoRepeat": bool(msg.get("repeat"))}
    if text:
        params["text"] = params["unmodifiedText"] = text
    session.raw_keys[held] = event
    await session.cdp.send("Input.dispatchKeyEvent", params)


async def _mouse(session: BrowserSession, msg: dict) -> None:
    page, cdp = session.page, session.cdp
    kind = msg["kind"]
    mods = int(msg.get("mods") or 0) & 15
    if kind == "leave":
        # Off the page: whatever was hovered is not any more.
        if not session.pressed_buttons:
            await cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": -1, "y": -1, "modifiers": mods})
        return
    x, y = float(msg["x"]), float(msg["y"])
    session.pointer = (x, y)
    if kind == "move":
        if session.pressed_buttons:
            # A drag: Playwright's mouse is what turns one into the page's drag and drop.
            await page.mouse.move(x, y)
        else:
            await cdp.send("Input.dispatchMouseEvent", {"type": "mouseMoved", "x": x, "y": y, "modifiers": mods})
        return
    button = msg.get("button", "left")
    if button not in ("left", "middle", "right"):
        return
    # Without the click count, two clicks never make a dblclick.
    clicks = min(max(int(msg.get("clickCount", 1)), 1), 3)
    await page.mouse.move(x, y)
    if kind == "down":
        session.pressed_buttons.add(button)
        await page.mouse.down(button=button, click_count=clicks)
    elif kind == "up":
        session.pressed_buttons.discard(button)
        await page.mouse.up(button=button, click_count=clicks)


async def _dispatch(session: BrowserSession, raw, client=None) -> None:
    """Apply one client control message. Bad input must never kill the session."""
    try:
        msg = json.loads(raw) if isinstance(raw, str) else raw
        t = msg.get("type")
        if t in ACTIVITY_TYPES:
            activity.touch()
            session.touched()
            session.manager.last_input_session = session.session_id
        if session.dialog is not None and (t in _PAGE_INPUT or t in _AWAY):
            return
        if session.page in session.crashed and t not in _WHILE_CRASHED:
            # The page is dead: reloading it, or going somewhere, reopens it; nothing else reaches it.
            if t in ("reload", "navigate"):
                url = str(msg["url"]) if t == "navigate" else None
                await session.manager.reopen(session, session.page, url)
            return
        cdp = session.cdp
        if t == "navigate":
            # Not waited for: the address is answered when the page commits, which a slow site
            # makes long, and meanwhile the window is still the person's to use (or to stop).
            _later(await cdp.begin("Page.navigate", {"url": str(msg["url"])}), "navigate")
        elif t == "back":
            await session.back()
        elif t == "forward":
            await session.forward()
        elif t == "reload":
            _later(await cdp.begin("Page.reload"), "reload")
        elif t == "stop":
            await cdp.send("Page.stopLoading")
        elif t == "resize":
            width, height = int(msg["width"]), int(msg["height"])
            viewport = {"width": width, "height": height}
            if 0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE and viewport != session.viewport:
                await session.recast(viewport)
        elif t == "mouse":
            await _mouse(session, msg)
        elif t == "wheel":
            session.scrolled()
            x, y = session.pointer
            # A pinch arrives as ctrl+wheel.
            mods = (int(msg.get("mods") or 0) & 15) | (_CTRL if msg.get("ctrl") else 0)
            await cdp.send("Input.dispatchMouseEvent", {
                "type": "mouseWheel", "x": x, "y": y, "modifiers": mods,
                "deltaX": float(msg["dx"]), "deltaY": float(msg["dy"]),
            })
        elif t == "release":
            await session.release_inputs()
        elif t == "select":
            await session.choose_select(msg)
        elif t == "key":
            await _key(session, msg)
        elif t == "insert":
            # Text that came from no key: an input method's commit, a dead key's letter, an emoji picker.
            session.composing = False
            await cdp.send("Input.insertText", {"text": str(msg["text"])})
        elif t == "compose":
            # An input method's text so far, shown in the page as it would be in any field.
            text = str(msg.get("text") or "")
            start = min(max(int(msg.get("start", len(text))), 0), len(text))
            end = min(max(int(msg.get("end", start)), start), len(text))
            session.composing = bool(text)
            await cdp.send("Input.imeSetComposition", {"text": text, "selectionStart": start, "selectionEnd": end})
        elif t == "text":
            await asyncio.wait_for(_paste(session, str(msg["value"])), 10)
        elif t in ("copy", "cut"):
            if client is not None:
                await asyncio.wait_for(_copy(session, client, cut=(t == "cut")), 10)
        elif t == "tab_open":
            url = msg.get("url")
            await session.manager.open_tab(session, str(url) if url else "")
        elif t == "tab_switch":
            await session.switch_tab(msg.get("id"))
        elif t == "tab_close":
            await session.close_tab(msg.get("id"))
        else:
            _log(f"unknown message type: {t}")
    except Exception as exc:
        _log(f"dispatch error (type={str(raw)[:80]}): {exc!r}")


def _coalesce(msg, queue: deque):
    """Merge queued input that only matters in aggregate.

    Consecutive mouse moves keep only the latest position; consecutive wheels
    sum their deltas. Anything else (clicks, keys) is kept in order.
    """
    if not isinstance(msg, dict):
        return msg
    kind = (msg.get("type"), msg.get("kind"), msg.get("ctrl"), msg.get("mods"))
    if kind[0] not in ("mouse", "wheel") or (kind[0] == "mouse" and kind[1] != "move"):
        return msg
    while queue:
        nxt = queue[0]
        if not isinstance(nxt, dict) or (nxt.get("type"), nxt.get("kind"), nxt.get("ctrl"), nxt.get("mods")) != kind:
            break
        queue.popleft()
        if kind[0] == "wheel":
            try:
                nxt = {**nxt, "dx": float(msg["dx"]) + float(nxt["dx"]), "dy": float(msg["dy"]) + float(nxt["dy"])}
            except (KeyError, TypeError, ValueError):
                pass
        msg = nxt
    return msg


def _is_motion(msg) -> bool:
    """A move or a wheel: input that is a stream, of which only the sum matters."""
    if not isinstance(msg, dict):
        return False
    return msg.get("type") == "wheel" or (msg.get("type") == "mouse" and msg.get("kind") == "move")


def parse_params(path: str) -> "dict[str, list[str]]":
    return urllib.parse.parse_qs(urllib.parse.urlparse(path).query)


def _number(params: dict, name: str, default: float) -> float:
    try:
        return float((params.get(name) or [default])[0])
    except (TypeError, ValueError):
        return default


async def handle_browser(websocket, mgr: BrowserManager, session_id: str, params: dict) -> None:
    """WebSocket handler for one window: ?s=<id>&url=<initial url>&dpr=<density>&v=<protocol>&w=&h=."""
    initial_url = (params.get("url") or ["about:blank"])[0]
    version = int(_number(params, "v", 0))
    session = mgr.get(session_id)
    if session is None:
        dpr = round(min(max(_number(params, "dpr", 1.0), 1.0), MAX_DPR), 2)
        width, height = int(_number(params, "w", 0)), int(_number(params, "h", 0))
        viewport = {"width": width, "height": height} if 0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE else None
        session = await mgr.spawn(session_id, initial_url, dpr, viewport)

    client = Client(websocket, version)
    mgr.last_connected_session = session_id
    await session.attach(client)

    # Input is applied by a worker so the reader never blocks: acks are handled
    # immediately, and bursts of moves/wheels collapse into one event each.
    queue: deque = deque()
    wake = asyncio.Event()

    async def apply_inputs() -> None:
        loop = asyncio.get_running_loop()
        while True:
            await wake.wait()
            wake.clear()
            while queue:
                msg = _coalesce(queue.popleft(), queue)
                if _is_motion(msg):
                    # No oftener than frames go out: a page told of sixty wheel turns a second draws
                    # sixty frames, and half of them are never seen. Nothing else waits for it: a
                    # click or a key queued behind goes at once, after the move it follows.
                    while not queue:
                        wait = session.motion_at + FRAME_INTERVAL - loop.time()
                        if wait <= 0.001:
                            break
                        try:
                            await asyncio.wait_for(wake.wait(), wait)
                        except asyncio.TimeoutError:
                            break
                        wake.clear()
                        msg = _coalesce(msg, queue)
                    session.motion_at = loop.time()
                await _dispatch(session, msg, client)

    worker = asyncio.ensure_future(apply_inputs())
    try:
        async for message in websocket:
            if mgr.get(session_id) is not session:
                break
            if not isinstance(message, str):
                # Bytes are a file on its way (see `files`).
                await session.feed_upload(client, message)
                continue
            try:
                msg = json.loads(message)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            t = msg.get("type")
            if t == "ack":
                client.acked()
                session.pump()
            elif t == "visible":
                seen = bool(msg.get("value"))
                if seen != client.visible:
                    client.visible = seen
                    if seen and session.frame is not None:
                        client.offer(session.frame)
                    asyncio.ensure_future(session.watch_changed())
            elif t == "dialog":
                # Not queued: the input before it may be what the page is stopped in.
                activity.touch()
                text = msg.get("text")
                asyncio.ensure_future(session.answer_dialog(
                    msg.get("id"), bool(msg.get("accept")), text if isinstance(text, str) else None))
            elif t == "takeover":
                activity.touch()
                await mgr.take_control(session)
            elif t == "handback":
                await mgr.hand_back(session)
            elif t == "restart":
                # Not queued, and not awaited here: it closes this very connection, and the client reconnects.
                activity.touch()
                asyncio.ensure_future(mgr.restart())
            elif t in ACTIVITY_TYPES and session.agent_state() == "driving":
                # An agent is using this window's page. A person watches until they take control; an
                # answer to the page's own question (above) is the one thing they may give meanwhile.
                continue
            elif t == "files":
                # Not queued either: the bytes that follow are read here, in the order they come.
                activity.touch()
                session.touched()
                await session.begin_upload(client, msg)
            else:
                queue.append(msg)
                wake.set()
    except ConnectionClosed:
        pass  # gone without a close frame: an ordinary end for a viewer behind two proxies
    finally:
        worker.cancel()
        session.end_upload(client)
        if mgr.get(session_id) is session:
            await session.detach(client)
        else:
            client.stop()


def start(mgr: BrowserManager, host: str = "127.0.0.1", port: int = BROWSER_PORT):
    """The daemon's WebSocket server: `async with start(mgr, ...) as server`.

    No compression: the only peer is the router, over loopback, and frames are
    JPEG already. Pings keep the default 20 s cadence; they are what drops a
    viewer whose connection died without a close.
    """
    async def _handler(websocket) -> None:
        request = getattr(websocket, "request", None)
        params = parse_params(request.path if request is not None else "/")
        session_id = (params.get("s") or [DEFAULT_SESSION])[0] or DEFAULT_SESSION
        await handle_browser(websocket, mgr, session_id, params)

    return serve(_handler, host, port, compression=None, max_size=MAX_MESSAGE)


def forwarder_for(mgr: BrowserManager, **options) -> Forwarder:
    """The agents' way to *mgr*'s Chromium, with everything the manager wants to hear of them."""
    return Forwarder(
        mgr.debug_endpoint, mgr.on_agent_action,
        on_connect=mgr.agent_connected, on_disconnect=mgr.agent_disconnected,
        launch=mgr.ensure_browser, held=lambda: mgr.held,
        on_command=mgr.agent_command, on_busy=mgr.agent_busy_changed,
        on_pointer=mgr.on_agent_pointer, prefer=mgr.preferred_target, crashed=mgr.crash_refusal, **options)


async def main(host: str = "127.0.0.1", port: int = BROWSER_PORT) -> None:
    mgr = BrowserManager()
    forwarder = forwarder_for(mgr)
    try:
        cdp = await serve_cdp(forwarder)
    except OSError as exc:  # agents lose the browser; windows must still work
        _log(f"CDP forwarder disabled: {exc}")
        cdp = None
    # The Playwright MCP server: the port from now on, the process when somebody asks (mcp.py).
    playwright_mcp = McpServer(cdp_port=forwarder.port, held=lambda: mgr.held)
    mgr.on_browser_gone = playwright_mcp.stop_soon
    try:
        mcp = await serve_mcp(playwright_mcp) if cdp is not None else None
    except OSError as exc:
        _log(f"Playwright MCP port disabled: {exc}")
        mcp = None

    stop = asyncio.get_running_loop().create_future()
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, lambda: stop.done() or stop.set_result(None))

    try:
        async with start(mgr, host, port):
            await stop
    finally:
        if mcp is not None:
            await mcp.cleanup()
        await playwright_mcp.stop()
        if cdp is not None:
            await cdp.cleanup()
        await mgr.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="gcd browser daemon (Chromium windows over WebSocket)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=BROWSER_PORT)
    args = parser.parse_args()
    asyncio.run(main(host=args.host, port=args.port))
