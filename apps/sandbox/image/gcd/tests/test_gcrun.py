"""
gc-run (gcrun.py), called the way the backend calls it: as a command, one
call per step, reading the JSON it prints. A few internals are tested in
process where a real clock or a week of waiting would be needed.
"""
import json
import os
import signal
import socket
import stat
import subprocess
import sys
import time

import pytest

from gcd import activity, gcrun

# The installed command when the tests run against the installed package (in the image), the module
# anywhere else (a machine with an older gc-run installed included).
GC_RUN = (["/usr/local/bin/gc-run"] if os.path.dirname(os.path.abspath(gcrun.__file__)) == "/opt/gc/src/gcd"
          and os.path.exists("/usr/local/bin/gc-run") else [sys.executable, "-m", "gcd.gcrun"])
CANARY = "canary-value-that-must-never-be-printed"
DAY = 24 * 3600


def gc_run(*args: str, env: "dict | None" = None, timeout: float = 30.0) -> subprocess.CompletedProcess:
    return subprocess.run([*GC_RUN, *args], capture_output=True, timeout=timeout,
                          env={**os.environ, "CANARY_SECRET": CANARY, **(env or {})})


def ok(*args: str, **kwargs) -> dict:
    """Run a subcommand that must succeed; its one line of JSON."""
    result = gc_run(*args, **kwargs)
    assert result.returncode == 0, result.stderr.decode()
    assert result.stderr == b""
    assert result.stdout.endswith(b"\n") and result.stdout.count(b"\n") == 1, "exactly one line"
    return json.loads(result.stdout)


def start(run_id: str, command: str, *options: str, **kwargs) -> dict:
    return ok("start", "--id", run_id, *options, "--", command, **kwargs)


def wait(run_id: str, timeout: float = 20) -> dict:
    return ok("wait", "--id", run_id, "--timeout", str(timeout))


def status() -> dict:
    return ok("status")


def run_of(run_id: str) -> dict:
    return next(run for run in status()["runs"] if run["id"] == run_id)


def log_of(run_id: str) -> bytes:
    result = gc_run("tail", "--id", run_id, "--bytes", "10000000")
    assert result.returncode == 0
    return result.stdout


def alive(pid: int) -> bool:
    try:
        with open(f"/proc/{pid}/stat", "rb") as f:
            return f.read().rsplit(b")", 1)[1].split()[0] not in (b"Z", b"X")
    except OSError:
        return False


def until(predicate, timeout: float = 10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.02)
    raise AssertionError("condition not met in time")


@pytest.fixture(autouse=True)
def no_runs_left_behind(machine):
    yield
    for name in os.listdir(machine / "runs") if (machine / "runs").is_dir() else []:
        for key in ("pid", "supervisor_pid"):
            try:
                pid = json.loads((machine / "runs" / name / "meta.json").read_text()).get(key)
                os.killpg(pid, signal.SIGKILL) if key == "pid" else os.kill(pid, signal.SIGKILL)
            except (OSError, ValueError, TypeError, ProcessLookupError):
                pass


def fabricate(machine, run_id: str, *, exit_code: "int | None" = 0, ended_ago: float = 60.0,
              started_ago: float = 120.0, hold: bool = False) -> None:
    """A finished run on disk, as an earlier `gc-run start` would have left it."""
    path = machine / "runs" / run_id
    path.mkdir(parents=True)
    now = time.time()
    (path / "command").write_text("true\n")
    (path / "meta.json").write_text(json.dumps({
        "id": run_id, "command": "true", "cwd": "/workspace", "hold": hold, "env": [],
        "started_at": int(now - started_ago), "supervisor_pid": 2 ** 22 - 3, "supervisor_start": 1,
        "pid": 2 ** 22 - 2, "pid_start": 1}))
    (path / "log").write_text("done\n")
    (path / "pid").write_text(f"{2 ** 22 - 2}\n")
    os.utime(path / "log", (now - ended_ago, now - ended_ago))
    if exit_code is not None:
        (path / "exit").write_text(f"{exit_code}\n")
        os.utime(path / "exit", (now - ended_ago, now - ended_ago))


# ─── start ──────────────────────────────────────────────────────────────────

def test_start_returns_at_once_and_the_command_keeps_running(machine):
    began = time.monotonic()
    result = start("r1", "sleep 300")
    assert time.monotonic() - began < 3.0, "start must not wait for the command (or for its output pipes)"
    assert result == {"id": "r1", "pid": result["pid"], "started": True}
    assert isinstance(result["pid"], int) and alive(result["pid"])
    assert run_of("r1")["state"] == "running"


def test_run_leads_its_own_session_and_process_group(machine):
    pid = start("r1", "sleep 300")["pid"]
    assert os.getpgid(pid) == pid
    assert os.getsid(pid) == pid
    assert os.getsid(pid) != os.getsid(0)


def test_start_writes_the_runs_files(machine):
    pid = start("r1", "echo hello; sleep 300", "--hold", "--env", f"SECRET_THING={CANARY}")["pid"]
    path = machine / "runs" / "r1"
    until(lambda: (path / "log").exists() and (path / "log").read_text() == "hello\n")
    assert (path / "command").read_text() == "echo hello; sleep 300\n"
    assert (path / "pid").read_text() == f"{pid}\n"
    meta = json.loads((path / "meta.json").read_text())
    assert meta["id"] == "r1"
    assert meta["command"] == "echo hello; sleep 300"
    assert meta["cwd"] == os.environ["GC_WORKSPACE"]
    assert meta["hold"] is True
    assert meta["env"] == ["SECRET_THING"], "names only"
    assert meta["pid"] == pid
    assert abs(meta["started_at"] - time.time()) < 10
    assert not (path / "exit").exists()
    # Nothing the run's files say is readable by anyone but root, and no value of --env is in them.
    assert stat.S_IMODE(os.stat(machine / "runs").st_mode) == 0o700
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o700
    for name in ("command", "meta.json", "log", "pid"):
        assert stat.S_IMODE(os.stat(path / name).st_mode) == 0o600, name
        assert CANARY not in (path / name).read_text(), name


def test_exit_code_is_recorded(machine):
    start("r1", "exit 7")
    assert wait("r1") == {"id": "r1", "exit_code": 7, "timed_out": False}
    assert (machine / "runs" / "r1" / "exit").read_text() == "7\n"
    run = run_of("r1")
    assert (run["state"], run["exit_code"]) == ("exited", 7)
    assert abs(run["ended_at"] - time.time()) < 10


