"""
The coding agents the image really has, against what signin.py says of them: the sign-in methods and modes it
names, the login command, and where each keeps its login. Raising a version of one in standard/Dockerfile is
when these can fail. The keys are made up and no turn is run, so nothing is asked of a provider.

Skipped where the adapters are not installed: the base image, and a machine without them.
"""
import asyncio
import json
import os
import shutil
import subprocess

import acp
import pytest
from acp.schema import (ClientCapabilities, ElicitationCapabilities, ElicitationFormCapabilities, ElicitationUrlCapabilities,
                        Implementation)

from gcd import agents, gcrun, signin

pytestmark = pytest.mark.skipif(not all(shutil.which(agent.command.split()[0]) for agent in signin.AGENTS.values()),
                                reason="this image has no coding agents")
EVERY = sorted(signin.AGENTS)


@pytest.fixture
def home(tmp_path, monkeypatch):
    """A machine nobody has signed in on, with every agent let use its made-up key."""
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    for name in {name for agent in signin.AGENTS.values() for name in (*agent.secrets, *agent.withheld)}:
        monkeypatch.delenv(name, raising=False)
    os.makedirs(tmp_path / "home")
    return tmp_path


def let_use_keys() -> None:
    gcrun._write_atomic(gcrun.secrets_path(), gcrun.render_secrets(
        {agent.key: "made-up-key-" + "0" * 24 for agent in signin.AGENTS.values()}).encode())
    gcrun._write_atomic(gcrun.allowed_keys_path(), json.dumps(
        {agent.name: [agent.key] for agent in signin.AGENTS.values()}).encode())


class Hub:
    """What an adapter needs of the daemon when no session runs in it."""

    def __getattr__(self, name):
        return lambda *args, **kwargs: None


@pytest.mark.parametrize("name", EVERY)
async def test_it_offers_the_sign_in_methods_the_table_names(home, name):
    agent = signin.AGENTS[name]
    command, *arguments = agent.command.split()
    env = signin.environment(agent, signin.credentials(agent))
    async with acp.spawn_agent_process(agents._Client(Hub(), agent), shutil.which(command), *arguments, env=env,
                                       transport_kwargs={"stderr": None}, use_unstable_protocol=True) as (conn, _proc):
        answer = agents._dump(await asyncio.wait_for(conn.initialize(
            protocol_version=acp.PROTOCOL_VERSION,
            # As `signin.device_login` says it: Codex offers a code only to a client that can show a link.
            client_capabilities=ClientCapabilities(elicitation=ElicitationCapabilities(
                form=ElicitationFormCapabilities(), url=ElicitationUrlCapabilities())),
            client_info=Implementation(name="gc-agents", version="1")), 60))

    offered = {method["id"] for method in answer.get("authMethods") or []}
    assert {method for method in (agent.key_method, agent.login_method) if method} <= offered


@pytest.mark.parametrize("name", EVERY)
async def test_with_its_key_a_session_offers_the_modes_the_table_names(home, name):
    agent = signin.AGENTS[name]
    let_use_keys()
    adapter = agents.Adapter(Hub(), agent)
    await asyncio.wait_for(adapter.start(), 60)
    try:
        adapter.note_modes(await asyncio.wait_for(adapter.conn.new_session(cwd=str(home), mcp_servers=[]), 60))
    finally:
        await adapter.stop()

    # `auto` may be missing: the daemon then allows each request itself. A mode that asks may not.
    known = set(agent.modes["ask"]) | (set() if name == "antigravity" else set(agent.modes["auto"]))
    assert adapter.mode_id("ask") in agent.modes["ask"]
    assert known <= set(adapter.modes), adapter.modes
    # Signed in with a key, it keeps no login: the plan's, when there is one, is still the person's.
    assert signin._login(agent) is None


def test_the_login_commands_are_there_and_say_nobody_is_signed_in(home):
    env = {**os.environ}
    codex = subprocess.run(["codex", "login", "status"], capture_output=True, text=True, timeout=60, env=env)
    agy = subprocess.run(["agy", "login", "--status"], capture_output=True, text=True, timeout=60, env=env)

    assert codex.returncode != 0 and agy.returncode != 0, (codex, agy)
    usage = subprocess.run(["agy", "login", "--help"], capture_output=True, text=True, timeout=60, env=env)
    assert "--no-browser" in usage.stdout + usage.stderr


def test_antigravity_still_names_the_files_a_login_is_looked_for_in():
    with open("/opt/antigravity/antigravity", "rb") as f:
        program = f.read()
    for path in signin.login_files(signin.AGENTS["antigravity"]):
        assert os.path.basename(path).encode() in program, path


def test_antigravity_keeps_its_login_in_a_file_and_never_updates_itself():
    with open(shutil.which("agy")) as f:
        wrapper = f.read()

    assert "AGY_CLI_FORCE_FILE_TOKEN_STORAGE=true" in wrapper and "AGY_CLI_DISABLE_AUTO_UPDATE=true" in wrapper


def test_every_agent_has_the_machines_browser():
    with open("/root/.gemini/config/mcp_config.json") as f:
        assert json.load(f)["mcpServers"]["browser"]["serverUrl"] == "http://localhost:8931/mcp"
    for path in ("/root/.codex/config.toml", "/root/.claude.json"):
        with open(path) as f:
            assert "http://localhost:8931/mcp" in f.read()
