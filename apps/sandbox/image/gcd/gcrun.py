"""
gc-run: detached commands ("runs") inside a GraphCore machine, and the
machine's status. The backend calls it through the host platform's exec API;
it is installed as /usr/local/bin/gc-run.

    gc-run start --id ID [--cwd DIR] [--hold] [--env K=V ...] -- COMMAND
    gc-run status
    gc-run wait --id ID --timeout SECONDS
    gc-run tail --id ID [--bytes N | --lines N]
    gc-run kill --id ID
    gc-run sync-secrets
    gc-run allow-keys [AGENT:NAME ...]

Every subcommand prints one line of JSON (`tail` prints the log, raw) and
exits 0; errors go to stderr with a non-zero exit code (2 usage, 3 unknown
run, 1 anything else) and never contain an environment value. Outputs and the
files under /var/lib/gc are specified in PROTOCOL.md.

A run is a login shell (`bash -lc COMMAND`) in its own session and process
group, watched by a small supervisor process in a different session: killing
the run's group leaves the supervisor alive to record the exit code.

State is under /var/lib/gc, never under $HOME. Standard library only: this
starts on every status poll.
"""
import argparse
import json
import os
import re
import signal
import sys
import time

from . import CDP_PORT, RESERVED_PORTS, activity, agents_port, health, private_ports, state_dir, workspace_dir

RUN_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
ENV_NAME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
# The provider-side name of an attached secret: gcs_<backend>_<owner>__<NAME>.
# The ids are lowercase letters and digits; NAME starts after the first "__".
# (More than two id segments are accepted, so an id with a single underscore
# in it would not silently lose its secret.)
SECRET_VAR = re.compile(r"^gcs_[a-z0-9]+(?:_[a-z0-9]+)+__(.+)$", re.DOTALL)
_SECRET_LINE = re.compile(r"export ([A-Za-z_][A-Za-z0-9_]*)='((?:[^']|'\\'')*)'\n")

PRUNE_AFTER = 7 * 24 * 3600   # finished runs are forgotten after a week
START_GRACE = 10              # a run directory this young without a supervisor is still starting
KILL_GRACE = 5.0              # SIGTERM, then SIGKILL
WAIT_STAMP_EVERY = 30.0       # someone waiting on a run is using the machine
DEFAULT_TAIL_BYTES = 16384
AGENTS_TIMEOUT = 0.5          # the Agents daemon's answer to "how many turns are in progress"
# Never reported as app ports: ours, the platform's, ssh, dockerd's TCP API.
_INFRA_PORTS = frozenset({22, 2375, 2376})
_INFRA_COMMS = frozenset({"dockerd", "containerd", "sshd"})

EXIT_ERROR, EXIT_USAGE, EXIT_UNKNOWN_RUN = 1, 2, 3


class Failure(Exception):
    def __init__(self, message: str, code: int = EXIT_ERROR):
        super().__init__(message)
        self.code = code


# ─── files ──────────────────────────────────────────────────────────────────

def runs_dir() -> str:
    return os.path.join(state_dir(), "runs")


def run_dir(run_id: str) -> str:
    return os.path.join(runs_dir(), run_id)


def secrets_path() -> str:
    return os.path.join(state_dir(), "secrets.env")


def _write_atomic(path: str, data: bytes, mode: int = 0o600) -> None:
    tmp = f"{path}.{os.getpid()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    try:
        os.write(fd, data)
    finally:
        os.close(fd)
    os.replace(tmp, path)