def test_successful_run_exits_zero(machine):
    start("r1", "true")
    assert wait("r1")["exit_code"] == 0


@pytest.mark.parametrize("sig, code", [("TERM", 143), ("KILL", 137), ("INT", 130)])
def test_death_by_signal_is_128_plus_the_signal(machine, sig, code):
    start("r1", f"kill -{sig} $$")
    assert wait("r1")["exit_code"] == code


def test_missing_command_is_127_like_a_shell(machine):
    start("r1", "definitely-not-a-command-xyz")
    assert wait("r1")["exit_code"] == 127
    assert b"not found" in log_of("r1")


def test_stdout_and_stderr_share_the_log_in_the_order_written(machine):
    start("r1", "for i in 1 2 3 4 5; do echo out$i; echo err$i >&2; done")
    wait("r1")
    assert log_of("r1") == b"".join(b"out%d\nerr%d\n" % (i, i) for i in range(1, 6))


def test_log_is_not_buffered(machine):
    start("r1", "echo first line; sleep 300")
    until(lambda: log_of("r1") == b"first line\n", timeout=5)


def test_command_is_a_shell_string_in_a_login_shell(machine):
    start("r1", "shopt -q login_shell && echo login; echo a b | tr a-z A-Z && echo \"q'uoted\" > out.txt; cat out.txt")
    wait("r1")
    assert log_of("r1") == b"login\nA B\nq'uoted\n"


def test_command_words_after_the_separator_are_joined(machine):
    ok("start", "--id", "r1", "--", "echo", "one", "two;", "echo", "three")
    wait("r1")
    assert log_of("r1") == b"one two\nthree\n"


def test_cwd_defaults_to_the_workspace_and_can_be_given(machine, tmp_path):
    start("r1", "pwd")
    other = tmp_path / "elsewhere"
    other.mkdir()
    start("r2", "pwd", "--cwd", str(other))
    wait("r1"), wait("r2")
    assert log_of("r1").decode().strip() == os.environ["GC_WORKSPACE"]
    assert log_of("r2").decode().strip() == str(other)


def test_environment_is_callers_then_secrets_then_env_then_run_id(machine):
    (machine / "secrets.env").write_text("export FROM_SECRETS='placeholder-1'\nexport BOTH='from secrets'\n")
    start("r1", 'echo "$FROM_CALLER|$FROM_SECRETS|$BOTH|$EXTRA|$GC_RUN_ID|$IS_SANDBOX"',
          "--env", "BOTH=from env", "--env", "EXTRA=a=b c",
          env={"FROM_CALLER": "caller", "IS_SANDBOX": "1"})
    wait("r1")
    assert log_of("r1") == b"caller|placeholder-1|from env|a=b c|r1|1\n"


def test_secrets_file_is_parsed_not_executed(machine, tmp_path):
    marker = tmp_path / "executed"
    (machine / "secrets.env").write_text(f"touch {marker}\nexport GOOD='yes'\nexport EVIL=$(touch {marker})\n")
    start("r1", 'echo "good=$GOOD evil=${EVIL-unset}"')
    wait("r1")
    assert log_of("r1") == b"good=yes evil=unset\n"
    assert not marker.exists()


def test_start_is_idempotent(machine, tmp_path):
    counter = tmp_path / "ran"
    first = start("r1", f"echo x >> {counter}; sleep 300")
    until(counter.exists)
    again = start("r1", f"echo y >> {counter}; echo different")
    assert first["started"] is True
    assert again == {"id": "r1", "pid": first["pid"], "started": False}
    time.sleep(0.3)
    assert counter.read_text() == "x\n", "the second command never ran"
    assert (machine / "runs" / "r1" / "command").read_text().startswith("echo x")


def test_start_of_a_finished_id_does_not_run_it_again(machine, tmp_path):
    counter = tmp_path / "ran"
    first = start("r1", f"echo x >> {counter}")
    wait("r1")
    again = start("r1", f"echo x >> {counter}")
    assert again == {"id": "r1", "pid": first["pid"], "started": False}
    time.sleep(0.3)
    assert counter.read_text() == "x\n"
    assert run_of("r1")["exit_code"] == 0


def test_simultaneous_starts_of_one_id_run_it_once(machine, tmp_path):
    counter = tmp_path / "ran"
    command = [*GC_RUN, "start", "--id", "race", "--", f"echo x >> {counter}; sleep 300"]
    procs = [subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(8)]
    results = [json.loads(p.communicate(timeout=30)[0]) for p in procs]
    assert sorted(r["started"] for r in results) == [False] * 7 + [True]
    assert len({r["pid"] for r in results}) == 1, "every caller learns the same pid"
    time.sleep(0.3)
    assert counter.read_text() == "x\n"


