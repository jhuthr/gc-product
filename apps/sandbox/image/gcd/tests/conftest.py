"""
Shared fixtures. Every test gets its own state directory and workspace, so a
stamp, a run or a secrets file never leaks from one test into the next, and
nothing touches /var/lib/gc or /workspace of the container the tests run in.
"""
import os

import pytest

from gcd import activity


@pytest.fixture(autouse=True)
def machine(tmp_path, monkeypatch):
    """Point gcd at a private state dir and workspace; returns the state dir."""
    state = tmp_path / "state"
    workspace = tmp_path / "workspace"
    state.mkdir()
    workspace.mkdir()
    monkeypatch.setenv("GC_STATE_DIR", str(state))
    monkeypatch.setenv("GC_WORKSPACE", str(workspace))
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path / "browser"))
    monkeypatch.setenv("GC_EDITOR_SETTINGS", str(tmp_path / "editor-settings.json"))
    monkeypatch.delenv("GC_RUN_ID", raising=False)
    # activity.touch writes at most once per second per process: start each test fresh.
    monkeypatch.setattr(activity, "_last_written", None)
    return state


@pytest.fixture
def stamps(machine, monkeypatch):
    """Whether activity was stamped since the fixture (or the last reset())."""

    class Stamps:
        def reset(self) -> None:
            try:
                os.unlink(activity.path())
            except FileNotFoundError:
                pass
            monkeypatch.setattr(activity, "_last_written", None)

        @property
        def stamped(self) -> bool:
            return activity.last() is not None

    return Stamps()
