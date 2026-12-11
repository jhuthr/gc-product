"""
gcd.terminal: PTY sessions over WebSocket, on 127.0.0.1:7781.

Reached only through the router (X-GC-Target: terminal), which is trusted:
there is no authentication here and the daemon listens on loopback only.

A session is keyed by ?s=<id> (default "1"); the path is ignored. It outlives
its clients, any number of clients can attach to one session (like tmux
attach), and a session whose shell has exited is replaced on the next attach.
A daemon holds any number of sessions: a terminal window shows them as its
shells, and opens a new one by attaching under a new id.

Wire protocol (PROTOCOL.md has the full contract):
  server -> client  binary  the scrollback (up to 1 MB, possibly empty) as the
                            first frame, then raw PTY output as it arrives
  server -> client  text    {"type": "shells", "ids": [...]}: every session of
                            the daemon, after the scrollback and again
                            whenever a shell starts or ends
  client -> server  binary  raw input bytes for the PTY
  client -> server  text    JSON control: {"type": "resize", "cols": N, "rows": N}
                            or {"type": "close"}: end this session's shell
  The server closes the socket when the shell exits (1000), and closes a
  viewer that has fallen more than MAX_BACKLOG behind (1013): it reconnects
  into the scrollback.

Activity (activity.py) is stamped on input bytes only: not on attach, resize,
output or pings, and not on bytes that are the terminal emulator answering a
query by itself (see is_report_only).
"""
import argparse
import asyncio
import collections
import errno
import json
import os
import re
import signal
import urllib.parse

from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

from . import TERMINAL_PORT, activity
from .session import Session, SessionManager, shell_order

DEFAULT_SESSION = "1"
MAX_MESSAGE = 8 * 1024 * 1024  # one paste
# Output a viewer has not taken yet. Past this it is dead or hopelessly slow.
MAX_BACKLOG = 4 * 1024 * 1024
CLOSE_TOO_FAR_BEHIND = 1013  # "try again later"
DROP_GRACE = 5.0  # seconds for that close to be taken before the connection is cut
# Live output per message; what piled up while a viewer was busy is cut to this.
# (Only the first message, the scrollback, can be larger: up to 1 MiB.)
MAX_FRAME = 256 * 1024

# What a terminal emulator sends without anyone touching it: answers to
# queries from programs (and from replayed scrollback), and focus reports.
# Mouse reports and bracketed paste are a person's input and are not listed.
_REPORT_ONLY = re.compile(
    rb"(?:"
    rb"\x1b\[[?>=][0-9;]*c"            # device attributes
    rb"|\x1b\[[0-9]+;[0-9]+R"          # cursor position
    rb"|\x1b\[\??[0-9;]*n"             # device status
    rb"|\x1b\[[0-9;]+t"                # window size reports
    rb"|\x1b\[\?[0-9;]*u"              # keyboard protocol flags
    rb"|\x1b\[\??[0-9;]+\$y"           # mode reports
    rb"|\x1b\[[IO]"                    # focus in / out
    rb"|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)"   # OSC replies (colours)
    rb"|\x1bP[^\x1b]*\x1b\\"           # DCS replies (version, termcap)
    rb")+"
)


def is_report_only(data: bytes) -> bool:
    """True when *data* is nothing but the terminal emulator's own reports."""
    return _REPORT_ONLY.fullmatch(data) is not None


def session_id_from_path(path: str) -> str:
    """The session a request path attaches to: ?s=<id>, default "1"."""
    params = urllib.parse.parse_qs(urllib.parse.urlparse(path).query)
    return (params.get("s") or [DEFAULT_SESSION])[0] or DEFAULT_SESSION


def _request_path(websocket) -> str:
    request = getattr(websocket, "request", None)
    return request.path if request is not None else "/"


# The app's `fake` provider points every sandbox of a test stack at one local container of this image, and
# names the sandbox in this header. Each then has shells of its own: "1" is that sandbox's first shell, not
# every sandbox's. A real machine is one sandbox's, and is sent no such header.
SCOPE_HEADER = "X-Fake-Machine"


def scope_of(websocket) -> str:
    """The sandbox a viewer's shells belong to, on a container shared by a test stack's sandboxes; else ""."""
    request = getattr(websocket, "request", None)
    headers = getattr(request, "headers", None)
    value = headers.get(SCOPE_HEADER, "") if headers is not None else ""
    return "".join(ch for ch in value if ch.isalnum() or ch in "-_.")


def scoped(scope: str, session_id: str) -> str:
    """The daemon's own name for a scope's shell."""
    return f"{scope}/{session_id}" if scope else session_id


def shells_of(scope: str, ids: "list[str]") -> "list[str]":
    """The shells of one scope, by the names its viewers know them by, in shell_order."""
    if not scope:
        return [each for each in ids if "/" not in each]
    prefix = f"{scope}/"
    return sorted((each[len(prefix):] for each in ids if each.startswith(prefix)), key=shell_order)


