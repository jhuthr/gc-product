"""
gcd: the daemons that run inside every GraphCore machine.

  router    0.0.0.0:7780    the only port the outside reaches (router.py)
  terminal  127.0.0.1:7781  PTY sessions over WebSocket (terminal.py, session.py)
  browser   127.0.0.1:7782  one Chromium, screencast per window (browser.py);
                            it also holds the agents' two ports, 9222 (CDP,
                            cdp_forwarder.py) and 8931 (Playwright MCP, mcp.py)
  editor    127.0.0.1:7783  openvscode-server (started by gc-init, not Python)
  agents    127.0.0.1:7784  the coding agents, driven over ACP (agents.py,
                            journal.py), for the Agents window and gc-agent

plus the gc-run CLI (gcrun.py), the gc-agent CLI (gcagent.py) and the
activity stamp (activity.py). The
contract with the backend and the web client is ../PROTOCOL.md.

The machine never calls GraphCore; GraphCore calls the machine. Nothing in
this package opens a connection to anything but loopback.

This module is imported by gc-run and gc-agent on every invocation: keep it to constants.
"""
import os

ROUTER_PORT = 7780
TERMINAL_PORT = 7781
BROWSER_PORT = 7782
EDITOR_PORT = 7783
# The Agents daemon (agents.py): the coding agents' sessions, for the Agents window and gc-agent.
AGENTS_PORT = 7784
# Loopback CDP endpoint for agents inside the machine (cdp_forwarder.py).
CDP_PORT = 9222
# The Playwright MCP server onto the same browser (mcp.py): loopback for agents inside the machine, and
# the router's target `mcp` for agents outside it. Never an app port.
MCP_PORT = 8931

DAEMON_PORTS = {"terminal": TERMINAL_PORT, "browser": BROWSER_PORT, "editor": EDITOR_PORT, "agents": AGENTS_PORT}

# Never an app port: ours, and the host platform's own (Daytona: 2280, 2281, 22220).
RESERVED_PORTS = frozenset({ROUTER_PORT, TERMINAL_PORT, BROWSER_PORT, EDITOR_PORT, AGENTS_PORT, 2280, 2281, 22220})


def state_dir() -> str:
    """Where machine state lives. Never under $HOME. GC_STATE_DIR is for tests."""
    return os.environ.get("GC_STATE_DIR") or "/var/lib/gc"


def workspace_dir() -> str:
    """Default working directory of shells and runs. GC_WORKSPACE is for tests."""
    return os.environ.get("GC_WORKSPACE") or "/workspace"


def editor_settings() -> str:
    """The editor's machine settings (the image's base/editor-settings.json). GC_EDITOR_SETTINGS is for tests."""
    return os.environ.get("GC_EDITOR_SETTINGS") or "/root/.openvscode-server/data/Machine/settings.json"


def agents_port() -> int:
    """Where the Agents daemon listens. GC_AGENTS_PORT is for tests."""
    return int(os.environ.get("GC_AGENTS_PORT") or AGENTS_PORT)


def daemon_ports() -> "dict[str, int]":
    """The daemons by name, each where it listens now."""
    return {**DAEMON_PORTS, "agents": agents_port()}


def mcp_port() -> int:
    return int(os.environ.get("BROWSER_MCP_PORT") or MCP_PORT)


def mcp_process_port_file() -> str:
    """Where the browser daemon says which port the Playwright MCP process itself listens on (mcp.py)."""
    root = os.environ.get("BROWSER_PROFILE_ROOT") or os.path.join(state_dir(), "browser")
    return os.path.join(root, "mcp.port")


def private_ports() -> "set[int]":
    """The browser daemon's ports for agents: the CDP forwarder, the Playwright
    MCP server (the port agents use, and the one its process listens on behind
    that) and Chromium's own (read on each call, so it follows restarts). An
    agent drives the browser through them; they are never an app port, which
    would give them to anyone who may only look at a preview."""
    ports = {int(os.environ.get("BROWSER_CDP_PORT") or CDP_PORT), mcp_port()}
    root = os.environ.get("BROWSER_PROFILE_ROOT") or os.path.join(state_dir(), "browser")
    for path in (os.path.join(root, "shared", "DevToolsActivePort"), mcp_process_port_file()):
        try:
            with open(path) as f:
                ports.add(int(f.readline()))
        except (OSError, ValueError):
            pass
    return ports
