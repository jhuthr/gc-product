"""
mcp.py: the port agents speak MCP to, and the Playwright MCP process behind it, here a stand-in
(fake_playwright_mcp.py). The real server driving the real Chromium is the project's integration specs'.
"""
import asyncio
import json
import os
import sys

import pytest
from aiohttp import ClientSession

from gcd import mcp
from gcd.cdp_forwarder import HELD_MESSAGE
from helpers import free_port

FAKE = [sys.executable, os.path.join(os.path.dirname(os.path.abspath(__file__)), "fake_playwright_mcp.py")]


def call(tool: str, id_: int = 1, **arguments) -> dict:
    return {"jsonrpc": "2.0", "id": id_, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}


@pytest.fixture
async def served(tmp_path, monkeypatch):
    """The MCP port, with a stand-in for the server that is started behind it: yields its state."""
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))
    state = {"held": False, "command": FAKE}
    server = mcp.Server(cdp_port=9333, port=free_port(), held=lambda: state["held"],
                        find_command=lambda: state["command"], idle=600)
    runner = await mcp.serve(server)
    state["server"] = server
    state["url"] = f"http://127.0.0.1:{server.port}"
    async with ClientSession() as client:
        state["client"] = client

        async def ask(body: dict, path: str = "/mcp", **kwargs):
            async with client.post(state["url"] + path, json=body, **kwargs) as response:
                return response.status, await response.json(), response.headers

        state["ask"] = ask
        yield state
    await runner.cleanup()


async def test_the_port_is_there_before_anything_runs_and_the_first_request_starts_the_server(served, tmp_path):
    server = served["server"]
    assert not server.running  # nothing was started for a port nobody has used

    status, body, headers = await served["ask"](call("browser_navigate", url="http://localhost:3000/"))
    assert status == 200 and server.running
    assert body["id"] == 1 and body["result"]["asked"]["params"]["name"] == "browser_navigate"
    assert headers["mcp-session-id"] == "fake-session"
    # It is pointed at this machine's CDP forwarder and nothing else: it can drive no other browser.
    argv = body["result"]["argv"]
    assert argv[argv.index("--cdp-endpoint") + 1] == "http://127.0.0.1:9333"
    assert argv[argv.index("--host") + 1] == "127.0.0.1"
    # What it saves goes to the machine's state, not to the person's workspace.
    assert argv[argv.index("--output-dir") + 1] == str(tmp_path / "mcp") == body["result"]["cwd"]
    assert body["result"]["host"] == f"127.0.0.1:{server.child_port}"

    _, again, _ = await served["ask"](call("browser_snapshot", id_=2))
    assert again["result"]["pid"] == body["result"]["pid"]  # one server, however many requests


async def test_the_port_the_servers_own_process_listens_on_is_never_an_apps(served, tmp_path):
    """Reached as an app's port it would be anybody's who may look at a preview: it is among the ports the
    router refuses and `gc-run status` leaves out, from before the process listens until it is gone."""
    from gcd import private_ports
    server = served["server"]
    assert not (tmp_path / "mcp.port").exists()

    await served["ask"](call("browser_snapshot"))
    inner = server.child_port
    assert inner and inner != server.port
    assert (tmp_path / "mcp.port").read_text() == f"{inner}\n"
    assert inner in private_ports()

    await server.stop()
    assert not (tmp_path / "mcp.port").exists()
    assert inner not in private_ports()


async def test_a_server_that_does_not_start_leaves_no_port_noted(served, tmp_path):
    served["command"] = ["/nonexistent/playwright-mcp"]
    status, _, _ = await served["ask"](call("browser_snapshot"))
    assert status == 502
    assert not (tmp_path / "mcp.port").exists()


