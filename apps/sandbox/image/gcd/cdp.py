"""
gcd.cdp: the browser daemon's own connection to one page of Chromium.

Chromium serves the DevTools protocol on a loopback port (browser.py launches
it with --remote-debugging-port=0). The daemon talks to each page it shows on a
WebSocket of its own, beside Playwright's pipe, for everything that happens
many times a second: screencast frames, their acks, keys, hover moves, wheels.
Through Playwright each of those crosses its driver process twice, and a frame
is a few hundred kilobytes of JSON each time.

    cdp = await Cdp.connect(port, target_id)
    cdp.on("Page.screencastFrame", handler)     # handler(params), called as the message is read
    result = await cdp.send("Page.navigate", {"url": url})
    answer = await cdp.begin("Page.navigate", {"url": url})   # sent; `await answer` when it matters

Handlers are plain functions and must not block. A command sent on a closed
connection, or one still waiting when the connection closes, raises CdpError.
Device metrics set on this connection last as long as it does, so the daemon
keeps it open for as long as it knows the page.
"""
import asyncio
import json
import sys
from typing import Callable

from websockets.asyncio.client import connect
from websockets.exceptions import ConnectionClosed


class CdpError(Exception):
    """Chromium refused a command, or the connection is gone."""


class Cdp:
    def __init__(self, socket):
        self._socket = socket
        self._next = 0
        self._waiting: "dict[int, asyncio.Future]" = {}
        self._handlers: "dict[str, list[Callable[[dict], None]]]" = {}
        self.closed = False
        self._reader = asyncio.ensure_future(self._read())

    @classmethod
    async def connect(cls, port: int, target_id: str) -> "Cdp":
        socket = await connect(
            f"ws://127.0.0.1:{port}/devtools/page/{target_id}",
            # Frames are large and already compressed; Chromium answers no pings on this socket.
            max_size=None, compression=None, ping_interval=None, open_timeout=10,
        )
        return cls(socket)

    def on(self, event: str, handler: "Callable[[dict], None]") -> None:
        self._handlers.setdefault(event, []).append(handler)

    async def begin(self, method: str, params: "dict | None" = None) -> "asyncio.Future":
        """Send a command and return once it is on its way: the future returned is Chromium's answer.

        Commands reach Chromium in the order they are begun, whoever waits for
        which answer: a navigation that takes a site's time to answer is begun,
        and the click or the stop that follows it is not held up behind it.
        """
        if self.closed:
            raise CdpError(f"{method}: the page's connection is closed")
        self._next += 1
        number = self._next
        answer = asyncio.get_running_loop().create_future()
        self._waiting[number] = answer
        answer.add_done_callback(lambda _: self._waiting.pop(number, None))
        try:
            await self._socket.send(json.dumps({"id": number, "method": method, "params": params or {}}))
        except ConnectionClosed:
            answer.cancel()
            raise CdpError(f"{method}: the page's connection is closed") from None
        return answer

    async def send(self, method: str, params: "dict | None" = None) -> dict:
        return await (await self.begin(method, params))

    def post(self, method: str, params: "dict | None" = None) -> None:
        """Send a command whose answer nobody waits for (a frame's ack)."""
        task = asyncio.ensure_future(self.send(method, params))
        task.add_done_callback(_forget)

    async def close(self) -> None:
        self.closed = True
        try:
            await self._socket.close()
        except Exception:
            pass

    async def _read(self) -> None:
        try:
            async for raw in self._socket:
                try:
                    message = json.loads(raw)
                except ValueError:
                    continue
                if "id" in message:
                    answer = self._waiting.get(message["id"])
                    if answer is None or answer.done():
                        continue
                    if "error" in message:
                        answer.set_exception(CdpError(str((message["error"] or {}).get("message") or "refused")))
                    else:
                        answer.set_result(message.get("result") or {})
                    continue
                for handler in self._handlers.get(message.get("method"), ()):
                    try:
                        handler(message.get("params") or {})
                    except Exception as exc:  # one bad event must not end the connection
                        print(f"[browser] {message.get('method')} handler error: {exc!r}", file=sys.stderr)
        except ConnectionClosed:
            pass  # the page closed, or Chromium exited
        finally:
            self.closed = True
            for answer in list(self._waiting.values()):
                if not answer.done():
                    answer.set_exception(CdpError("the page's connection closed"))


def _forget(task: "asyncio.Future") -> None:
    if not task.cancelled():
        task.exception()  # read, so asyncio does not report it: the page went away meanwhile