def _read(path: str) -> "str | None":
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def _emit(value) -> None:
    sys.stdout.write(json.dumps(value, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def _valid_id(run_id: str) -> str:
    if not RUN_ID.match(run_id or ""):
        raise Failure("--id must be 1-128 characters of A-Z a-z 0-9 . _ - and start with a letter or digit",
                      EXIT_USAGE)
    return run_id


def _existing(run_id: str) -> str:
    path = run_dir(_valid_id(run_id))
    if not os.path.isdir(path):
        raise Failure(f"unknown run: {run_id}", EXIT_UNKNOWN_RUN)
    return path


# ─── processes ──────────────────────────────────────────────────────────────

def _proc_start(pid: int) -> "int | None":
    """The start time (clock ticks since boot) of a live process, else None.

    Paired with the pid it tells a process from a later one that reused its
    number. Both survive a snapshot restore: the machine's memory is restored.
    """
    try:
        with open(f"/proc/{pid}/stat", "rb") as f:
            fields = f.read().rsplit(b")", 1)[1].split()
    except (OSError, IndexError):
        return None
    if fields[0] in (b"Z", b"X"):  # exited, waiting to be reaped
        return None
    return int(fields[19])


def _alive(pid, started) -> bool:
    if not isinstance(pid, int) or pid <= 0:
        return False
    actual = _proc_start(pid)
    return actual is not None and (started is None or actual == started)


def _meta(path: str) -> dict:
    try:
        with open(os.path.join(path, "meta.json"), encoding="utf-8") as f:
            value = json.load(f)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def _exit_record(path: str) -> "tuple[int | None, float] | None":
    """(exit code, when it ended) once the supervisor has written `exit`.

    To the millisecond: the app shows how long a run took from its own record of
    the start, and a whole second cut off would show a 3.4 s run as 2 s."""
    exit_path = os.path.join(path, "exit")
    try:
        ended = round(os.stat(exit_path).st_mtime, 3)
        with open(exit_path) as f:
            text = f.read().strip()
    except OSError:
        return None
    try:
        return int(text), ended
    except ValueError:
        return None, ended


def _started_at(path: str, meta: dict) -> int:
    value = meta.get("started_at")
    if isinstance(value, (int, float)):
        return int(value)
    try:
        return int(os.stat(path).st_mtime)
    except OSError:
        return 0


def _state(path: str, meta: "dict | None" = None) -> "tuple[str, int | None, float | None]":
    """("running" | "exited", exit code, ended at) of the run in *path*."""
    record = _exit_record(path)
    if record is None:
        meta = _meta(path) if meta is None else meta
        if _alive(meta.get("pid"), meta.get("pid_start")) or \
                _alive(meta.get("supervisor_pid"), meta.get("supervisor_start")):
            return "running", None, None
        if "supervisor_pid" not in meta and time.time() - _started_at(path, meta) < START_GRACE:
            return "running", None, None  # `start` is between mkdir and its supervisor's first write
        record = _exit_record(path)  # written between our two looks
        if record is None:
            # Its processes are gone and nobody recorded an exit: the machine was killed.
            return "exited", None, None
    return "exited", record[0], record[1]


# ─── secrets ────────────────────────────────────────────────────────────────

def secrets_from_environ(environ) -> "dict[str, str]":
    """{NAME: placeholder} for every gcs_<backend>_<owner>__<NAME> variable.

    Two owners can attach the same NAME; the first provider name in sorted
    order wins, so the choice is at least stable.
    """
    found: "dict[str, str]" = {}
    for variable in sorted(environ):
        match = SECRET_VAR.match(variable)
        if match and ENV_NAME.match(match.group(1)):
            found.setdefault(match.group(1), environ[variable])
    return found


def render_secrets(secrets: "dict[str, str]") -> str:
    def quote(value: str) -> str:
        return "'" + value.replace("'", "'\\''") + "'"
    return "".join(f"export {name}={quote(secrets[name])}\n" for name in sorted(secrets))


def read_secrets(path: "str | None" = None) -> "dict[str, str]":
    """Parse secrets.env. Parsed, never sourced: only lines we wrote count."""
    text = _read(path or secrets_path()) or ""
    return {m.group(1): m.group(2).replace("'\\''", "'") for m in _SECRET_LINE.finditer(text)}


def cmd_sync_secrets(args) -> int:
    secrets = secrets_from_environ(os.environ)
    os.makedirs(state_dir(), exist_ok=True)
    # Whole file at once: names that are no longer attached disappear.
    _write_atomic(secrets_path(), render_secrets(secrets).encode(), 0o600)
    _emit({"names": sorted(secrets)})
    return 0


def allowed_keys_path() -> str:
    return os.path.join(state_dir(), "agent-keys.json")


def read_allowed_keys() -> "dict[str, list[str]]":
    """{coding agent: the API keys its owner lets it run on}. None at all when the file is missing or unreadable."""
    try:
        found = json.loads(_read(allowed_keys_path()) or "{}")
        return {agent: [str(name) for name in names] for agent, names in found.items() if isinstance(names, list)}
    except (ValueError, AttributeError):
        return {}


def cmd_allow_keys(args) -> int:
    allowed: "dict[str, list[str]]" = {}
    for pair in args.pairs:
        agent, _, name = pair.partition(":")
        if not re.fullmatch(r"[a-z][a-z0-9-]*", agent) or not ENV_NAME.match(name):
            # Not exit 2: that is how an image without this command answers, and the backend goes by it.
            raise Failure("allow-keys takes AGENT:NAME pairs")
        if name not in allowed.setdefault(agent, []):
            allowed[agent].append(name)
    os.makedirs(state_dir(), exist_ok=True)
    _write_atomic(allowed_keys_path(), json.dumps(allowed, sort_keys=True).encode(), 0o600)
    _emit({"allowed": allowed})
    return 0


# ─── start ──────────────────────────────────────────────────────────────────

def _supervise(path: str, run_id: str, command: str, cwd: str, env: dict, meta: dict, ready_fd: int) -> None:
    """Run the command, record its pid and, when it ends, its exit code.

    Called in the detached grandchild of `gc-run start`; never returns.
    """
    import subprocess

    code = 0
    try:
        # Nothing of the caller's stays open: the exec API waits for its pipes to close.
        null = os.open(os.devnull, os.O_RDWR)
        for fd in (0, 1, 2):
            os.dup2(null, fd)
        os.closerange(3, ready_fd)
        os.closerange(ready_fd + 1, 4096)
        os.chdir("/")
        # Handlers, not SIG_IGN: an ignored signal stays ignored in the command
        # we exec, and `gc-run kill` could no longer stop it. Only SIGKILL (the
        # machine going down) ends the supervisor before its run.
        for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM, signal.SIGQUIT):
            signal.signal(sig, lambda *_: None)

        meta = {**meta, "supervisor_pid": os.getpid(), "supervisor_start": _proc_start(os.getpid())}
        _write_atomic(os.path.join(path, "meta.json"), json.dumps(meta).encode())

        # One open file description for stdout and stderr, O_APPEND and no
        # buffer of ours in between: lines land in the order they were written.
        log_fd = os.open(os.path.join(path, "log"), os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        try:
            proc = subprocess.Popen(
                ["/bin/bash", "-lc", command],
                stdin=subprocess.DEVNULL, stdout=log_fd, stderr=log_fd,
                cwd=cwd, env=env, start_new_session=True, close_fds=True,
            )
        except OSError as exc:
            os.write(log_fd, f"gc-run: could not start the command: {exc.strerror}\n".encode())
            _write_atomic(os.path.join(path, "exit"), b"127\n")
            os.write(ready_fd, b"0\n")
            return
        os.close(log_fd)

        _write_atomic(os.path.join(path, "pid"), f"{proc.pid}\n".encode())
        meta = {**meta, "pid": proc.pid, "pid_start": _proc_start(proc.pid)}
        _write_atomic(os.path.join(path, "meta.json"), json.dumps(meta).encode())
        os.write(ready_fd, f"{proc.pid}\n".encode())
        os.close(ready_fd)

        status = proc.wait()
        # 128+signal when a signal ended it, as a shell would report it.
        _write_atomic(os.path.join(path, "exit"), f"{status if status >= 0 else 128 - status}\n".encode())
    except BaseException:
        code = 1
    finally:
        os._exit(code)


def _read_ready(fd: int, timeout: float = 15.0) -> "int | None":
    """The command's pid from the supervisor, or None if it never came."""
    import select

    data = b""
    while b"\n" not in data:
        ready, _, _ = select.select([fd], [], [], timeout)
        if not ready:
            break
        chunk = os.read(fd, 64)
        if not chunk:
            break
        data += chunk
    try:
        return int(data.split(b"\n", 1)[0]) or None
    except ValueError:
        return None


def cmd_start(args) -> int:
    run_id = _valid_id(args.id)
    command = " ".join(args.command)
    if not command.strip():
        raise Failure("no command given after --", EXIT_USAGE)
    cwd = args.cwd or workspace_dir()
    if not os.path.isdir(cwd):
        raise Failure(f"--cwd is not a directory: {cwd}", EXIT_USAGE)
    extra: "dict[str, str]" = {}
    for position, pair in enumerate(args.env or [], 1):
        name, sep, value = pair.partition("=")
        if not sep or not ENV_NAME.match(name):
            # The pair is not echoed: its value may be the only secret thing here.
            raise Failure(f"--env #{position} is not NAME=VALUE with a valid variable name", EXIT_USAGE)
        extra[name] = value

    os.makedirs(runs_dir(), mode=0o700, exist_ok=True)
    path = run_dir(run_id)
    try:
        os.mkdir(path, 0o700)  # the claim on this id: whoever makes the directory starts the run
    except FileExistsError:
        # Idempotent: the same id is never started twice.
        pid = None
        for _ in range(30):  # another `start` may be a moment away from writing it
            text = _read(os.path.join(path, "pid"))
            if text or _state(path)[0] == "exited":
                pid = int(text) if text and text.strip().isdigit() else None
                break
            time.sleep(0.1)
        activity.touch()
        _emit({"id": run_id, "pid": pid, "started": False})
        return 0

    _write_atomic(os.path.join(path, "command"), (command + "\n").encode())
    # Secrets first, --env last: what the caller says explicitly wins. The
    # login shell does not source secrets.env again (gc-secrets.sh skips when
    # GC_RUN_ID is set), or it would undo that.
    env = {**os.environ, **read_secrets(), **extra, "GC_RUN_ID": run_id}
    env.setdefault("HOME", "/root")
    meta = {
        "id": run_id,
        "command": command,
        "cwd": os.path.abspath(cwd),
        "hold": bool(args.hold),
        "env": sorted(extra),  # names only
        "started_at": int(time.time()),
    }

    ready_r, ready_w = os.pipe()
    sys.stdout.flush()
    sys.stderr.flush()
    child = os.fork()
    if child == 0:
        # Double fork into a new session: the supervisor belongs to no one's
        # job, and is reparented to init, which reaps it.
        try:
            os.close(ready_r)
            os.setsid()
            if os.fork() == 0:
                _supervise(path, run_id, command, cwd, env, meta, ready_w)
        finally:
            os._exit(0)
    os.close(ready_w)
    os.waitpid(child, 0)
    pid = _read_ready(ready_r)
    os.close(ready_r)
    activity.touch()
    _emit({"id": run_id, "pid": pid, "started": True})
    return 0


# ─── status ─────────────────────────────────────────────────────────────────

def _infra_inodes() -> "set[str]":
    """Socket inodes held by the machine's own infrastructure (dockerd, containerd, sshd)."""
    inodes: "set[str]" = set()
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/comm") as f:
                if f.read().strip() not in _INFRA_COMMS:
                    continue
            for fd in os.listdir(f"/proc/{entry}/fd"):
                try:
                    link = os.readlink(f"/proc/{entry}/fd/{fd}")
                except OSError:
                    continue
                if link.startswith("socket:["):
                    inodes.add(link[8:-1])
        except OSError:
            continue
    return inodes


def listening_ports() -> "list[int]":
    """TCP ports something is listening on, on any address, that could be an app."""
    listeners: "dict[int, set[str]]" = {}
    for table in ("/proc/net/tcp", "/proc/net/tcp6"):
        try:
            with open(table) as f:
                next(f, None)  # header
                for line in f:
                    fields = line.split()
                    if len(fields) > 9 and fields[3] == "0A":  # TCP_LISTEN
                        port = int(fields[1].rsplit(":", 1)[1], 16)
                        listeners.setdefault(port, set()).add(fields[9])
        except OSError:
            continue
    hidden = RESERVED_PORTS | _INFRA_PORTS | private_ports() | {CDP_PORT, agents_port()}
    candidates = {port: inodes for port, inodes in listeners.items() if port not in hidden}
    if candidates:
        infra = _infra_inodes()
        candidates = {port: inodes for port, inodes in candidates.items() if not inodes <= infra}
    return sorted(candidates)


def _prune_reference(path: str, meta: dict, ended: "float | None") -> float:
    """When a finished run ended, for pruning; a vanished run's last sign of life."""
    if ended is not None:
        return ended
    try:
        return int(os.stat(os.path.join(path, "log")).st_mtime)
    except OSError:
        return _started_at(path, meta)


def agents_working() -> int:
    """How many coding-agent sessions have a turn in progress, as the Agents
    daemon counts them (agents.py); 0 when it does not answer. A session that
    waits for a person's approval is not one: nothing in it is working."""
    import http.client

    port = agents_port()
    try:
        connection = http.client.HTTPConnection("127.0.0.1", port, timeout=AGENTS_TIMEOUT)
        try:
            connection.request("GET", "/v1/working")
            response = connection.getresponse()
            value = json.loads(response.read(4096)).get("working") if response.status == 200 else 0
        finally:
            connection.close()
    except (OSError, ValueError, AttributeError, http.client.HTTPException):
        return 0
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else 0


def cmd_status(args) -> int:
    import shutil

    now = int(time.time())
    runs = []
    try:
        names = os.listdir(runs_dir())
    except OSError:
        names = []
    for name in names:
        if not RUN_ID.match(name):
            continue
        path = run_dir(name)
        meta = _meta(path)
        state, exit_code, ended = _state(path, meta)
        if state == "exited" and now - _prune_reference(path, meta, ended) > PRUNE_AFTER:
            shutil.rmtree(path, ignore_errors=True)
            continue
        runs.append({
            "id": name,
            "state": state,
            "exit_code": exit_code,
            "hold": bool(meta.get("hold")),
            "started_at": _started_at(path, meta),
            "ended_at": ended,
        })
    runs.sort(key=lambda run: (run["started_at"], run["id"]))
    _emit({
        "now": now,
        "last_activity": activity.last(),
        "runs": runs,
        "ports": listening_ports(),
        "daemons": health.check_daemons(),
        "agents": {"working": agents_working()},
    })
    return 0


# ─── wait, tail, kill ───────────────────────────────────────────────────────

class _Elapsed:
    """Seconds spent waiting, immune to clock jumps.

    A machine restored from a snapshot can wake with its clocks far ahead; a
    plain deadline would then expire at once. Each step counts for at most one
    second, however long the clock says it took.
    """

    def __init__(self):
        self.total = 0.0
        self._last = time.monotonic()

    def sleep(self, seconds: float) -> None:
        time.sleep(max(seconds, 0.0))
        now = time.monotonic()
        self.total += min(max(now - self._last, 0.0), 1.0)
        self._last = now


def cmd_wait(args) -> int:
    path = _existing(args.id)
    timeout = max(args.timeout, 0.0)
    elapsed = _Elapsed()
    next_stamp = 0.0
    interval = 0.02
    while True:
        state, exit_code, _ = _state(path)
        if state == "exited":
            _emit({"id": args.id, "exit_code": exit_code, "timed_out": False})
            return 0
        if elapsed.total >= next_stamp:
            activity.touch()
            next_stamp += WAIT_STAMP_EVERY
        if elapsed.total >= timeout:
            _emit({"id": args.id, "exit_code": None, "timed_out": True})
            return 0
        elapsed.sleep(min(interval, timeout - elapsed.total))
        interval = min(interval * 1.5, 0.2)


def _last_lines(f, size: int, count: int) -> bytes:
    if count <= 0 or size == 0:
        return b""
    block = 65536
    position = size
    data = b""
    # One more newline than lines wanted marks where the first of them starts
    # (when the log ends with a newline, that one closes the last line).
    while position > 0:
        step = min(block, position)
        position -= step
        f.seek(position)
        data = f.read(step) + data
        if data.count(b"\n") > count:
            break
    lines = data.splitlines(keepends=True)
    return b"".join(lines[-count:])


def cmd_tail(args) -> int:
    path = _existing(args.id)
    try:
        with open(os.path.join(path, "log"), "rb") as f:
            size = f.seek(0, os.SEEK_END)
            if args.lines is not None:
                data = _last_lines(f, size, args.lines)
            else:
                wanted = DEFAULT_TAIL_BYTES if args.bytes is None else max(args.bytes, 0)
                f.seek(max(size - wanted, 0))
                data = f.read(wanted) if wanted else b""
    except FileNotFoundError:
        data = b""  # the run has not written anything yet
    sys.stdout.buffer.write(data)
    sys.stdout.buffer.flush()
    return 0


def _signal_group(pid: int, sig: int) -> None:
    try:
        os.killpg(pid, sig)
    except (ProcessLookupError, PermissionError):
        pass


def cmd_kill(args) -> int:
    path = _existing(args.id)
    meta = _meta(path)
    pid, started = meta.get("pid"), meta.get("pid_start")
    # Only a run whose leader is provably still ours is signalled: once it has
    # exited, its process group id may belong to someone else.
    if _state(path, meta)[0] != "running" or not _alive(pid, started):
        _emit({"id": args.id, "killed": False})
        return 0
    _signal_group(pid, signal.SIGTERM)
    elapsed = _Elapsed()
    while elapsed.total < KILL_GRACE and _state(path)[0] == "running":
        elapsed.sleep(0.05)
    if _state(path)[0] == "running":
        if _alive(pid, started):
            _signal_group(pid, signal.SIGKILL)
        elapsed = _Elapsed()
        while elapsed.total < 2.0 and _state(path)[0] == "running":
            elapsed.sleep(0.05)
    _emit({"id": args.id, "killed": True})
    return 0


# ─── command line ───────────────────────────────────────────────────────────

def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="gc-run", description="Runs and status of a GraphCore machine.")
    commands = parser.add_subparsers(dest="subcommand", required=True, metavar="COMMAND")

    start = commands.add_parser("start", help="start a command detached, once per id")
    start.add_argument("--id", required=True)
    start.add_argument("--cwd", help="working directory (default /workspace)")
    start.add_argument("--hold", action="store_true", help="mark the run as holding the machine awake")
    start.add_argument("--env", action="append", metavar="K=V", help="extra environment; repeatable")
    start.add_argument("command", nargs="+", metavar="COMMAND", help="the command string, after --")
    start.set_defaults(run=cmd_start)

    status = commands.add_parser("status", help="runs, listening ports, daemons, last activity")
    status.set_defaults(run=cmd_status)

    wait = commands.add_parser("wait", help="block until a run exits or the timeout passes")
    wait.add_argument("--id", required=True)
    wait.add_argument("--timeout", required=True, type=float, metavar="SECONDS")
    wait.set_defaults(run=cmd_wait)

    tail = commands.add_parser("tail", help="the end of a run's log, raw")
    tail.add_argument("--id", required=True)
    amount = tail.add_mutually_exclusive_group()
    amount.add_argument("--bytes", type=int, metavar="N")
    amount.add_argument("--lines", type=int, metavar="N")
    tail.set_defaults(run=cmd_tail)

    kill = commands.add_parser("kill", help="SIGTERM a run's process group, SIGKILL after 5 s")
    kill.add_argument("--id", required=True)
    kill.set_defaults(run=cmd_kill)

    sync = commands.add_parser("sync-secrets", help="write secrets.env from this process's environment")
    sync.set_defaults(run=cmd_sync_secrets)

    allow = commands.add_parser("allow-keys", help="which API keys each coding agent may run on, in place of before")
    allow.add_argument("pairs", nargs="*", metavar="AGENT:NAME")
    allow.set_defaults(run=cmd_allow_keys)
    return parser


def main(argv: "list[str] | None" = None) -> int:
    args = _parser().parse_args(argv)
    try:
        return args.run(args)
    except Failure as failure:
        sys.stderr.write(f"gc-run: {failure}\n")
        return failure.code
    except BrokenPipeError:
        return EXIT_ERROR
    except OSError as exc:
        # strerror and the path only: never the message of something that
        # could have formatted an environment value into it.
        where = f": {exc.filename}" if exc.filename else ""
        sys.stderr.write(f"gc-run: {exc.strerror or type(exc).__name__}{where}\n")
        return EXIT_ERROR
    except Exception as exc:
        sys.stderr.write(f"gc-run: internal error ({type(exc).__name__})\n")
        return EXIT_ERROR


if __name__ == "__main__":
    sys.exit(main())
