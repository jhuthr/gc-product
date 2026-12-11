"""
session.py: no real PTY or subprocess (ported from v1's test_session.py; the
tests of v1's query parsing are in test_terminal.py with the new ?s= rule).
"""
import signal
import struct
import termios
from unittest.mock import MagicMock, patch

from gcd.session import SCROLLBACK_CAP, Session, SessionManager, shell_environment, shell_order


def make_session(**kwargs) -> Session:
    return Session(session_id="s1", master_fd=kwargs.pop("master_fd", 5), proc=kwargs.pop("proc", MagicMock()))


class TestScrollback:
    def test_append_stores_data(self):
        s = make_session()
        s.append_scrollback(b"hello")
        assert bytes(s.scrollback) == b"hello"

    def test_append_multiple(self):
        s = make_session()
        s.append_scrollback(b"foo")
        s.append_scrollback(b"bar")
        assert bytes(s.scrollback) == b"foobar"

    def test_cap_trims_oldest_bytes(self):
        s = make_session()
        first_chunk = b"X" * (SCROLLBACK_CAP + 100)
        s.append_scrollback(first_chunk)
        assert len(s.scrollback) == SCROLLBACK_CAP
        assert bytes(s.scrollback) == first_chunk[-SCROLLBACK_CAP:]

    def test_cap_across_multiple_appends(self):
        s = make_session()
        s.append_scrollback(b"A" * SCROLLBACK_CAP)
        assert len(s.scrollback) == SCROLLBACK_CAP
        s.append_scrollback(b"Z")
        assert len(s.scrollback) == SCROLLBACK_CAP
        assert s.scrollback[-1:] == b"Z"

    def test_cap_is_one_megabyte(self):
        assert SCROLLBACK_CAP == 1024 * 1024

    def test_empty_scrollback_starts_empty(self):
        assert len(make_session().scrollback) == 0


class TestSessionAlive:
    def test_alive_when_proc_running(self):
        proc = MagicMock()
        proc.poll.return_value = None
        assert make_session(proc=proc).alive is True

    def test_not_alive_when_proc_exited(self):
        proc = MagicMock()
        proc.poll.return_value = 0
        assert make_session(proc=proc).alive is False


class TestSessionHangUp:
    def test_hang_up_sends_sighup_to_the_shells_process_group(self):
        proc = MagicMock()
        proc.pid = 4321
        with patch("gcd.session.os.killpg") as killpg:
            make_session(proc=proc).hang_up()
        killpg.assert_called_once_with(4321, signal.SIGHUP)

    def test_hang_up_of_a_shell_already_gone_is_a_noop(self):
        with patch("gcd.session.os.killpg", side_effect=ProcessLookupError):
            make_session().hang_up()


class TestSessionResize:
    def test_resize_calls_ioctl_with_correct_struct(self):
        s = make_session(master_fd=7)
        with patch("gcd.session.fcntl.ioctl") as mock_ioctl:
            s.resize(cols=120, rows=30)
            mock_ioctl.assert_called_once_with(7, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 120, 0, 0))

    def test_resize_uses_master_fd(self):
        s = make_session(master_fd=42)
        with patch("gcd.session.fcntl.ioctl") as mock_ioctl:
            s.resize(cols=80, rows=24)
            assert mock_ioctl.call_args[0][0] == 42


class SpawnMocks:
    """pty, subprocess and fcntl mocked: spawn() touches no real terminal."""

    def __init__(self, exit_code=None):
        self.exit_code = exit_code

    def __enter__(self):
        self._patches = [
            patch("gcd.session.pty.openpty", return_value=(10, 11)),
            patch("gcd.session.subprocess.Popen"),
            patch("gcd.session.fcntl.fcntl"),
            patch("gcd.session.os.close"),
        ]
        _, self.popen, _, self.close = [p.start() for p in self._patches]
        self.proc = MagicMock()
        self.proc.poll.return_value = self.exit_code
        self.popen.return_value = self.proc
        return self

    def __exit__(self, *exc):
        for p in reversed(self._patches):
            p.stop()