class Viewer:
    """One attached client and the output it has not been sent yet.

    Each viewer is fed by its own task: one whose connection is slow, or died
    without a close (every outside connection does when the machine is
    restored from a snapshot), holds up nobody else on the session, and what
    it is owed never grows past MAX_BACKLOG.
    """

    def __init__(self, websocket, scrollback: bytes, scope: str = ""):
        self.websocket = websocket
        self.scope = scope
        self.first = scrollback
        self.backlog: "collections.deque[bytes]" = collections.deque()
        self.pending = 0
        self.finished = False      # the shell exited: flush, then close
        self.dropped = False       # fell too far behind: owed nothing more
        self._shells: "list[str] | None" = None   # a shells list not sent yet; only the newest counts
        self._wake = asyncio.Event()
        self.task = asyncio.ensure_future(self._feed())
        self._closing: "asyncio.Future | None" = None

    def push(self, data: bytes) -> None:
        if self.dropped:
            return
        if self.pending + len(data) > MAX_BACKLOG:
            self._drop()
            return
        self.backlog.append(data)
        self.pending += len(data)
        self._wake.set()

    def shells(self, ids: "list[str]") -> None:
        """Tell this viewer the daemon's shells. Not queued behind its output
        and not counted in its backlog: a newer list replaces one not sent yet."""
        if self.dropped:
            return
        self._shells = ids
        self._wake.set()

    def finish(self) -> None:
        self.finished = True
        self._wake.set()

    def _drop(self) -> None:
        """Too far behind. Decided here, where output arrives, because the
        feeding task may be stuck in a send that never returns."""
        self.dropped = True
        self.backlog.clear()
        self.pending = 0
        self.task.cancel()
        self._closing = asyncio.ensure_future(self._close_behind())

    async def _close_behind(self) -> None:
        ws = self.websocket
        try:
            async with asyncio.timeout(DROP_GRACE):
                await ws.close(CLOSE_TOO_FAR_BEHIND, "too far behind")
        except Exception:
            pass
        finally:
            # A close the other end never takes would wait as long as the
            # send did. Harmless when the connection is already closed.
            transport = getattr(ws, "transport", None)
            if transport is not None:
                transport.abort()

    def _take(self) -> bytes:
        """The next message: what piled up, joined, up to MAX_FRAME."""
        parts, size = [], 0
        while self.backlog and (not parts or size + len(self.backlog[0]) <= MAX_FRAME):
            part = self.backlog.popleft()
            parts.append(part)
            size += len(part)
        self.pending -= size
        return parts[0] if len(parts) == 1 else b"".join(parts)

    async def _feed(self) -> None:
        ws = self.websocket
        try:
            # Always a first frame, even when empty: the client treats it as
            # replay and does not let xterm answer the queries inside it.
            await ws.send(self.first)
            self.first = b""
            while True:
                # Every check is made again after each send, with no await
                # between the last one and the clear: nothing set meanwhile is missed.
                if self._shells is not None:
                    ids, self._shells = self._shells, None
                    await ws.send(json.dumps({"type": "shells", "ids": ids}))
                    continue
                if self.backlog:
                    await ws.send(self._take())
                    continue
                if self.finished:
                    await ws.close()
                    return
                self._wake.clear()
                await self._wake.wait()
        except asyncio.CancelledError:
            raise
        except Exception:
            pass  # the client is gone; its handler notices and detaches it


def _teardown(session: Session, mgr: SessionManager, loop: asyncio.AbstractEventLoop) -> None:
    """The only path that closes a PTY session.

    The reader must be unregistered before the fd is closed: otherwise the next
    session reuses the fd number while the selector still holds the stale
    registration, and that new terminal never receives output.
    """
    if session.closed:
        return
    session.closed = True
    loop.remove_reader(session.master_fd)
    loop.remove_writer(session.master_fd)
    if mgr.peek(session.session_id) is session:
        mgr.remove(session.session_id)
    for viewer in list(session.connections):
        viewer.finish()  # what the shell printed last still reaches them, then the close
    _announce_shells(mgr)


def _announce_shells(mgr: SessionManager) -> None:
    """Send the daemon's shells to every viewer of every session."""
    ids = mgr.ids()
    for session in mgr.all_sessions().values():
        for viewer in list(session.connections):
            viewer.shells(shells_of(viewer.scope, ids))


def _close(session: Session, mgr: SessionManager, loop: asyncio.AbstractEventLoop) -> None:
    """A client's {"type": "close"}: end the shell for all its viewers."""
    if session.closed:
        return
    session.hang_up()
    _teardown(session, mgr, loop)  # closing the PTY hangs up its foreground job too


def _setup_pty_reader(session: Session, mgr: SessionManager, loop: asyncio.AbstractEventLoop) -> None:
    def on_data() -> None:
        try:
            data = os.read(session.master_fd, 65536)
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                return
            _teardown(session, mgr, loop)
            return
        if not data:
            # EOF: slave side closed (shell exited on some platforms)
            _teardown(session, mgr, loop)
            return
        session.append_scrollback(data)
        for viewer in session.connections:
            viewer.push(data)

    loop.add_reader(session.master_fd, on_data)
    asyncio.ensure_future(_watch_process(session, mgr, loop))


