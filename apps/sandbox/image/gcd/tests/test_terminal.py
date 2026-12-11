"""
The terminal daemon (terminal.py) with real shells on real PTYs.

Ported from v1's test_agent_integration.py, with the changes PROTOCOL.md
lists: sessions are keyed by ?s= (default "1") instead of a required
?session=, and the first frame is always the scrollback. v1's /env route is
gone, so its tests are too.
"""
import asyncio
import json
import os
import signal
import uuid

import pytest
import websockets

from gcd import terminal
from gcd.session import SessionManager
from gcd.terminal import is_report_only, session_id_from_path
from helpers import free_port, start_module, stop_process, wait_for_port

# What xterm.js answers by itself when a program (or replayed scrollback) asks:
# device attributes, cursor position, focus in. Nobody typed these.
XTERM_AUTO_REPLIES = [b"\x1b[?1;2c", b"\x1b[24;80R", b"\x1b[I", b"\x1b[>0;276;0c"]


async def receive_until_quiet(ws, timeout: float = 2.0) -> bytes:
    """Drain incoming messages until none arrives for *timeout* seconds."""
    result = b""
    while True:
        try:
            msg = await asyncio.wait_for(ws.recv(), timeout=timeout)
            if isinstance(msg, bytes):   # text frames are control (shells), not output
                result += msg
        except asyncio.TimeoutError:
            break
    return result


async def receive_until(ws, marker: bytes, timeout: float = 10.0) -> bytes:
    """Receive until *marker* shows up in the output."""
    result = b""
    deadline = asyncio.get_running_loop().time() + timeout
    while marker not in result:
        remaining = deadline - asyncio.get_running_loop().time()
        assert remaining > 0, f"{marker!r} never arrived; got {result[-300:]!r}"
        try:
            msg = await asyncio.wait_for(ws.recv(), timeout=remaining)
        except asyncio.TimeoutError:
            continue
        if isinstance(msg, bytes):
            result += msg
    return result


async def skip_until(ws, marker: bytes, timeout: float = 60.0) -> int:
    """Read past a lot of output until *marker*; returns how many bytes went by."""
    total, tail = 0, b""
    deadline = asyncio.get_running_loop().time() + timeout
    while marker not in tail:
        remaining = deadline - asyncio.get_running_loop().time()
        assert remaining > 0, f"{marker!r} never arrived after {total} bytes"
        msg = await asyncio.wait_for(ws.recv(), timeout=remaining)
        if isinstance(msg, str):
            continue
        total += len(msg)
        tail = (tail + msg)[-4096:]
    return total


async def run_line(ws, command: str, timeout: float = 10.0) -> bytes:
    """Type a command and return the output up to its end marker.

    The marker is assembled by the shell, so the echo of the typed line does
    not contain it.
    """
    token = uuid.uuid4().hex[:8]
    await ws.send(f"{command}; echo end_''{token}\n".encode())
    return await receive_until(ws, f"end_{token}".encode(), timeout)


async def next_shells(ws, timeout: float = 5.0) -> list:
    """The ids of the next `shells` message, past any output."""
    deadline = asyncio.get_running_loop().time() + timeout
    while True:
        remaining = deadline - asyncio.get_running_loop().time()
        assert remaining > 0, "no shells message arrived"
        msg = await asyncio.wait_for(ws.recv(), timeout=remaining)
        if isinstance(msg, str):
            ctrl = json.loads(msg)
            assert ctrl["type"] == "shells", ctrl
            return ctrl["ids"]


async def shells_become(ws, ids: list, timeout: float = 10.0) -> None:
    """Read shells messages until one lists exactly *ids*."""
    seen = []
    deadline = asyncio.get_running_loop().time() + timeout
    while not seen or seen[-1] != ids:
        remaining = deadline - asyncio.get_running_loop().time()
        assert remaining > 0, f"the shells never became {ids}; saw {seen}"
        seen.append(await next_shells(ws, remaining))


async def closes(ws, timeout: float = 8.0) -> int:
    """Wait for the server to close *ws*; returns the close code."""
    with pytest.raises(websockets.exceptions.ConnectionClosed) as closed:
        while True:
            await asyncio.wait_for(ws.recv(), timeout=timeout)
    return closed.value.rcvd.code