class TestSessionManager:
    def test_spawn_returns_session(self):
        with SpawnMocks():
            s = SessionManager().spawn("sess-1")
            assert s.session_id == "sess-1"
            assert s.master_fd == 10
            assert s.alive

    def test_get_returns_spawned_session(self):
        with SpawnMocks():
            mgr = SessionManager()
            mgr.spawn("sess-2")
            assert mgr.get("sess-2").session_id == "sess-2"

    def test_get_returns_none_for_unknown_id(self):
        assert SessionManager().get("does-not-exist") is None

    def test_get_removes_dead_session(self):
        with SpawnMocks(exit_code=0):
            mgr = SessionManager()
            mgr.spawn("sess-dead")
            assert mgr.get("sess-dead") is None
            assert "sess-dead" not in mgr.all_sessions()

    def test_peek_keeps_a_dead_session(self):
        with SpawnMocks(exit_code=0):
            mgr = SessionManager()
            spawned = mgr.spawn("sess-dead")
            assert mgr.peek("sess-dead") is spawned

    def test_remove_cleans_up(self):
        with SpawnMocks() as mocks:
            mgr = SessionManager()
            mgr.spawn("sess-3")
            mgr.remove("sess-3")
            assert mgr.get("sess-3") is None
            mocks.close.assert_called()
            mocks.proc.terminate.assert_called_once()

    def test_remove_nonexistent_is_noop(self):
        SessionManager().remove("ghost")

    def test_all_sessions_returns_copy(self):
        with SpawnMocks():
            mgr = SessionManager()
            mgr.spawn("s-a")
            mgr.spawn("s-b")
            all_s = mgr.all_sessions()
            assert set(all_s) == {"s-a", "s-b"}
            all_s.clear()
            assert len(mgr.all_sessions()) == 2

    def test_ids_are_numeric_first_then_lexicographic(self):
        with SpawnMocks():
            mgr = SessionManager()
            for session_id in ("10", "b", "2", "1", "a", "01"):
                mgr.spawn(session_id)
            assert mgr.ids() == ["01", "1", "2", "10", "a", "b"]

    def test_ids_drop_a_removed_session(self):
        with SpawnMocks():
            mgr = SessionManager()
            mgr.spawn("1")
            mgr.spawn("2")
            mgr.remove("1")
            assert mgr.ids() == ["2"]

    def test_ids_of_no_sessions(self):
        assert SessionManager().ids() == []

    def test_shell_order_takes_only_ascii_digits_as_numbers(self):
        assert shell_order("7") < shell_order("12") < shell_order("-1") < shell_order("x")
        assert shell_order("\u0663")[0] == 1   # ARABIC-INDIC DIGIT THREE is not an integer id

    def test_spawn_starts_a_login_shell_on_the_pty_in_the_workspace(self, machine, monkeypatch):
        monkeypatch.setenv("SHELL", "/bin/bash")
        with SpawnMocks() as mocks:
            SessionManager().spawn("s")
            argv = mocks.popen.call_args[0][0]
            kwargs = mocks.popen.call_args[1]
        assert argv[-2:] == ["/bin/bash", "-l"]
        assert kwargs["stdin"] == kwargs["stdout"] == kwargs["stderr"] == 11
        assert kwargs["cwd"].endswith("/workspace")
        assert kwargs["env"]["TERM"] == "xterm-256color"

    def test_spawn_falls_back_when_the_workspace_is_missing(self, monkeypatch):
        monkeypatch.setenv("GC_WORKSPACE", "/does/not/exist")
        with SpawnMocks() as mocks:
            SessionManager().spawn("s")
            assert mocks.popen.call_args[1]["cwd"] == "/"


class TestShellEnvironment:
    def test_term_is_one_xterm_js_honours(self):
        env = shell_environment({"TERM": "dumb"})
        assert env["TERM"] == "xterm-256color"
        assert env["COLORTERM"] == "truecolor"

    def test_utf8_locale_is_kept(self):
        assert shell_environment({"LANG": "en_US.UTF-8"})["LANG"] == "en_US.UTF-8"

    def test_non_utf8_locale_is_replaced(self):
        env = shell_environment({"LANG": "C", "LC_ALL": "POSIX"})
        assert env["LANG"] == "C.UTF-8"
        assert "LC_ALL" not in env

    def test_missing_locale_becomes_utf8(self):
        assert shell_environment({})["LANG"] == "C.UTF-8"

    def test_the_rest_of_the_environment_passes_through(self):
        assert shell_environment({"MY_SECRET": "placeholder"})["MY_SECRET"] == "placeholder"
