"""
PTY sessions for the terminal daemon (terminal.py).

Each Session is one login shell on a pseudo-terminal, keyed by the id a client
passes as ?s=<id>. A session outlives its clients: it ends only when its shell
exits or a client closes it (hang_up), and the next attach under that id
starts a fresh one.
"""
import asyncio
import fcntl
import os
import pty
import shutil
import signal
import struct
import subprocess
import termios
from dataclasses import dataclass, field

from . import workspace_dir

SCROLLBACK_CAP = 1 * 1024 * 1024  # 1 MB, replayed on attach


@dataclass
class Session:
    session_id: str
    master_fd: int
    proc: subprocess.Popen
    scrollback: bytearray = field(default_factory=bytearray)
    connections: set = field(default_factory=set)
    closed: bool = False
    # One writer at a time, so two viewers' pastes do not interleave.
    input_lock: asyncio.Lock = field(default_factory=asyncio.Lock)

    def append_scrollback(self, data: bytes) -> None:
        self.scrollback.extend(data)
        if len(self.scrollback) > SCROLLBACK_CAP:
            del self.scrollback[: len(self.scrollback) - SCROLLBACK_CAP]

    def resize(self, cols: int, rows: int) -> None:
        winsize = struct.pack("HHHH", rows, cols, 0, 0)
        fcntl.ioctl(self.master_fd, termios.TIOCSWINSZ, winsize)

    @property
    def alive(self) -> bool:
        return self.proc.poll() is None

    def hang_up(self) -> None:
        """End the shell as closing its terminal window does: SIGHUP to its
        process group. An interactive shell ignores SIGTERM but not SIGHUP,
        and passes it on to its jobs as it exits. The shell is the session and
        group leader (see spawn), so its pid is the group's id."""
        try:
            os.killpg(self.proc.pid, signal.SIGHUP)
        except (ProcessLookupError, PermissionError):
            pass


def shell_order(session_id: str) -> tuple:
    """Sort key for session ids: integers in numeric order, then the rest in
    lexicographic order ("2" before "10", both before "abc")."""
    if session_id.isascii() and session_id.isdigit():
        return (0, int(session_id), session_id)
    return (1, 0, session_id)


def shell_environment(base: "dict[str, str] | None" = None) -> "dict[str, str]":
    """The environment of a session's shell: the daemon's, a terminal xterm.js
    can honour, and a UTF-8 locale whatever the daemon was started with."""
    env = dict(os.environ if base is None else base)
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    effective = env.get("LC_ALL") or env.get("LC_CTYPE") or env.get("LANG") or ""
    if "utf-8" not in effective.lower() and "utf8" not in effective.lower():
        for name in ("LC_ALL", "LC_CTYPE"):
            env.pop(name, None)
        env["LANG"] = "C.UTF-8"  # always present on Debian; the image sets en_US.UTF-8
    return env


class SessionManager:
    def __init__(self):
        self._sessions: dict[str, Session] = {}

    def get(self, session_id: str) -> "Session | None":
        session = self._sessions.get(session_id)
        if session is not None and not session.alive:
            self.remove(session_id)
            return None
        return session

    def peek(self, session_id: str) -> "Session | None":
        """Look up a session without pruning it, even if its shell has exited."""
        return self._sessions.get(session_id)

    def spawn(self, session_id: str, shell: "str | None" = None, cwd: "str | None" = None) -> Session:
        if cwd is None:
            cwd = workspace_dir()
        if not os.path.isdir(cwd):
            cwd = "/"  # a missing workspace must not cost the person their terminal
        if shell is None:
            shell = os.environ.get("SHELL", "/bin/bash")
            if not os.path.exists(shell):
                shell = "/bin/sh"

        master_fd, slave_fd = pty.openpty()

        flags = fcntl.fcntl(master_fd, fcntl.F_GETFL)
        fcntl.fcntl(master_fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

        # A login shell (-l): /etc/profile.d gives it the machine's secrets
        # (gc-secrets.sh). `setsid -c` makes it a session leader with the PTY as
        # its controlling terminal, which job control and Ctrl-C need; inheriting
        # the slave as stdin does not do that by itself. setsid execs in place
        # (the child is not a group leader), so proc.pid is the shell.
        argv = [shell, "-l"]
        setsid = shutil.which("setsid")
        proc = subprocess.Popen(
            [setsid, "-c", *argv] if setsid else argv,
            stdin=slave_fd,
            stdout=slave_fd,
            stderr=slave_fd,
            close_fds=True,
            start_new_session=not setsid,
            cwd=cwd,
            env=shell_environment(),
        )
        os.close(slave_fd)

        session = Session(session_id=session_id, master_fd=master_fd, proc=proc)
        self._sessions[session_id] = session
        return session

    def remove(self, session_id: str) -> None:
        session = self._sessions.pop(session_id, None)
        if session is None:
            return
        try:
            os.close(session.master_fd)
        except OSError:
            pass
        if session.alive:
            try:
                session.proc.terminate()
            except ProcessLookupError:
                pass

    def all_sessions(self) -> dict[str, Session]:
        return dict(self._sessions)

    def ids(self) -> "list[str]":
        """The id of every session, in shell_order."""
        return sorted(self._sessions, key=shell_order)
