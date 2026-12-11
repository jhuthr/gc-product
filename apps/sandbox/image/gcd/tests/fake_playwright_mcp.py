"""A stand-in for `playwright-mcp`, started by test_mcp.py as the browser daemon starts the real one.

It listens where it is told (--host, --port), answers a POST to /mcp with what it was asked and how it
was started, and a GET with a stream of events that never ends by itself. FAKE_MCP_EXIT makes it exit at
once, as a server that cannot start does.
"""
import asyncio
import json
import os
import sys

from aiohttp import web


def option(name: str) -> str:
    return sys.argv[sys.argv.index(name) + 1]


async def post(request: web.Request) -> web.Response:
    body = await request.json()
    slow = ((body.get("params") or {}).get("arguments") or {}).get("slow")
    if slow:
        await asyncio.sleep(float(slow))
    return web.json_response(
        {"jsonrpc": "2.0", "id": body.get("id"), "result": {
            "asked": body, "argv": sys.argv[1:], "pid": os.getpid(), "host": request.headers.get("Host"),
            "origin": request.headers.get("Origin"), "cwd": os.getcwd()}},
        headers={"mcp-session-id": "fake-session"})


async def stream(request: web.Request) -> web.StreamResponse:
    response = web.StreamResponse(headers={"Content-Type": "text/event-stream"})
    await response.prepare(request)
    count = 0
    while True:
        count += 1
        await response.write(f"data: {count}\n\n".encode())
        # `?quiet=1`: a stream that has said what it had to, and stays open.
        await asyncio.sleep(3600 if request.query.get("quiet") else 0.05)


if __name__ == "__main__":
    if os.environ.get("FAKE_MCP_EXIT"):
        sys.exit(int(os.environ["FAKE_MCP_EXIT"]))
    app = web.Application()
    app.router.add_post("/mcp", post)
    app.router.add_post("/messages", post)
    app.router.add_get("/mcp", stream)
    web.run_app(app, host=option("--host"), port=int(option("--port")), print=None)