def test_run_outlives_the_caller_and_its_process_group(machine):
    """The exec API may kill everything it started once the call returns."""
    caller = subprocess.Popen(
        ["/bin/bash", "-c", " ".join(GC_RUN) + " start --id r1 -- 'sleep 300'; sleep 300"],
        stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
    pid = json.loads(caller.stdout.readline())["pid"]
    os.killpg(caller.pid, signal.SIGKILL)
    caller.wait()
    time.sleep(0.3)
    assert alive(pid)
    assert run_of("r1")["state"] == "running"
    # ... and its exit is still recorded afterwards: the supervisor survived too.
    assert ok("kill", "--id", "r1") == {"id": "r1", "killed": True}
    assert run_of("r1")["exit_code"] == 143


def test_run_ignores_no_signals_it_did_not_choose_to(machine):
    """The supervisor must not hand its own signal dispositions to the command."""
    start("r1", "trap -p; grep -E '^Sig(Ign|Blk)' /proc/$$/status")
    wait("r1")
    lines = dict(line.split(":\t") for line in log_of("r1").decode().splitlines() if line.startswith("Sig"))
    assert int(lines["SigIgn"], 16) & ((1 << 14) | (1 << 1) | (1 << 0)) == 0, "TERM, INT and HUP are not ignored"
    assert int(lines["SigBlk"], 16) == 0


@pytest.mark.parametrize("bad", ["", ".hidden", "-dash", "../escape", "a/b", "a b", "a\nb", "x" * 129, "é"])
def test_invalid_run_id_is_a_usage_error(machine, bad):
    result = gc_run("start", f"--id={bad}", "--", "true")
    assert result.returncode == 2
    assert result.stdout == b""
    assert not (machine / "runs").exists() or os.listdir(machine / "runs") == []


@pytest.mark.parametrize("good", ["a", "0", "run-1", "A.b_c-9", "x" * 128, "3f2a9c1e-7b1d-4c58-9a3e-0d6b5a2f4e10"])
def test_valid_run_ids(machine, good):
    assert start(good, "true")["started"] is True


def test_start_usage_errors(machine, tmp_path):
    assert gc_run("start", "--id", "r1").returncode == 2                      # no command
    assert gc_run("start", "--id", "r1", "--", "   ").returncode == 2         # an empty one
    assert gc_run("start", "--", "true").returncode == 2                      # no id
    assert gc_run("start", "--id", "r1", "--cwd", str(tmp_path / "missing"), "--", "true").returncode == 2
    assert gc_run("start", "--id", "r1", "--env", "NOEQUALS", "--", "true").returncode == 2
    assert gc_run("start", "--id", "r1", "--env", "1BAD=x", "--", "true").returncode == 2
    assert gc_run().returncode == 2
    assert gc_run("frobnicate").returncode == 2
    assert not (machine / "runs" / "r1").exists(), "a refused start leaves nothing behind"


def test_errors_never_contain_environment_values(machine, tmp_path):
    env = {"gcs_be_owner__API_KEY": CANARY}
    failures = [
        gc_run("start", "--id", "r1", "--env", f"BAD NAME={CANARY}", "--", "true", env=env),
        gc_run("start", "--id", "r1", "--env", CANARY, "--", "true", env=env),
        gc_run("start", "--id", "bad/id", "--env", f"OK={CANARY}", "--", "true", env=env),
        gc_run("start", "--id", "r1", "--cwd", "/nope", "--env", f"OK={CANARY}", "--", "true", env=env),
        gc_run("wait", "--id", "unknown", "--timeout", "1", env=env),
        gc_run("tail", "--id", "unknown", env=env),
        gc_run("kill", "--id", "unknown", env=env),
        gc_run("wait", "--id", "r1", "--timeout", "soon", env=env),
    ]
    for result in failures:
        assert result.returncode != 0
        assert result.stderr, "an error says something"
        assert CANARY.encode() not in result.stderr + result.stdout
    # And where the state directory cannot be written at all:
    blocker = tmp_path / "file"
    blocker.write_text("")
    for args in (("sync-secrets",), ("start", "--id", "r1", "--env", f"OK={CANARY}", "--", "true")):
        result = gc_run(*args, env={**env, "GC_STATE_DIR": str(blocker / "below")})
        assert result.returncode == 1
        assert result.stderr and CANARY.encode() not in result.stderr + result.stdout


def test_start_stamps_activity_each_call(machine, stamps):
    start("r1", "sleep 300")
    assert stamps.stamped
    stamps.reset()
    start("r1", "sleep 300")
    assert stamps.stamped, "a repeated start is still someone using the machine"


# ─── status ─────────────────────────────────────────────────────────────────

def test_status_of_a_fresh_machine(machine):
    result = status()
    assert set(result) == {"now", "last_activity", "runs", "ports", "daemons", "agents"}
    assert abs(result["now"] - time.time()) < 5 and isinstance(result["now"], int)
    assert result["last_activity"] is None
    assert result["runs"] == []
    assert isinstance(result["ports"], list)
    assert set(result["daemons"]) == {"terminal", "browser", "editor", "agents", "docker"}
    assert all(isinstance(v, bool) for v in result["daemons"].values())
    assert result["agents"] == {"working": 0}, "no agents daemon here: nothing is working"


def test_status_reports_last_activity_and_does_not_stamp(machine, stamps):
    assert status()["last_activity"] is None
    assert not stamps.stamped, "polling status is not activity"
    activity.touch(now=1_700_000_000)
    assert status()["last_activity"] == 1_700_000_000


def test_status_run_fields_and_hold_flag(machine):
    start("held", "sleep 300", "--hold")
    start("quick", "exit 4")
    wait("quick")
    runs = {run["id"]: run for run in status()["runs"]}
    assert set(runs["held"]) == {"id", "state", "exit_code", "hold", "started_at", "ended_at"}
    assert runs["held"] == {"id": "held", "state": "running", "exit_code": None, "hold": True,
                            "started_at": runs["held"]["started_at"], "ended_at": None}
    assert runs["quick"]["state"] == "exited" and runs["quick"]["exit_code"] == 4
    assert runs["quick"]["hold"] is False
    assert isinstance(runs["quick"]["started_at"], int) and isinstance(runs["quick"]["ended_at"], float)
    assert runs["quick"]["ended_at"] >= runs["quick"]["started_at"]


def test_a_runs_end_is_to_the_millisecond_so_how_long_it_took_is_not_cut_short(machine):
    # The app takes the start from its own clock; a whole second cut off the end showed a 3 s run as 2 s.
    before = time.time()
    start("timed", "sleep 1.5")
    wait("timed")
    run = next(run for run in status()["runs"] if run["id"] == "timed")
    assert 1.5 <= run["ended_at"] - before < 4
    assert run["ended_at"] == round(run["ended_at"], 3)


def test_status_orders_runs_by_start_then_id(machine):
    fabricate(machine, "b", started_ago=300)
    fabricate(machine, "a", started_ago=300)
    fabricate(machine, "z", started_ago=900)
    fabricate(machine, "c", started_ago=100)
    assert [run["id"] for run in status()["runs"]] == ["z", "a", "b", "c"]


def test_run_whose_processes_vanished_is_exited_with_null_code(machine):
    """The machine was killed mid-run: nobody wrote `exit`."""
    pid = start("r1", "sleep 300")["pid"]
    meta = json.loads((machine / "runs" / "r1" / "meta.json").read_text())
    os.kill(meta["supervisor_pid"], signal.SIGKILL)
    os.killpg(pid, signal.SIGKILL)
    until(lambda: not alive(pid) and not alive(meta["supervisor_pid"]))
    run = run_of("r1")
    assert (run["state"], run["exit_code"], run["ended_at"]) == ("exited", None, None)
    assert wait("r1") == {"id": "r1", "exit_code": None, "timed_out": False}
    assert ok("kill", "--id", "r1") == {"id": "r1", "killed": False}


def test_a_recycled_pid_is_not_mistaken_for_the_run(machine):
    """After a reboot the recorded pid can belong to anything: the start time tells."""
    fabricate(machine, "old", exit_code=None)
    path = machine / "runs" / "old" / "meta.json"
    meta = json.loads(path.read_text())
    meta.update(pid=os.getpid(), pid_start=1, supervisor_pid=os.getpid(), supervisor_start=1)
    path.write_text(json.dumps(meta))
    assert run_of("old")["state"] == "exited"
    assert ok("kill", "--id", "old") == {"id": "old", "killed": False}, "and it is never signalled"


def test_status_prunes_runs_that_ended_over_a_week_ago(machine):
    fabricate(machine, "ancient", ended_ago=8 * DAY, started_ago=9 * DAY)
    fabricate(machine, "recent", ended_ago=6 * DAY, started_ago=30 * DAY)
    fabricate(machine, "vanished-old", exit_code=None, ended_ago=8 * DAY, started_ago=9 * DAY)
    fabricate(machine, "vanished-new", exit_code=None, ended_ago=1 * DAY, started_ago=9 * DAY)
    ids = [run["id"] for run in status()["runs"]]
    assert sorted(ids) == ["recent", "vanished-new"]
    assert sorted(os.listdir(machine / "runs")) == ["recent", "vanished-new"]


def test_status_never_prunes_a_running_run(machine):
    start("long", "sleep 300")
    path = machine / "runs" / "long" / "meta.json"
    meta = json.loads(path.read_text())
    meta["started_at"] = int(time.time()) - 30 * DAY
    path.write_text(json.dumps(meta))
    old = time.time() - 30 * DAY
    os.utime(machine / "runs" / "long" / "log", (old, old))
    assert run_of("long")["state"] == "running"


def test_status_is_fast_with_200_finished_runs(machine):
    for i in range(200):
        fabricate(machine, f"run-{i:03d}", exit_code=i % 3, started_ago=1000 - i, ended_ago=500 - i)
    start("live", "sleep 300")
    timings = []
    for _ in range(3):
        began = time.monotonic()
        result = status()
        timings.append(time.monotonic() - began)
    assert len(result["runs"]) == 201
    print(f"gc-run status with 201 runs: {min(timings) * 1000:.0f} ms (best of 3)")
    assert min(timings) < 0.5, f"status took {min(timings):.2f}s"


def test_status_ignores_stray_entries_in_the_runs_directory(machine):
    (machine / "runs").mkdir()
    (machine / "runs" / ".tmp-thing").mkdir()
    (machine / "runs" / "a file").write_text("x")
    fabricate(machine, "real")
    (machine / "runs" / "broken").mkdir()
    (machine / "runs" / "broken" / "meta.json").write_text("{not json")
    (machine / "runs" / "broken" / "exit").write_text("garbage\n")
    runs = {run["id"]: run for run in status()["runs"]}
    assert set(runs) == {"real", "broken"}
    assert runs["broken"]["state"] == "exited" and runs["broken"]["exit_code"] is None


def listener(host: str, port: int = 0) -> socket.socket:
    sock = socket.socket(socket.AF_INET6 if ":" in host else socket.AF_INET, socket.SOCK_STREAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind((host, port))
    sock.listen(1)
    return sock


def test_status_lists_listening_ports_on_any_address(machine):
    socks = [listener("0.0.0.0"), listener("127.0.0.1")]
    try:
        socks.append(listener("::1"))
    except OSError:
        pass  # no IPv6 loopback here
    connected_only = socket.create_connection(socks[0].getsockname())  # a connection is not a listener
    try:
        ports = status()["ports"]
        assert ports == sorted(ports)
        for sock in socks:
            assert sock.getsockname()[1] in ports
        assert connected_only.getsockname()[1] not in ports
    finally:
        connected_only.close()
        for sock in socks:
            sock.close()


@pytest.mark.parametrize("port", [7780, 7781, 7782, 7783, 7784, 2280, 2281, 22220, 9222, 22, 2375, 2376])
def test_status_never_lists_the_machines_own_ports(machine, port):
    try:
        sock = listener("127.0.0.1", port)
    except OSError:
        pytest.skip(f"port {port} is taken here")
    try:
        assert port not in status()["ports"]
    finally:
        sock.close()


def test_status_never_lists_chromiums_debugging_port(machine, tmp_path):
    sock = listener("127.0.0.1")
    port = sock.getsockname()[1]
    try:
        assert port in status()["ports"]
        shared = tmp_path / "browser" / "shared"
        shared.mkdir(parents=True)
        (shared / "DevToolsActivePort").write_text(f"{port}\n/devtools/browser/x\n")
        assert port not in status()["ports"]
    finally:
        sock.close()


def test_status_never_lists_the_playwright_mcp_servers_own_port(machine, tmp_path):
    sock = listener("127.0.0.1")
    port = sock.getsockname()[1]
    try:
        assert port in status()["ports"]
        (tmp_path / "browser").mkdir(parents=True, exist_ok=True)
        (tmp_path / "browser" / "mcp.port").write_text(f"{port}\n")
        assert port not in status()["ports"]
    finally:
        sock.close()


def test_status_never_lists_sockets_held_by_dockerd(machine, tmp_path):
    """Published container ports are held by dockerd (docker-proxy aside)."""
    script = tmp_path / "dockerd"   # a process is named after its executable
    script.write_text(
        f"#!{sys.executable}\n"
        "import socket, sys, time\n"
        "s = socket.socket(); s.bind(('0.0.0.0', 0)); s.listen(1)\n"
        "print(s.getsockname()[1], flush=True)\n"
        "time.sleep(300)\n")
    script.chmod(0o755)
    proc = subprocess.Popen([str(script)], stdout=subprocess.PIPE)
    try:
        port = int(proc.stdout.readline())
        with open(f"/proc/{proc.pid}/comm") as f:
            if f.read().strip() != "dockerd":
                pytest.skip("under CPU emulation every process is named after the emulated interpreter")
        assert port not in status()["ports"]
    finally:
        proc.kill()
        proc.wait()


# ─── wait ───────────────────────────────────────────────────────────────────

def test_wait_returns_when_the_run_exits(machine):
    start("r1", "sleep 0.6; exit 3")
    began = time.monotonic()
    assert wait("r1", timeout=30) == {"id": "r1", "exit_code": 3, "timed_out": False}
    assert 0.2 < time.monotonic() - began < 5


def test_wait_times_out_while_the_run_goes_on(machine):
    pid = start("r1", "sleep 300")["pid"]
    began = time.monotonic()
    assert wait("r1", timeout=0.7) == {"id": "r1", "exit_code": None, "timed_out": True}
    assert 0.6 < time.monotonic() - began < 4
    assert alive(pid), "waiting never ends the run"


def test_wait_with_zero_timeout_is_a_poll(machine):
    start("r1", "sleep 300")
    began = time.monotonic()
    assert wait("r1", timeout=0)["timed_out"] is True
    assert time.monotonic() - began < 2


def test_wait_on_a_finished_run_returns_at_once(machine):
    fabricate(machine, "done", exit_code=9)
    began = time.monotonic()
    assert wait("done", timeout=60) == {"id": "done", "exit_code": 9, "timed_out": False}
    assert time.monotonic() - began < 2


def test_wait_on_an_unknown_run_is_exit_3(machine):
    result = gc_run("wait", "--id", "nope", "--timeout", "5")
    assert result.returncode == 3
    assert result.stdout == b""
    assert b"unknown run" in result.stderr


def test_wait_needs_a_timeout(machine):
    start("r1", "sleep 300")
    assert gc_run("wait", "--id", "r1").returncode == 2


def test_wait_stamps_activity_when_it_starts_waiting(machine, stamps):
    start("r1", "sleep 300")
    stamps.reset()
    wait("r1", timeout=0.3)
    assert stamps.stamped


def test_wait_on_a_finished_run_stamps_nothing(machine, stamps):
    fabricate(machine, "done")
    wait("done")
    assert not stamps.stamped


def test_wait_stamps_activity_every_interval_while_waiting(machine, monkeypatch, capsys):
    """30 s in production; the same loop with a short interval here."""
    start("r1", "sleep 300")
    touches = []
    monkeypatch.setattr(gcrun, "WAIT_STAMP_EVERY", 0.25)
    monkeypatch.setattr(gcrun.activity, "touch", lambda *a, **k: touches.append(time.monotonic()))
    assert gcrun.main(["wait", "--id", "r1", "--timeout", "1.1"]) == 0
    assert json.loads(capsys.readouterr().out)["timed_out"] is True
    assert 4 <= len(touches) <= 6, touches   # at 0, .25, .5, .75, 1.0


def test_waiting_is_counted_not_clocked(monkeypatch):
    """A restored machine wakes with its clocks far ahead: that is not time waited."""
    clock = [1000.0]
    monkeypatch.setattr(gcrun.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(gcrun.time, "sleep", lambda seconds: clock.__setitem__(0, clock[0] + seconds))
    elapsed = gcrun._Elapsed()
    elapsed.sleep(0.2)
    assert elapsed.total == pytest.approx(0.2)
    clock[0] += 3 * DAY                      # snapshot ... restore
    elapsed.sleep(0.2)
    assert elapsed.total == pytest.approx(1.2), "one step counts for one second at most"
    clock[0] -= 5 * DAY                      # and a clock set back counts for nothing
    elapsed.sleep(0.2)
    assert elapsed.total == pytest.approx(1.2)


# ─── tail ───────────────────────────────────────────────────────────────────

@pytest.fixture
def logged(machine):
    """A finished run with a known log; returns a function that sets the log."""
    fabricate(machine, "r1")

    def write(data: bytes) -> None:
        (machine / "runs" / "r1" / "log").write_bytes(data)

    return write


def tail(*options: str) -> bytes:
    result = gc_run("tail", "--id", "r1", *options)
    assert result.returncode == 0, result.stderr
    return result.stdout


def test_tail_default_is_the_last_16384_bytes(logged):
    data = bytes(range(256)) * 400          # 102400 bytes, not text
    logged(data)
    assert tail() == data[-16384:]
    logged(b"short\n")
    assert tail() == b"short\n"


def test_tail_bytes(logged):
    logged(b"0123456789")
    assert tail("--bytes", "4") == b"6789"
    assert tail("--bytes", "10") == b"0123456789"
    assert tail("--bytes", "1000") == b"0123456789"
    assert tail("--bytes", "0") == b""


def test_tail_lines(logged):
    logged(b"one\ntwo\nthree\n")
    assert tail("--lines", "1") == b"three\n"
    assert tail("--lines", "2") == b"two\nthree\n"
    assert tail("--lines", "3") == b"one\ntwo\nthree\n"
    assert tail("--lines", "99") == b"one\ntwo\nthree\n"
    assert tail("--lines", "0") == b""
    logged(b"one\ntwo\nunfinished")
    assert tail("--lines", "1") == b"unfinished"
    assert tail("--lines", "2") == b"two\nunfinished"
    logged(b"")
    assert tail("--lines", "5") == b""


def test_tail_lines_longer_than_a_read_block(logged):
    lines = [bytes([65 + i]) * 100_000 + b"\n" for i in range(5)]
    logged(b"".join(lines))
    assert tail("--lines", "2") == b"".join(lines[-2:])
    assert tail("--lines", "5") == b"".join(lines)


def test_tail_is_raw(logged):
    data = b"\xff\xfe\x00binary \x1b[31mred\x1b[0m\r\n" + "日本語\n".encode()
    logged(data)
    assert tail() == data
    assert tail("--lines", "1") == "日本語\n".encode()


def test_tail_of_a_live_run_shows_what_it_wrote_so_far(machine):
    start("r1", "echo one; echo two; sleep 300")
    until(lambda: tail() == b"one\ntwo\n", timeout=5)


def test_tail_before_the_run_wrote_anything_is_empty(machine):
    (machine / "runs" / "r1").mkdir(parents=True)
    assert tail() == b""


def test_tail_of_an_unknown_run_is_exit_3(machine):
    result = gc_run("tail", "--id", "nope")
    assert result.returncode == 3
    assert result.stdout == b""
    assert b"unknown run" in result.stderr


def test_tail_takes_bytes_or_lines_not_both(logged):
    assert gc_run("tail", "--id", "r1", "--bytes", "1", "--lines", "1").returncode == 2


# ─── kill ───────────────────────────────────────────────────────────────────

def test_kill_ends_the_whole_process_group(machine, tmp_path):
    pids = tmp_path / "pids"
    leader = start("r1", f"sleep 300 & echo $! >> {pids}; (sleep 300 & echo $! >> {pids}; wait) & wait")["pid"]
    until(lambda: pids.exists() and len(pids.read_text().split()) == 2)
    children = [int(p) for p in pids.read_text().split()]
    began = time.monotonic()
    assert ok("kill", "--id", "r1") == {"id": "r1", "killed": True}
    assert time.monotonic() - began < 4, "a run that honours SIGTERM is not waited on"
    until(lambda: not any(alive(p) for p in [leader, *children]))
    run = run_of("r1")
    assert (run["state"], run["exit_code"]) == ("exited", 143)


def test_kill_uses_sigkill_after_five_seconds(machine):
    pid = start("r1", "trap '' TERM; echo ready; while :; do sleep 0.1; done")["pid"]
    until(lambda: log_of("r1") == b"ready\n")
    began = time.monotonic()
    assert ok("kill", "--id", "r1", timeout=30) == {"id": "r1", "killed": True}
    took = time.monotonic() - began
    assert 4.5 < took < 9, f"SIGKILL after about 5 s, took {took:.1f}"
    assert not alive(pid)
    assert run_of("r1")["exit_code"] == 137


def test_kill_of_a_finished_run_is_false(machine):
    start("r1", "true")
    wait("r1")
    assert ok("kill", "--id", "r1") == {"id": "r1", "killed": False}
    assert run_of("r1")["exit_code"] == 0, "the recorded exit stays"


def test_kill_of_an_unknown_run_is_exit_3(machine):
    result = gc_run("kill", "--id", "nope")
    assert result.returncode == 3
    assert result.stdout == b""


def test_kill_leaves_other_runs_alone(machine):
    start("victim", "sleep 300")
    bystander = start("bystander", "sleep 300")["pid"]
    ok("kill", "--id", "victim")
    assert alive(bystander)
    assert run_of("bystander")["state"] == "running"


# ─── sync-secrets ───────────────────────────────────────────────────────────

def sync(env: dict) -> dict:
    clean = {k: v for k, v in os.environ.items() if not k.startswith("gcs_")}
    result = subprocess.run([*GC_RUN, "sync-secrets"], capture_output=True, env={**clean, **env}, timeout=30)
    assert result.returncode == 0, result.stderr
    for value in env.values():
        assert len(value) < 8 or value.encode() not in result.stdout, "names only"
    return json.loads(result.stdout)


def test_sync_secrets_writes_the_file_from_its_environment(machine):
    result = sync({"gcs_backend1_owner2__OPENAI_API_KEY": "placeholder-a",
                   "gcs_backend1_owner2__DB_URL": "placeholder-b",
                   "UNRELATED": "x"})
    assert result == {"names": ["DB_URL", "OPENAI_API_KEY"]}
    path = machine / "secrets.env"
    assert path.read_text() == "export DB_URL='placeholder-b'\nexport OPENAI_API_KEY='placeholder-a'\n"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600


def test_sync_secrets_removes_names_no_longer_attached(machine):
    sync({"gcs_b_o__KEEP": "1", "gcs_b_o__DROP": "2"})
    assert sync({"gcs_b_o__KEEP": "1"}) == {"names": ["KEEP"]}
    assert (machine / "secrets.env").read_text() == "export KEEP='1'\n"
    assert sync({}) == {"names": []}
    assert (machine / "secrets.env").read_text() == ""
    assert stat.S_IMODE(os.stat(machine / "secrets.env").st_mode) == 0o600


def test_sync_secrets_keeps_the_file_private_even_if_it_was_not(machine):
    (machine / "secrets.env").write_text("export OLD='x'\n")
    os.chmod(machine / "secrets.env", 0o644)
    sync({"gcs_b_o__NEW": "1"})
    assert stat.S_IMODE(os.stat(machine / "secrets.env").st_mode) == 0o600
    assert os.listdir(machine) == ["secrets.env"], "no temporary file left"


def test_sync_secrets_name_is_everything_after_the_first_double_underscore(machine):
    result = sync({"gcs_b_o__MY__VAR": "1", "gcs_b_o___LEADING": "2", "gcs_abc123_def456__lower_ok": "3"})
    assert result == {"names": ["MY__VAR", "_LEADING", "lower_ok"]}


def test_sync_secrets_skips_what_is_not_a_secret_variable(machine):
    result = sync({
        "gcs_b_o__1DIGIT_FIRST": "x", "gcs_b_o__HAS-DASH": "x", "gcs_b_o__HAS SPACE": "x", "gcs_b_o__": "x",
        "gcs_B_o__UPPER_BACKEND": "x", "gcs_only__ONE_ID": "x", "GCS_b_o__WRONG_PREFIX": "x",
        "gcs_b_o_SINGLE_UNDERSCORE": "x", "xgcs_b_o__NOT_AT_START": "x", "gcs__o__EMPTY_BACKEND": "x",
        "gcs_b_o__GOOD": "x",
    })
    assert result == {"names": ["GOOD"]}


def test_sync_secrets_same_name_twice_first_in_sorted_order_wins(machine):
    assert sync({"gcs_b_zeta__TOKEN": "from-zeta", "gcs_b_alpha__TOKEN": "from-alpha"}) == {"names": ["TOKEN"]}
    assert (machine / "secrets.env").read_text() == "export TOKEN='from-alpha'\n"


# ─── allow-keys ─────────────────────────────────────────────────────────────

def test_allow_keys_replaces_what_was_allowed(machine):
    assert ok("allow-keys", "codex:OPENAI_API_KEY", "claude:ANTHROPIC_API_KEY", "codex:OPENAI_API_KEY") == {
        "allowed": {"codex": ["OPENAI_API_KEY"], "claude": ["ANTHROPIC_API_KEY"]}}
    path = machine / "agent-keys.json"
    assert stat.S_IMODE(os.stat(path).st_mode) == 0o600
    assert gcrun.read_allowed_keys() == {"codex": ["OPENAI_API_KEY"], "claude": ["ANTHROPIC_API_KEY"]}
    assert ok("allow-keys") == {"allowed": {}}
    assert gcrun.read_allowed_keys() == {}


@pytest.mark.parametrize("pair", ["codex", "codex:", ":OPENAI_API_KEY", "Codex:KEY", "codex:1KEY", "codex:A B"])
def test_allow_keys_refuses_what_is_not_a_pair_and_changes_nothing(machine, pair):
    ok("allow-keys", "codex:OPENAI_API_KEY")
    refused = gc_run("allow-keys", "claude:ANTHROPIC_API_KEY", pair)
    assert refused.returncode == 1, "2 is how an image without the command answers"
    assert gcrun.read_allowed_keys() == {"codex": ["OPENAI_API_KEY"]}


@pytest.mark.parametrize("value", [
    "plain", "with space", "it's", "''", "'; touch /tmp/pwned; '", "$(touch /tmp/pwned)", "`id`", "$HOME",
    'double "quotes"', "back\\slash", "tab\there", "line\nbreak", "", "ünïcödé", "!history", "#comment", "a=b",
])
def test_secret_values_survive_the_shell_exactly(machine, value):
    """Placeholders are opaque strings; whatever they hold, sourcing gives it back."""
    sync({"gcs_b_o__VALUE": value})
    path = machine / "secrets.env"
    sourced = subprocess.run(["/bin/bash", "-c", f'. "{path}"; printf %s "$VALUE"'], capture_output=True)
    assert sourced.stdout.decode() == value
    assert not os.path.exists("/tmp/pwned")
    assert gcrun.read_secrets(str(path)) == {"VALUE": value}, "gc-run start reads the same value"


def test_login_shells_get_the_secrets(machine):
    """/etc/profile.d/gc-secrets.sh, as terminal sessions and editor shells use it."""
    if not os.path.exists("/etc/profile.d/gc-secrets.sh"):
        pytest.skip("not in the image")
    sync({"gcs_b_o__API_KEY": "placeholder-1"})
    clean = {k: v for k, v in os.environ.items() if k != "API_KEY"}
    login = subprocess.run(["/bin/bash", "-lc", 'printf %s "${API_KEY-unset}"'], capture_output=True, env=clean)
    assert login.stdout == b"placeholder-1"
    # A secret attached later reaches the next shell, with nothing restarted.
    sync({"gcs_b_o__API_KEY": "placeholder-2", "gcs_b_o__SECOND": "s"})
    login = subprocess.run(["/bin/bash", "-lc", 'printf %s "$API_KEY/$SECOND"'], capture_output=True, env=clean)
    assert login.stdout == b"placeholder-2/s"
    # Interactive shells that are not login shells (the editor's terminals) too.
    inter = subprocess.run(["/bin/bash", "-ic", 'printf %s "$API_KEY"'], capture_output=True, env=clean,
                           stdin=subprocess.DEVNULL)
    assert inter.stdout == b"placeholder-2"


# ─── open shells: a secret stored or removed later ──────────────────────────

def _refreshes() -> bool:
    try:
        with open("/etc/bash.bashrc") as f:
            return "_gc_secrets_refresh" in f.read()
    except OSError:
        return False


needs_refresh = pytest.mark.skipif(not _refreshes(), reason="not in the image")

SYNC = " ".join(GC_RUN) + " sync-secrets >/dev/null"


def shell_env(**extra: str) -> dict:
    kept = {k: v for k, v in os.environ.items() if not k.startswith("gcs_") and k not in ("PROMPT_COMMAND", "GC_RUN_ID")}
    return {**kept, "TERM": "dumb", **extra}


def typed(script: str, **env: str) -> "list[str]":
    """What an interactive bash prints for commands given one after another, as someone types them."""
    result = subprocess.run(["/bin/bash", "-i"], input=script.encode(), capture_output=True, env=shell_env(**env),
                            timeout=60)
    return result.stdout.decode().splitlines()


class Terminal:
    """An interactive bash on a pty, as a terminal window's shell is: a prompt stays on screen while it is idle."""

    PROMPT = b"<<ready>>"

    def __init__(self, **env: str):
        import pty

        self.master, slave = pty.openpty()
        self.proc = subprocess.Popen(["/bin/bash", "-i"], stdin=slave, stdout=slave, stderr=slave, close_fds=True,
                                     start_new_session=True, env=shell_env(**env))
        os.close(slave)
        # Written so that its echo is not the prompt itself.
        self.send("PS1='<<re''ady>>'")
        self.until_prompt()

    def send(self, line: str) -> None:
        os.write(self.master, line.encode() + b"\n")

    def until_prompt(self, timeout: float = 20.0) -> bytes:
        import select

        seen, deadline = b"", time.monotonic() + timeout
        while self.PROMPT not in seen:
            left = deadline - time.monotonic()
            assert left > 0, f"no prompt; saw {seen!r}"
            if select.select([self.master], [], [], left)[0]:
                seen += os.read(self.master, 65536)
        return seen

    def close(self) -> None:
        self.proc.kill()
        self.proc.wait()
        os.close(self.master)


@needs_refresh
def test_an_open_shell_gets_a_secret_stored_after_it_started(machine):
    said = typed(f"""
echo "before=${{API_KEY-unset}}"
gcs_b_o__API_KEY=placeholder-1 {SYNC}
echo "after=${{API_KEY-unset}}"
gcs_b_o__API_KEY=placeholder-2 gcs_b_o__SECOND=s {SYNC}
echo "changed=$API_KEY/$SECOND"
bash -c 'echo "child=$API_KEY/$SECOND"'
""")
    assert said == ["before=unset", "after=placeholder-1", "changed=placeholder-2/s", "child=placeholder-2/s"]


@needs_refresh
def test_a_secret_stored_while_a_prompt_is_on_screen_reaches_the_command_typed_at_it(machine):
    terminal = Terminal()
    try:
        # The prompt is drawn and the shell is waiting: nothing runs in it until a line is typed.
        sync({"gcs_b_o__API_KEY": "placeholder-1"})
        time.sleep(0.3)
        terminal.send('echo "got=${API_KEY-unset}."')
        assert b"got=placeholder-1." in terminal.until_prompt()
        sync({})
        time.sleep(0.3)
        terminal.send('echo "now=${API_KEY-unset}."')
        assert b"now=unset." in terminal.until_prompt()
    finally:
        terminal.close()


@needs_refresh
def test_a_removed_secret_leaves_an_open_shell_and_nothing_else_does(machine):
    sync({"gcs_b_o__API_KEY": "placeholder-1", "gcs_b_o__KEPT": "k"})
    said = typed(f"""
export MINE=mine
echo "start=$API_KEY/$KEPT/$MINE"
gcs_b_o__KEPT=k {SYNC}
echo "removed=${{API_KEY-unset}}/$KEPT/$MINE"
{SYNC}
echo "none=${{API_KEY-unset}}/${{KEPT-unset}}/$MINE"
""")
    assert said == ["start=placeholder-1/k/mine", "removed=unset/k/mine", "none=unset/unset/mine"]


@needs_refresh
@pytest.mark.parametrize("value", ["plain", "with space", "it's", "''", "$(touch /tmp/pwned)", "`id`", "$HOME",
                                   'double "quotes"', "back\\slash", "line\nbreak\nexport OTHER='x'", "", "a=b"])
def test_an_open_shell_gets_a_later_value_exactly(machine, value):
    said = subprocess.run(
        ["/bin/bash", "-i"], capture_output=True, timeout=60, env=shell_env(NEXT_VALUE=value),
        input=f'gcs_b_o__VALUE="$NEXT_VALUE" {SYNC}\nprintf %s "$VALUE"\nprintf "|%s" "${{OTHER-unset}}"\n'.encode(),
    ).stdout.decode()
    assert said == f"{value}|unset"
    assert not os.path.exists("/tmp/pwned")


@needs_refresh
def test_what_someone_set_by_hand_stays_until_the_secrets_change(machine):
    sync({"gcs_b_o__API_KEY": "placeholder-1"})
    said = typed(f"""
export API_KEY=my-own
true
echo "kept=$API_KEY"
gcs_b_o__API_KEY=placeholder-1 gcs_b_o__SECOND=s {SYNC}
echo "after=$API_KEY"
""")
    assert said == ["kept=my-own", "after=placeholder-1"]


@needs_refresh
def test_the_refresh_leaves_the_shell_as_it_was(machine):
    said = typed("""
true first second last-argument
echo "underscore=$_"
(exit 7)
echo "status=$?"
false
echo "after-false=$?"
echo "prompt=$PROMPT_COMMAND"
""", PROMPT_COMMAND="true")
    assert said == ["underscore=last-argument", "status=7", "after-false=1",
                    'prompt=true; _gc_secrets_refresh "$_" prompt']


@needs_refresh
def test_a_loop_is_not_slowed_by_asking_at_every_command(machine):
    said = typed("""
eval "$(declare -f _gc_secrets_refresh | sed '1s/.*/_gc_secrets_asked()/')"
_gc_secrets_refresh() { asked=$((asked + 1)); _gc_secrets_asked "$@"; }
asked=0
for ((i = 0; i < 20000; i++)); do :; done; echo "asked=$asked"
""")
    assert said and said[-1].startswith("asked=")
    assert int(said[-1].split("=")[1]) < 20, "once, then at most once a second: not once a command"


@needs_refresh
def test_a_loop_that_is_running_gets_a_secret_within_about_a_second(machine):
    said = typed(f"""
for i in 1 2 3 4 5 6 7 8; do [ $i = 2 ] && gcs_b_o__API_KEY=p {SYNC}; echo "$i=${{API_KEY-unset}}"; sleep 0.4; done
""")
    assert said[0] == "1=unset" and said[-1] == "8=p", said
    assert said.index(next(line for line in said if line.endswith("=p"))) <= 5, said


@needs_refresh
def test_a_shell_inside_a_run_and_a_script_are_left_alone(machine):
    sync({"gcs_b_o__API_KEY": "placeholder-1"})
    in_run = typed('echo "trap=$(trap -p DEBUG)/prompt=${PROMPT_COMMAND-unset}"', GC_RUN_ID="r1")
    assert in_run == ["trap=/prompt=unset"]
    script = subprocess.run(["/bin/bash", "-lc", 'echo "trap=$(trap -p DEBUG)/prompt=${PROMPT_COMMAND-unset}/$API_KEY"'],
                            capture_output=True, env=shell_env(), timeout=30)
    assert script.stdout == b"trap=/prompt=unset/placeholder-1\n"


@needs_refresh
def test_a_debug_trap_that_is_already_there_is_kept(machine):
    rc = machine / "rc"
    rc.write_text("trap 'mine=1' DEBUG\n. /etc/bash.bashrc\n")
    said = subprocess.run(["/bin/bash", "--rcfile", str(rc), "-i"], capture_output=True, env=shell_env(), timeout=30,
                          input=f'trap -p DEBUG\ngcs_b_o__API_KEY=p {SYNC}\necho "still=$API_KEY"\n'.encode())
    assert said.stdout.decode().splitlines() == ["trap -- 'mine=1' DEBUG", "still=p"]


def test_a_runs_env_option_wins_over_the_profile_script(machine):
    if not os.path.exists("/etc/profile.d/gc-secrets.sh"):
        pytest.skip("not in the image")
    sync({"gcs_b_o__API_KEY": "from-secrets"})
    start("r1", 'printf %s "$API_KEY"', "--env", "API_KEY=from-env")
    start("r2", 'printf %s "$API_KEY"')
    wait("r1"), wait("r2")
    assert log_of("r1") == b"from-env"
    assert log_of("r2") == b"from-secrets"


# ─── internals ──────────────────────────────────────────────────────────────

def test_secrets_render_and_parse_round_trip(machine):
    secrets = {"A": "1", "B": "it's", "C": "", "D": "x'y'z", "E": "multi\nline"}
    text = gcrun.render_secrets(secrets)
    assert text.splitlines()[0] == "export A='1'"
    assert text.splitlines()[1] == "export B='it'\\''s'"
    (machine / "secrets.env").write_text(text)
    assert gcrun.read_secrets() == secrets


def test_read_secrets_of_a_missing_file_is_empty(machine):
    assert gcrun.read_secrets() == {}


def test_agents_working_is_0_when_the_agents_daemon_does_not_answer_in_time(monkeypatch):
    """A hung daemon costs status half a second, and counts as nothing working."""
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(1)   # accepts, never answers
    monkeypatch.setenv("GC_AGENTS_PORT", str(sock.getsockname()[1]))
    try:
        began = time.monotonic()
        assert gcrun.agents_working() == 0
        assert time.monotonic() - began < gcrun.AGENTS_TIMEOUT + 0.5
    finally:
        sock.close()