async def _wait_for_exit(proc, poll_interval: float = 0.5) -> None:
    """Wait for *proc* to exit without parking a thread on it for its lifetime."""
    try:
        pidfd = os.pidfd_open(proc.pid)
    except (AttributeError, OSError):
        while proc.poll() is None:
            await asyncio.sleep(poll_interval)
        return
    loop = asyncio.get_running_loop()
    exited = loop.create_future()
    loop.add_reader(pidfd, lambda: exited.done() or exited.set_result(None))
    try:
        await exited
    finally:
        loop.remove_reader(pidfd)
        os.close(pidfd)
    proc.poll()  # reap the zombie


async def _watch_process(session: Session, mgr: SessionManager, loop: asyncio.AbstractEventLoop) -> None:
    """Clean up when the shell exits, even if the PTY never reports EIO."""
    await _wait_for_exit(session.proc)
    _teardown(session, mgr, loop)


async def _write_pty(session: Session, data: bytes, websocket=None) -> bool:
    """Write all of *data* to the PTY. False if the session or the client went away.

    The master is non-blocking and the kernel's input queue is small (4 KB):
    a paste arrives faster than the shell reads it. Wait for room instead of
    dropping the client, as a blocking terminal would.
    """
    loop = asyncio.get_running_loop()
    view = memoryview(data)
    while view:
        if session.closed:
            return False
        try:
            written = os.write(session.master_fd, view)
        except BlockingIOError:
            if websocket is not None and getattr(websocket, "close_code", None) is not None:
                return False
            room = loop.create_future()
            loop.add_writer(session.master_fd, lambda: room.done() or room.set_result(None))
            try:
                # Bounded, so a closed session or a vanished client is noticed.
                await asyncio.wait({room}, timeout=0.5)
            finally:
                if not session.closed:
                    loop.remove_writer(session.master_fd)
                room.cancel()
            continue
        except OSError:
            return False
        view = view[written:]
    return True


async def handle(websocket, mgr: SessionManager) -> None:
    scope = scope_of(websocket)
    session_id = scoped(scope, session_id_from_path(_request_path(websocket)))

    loop = asyncio.get_running_loop()
    session = mgr.peek(session_id)
    if session is not None and not session.alive:
        _teardown(session, mgr, loop)
        session = None
    spawned = session is None
    if spawned:
        session = mgr.spawn(session_id)
        _setup_pty_reader(session, mgr, loop)

    # Multiple viewers share a session (like tmux attach). Stale sockets are
    # dropped by keepalive pings and failed sends, never by a newcomer.
    # The scrollback is copied and the viewer registered in one step, with no
    # await between: every byte of output reaches it exactly once.
    viewer = Viewer(websocket, bytes(session.scrollback), scope)
    session.connections.add(viewer)
    if spawned:
        _announce_shells(mgr)   # the newcomer included
    else:
        viewer.shells(shells_of(scope, mgr.ids()))

    try:
        async for message in websocket:
            if session.closed:
                break
            if isinstance(message, bytes):
                if message and not is_report_only(message):
                    activity.touch()
                async with session.input_lock:
                    delivered = await _write_pty(session, message, websocket)
                if not delivered:
                    break
            elif isinstance(message, str):
                try:
                    ctrl = json.loads(message)
                    if ctrl.get("type") == "resize":
                        session.resize(int(ctrl["cols"]), int(ctrl["rows"]))
                    elif ctrl.get("type") == "close":
                        # This socket closes with the others, once its output is flushed.
                        _close(session, mgr, loop)
                except (json.JSONDecodeError, KeyError, ValueError, TypeError, AttributeError, OSError):
                    pass
    except ConnectionClosed:
        pass  # gone without a close frame: an ordinary end for a viewer behind two proxies
    finally:
        session.connections.discard(viewer)
        if not viewer.finished:
            viewer.task.cancel()


def start(host: str = "127.0.0.1", port: int = TERMINAL_PORT, mgr: "SessionManager | None" = None):
    """The daemon's WebSocket server: `async with start(...) as server`.

    No compression: the only peer is the router, over loopback. Pings keep the
    default 20 s cadence; they are what drops a viewer whose connection died
    without a close (every outside connection does when the machine is
    restored from a snapshot).
    """
    if mgr is None:
        mgr = SessionManager()

    async def _handler(websocket) -> None:
        await handle(websocket, mgr)

    return serve(_handler, host, port, compression=None, max_size=MAX_MESSAGE)


async def main(host: str = "127.0.0.1", port: int = TERMINAL_PORT, mgr: "SessionManager | None" = None) -> None:
    stop = asyncio.get_running_loop().create_future()
    for sig in (signal.SIGTERM, signal.SIGINT):
        asyncio.get_running_loop().add_signal_handler(sig, lambda: stop.done() or stop.set_result(None))
    async with start(host, port, mgr):
        await stop


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="gcd terminal daemon (PTY sessions over WebSocket)")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=TERMINAL_PORT)
    args = parser.parse_args()
    asyncio.run(main(host=args.host, port=args.port))
