"""terminal._wait_for_exit (ported from v1)."""
import asyncio
import os
import subprocess
import threading

import pytest

from gcd.terminal import _wait_for_exit


def _sleeper(seconds: str) -> subprocess.Popen:
    return subprocess.Popen(["sleep", seconds])


@pytest.mark.parametrize("pidfd", [True, False])
def test_returns_when_process_exits_and_reaps_it(monkeypatch, pidfd):
    if pidfd and not hasattr(os, "pidfd_open"):
        pytest.skip("pidfd_open needs Linux")
    if not pidfd:
        monkeypatch.delattr(os, "pidfd_open", raising=False)
    proc = _sleeper("0.2")
    asyncio.run(asyncio.wait_for(_wait_for_exit(proc, poll_interval=0.05), timeout=5))
    assert proc.returncode == 0


def test_waiting_uses_no_thread():
    async def run():
        procs = [_sleeper("30") for _ in range(5)]
        before = threading.active_count()
        waiters = [asyncio.ensure_future(_wait_for_exit(p, poll_interval=0.05)) for p in procs]
        await asyncio.sleep(0.2)
        assert threading.active_count() == before
        for p in procs:
            p.terminate()
        await asyncio.wait_for(asyncio.gather(*waiters), timeout=5)

    asyncio.run(run())
