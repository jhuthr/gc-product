"""
200 MB through the router in each direction, without the router holding it.

The router runs as its own process (as in the image) so its peak memory can
be read from /proc: it must stay far below the size of what passed through.
"""
import asyncio
import hashlib

import aiohttp
import pytest
from aiohttp import web

from helpers import free_port, start_module, stop_process, wait_for_port

SIZE = 200 * 1024 * 1024
CHUNK = 1024 * 1024
# Peak resident memory the router may add while 200 MB passes through.
ALLOWED_GROWTH = 48 * 1024 * 1024

pytestmark = pytest.mark.large


def block(i: int) -> bytes:
    """Chunk *i* of the test file: every megabyte differs, so reordering shows."""
    return hashlib.sha256(str(i).encode()).digest() * (CHUNK // 32)


def expected_digest() -> str:
    digest = hashlib.sha256()
    for i in range(SIZE // CHUNK):
        digest.update(block(i))
    return digest.hexdigest()


def peak_rss(pid: int) -> int:
    with open(f"/proc/{pid}/status") as f:
        for line in f:
            if line.startswith("VmHWM:"):
                return int(line.split()[1]) * 1024
    raise AssertionError("no VmHWM")


@pytest.fixture
async def app_port():
    async def upload(request):
        digest, size = hashlib.sha256(), 0
        async for chunk in request.content.iter_any():
            digest.update(chunk)
            size += len(chunk)
        return web.json_response({"size": size, "sha256": digest.hexdigest(),
                                  "length_header": request.headers.get("Content-Length")})

    async def download(request):
        response = web.StreamResponse(headers={"Content-Type": "application/octet-stream"})
        if "length" in request.query:
            response.content_length = SIZE
        await response.prepare(request)
        for i in range(SIZE // CHUNK):
            await response.write(block(i))
        await response.write_eof()
        return response

    app = web.Application(client_max_size=SIZE * 2)
    app.router.add_post("/upload", upload)
    app.router.add_get("/download", download)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    port = free_port()
    await web.TCPSite(runner, "127.0.0.1", port).start()
    yield port
    await runner.cleanup()


@pytest.fixture
async def router_process():
    port = free_port()
    proc = start_module("gcd.router", "--host", "127.0.0.1", "--port", str(port))
    await asyncio.to_thread(wait_for_port, port)
    yield proc, f"http://127.0.0.1:{port}"
    await asyncio.to_thread(stop_process, proc)


@pytest.fixture
async def client():
    async with aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=600)) as session:
        yield session


@pytest.mark.parametrize("query", ["", "?length=1"], ids=["chunked", "content-length"])
async def test_200mb_download_is_streamed(router_process, app_port, client, query):
    proc, url = router_process
    before = peak_rss(proc.pid)
    digest, size = hashlib.sha256(), 0
    async with client.get(f"{url}/download{query}", headers={"X-GC-Target": f"port:{app_port}"}) as response:
        assert response.status == 200
        if query:
            assert response.headers["Content-Length"] == str(SIZE)
        async for chunk in response.content.iter_any():
            digest.update(chunk)
            size += len(chunk)
    assert size == SIZE
    assert digest.hexdigest() == expected_digest()
    assert peak_rss(proc.pid) - before < ALLOWED_GROWTH


@pytest.mark.parametrize("known_length", [False, True], ids=["chunked", "content-length"])
async def test_200mb_upload_is_streamed(router_process, app_port, client, known_length):
    proc, url = router_process
    before = peak_rss(proc.pid)

    async def body():
        for i in range(SIZE // CHUNK):
            yield block(i)

    headers = {"X-GC-Target": f"port:{app_port}"}
    if known_length:
        headers["Content-Length"] = str(SIZE)
    async with client.post(f"{url}/upload", data=body(), headers=headers) as response:
        assert response.status == 200
        result = await response.json()
    assert result["size"] == SIZE
    assert result["sha256"] == expected_digest()
    if known_length:
        assert result["length_header"] == str(SIZE), "a known length stays known to the app"
    assert peak_rss(proc.pid) - before < ALLOWED_GROWTH
