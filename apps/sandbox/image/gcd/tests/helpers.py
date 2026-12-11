"""Helpers shared by the test modules (fixtures live in conftest.py)."""
import asyncio
import importlib.machinery
import importlib.util
import os
import socket
import subprocess
import sys
import time


def free_port(host: str = "127.0.0.1") -> int:
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as s:
        s.bind((host, 0))
        return s.getsockname()[1]


def wait_for_port(port: int, timeout: float = 10.0, host: str = "127.0.0.1") -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            with socket.create_connection((host, port), timeout=0.2):
                return
        except OSError:
            time.sleep(0.05)
    raise AssertionError(f"nothing listening on {host}:{port} after {timeout}s")


def start_module(module: str, *args: str, env: "dict | None" = None) -> subprocess.Popen:
    """Run `python -m <module>` as the image does, with this test's environment."""
    return subprocess.Popen(
        [sys.executable, "-m", module, *args],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env={**os.environ, **(env or {})},
    )


def stop_process(proc: subprocess.Popen, timeout: float = 10.0) -> int:
    if proc.poll() is None:
        proc.terminate()
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
    return proc.returncode


async def eventually(predicate, timeout: float = 5.0, interval: float = 0.02):
    """Poll *predicate* until it is truthy; returns its value."""
    deadline = time.monotonic() + timeout
    while True:
        value = predicate()
        if value:
            return value
        if time.monotonic() >= deadline:
            raise AssertionError("condition not met in time")
        await asyncio.sleep(interval)


def load_gc_init():
    """base/gc-init (a script, not a module) as a module, or None if it is not here.

    A fresh module on every call, so a test can change its constants.
    """
    for path in ("/usr/local/bin/gc-init",
                 os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "base", "gc-init")):
        if os.path.exists(path):
            loader = importlib.machinery.SourceFileLoader("gc_init", path)
            spec = importlib.util.spec_from_loader("gc_init", loader)
            module = importlib.util.module_from_spec(spec)
            loader.exec_module(module)
            return module
    return None