def new_session_id() -> str:
    return uuid.uuid4().hex


class Address(str):
    """ws://host:port, with the daemon's sessions for tests that look inside."""
    mgr: SessionManager


@pytest.fixture
async def server():
    """The daemon's server in this test's loop; yields ws://host:port."""
    mgr = SessionManager()
    async with terminal.start("127.0.0.1", 0, mgr) as srv:
        port = srv.sockets[0].getsockname()[1]
        address = Address(f"ws://127.0.0.1:{port}")
        address.mgr = mgr
        yield address
        loop = asyncio.get_running_loop()
        for session in list(mgr.all_sessions().values()):
            if session.alive:
                try:
                    os.killpg(session.proc.pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    session.proc.kill()
            terminal._teardown(session, mgr, loop)


# ─── sessions ───────────────────────────────────────────────────────────────

async def test_echo_roundtrip(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        output = await run_line(ws, "echo sandbox_hello")
    assert b"sandbox_hello" in output


async def test_first_frame_is_the_scrollback_even_when_empty(server):
    """The client treats frame one as replay; a new session must still send one."""
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        first = await asyncio.wait_for(ws.recv(), timeout=2.0)
    assert first == b""


async def test_scrollback_replay_on_reconnect(server):
    """A session outlives its client: reconnecting replays what was shown."""
    session_id = new_session_id()
    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        await run_line(ws, "echo replay_marker; export KEPT=still_here")
    await asyncio.sleep(0.2)

    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        first = await asyncio.wait_for(ws.recv(), timeout=2.0)
        assert b"replay_marker" in first, "the scrollback is the first frame"
        # The same shell, not a new one: its state is still there.
        output = await run_line(ws, "echo $KEPT")
    assert b"still_here" in output


async def test_scrollback_replay_is_capped_at_one_megabyte(server):
    session_id = new_session_id()
    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        await run_line(ws, "head -c 3000000 /dev/zero | tr '\\0' x; echo; echo tail_marker", timeout=30)
    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        first = await asyncio.wait_for(ws.recv(), timeout=5.0)
    assert len(first) == 1024 * 1024
    assert b"tail_marker" in first[-4096:], "the newest megabyte is the one kept"


async def test_default_session_is_1(server):
    """No ?s= attaches to session "1" (v1 closed the connection instead)."""
    async with websockets.connect(f"{server}/") as ws:
        await run_line(ws, "echo default_marker")
    async with websockets.connect(f"{server}/?s=1") as ws:
        first = await asyncio.wait_for(ws.recv(), timeout=2.0)
    assert b"default_marker" in first


async def test_two_clients_share_one_session(server):
    """A second viewer does not evict the first; both see the output."""
    session_id = new_session_id()
    marker = f"shared_{uuid.uuid4().hex[:8]}"
    async with websockets.connect(f"{server}/?s={session_id}") as ws_a:
        await run_line(ws_a, "true")
        async with websockets.connect(f"{server}/?s={session_id}") as ws_b:
            await asyncio.wait_for(ws_b.recv(), timeout=2.0)  # scrollback
            await ws_a.send(f"echo {marker}\n".encode())
            output_a = await receive_until(ws_a, marker.encode() + b"\r\n")
            output_b = await receive_until(ws_b, marker.encode() + b"\r\n")
    assert marker.encode() in output_a
    assert marker.encode() in output_b


async def test_viewer_attaching_mid_output_gets_every_byte_exactly_once(server):
    """Scrollback plus live stream add up to the output: nothing twice, nothing missing."""
    session_id = new_session_id()
    async with websockets.connect(f"{server}/?s={session_id}") as ws_a:
        await run_line(ws_a, "stty -echo")
        await ws_a.send(b"for i in $(seq 1 3000); do echo line_$i; done; echo fin''ished\n")
        first = asyncio.ensure_future(receive_until(ws_a, b"finished", timeout=30))
        late = []
        for _ in range(5):      # viewers arriving while the lines are being printed
            await asyncio.sleep(0.01)
            async with websockets.connect(f"{server}/?s={session_id}") as ws_b:
                late.append(await receive_until(ws_b, b"finished", timeout=30))
        expected = [b"line_%d" % i for i in range(1, 3001)]
        for seen in [await first, *late]:
            lines = [line for line in seen.split(b"\r\n") if line.startswith(b"line_")]
            assert lines == expected


async def test_viewer_that_stops_reading_holds_up_nobody_and_is_dropped(server, monkeypatch):
    """A connection that died without a close (a restored machine has only those)."""
    monkeypatch.setattr(terminal, "DROP_GRACE", 120.0)   # this one does read again, in its own time
    session_id = new_session_id()
    stuck = await websockets.connect(f"{server}/?s={session_id}", max_queue=1)   # never read from
    try:
        async with websockets.connect(f"{server}/?s={session_id}") as ws:
            began = asyncio.get_running_loop().time()
            # 40 MB of output: far more than the stuck viewer's buffers and backlog can take.
            await ws.send(b"head -c 40000000 /dev/zero | tr '\\0' x; echo; echo all''_printed\n")
            assert await skip_until(ws, b"all_printed", timeout=60) > 40_000_000
            assert asyncio.get_running_loop().time() - began < 30
            # What the stuck viewer was owed was forgotten, not kept for it.
            owed = [viewer.pending for viewer in server.mgr.peek(session_id).connections if viewer.dropped]
            assert owed == [0]
        # When it finally reads, it finds the close.
        with pytest.raises(websockets.exceptions.ConnectionClosed) as closed:
            while True:
                await asyncio.wait_for(stuck.recv(), timeout=10)
        assert closed.value.rcvd is not None and closed.value.rcvd.code == 1013
    finally:
        await stuck.close()


async def test_viewer_that_never_takes_its_close_is_cut_off(server, monkeypatch):
    monkeypatch.setattr(terminal, "DROP_GRACE", 0.3)
    session_id = new_session_id()
    stuck = await websockets.connect(f"{server}/?s={session_id}", max_queue=1)   # never read from
    try:
        async with websockets.connect(f"{server}/?s={session_id}") as ws:
            await ws.send(b"head -c 40000000 /dev/zero | tr '\\0' x; echo; echo all''_printed\n")
            await skip_until(ws, b"all_printed", timeout=60)
            session = server.mgr.peek(session_id)
            deadline = asyncio.get_running_loop().time() + 10
            while len(session.connections) > 1:          # the daemon lets go of it by itself
                assert asyncio.get_running_loop().time() < deadline, "the stuck viewer is still attached"
                await asyncio.sleep(0.05)
            assert b"still_fine" in await run_line(ws, "echo still_fine")
    finally:
        await stuck.close()


async def test_output_that_piled_up_arrives_in_bounded_messages(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await run_line(ws, "stty -echo")
        await ws.send(b"head -c 3000000 /dev/zero | tr '\\0' x; echo; echo all''_printed\n")
        await asyncio.sleep(0.5)                          # not reading: the output waits for us
        sizes, tail = [], b""
        while b"all_printed" not in tail:
            message = await asyncio.wait_for(ws.recv(), timeout=30)
            if isinstance(message, str):
                continue
            sizes.append(len(message))
            tail = (tail + message)[-4096:]
        assert sum(sizes) > 3_000_000
        assert max(sizes) <= terminal.MAX_FRAME


async def test_last_output_before_the_shell_exits_still_arrives(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await ws.send(b"echo good''bye; exit\n")
        seen = b""
        with pytest.raises(websockets.exceptions.ConnectionClosed) as closed:
            while True:
                message = await asyncio.wait_for(ws.recv(), timeout=8.0)
                if isinstance(message, bytes):
                    seen += message
    assert b"goodbye" in seen
    assert closed.value.rcvd.code == 1000


async def test_two_sessions_are_isolated(server):
    sid_a, sid_b = new_session_id(), new_session_id()
    marker = f"only_in_a_{uuid.uuid4().hex[:8]}"
    async with websockets.connect(f"{server}/?s={sid_a}") as ws_a, \
               websockets.connect(f"{server}/?s={sid_b}") as ws_b:
        await run_line(ws_b, "true")
        output_a = await run_line(ws_a, f"echo {marker}")
        output_b = await receive_until_quiet(ws_b, timeout=0.7)
    assert marker.encode() in output_a
    assert marker.encode() not in output_b


async def test_resize_reaches_the_shell(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await ws.send(json.dumps({"type": "resize", "cols": 160, "rows": 50}))
        output = await run_line(ws, "stty size")
    assert b"50 160" in output


async def test_malformed_control_messages_are_ignored(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        for text in ("not json", "[]", '{"type": "resize"}', '{"type": "resize", "cols": "x", "rows": 1}',
                     '{"type": "launch_missiles"}'):
            await ws.send(text)
        output = await run_line(ws, "echo still_alive")
    assert b"still_alive" in output


async def test_shell_exit_closes_connection(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await ws.send(b"exit\n")
        with pytest.raises(websockets.exceptions.ConnectionClosed):
            while True:
                await asyncio.wait_for(ws.recv(), timeout=8.0)


async def test_session_is_recreated_after_its_shell_exits(server):
    session_id = new_session_id()
    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        await run_line(ws, "echo first_life")
        await ws.send(b"exit\n")
        with pytest.raises(websockets.exceptions.ConnectionClosed):
            while True:
                await asyncio.wait_for(ws.recv(), timeout=8.0)
    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        first = await asyncio.wait_for(ws.recv(), timeout=2.0)
        assert b"first_life" not in first, "a new shell starts with no scrollback"
        output = await run_line(ws, "echo second_life")
    assert b"second_life" in output


async def test_new_session_works_after_shell_exit(server):
    """A new session reusing an exited shell's fd number must still get output."""
    for i in range(5):
        async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
            await ws.send(b"exit\n")
            with pytest.raises(websockets.exceptions.ConnectionClosed):
                await receive_until_quiet(ws, timeout=5.0)
        async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
            output = await run_line(ws, f"echo after_exit_{i}")
        assert f"after_exit_{i}".encode() in output


async def test_unknown_query_parameters_are_ignored(server):
    """v1's ?token= and ?session= no longer mean anything, and do no harm."""
    session_id = new_session_id()
    async with websockets.connect(f"{server}/pty?s={session_id}&token=placeholder&session=other") as ws:
        await run_line(ws, "echo token_ok")
    async with websockets.connect(f"{server}/?s={session_id}") as ws:
        assert b"token_ok" in await asyncio.wait_for(ws.recv(), timeout=2.0)


async def test_many_open_terminals_do_not_starve_other_work(server):
    """Live shells hold no threads: with 40 open, a new one still answers at once."""
    terminals = [await websockets.connect(f"{server}/?s={new_session_id()}") for _ in range(40)]
    try:
        async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
            output = await run_line(ws, "echo not_starved", timeout=15)
        assert b"not_starved" in output
    finally:
        for t in terminals:
            await t.close()


# ─── shells: one terminal window, several sessions ─────────────────────────

async def test_shells_are_listed_after_the_scrollback(server):
    """Integer ids in numeric order, the rest after them in lexicographic order."""
    for session_id in ("10", "b", "2", "a"):
        async with websockets.connect(f"{server}/?s={session_id}") as ws:
            await run_line(ws, "true")
    async with websockets.connect(f"{server}/?s=1") as ws:
        first = await asyncio.wait_for(ws.recv(), timeout=2.0)
        assert isinstance(first, bytes), "the scrollback is still the first frame"
        assert await next_shells(ws) == ["1", "2", "10", "a", "b"]


async def test_a_viewer_of_an_existing_shell_gets_the_list_too(server):
    async with websockets.connect(f"{server}/?s=1") as ws_a:
        await run_line(ws_a, "true")
        async with websockets.connect(f"{server}/?s=1") as ws_b:
            assert isinstance(await asyncio.wait_for(ws_b.recv(), timeout=2.0), bytes)
            assert await next_shells(ws_b) == ["1"]


async def test_a_new_shell_is_announced_to_every_viewer(server):
    async with websockets.connect(f"{server}/?s=1") as ws_1:
        await shells_become(ws_1, ["1"])
        async with websockets.connect(f"{server}/?s=2") as ws_2:
            await shells_become(ws_2, ["1", "2"])
            await shells_become(ws_1, ["1", "2"])


async def test_a_shell_that_exits_is_dropped_from_the_list(server):
    async with websockets.connect(f"{server}/?s=1") as ws_1, \
               websockets.connect(f"{server}/?s=2") as ws_2:
        await shells_become(ws_1, ["1", "2"])
        await ws_2.send(b"exit\n")
        assert await closes(ws_2) == 1000
        await shells_become(ws_1, ["1"])


async def test_sandboxes_sharing_a_test_container_each_have_shells_of_their_own(server):
    """The fake provider names its sandbox in a header: each sandbox's shell 1 is its own."""
    one = {terminal.SCOPE_HEADER: "m1"}
    two = {terminal.SCOPE_HEADER: "m2"}
    async with websockets.connect(f"{server}/?s=1", additional_headers=one) as ws_a:
        await shells_become(ws_a, ["1"])
        await run_line(ws_a, "export MARK=first-sandbox")
        async with websockets.connect(f"{server}/?s=1", additional_headers=two) as ws_b, \
                   websockets.connect(f"{server}/?s=2", additional_headers=two) as ws_c:
            await shells_become(ws_c, ["1", "2"])
            output = await run_line(ws_b, 'echo "[mark:$MARK]"')
            assert b"[mark:]" in output
            # The first sandbox still lists only its own shell.
            await shells_become(ws_a, ["1"])


def test_a_scope_lists_its_own_shells_by_their_own_names():
    ids = ["1", "m1/2", "m1/10", "m2/1", "a"]
    assert terminal.shells_of("", ids) == ["1", "a"]
    assert terminal.shells_of("m1", ids) == ["2", "10"]
    assert terminal.scoped("m1", "3") == "m1/3" and terminal.scoped("", "3") == "3"


def _process_gone(pid: int) -> bool:
    """Exited, reaped or not (the tests' PID 1 may not reap orphans)."""
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] == "Z"
    except FileNotFoundError:
        return True


async def test_close_ends_the_shell_for_all_its_viewers_and_tells_the_rest(server):
    async with websockets.connect(f"{server}/?s=1") as ws_a, \
               websockets.connect(f"{server}/?s=1") as ws_b, \
               websockets.connect(f"{server}/?s=2") as ws_other:
        await shells_become(ws_other, ["1", "2"])
        # A job of the shell's, which closing the terminal hangs up too.
        output = await run_line(ws_a, "sleep 600 & echo job_pid=$!")
        job = int(output.split(b"job_pid=")[-1].split(b"\r")[0])
        shell = server.mgr.peek("1").proc

        await ws_a.send(json.dumps({"type": "close"}))
        assert await closes(ws_a) == 1000
        assert await closes(ws_b) == 1000
        await shells_become(ws_other, ["2"])

        deadline = asyncio.get_running_loop().time() + 5
        while shell.poll() is None or not _process_gone(job):
            assert asyncio.get_running_loop().time() < deadline, "the shell or its job outlived the close"
            await asyncio.sleep(0.05)
        assert server.mgr.peek("1") is None
        assert b"still_here" in await run_line(ws_other, "echo still_''here")

    # The id is free again: attaching starts a new, empty shell.
    async with websockets.connect(f"{server}/?s=1") as ws:
        assert await asyncio.wait_for(ws.recv(), timeout=2.0) == b""


# ─── the shell a session gets ───────────────────────────────────────────────

async def test_shell_is_a_login_shell_in_the_workspace_with_a_sane_terminal(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        output = await run_line(
            ws, 'shopt -q login_shell && echo login_''yes; echo "cwd=$PWD"; echo "term=$TERM"; '
                'locale charmap; tty')
    assert b"login_yes" in output
    assert f"cwd={os.environ['GC_WORKSPACE']}".encode() in output
    assert b"term=xterm-256color" in output
    assert b"UTF-8" in output
    assert b"/dev/pts/" in output


async def test_ctrl_c_interrupts_the_foreground_job(server):
    """The PTY is the shell's controlling terminal (job control works)."""
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await run_line(ws, "true")
        await ws.send(b"sleep 600\n")
        await asyncio.sleep(0.5)
        await ws.send(b"\x03")
        output = await run_line(ws, "echo status_$?", timeout=5)
    assert b"status_130" in output


async def test_utf8_roundtrip(server):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        output = await run_line(ws, "printf 'caf\\303\\251 \\346\\227\\245\\346\\234\\254\\n'")
    assert "café 日本".encode() in output


async def test_large_paste_arrives_whole(server, tmp_path):
    """A paste far larger than the PTY's input queue is neither dropped nor reordered."""
    target = tmp_path / "paste.txt"
    lines = "".join(f"{i:06d} " + "x" * 72 + "\n" for i in range(4000))  # 320 KB
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await run_line(ws, "stty -echo")
        await ws.send(f"cat > {target}\n".encode())
        await asyncio.sleep(0.3)
        await ws.send(lines.encode())
        await ws.send(b"\x04")
        await run_line(ws, "true", timeout=30)
    assert target.read_text() == lines


# ─── activity ───────────────────────────────────────────────────────────────

async def test_input_stamps_activity(server, stamps):
    async with websockets.connect(f"{server}/?s={new_session_id()}") as ws:
        await asyncio.wait_for(ws.recv(), timeout=2.0)
        assert not stamps.stamped
        await ws.send(b"e")
        await receive_until(ws, b"e")
    assert stamps.stamped


async def test_untouched_terminal_window_stamps_nothing(server, stamps):
    """Attach, replay, resize, output, pings and xterm's own replies: no stamp.

    This is everything an open TerminalView does while nobody types, with a
    busy shell behind it.
    """
    session_id = new_session_id()
    async with websockets.connect(f"{server}/?s={session_id}") as typist:
        # Someone starts a job that keeps printing (and asks the terminal a question).
        await typist.send(b"for i in 1 2 3 4 5 6; do printf 'tick\\033[c\\n'; sleep 0.25; done; echo job''_done\n")
        await receive_until(typist, b"tick")
        stamps.reset()

        async with websockets.connect(f"{server}/?s={session_id}") as window:
            await asyncio.wait_for(window.recv(), timeout=2.0)             # scrollback replay
            await window.send(json.dumps({"type": "resize", "cols": 100, "rows": 30}))
            for reply in XTERM_AUTO_REPLIES:                                # xterm answering queries
                await window.send(reply)
            await window.send(b"")
            await (await window.ping())
            await receive_until(window, b"job_done")                        # live output
            await window.send(json.dumps({"type": "resize", "cols": 120, "rows": 40}))
        await asyncio.sleep(0.1)
    assert not stamps.stamped


def test_report_only_recognises_the_emulators_own_answers():
    for reply in XTERM_AUTO_REPLIES + [
        b"\x1b[0n", b"\x1b[?1u", b"\x1b[?2026;2$y", b"\x1b[8;24;80t", b"\x1b[O",
        b"\x1b]11;rgb:0000/0000/0000\x1b\\", b"\x1b]10;rgb:ffff/ffff/ffff\x07", b"\x1bP>|xterm.js(5.5.0)\x1b\\",
        b"\x1b[?1;2c\x1b[24;80R",
    ]:
        assert is_report_only(reply), reply


def test_report_only_never_swallows_what_a_person_does():
    for typed in [
        b"a", b"\r", b"\x03", b"\x1b", b"\x1b[A", b"\x1b[B", b"\x1bOP", b"\x1b[15~", b"\x1b[3~",
        b"\x1b[200~pasted\x1b[201~",       # bracketed paste
        b"\x1b[<0;10;5M", b"\x1b[M !!",     # mouse
        b"\x1b[?1;2cx",                     # a reply with a keystroke behind it
        b"",
    ]:
        assert not is_report_only(typed), typed


# ─── addressing ─────────────────────────────────────────────────────────────

def test_session_id_from_path():
    assert session_id_from_path("/?s=abc-123") == "abc-123"
    assert session_id_from_path("/pty?s=7&token=tok") == "7"
    assert session_id_from_path("/") == "1"
    assert session_id_from_path("/?s=") == "1"
    assert session_id_from_path("/?session=abc") == "1"


# ─── the daemon as the image runs it ────────────────────────────────────────

async def test_daemon_process_serves_and_stops_on_sigterm():
    port = free_port()
    proc = start_module("gcd.terminal", "--port", str(port))
    try:
        await asyncio.to_thread(wait_for_port, port)
        async with websockets.connect(f"ws://127.0.0.1:{port}/?s=x") as ws:
            output = await run_line(ws, "echo from_the_daemon")
        assert b"from_the_daemon" in output
    finally:
        code = await asyncio.to_thread(stop_process, proc)
    assert code == 0, "SIGTERM is a clean stop"
