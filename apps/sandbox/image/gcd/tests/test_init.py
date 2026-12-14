"""
gc-init, the supervisor (base/gc-init).

The real one runs dockerd and the daemons on fixed paths, as root. Here its
own main() runs in a forked child with its directories pointed at the test's
and small shell scripts as its services: the supervision is the real code.
"""
import errno
import os
import signal
import stat
import subprocess
import sys
import time

import pytest

from helpers import load_gc_init

pytestmark = pytest.mark.skipif(load_gc_init() is None, reason="gc-init not found")


def until(predicate, timeout: float = 10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.02)
    raise AssertionError("condition not met in time")


def alive(pid: int) -> bool:
    try:
        with open(f"/proc/{pid}/stat", "rb") as f:
            return f.read().rsplit(b")", 1)[1].split()[0] not in (b"Z", b"X")
    except OSError:
        return False


class Rig:
    """Directories and service scripts for supervisors under test."""

    def __init__(self, root):
        self.root = root
        self.supervisors: list[int] = []
        self.services: dict[str, list[str]] = {}
        for name in ("state", "log", "run"):
            (root / name).mkdir()

    def service(self, name: str, body: str = "sleep 300") -> None:
        """A service script: records each start (time and pid), prints a line, then runs *body*."""
        script = self.root / f"svc-{name}"
        script.write_text(f"#!/bin/sh\necho \"$(date +%s.%N) $$\" >> {self.root}/{name}.starts\n"
                          f"echo {name} says hello\n{body}\n")
        script.chmod(0o755)
        self.services[name] = [str(script)]

    def patched(self):
        module = load_gc_init()
        module.STATE_DIR = str(self.root / "state")
        module.LOG_DIR = str(self.root / "log")
        module.RUN_DIR = str(self.root / "run")
        module.WORKSPACE = str(self.root / "workspace")
        module.LOCK_FILE = str(self.root / "run" / "init.lock")
        module.CA_STAMP = str(self.root / "state" / "platform-ca.sha256")
        module.PLATFORM_CA = str(self.root / "no-ca.pem")
        module.STOP_GRACE = 1.5
        module.services = lambda: [module.Service(name, argv) for name, argv in self.services.items()]
        # A supervisor under test leaves the container's own cgroups and
        # iptables alone (the pieces are tested by themselves below).
        module.real_prepare_cgroups = module.prepare_cgroups
        module.prepare_cgroups = lambda *args, **kwargs: True
        module.select_iptables = lambda: None
        return module

    def supervise(self, *argv: str) -> int:
        """Fork a supervisor running gc-init's main(); returns its pid."""
        sys.stdout.flush()
        pid = os.fork()
        if pid == 0:
            code = 70
            try:
                module = self.patched()
                sys.argv = ["gc-init", *argv]
                os.environ["GC_STATE_DIR"] = str(self.root / "state")
                code = module.main()
            finally:
                os._exit(code)
        self.supervisors.append(pid)
        return pid

    def wait_started(self, *names: str) -> None:
        """Each service's script is running: it has a pidfile and has recorded its start."""
        until(lambda: all(self.pid(name) and self.starts(name) for name in names), timeout=30)

    def starts(self, name: str) -> "list[tuple[float, int]]":
        try:
            lines = (self.root / f"{name}.starts").read_text().split("\n")
        except FileNotFoundError:
            return []
        return [(float(line.split()[0]), int(line.split()[1])) for line in lines if line.strip()]

    def pid(self, name: str) -> "int | None":
        try:
            return int((self.root / "run" / f"{name}.pid").read_text())
        except (OSError, ValueError):
            return None

    def log(self) -> str:
        try:
            return (self.root / "log" / "init.log").read_text()
        except OSError:
            return ""

    def cleanup(self) -> None:
        for pid in self.supervisors:
            try:
                os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
            except (ProcessLookupError, ChildProcessError):
                pass
        for name in self.services:
            for _, pid in self.starts(name):
                try:
                    os.killpg(pid, signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    pass


@pytest.fixture
def rig(tmp_path):
    root = tmp_path / "rig"   # tmp_path/state is the gcd fixtures' own
    root.mkdir()
    r = Rig(root)
    yield r
    r.cleanup()


def exit_code(pid: int, timeout: float = 10.0) -> int:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        done, status = os.waitpid(pid, os.WNOHANG)
        if done:
            return os.waitstatus_to_exitcode(status)
        time.sleep(0.02)
    raise AssertionError("supervisor did not exit")


# ─── supervision ────────────────────────────────────────────────────────────

def test_starts_every_service_with_a_pidfile_and_a_log(rig):
    rig.service("alpha")
    rig.service("beta")
    rig.supervise()
    until(lambda: rig.starts("alpha") and rig.starts("beta") and rig.pid("alpha") and rig.pid("beta"))
    for name in ("alpha", "beta"):
        pid = rig.pid(name)
        assert pid == rig.starts(name)[0][1] and alive(pid)
        assert os.getsid(pid) == pid, "each daemon in its own session"
        until(lambda: (rig.root / "log" / f"{name}.log").read_text() == f"{name} says hello\n")
    assert "supervising" in rig.log()


def test_creates_the_machines_directories(rig):
    rig.service("alpha")
    rig.supervise()
    until(lambda: rig.starts("alpha"))
    assert (rig.root / "workspace").is_dir()
    assert stat.S_IMODE(os.stat(rig.root / "state" / "runs").st_mode) == 0o700
    secrets = rig.root / "state" / "secrets.env"
    assert secrets.read_text() == "" and stat.S_IMODE(os.stat(secrets).st_mode) == 0o600


def test_arguments_are_ignored_and_never_executed(rig, tmp_path):
    marker = tmp_path / "executed"
    rig.service("alpha")
    rig.supervise("/bin/sh", "-c", f"touch {marker}")
    until(lambda: rig.starts("alpha"))
    time.sleep(0.3)
    assert not marker.exists()
    assert "arguments ignored" in rig.log()


def test_a_service_that_dies_is_restarted_and_the_others_are_left_alone(rig):
    rig.service("alpha")
    rig.service("beta")
    rig.supervise()
    rig.wait_started("alpha", "beta")
    first, bystander = rig.pid("alpha"), rig.pid("beta")
    os.killpg(first, signal.SIGKILL)
    until(lambda: len(rig.starts("alpha")) == 2)
    until(lambda: rig.pid("alpha") != first)
    assert alive(rig.pid("alpha"))
    assert rig.pid("beta") == bystander and alive(bystander)
    assert len(rig.starts("beta")) == 1
    assert "alpha: killed by signal 9" in rig.log()


def test_a_service_that_keeps_failing_is_restarted_with_growing_delays(rig):
    rig.service("flaky", body="exit 3")
    rig.supervise()
    until(lambda: len(rig.starts("flaky")) >= 4, timeout=15)
    times = [t for t, _ in rig.starts("flaky")][:4]
    gaps = [b - a for a, b in zip(times, times[1:])]
    assert 0.3 < gaps[0] < 1.5, gaps          # 0.5 s
    assert 0.8 < gaps[1] < 2.5, gaps          # 1 s
    assert 1.7 < gaps[2] < 4.5, gaps          # 2 s
    assert gaps[0] < gaps[1] < gaps[2]
    assert "flaky: exited with status 3" in rig.log()


def test_backoff_is_capped_and_starts_over_after_a_stable_run(rig):
    module = rig.patched()
    service = module.Service("x", ["/bin/true"])
    delays = []
    for _ in range(10):
        service.pid, service.started = 1, time.monotonic()      # ran for no time at all
        service.exited(0)
        delays.append(round(service.restart_at - time.monotonic(), 1))
    assert delays == [0.5, 1.0, 2.0, 4.0, 8.0, 16.0, 30.0, 30.0, 30.0, 30.0]
    service.pid, service.started = 1, time.monotonic() - module.STABLE_AFTER - 1   # then it held for a while
    service.exited(0)
    assert round(service.restart_at - time.monotonic(), 1) == 0.5


def test_sigterm_is_forwarded_and_the_supervisor_exits(rig):
    rig.service("alpha", body="trap 'echo alpha got TERM; exit 0' TERM; echo ready; sleep 300 & wait")
    rig.service("stubborn", body="trap '' TERM; echo ready; while :; do sleep 0.2; done")
    supervisor = rig.supervise()
    rig.wait_started("alpha", "stubborn")
    for name in ("alpha", "stubborn"):              # their traps are set
        until(lambda: "ready" in (rig.root / "log" / f"{name}.log").read_text())
    alpha, stubborn = rig.pid("alpha"), rig.pid("stubborn")
    began = time.monotonic()
    os.kill(supervisor, signal.SIGTERM)
    assert exit_code(supervisor) == 0
    assert time.monotonic() - began < 5
    until(lambda: not alive(alpha) and not alive(stubborn))
    assert "alpha got TERM" in (rig.root / "log" / "alpha.log").read_text()
    assert "stubborn: still running after 1.5s; SIGKILL" in rig.log()   # the grace is 15 s in production
    assert rig.pid("alpha") is None, "pidfiles are removed on a clean stop"


# ─── started twice ──────────────────────────────────────────────────────────

def test_a_second_supervisor_stands_by_and_starts_nothing(rig):
    rig.service("alpha")
    rig.supervise()
    rig.wait_started("alpha")
    second = rig.supervise()
    until(lambda: "standing by" in rig.log())
    time.sleep(2.5)
    assert len(rig.starts("alpha")) == 1
    os.kill(second, signal.SIGTERM)             # and it can be told to go away
    assert exit_code(second) == 0
    assert alive(rig.pid("alpha")), "stopping the standby touches nothing"


def test_the_standby_takes_over_and_adopts_the_running_daemons(rig):
    rig.service("alpha")
    rig.service("beta")
    first = rig.supervise()
    rig.wait_started("alpha", "beta")
    alpha, beta = rig.pid("alpha"), rig.pid("beta")
    second = rig.supervise()
    until(lambda: "standing by" in rig.log())

    os.kill(first, signal.SIGKILL)              # the first supervisor crashes; its daemons live on
    os.waitpid(first, 0)
    until(lambda: rig.log().count("adopted running pid") == 2, timeout=10)
    assert (rig.pid("alpha"), rig.pid("beta")) == (alpha, beta)
    assert alive(alpha) and alive(beta)
    assert len(rig.starts("alpha")) == 1, "a terminal daemon holding sessions is not replaced"

    os.killpg(alpha, signal.SIGKILL)            # an adopted daemon is still watched
    until(lambda: len(rig.starts("alpha")) == 2, timeout=10)
    assert rig.pid("beta") == beta

    os.kill(second, signal.SIGTERM)             # and still stopped with the machine
    assert exit_code(second) == 0
    until(lambda: not alive(beta))


def test_a_stale_pidfile_is_not_adopted(rig):
    rig.service("alpha")
    (rig.root / "run" / "alpha.pid").write_text(f"{os.getpid()}\n")   # some other live process
    rig.supervise()
    until(lambda: rig.starts("alpha"))
    assert rig.pid("alpha") == rig.starts("alpha")[0][1]
    assert "adopted" not in rig.log()


# ─── pieces ─────────────────────────────────────────────────────────────────

def test_split_pem_finds_each_certificate_in_a_bundle(rig):
    module = rig.patched()
    one = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----"
    two = "-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----"
    assert module.split_pem(f"# comment\n{one}\n\nsubject=whatever\n{two}\n") == [one + "\n", two + "\n"]
    assert module.split_pem("not a certificate") == []


def test_ca_setup_is_a_no_op_without_the_platforms_file(rig):
    module = rig.patched()
    module.CA_STORE_DIR = str(rig.root / "ca-store")
    assert module.install_platform_ca(str(rig.root / "absent.pem")) is False
    (rig.root / "empty.pem").write_text("no certificate in here\n")
    assert module.install_platform_ca(str(rig.root / "empty.pem")) is False
    assert not (rig.root / "ca-store").exists()
    assert not (rig.root / "state" / "platform-ca.sha256").exists()


def test_boot_secrets_are_written_from_the_environment(rig, monkeypatch):
    if not os.path.exists("/usr/local/bin/gc-run"):
        pytest.skip("not in the image")
    module = rig.patched()
    monkeypatch.setenv("GC_STATE_DIR", str(rig.root / "state"))
    monkeypatch.setenv("gcs_backend_owner__API_KEY", "placeholder-1")
    module.sync_boot_secrets()
    secrets = rig.root / "state" / "secrets.env"
    assert secrets.read_text() == "export API_KEY='placeholder-1'\n"
    assert stat.S_IMODE(os.stat(secrets).st_mode) == 0o600
    # Started again later, by hand, without the platform's variables: the file is left alone.
    monkeypatch.delenv("gcs_backend_owner__API_KEY")
    module.sync_boot_secrets()
    assert secrets.read_text() == "export API_KEY='placeholder-1'\n"
    assert module.editor_environment() == {"API_KEY": "placeholder-1"}


def fake_cgroup(tmp_path, controllers="cpuset cpu io memory pids", enabled="", procs="1\n7\n42\n", nested=True):
    root = tmp_path / "cgroup"
    root.mkdir()
    (root / "cgroup.controllers").write_text(controllers + "\n")
    (root / "cgroup.subtree_control").write_text(enabled + "\n")
    (root / "cgroup.procs").write_text(procs)
    if nested:
        (root / "cgroup.type").write_text("domain\n")
    return root


def record_cgroup_writes(module, root, busy_writes: int = 0, error: int = 0):
    """Stand in for the kernel: note each write, refuse the first few as it would."""
    writes, state = [], {"left": busy_writes}

    def fake_open(path, mode="r", *args, **kwargs):
        if "w" in mode and str(path).startswith(str(root)):
            name = os.path.relpath(path, root)

            class Writer:
                def __enter__(self):
                    return self

                def __exit__(self, *exc):
                    return False

                def write(self, text):
                    if name == "cgroup.subtree_control" and (error or state["left"] > 0):
                        state["left"] -= 1
                        raise OSError(error or errno.EBUSY, os.strerror(error or errno.EBUSY))
                    writes.append((name, text))
            return Writer()
        return open(path, mode, *args, **kwargs)

    module.open = fake_open
    return writes


def test_cgroups_move_the_processes_out_before_enabling_controllers(rig, tmp_path):
    module = rig.patched()
    root = fake_cgroup(tmp_path, enabled="cpu")
    writes = record_cgroup_writes(module, root)
    assert module.real_prepare_cgroups(root=str(root)) is True
    assert writes == [("init/cgroup.procs", "1"), ("init/cgroup.procs", "7"), ("init/cgroup.procs", "42"),
                      ("cgroup.subtree_control", "+cpuset"), ("cgroup.subtree_control", "+io"),
                      ("cgroup.subtree_control", "+memory"), ("cgroup.subtree_control", "+pids")]


def test_cgroups_in_the_real_root_move_nothing(rig, tmp_path):
    module = rig.patched()
    root = fake_cgroup(tmp_path, controllers="cpu memory", nested=False)
    writes = record_cgroup_writes(module, root)
    assert module.real_prepare_cgroups(root=str(root)) is True
    assert writes == [("cgroup.subtree_control", "+cpu"), ("cgroup.subtree_control", "+memory")]
    assert not (root / "init").exists()


def test_cgroups_already_delegated_or_absent_are_left_alone(rig, tmp_path):
    module = rig.patched()
    root = fake_cgroup(tmp_path, controllers="cpu memory", enabled="memory cpu")
    writes = record_cgroup_writes(module, root)
    assert module.real_prepare_cgroups(root=str(root)) is True
    assert module.real_prepare_cgroups(root=str(tmp_path / "no-cgroup-v2")) is True
    assert writes == []


def test_cgroups_try_again_when_a_process_arrives_in_between(rig, tmp_path):
    module = rig.patched()
    root = fake_cgroup(tmp_path, controllers="cpu memory")
    writes = record_cgroup_writes(module, root, busy_writes=4)    # two whole rounds refused
    assert module.real_prepare_cgroups(root=str(root)) is True
    moves = [w for w in writes if w[0] == "init/cgroup.procs"]
    assert len(moves) == 9                                          # the processes are moved again each round
    assert writes[-2:] == [("cgroup.subtree_control", "+cpu"), ("cgroup.subtree_control", "+memory")]


def test_cgroups_that_stay_busy_are_reported_for_a_later_try(rig, tmp_path):
    module = rig.patched()
    root = fake_cgroup(tmp_path, controllers="cpu memory")
    record_cgroup_writes(module, root, busy_writes=10 ** 6)
    assert module.real_prepare_cgroups(tries=3, root=str(root)) is False
    assert "not delegated: cpu memory (Device or resource busy)" in rig.log()
    assert module.real_prepare_cgroups(tries=1, quiet=True, root=str(root)) is False


def test_cgroups_on_a_read_only_filesystem_are_not_retried(rig, tmp_path):
    module = rig.patched()
    root = fake_cgroup(tmp_path, controllers="cpu memory")
    writes = record_cgroup_writes(module, root, error=errno.EROFS)
    assert module.real_prepare_cgroups(root=str(root)) is True           # nothing a later try could change
    assert len([w for w in writes if w[0] == "init/cgroup.procs"]) == 3
    assert "not delegated: cpu memory (Read-only file system)" in rig.log()


def test_logs_are_capped(rig):
    module = rig.patched()
    module.LOG_MAX_BYTES = 1000
    big, small = rig.root / "log" / "router.log", rig.root / "log" / "editor.log"
    big.write_bytes(b"x" * 5000)
    small.write_bytes(b"y" * 10)
    module.rotate_logs()
    assert big.read_bytes() == b"" and (rig.root / "log" / "router.log.1").read_bytes() == b"x" * 5000
    assert small.read_bytes() == b"y" * 10
    with open(big, "ab") as held_open:           # a daemon appending after rotation starts at the top
        held_open.write(b"next line\n")
    assert big.read_bytes() == b"next line\n"


def test_describe_status(rig):
    module = rig.patched()
    assert module.describe_status(-1) == "exited"
    assert module.describe_status(3 << 8) == "exited with status 3"
    assert module.describe_status(signal.SIGKILL) == "killed by signal 9"


def test_the_installed_supervisor_is_the_image_entrypoint():
    if not os.path.exists("/usr/local/bin/gc-init"):
        pytest.skip("not in the image")
    assert os.access("/usr/local/bin/gc-init", os.X_OK)
    with open("/usr/local/bin/gc-init") as f:
        assert f.readline().startswith("#!/opt/gc/bin/python")
    check = subprocess.run(["/opt/gc/bin/python", "-m", "py_compile", "/usr/local/bin/gc-init"], capture_output=True)
    assert check.returncode == 0, check.stderr


def test_the_image_runs_every_daemon_of_gcd():
    """gc-init's services are the daemons gcd names, the agents daemon among them, in the workspace: the
    coding agents' adapters are its children and start where a person's work is."""
    import importlib.machinery
    import importlib.util

    import gcd

    # The gc-init beside this gcd: the one installed is its copy in the image, and may be another's elsewhere.
    path = os.path.join(os.path.dirname(os.path.abspath(gcd.__file__)), "..", "base", "gc-init")
    if not os.path.exists(path):
        path = "/usr/local/bin/gc-init"
    loader = importlib.machinery.SourceFileLoader("gc_init_services", path)
    module = importlib.util.module_from_spec(importlib.util.spec_from_loader("gc_init_services", loader))
    loader.exec_module(module)
    services = {service.name: service for service in module.services()}
    assert set(gcd.DAEMON_PORTS) - {"editor"} <= set(services) and "editor" in services
    agents = services["agents"]
    assert agents.argv == [module.PYTHON, "-m", "gcd.agents"] and agents.cwd == module.WORKSPACE