async def test_a_daemon_that_starts_forgets_the_port_of_a_server_that_is_gone(tmp_path, monkeypatch):
    monkeypatch.setenv("BROWSER_PROFILE_ROOT", str(tmp_path))
    (tmp_path / "mcp.port").write_text("45679\n")
    runner = await mcp.serve(mcp.Server(cdp_port=9333, port=free_port(), find_command=lambda: FAKE, idle=600))
    try:
        assert not (tmp_path / "mcp.port").exists()
    finally:
        await runner.cleanup()


async def test_an_image_without_the_server_says_how_to_get_it(served):
    served["command"] = None
    status, body, _ = await served["ask"](call("browser_snapshot"))
    assert status == 503 and "npm install -g @playwright/mcp" in body["error"]
    assert not served["server"].running


async def test_a_page_in_a_browser_and_a_foreign_host_are_refused_and_start_nothing(served):
    client, url = served["client"], served["url"]
    async with client.post(f"{url}/mcp", json=call("browser_snapshot"), headers={"Origin": "http://localhost:3000"}) as r:
        assert r.status == 403
    async with client.post(f"{url}/mcp", json=call("browser_snapshot"), headers={"Host": "evil.example"}) as r:
        assert r.status == 403
    async with client.get(f"{url}/mcp", headers={"Host": f"localhost:{served['server'].port}"}) as r:
        assert r.status == 200  # the machine's own name for itself
    assert served["server"].running


async def test_it_listens_on_loopback_only(served):
    import socket
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe:
        probe.connect(("192.0.2.1", 9))  # no packet is sent: this only finds the outward address
        outward = probe.getsockname()[0]
    if outward.startswith("127."):
        pytest.skip("no outward address here")
    with pytest.raises(OSError):
        socket.create_connection((outward, served["server"].port), timeout=1).close()


async def test_a_stream_of_events_comes_as_it_is_sent(served):
    async with served["client"].get(f"{served['url']}/mcp") as response:
        assert response.status == 200 and response.content_type == "text/event-stream"
        first = await asyncio.wait_for(response.content.readuntil(b"\n\n"), 5)
        second = await asyncio.wait_for(response.content.readuntil(b"\n\n"), 5)
    assert (first, second) == (b"data: 1\n\n", b"data: 2\n\n")  # each before the stream ended: it never does


async def test_while_a_person_has_control_a_tool_that_acts_is_answered_here_and_one_that_reads_is_run(served):
    served["held"] = True
    for id_, tool in enumerate(("browser_click", "browser_type", "browser_navigate", "browser_evaluate",
                                "browser_select_option", "browser_run_code_unsafe", "a_tool_added_next_year"), 1):
        status, body, _ = await served["ask"](call(tool, id_=id_))
        assert status == 200
        assert body == {"jsonrpc": "2.0", "id": id_, "result": {
            "content": [{"type": "text", "text": HELD_MESSAGE}], "isError": True}}, tool
    status, body, _ = await served["ask"](call("browser_tabs", id_=20, action="close"))
    assert body["result"].get("isError") is True
    assert not served["server"].running  # refusing took no server

    for id_, (tool, arguments) in enumerate((("browser_snapshot", {}), ("browser_take_screenshot", {}),
                                             ("browser_tabs", {"action": "list"})), 30):
        _, body, _ = await served["ask"](call(tool, id_=id_, **arguments))
        assert body["result"]["asked"]["params"]["name"] == tool
    # Everything that is not a tool goes on as ever: the agent stays connected while it waits.
    _, body, _ = await served["ask"]({"jsonrpc": "2.0", "id": 40, "method": "tools/list"})
    assert body["result"]["asked"]["method"] == "tools/list"

    served["held"] = False
    _, body, _ = await served["ask"](call("browser_click", id_=50))
    assert body["result"]["asked"]["params"]["name"] == "browser_click"


async def test_an_older_clients_messages_are_left_to_the_forwarder_to_refuse(served):
    # The older transport answers on a stream, not in the response: an answer given here would be lost.
    served["held"] = True
    _, body, _ = await served["ask"](call("browser_click"), path="/messages")
    assert body["result"]["asked"]["params"]["name"] == "browser_click"


