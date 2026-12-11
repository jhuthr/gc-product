"""
The activity stamp: when a person (or a run someone waits on) last used this machine.

One file, <state dir>/activity, holding the epoch second of the last activity.
The backend reads it through `gc-run status` to decide when a machine is idle.

  touch()  write the current epoch second, atomically, at most once per second
  last()   read it (None when nothing has stamped yet)

Who stamps what is in PROTOCOL.md ("Activity"). The rule that matters: an
open, untouched window of any kind must never stamp.

Wall-clock seconds on purpose: a machine restored from a snapshot wakes with
its clock moved forward, and the backend compares the stamp with `now` from
the same clock. No fsync: a snapshot captures the page cache, and a stamp is
written on (almost) every keystroke.
"""
import os
import threading
import time

from . import state_dir

_lock = threading.Lock()
_last_written: "int | None" = None  # the epoch second this process last wrote


def path() -> str:
    return os.path.join(state_dir(), "activity")


def touch(now: "float | None" = None) -> bool:
    """Stamp activity. True if the file was written, False if this second already was.

    Never raises: losing a stamp must not take a keystroke or a request with it.
    """
    global _last_written
    second = int(time.time() if now is None else now)
    with _lock:
        # != rather than >: after the clock is set back, the new time is the truth.
        if second == _last_written:
            return False
        target = path()
        tmp = f"{target}.{os.getpid()}.tmp"
        try:
            try:
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
            except FileNotFoundError:
                os.makedirs(os.path.dirname(target), exist_ok=True)
                fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o644)
            try:
                os.write(fd, b"%d\n" % second)
            finally:
                os.close(fd)
            os.replace(tmp, target)  # readers see the old stamp or the new one, never half
        except OSError:
            return False
        _last_written = second
        return True


def last() -> "int | None":
    """The last stamped epoch second, or None."""
    try:
        with open(path(), "rb") as f:
            return int(f.read(32).strip())
    except (OSError, ValueError):
        return None