async def test_a_server_nobody_is_connected_to_is_stopped_and_the_next_request_starts_another(served):
    server = served["server"]
    server.idle = 0.3
    _, body, _ = await served["ask"](call("browser_snapshot"))
    first = body["result"]["pid"]
    # A client that keeps its stream open keeps its session, however long it asks nothing.
    async with served["client"].get(f"{served['url']}/mcp") as response:
        await response.content.readuntil(b"\n\n")
        await asyncio.sleep(0.8)
        assert server.running
    # Gone, and nothing asked since: the server goes too.
    for _ in range(100):
        if not server.running:
            break
        await asyncio.sleep(0.05)
    assert not server.running
    _, body, _ = await served["ask"](call("browser_snapshot"))
    assert body["result"]["pid"] != first and server.running


async def test_a_stream_with_nothing_to_say_is_sent_a_comment_so_a_client_that_went_is_noticed(served, monkeypatch):
    monkeypatch.setattr(mcp, "STREAM_CHECK", 0.1)
    async with served["client"].get(f"{served['url']}/mcp?quiet=1") as response:
        first = await asyncio.wait_for(response.content.readuntil(b"\n\n"), 5)
        then = await asyncio.wait_for(response.content.readuntil(b"\n\n"), 5)
    # The one event the server had, and then comments: lines a client of event streams skips.
    assert (first, then) == (b"data: 1\n\n", b": \n\n")
    # What is not a stream of events is passed on as it is, with nothing added.
    monkeypatch.setattr(mcp, "STREAM_CHECK", 0.05)
    status, body, _ = await served["ask"](call("browser_snapshot", slow=0.3))
    assert status == 200 and body["result"]["pid"]


async def test_the_server_goes_when_the_browser_it_drives_goes(served):
    server = served["server"]
    _, body, _ = await served["ask"](call("browser_snapshot"))
    server.stop_soon()
    for _ in range(100):
        if not server.running:
            break
        await asyncio.sleep(0.05)
    assert not server.running
    with pytest.raises(ProcessLookupError):
        os.kill(body["result"]["pid"], 0)
    _, again, _ = await served["ask"](call("browser_snapshot"))
    assert again["result"]["pid"] != body["result"]["pid"]


async def test_a_server_that_cannot_start_is_said_and_tried_again_next_time(served, monkeypatch):
    monkeypatch.setenv("FAKE_MCP_EXIT", "3")
    status, body, _ = await served["ask"](call("browser_snapshot"))
    assert status == 502 and "exited as it started (code 3)" in body["error"]
    monkeypatch.delenv("FAKE_MCP_EXIT")
    status, _, _ = await served["ask"](call("browser_snapshot"))
    assert status == 200


async def test_the_command_is_the_installed_one_unless_the_machine_says_otherwise(monkeypatch, tmp_path):
    monkeypatch.delenv("BROWSER_MCP_COMMAND", raising=False)
    monkeypatch.setenv("PATH", str(tmp_path))
    assert mcp.command() is None
    installed = tmp_path / "playwright-mcp"
    installed.write_text("#!/bin/sh\n")
    installed.chmod(0o755)
    assert mcp.command() == [str(installed)]
    monkeypatch.setenv("BROWSER_MCP_COMMAND", "node /opt/mcp/cli.js --caps vision")
    assert mcp.command() == ["node", "/opt/mcp/cli.js", "--caps", "vision"]


def test_only_the_tools_that_read_are_let_through_a_hold():
    assert mcp.reads_only("browser_snapshot", {}) and mcp.reads_only("browser_tabs", {"action": "list"})
    assert not mcp.reads_only("browser_tabs", {"action": "new"}) and not mcp.reads_only("browser_tabs", None)
    assert not mcp.reads_only("browser_click", {}) and not mcp.reads_only(None, None)
