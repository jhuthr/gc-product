"""Relaying one request, HTTP or WebSocket, to a machine's router and its
answer back: streamed both ways, never buffered, nothing of the proxy's own
passed on. The relay itself is the machine router's (image/gcd/router.py)."""
from __future__ import annotations

import asyncio
import json
import logging
from typing import Callable, Optional
from urllib.parse import urlsplit, urlunsplit

from aiohttp import ClientConnectorError, ClientError, ClientSession, WSMsgType, WSServerHandshakeError, web
from multidict import CIMultiDict
from yarl import URL

from sandbox.providers.port import Upstream

logger = logging.getLogger(__name__)

TARGET_HEADER = 'X-GC-Target'
# "1" on a window of the sandbox's owner. The machine believes it, so only the proxy may say it.
OWNER_HEADER = 'X-GC-Owner'
HOP_BY_HOP = frozenset({
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer',
    'transfer-encoding', 'upgrade',
})
# Recreated by the client library when the upstream WebSocket is opened.
WS_HANDSHAKE = frozenset({
    'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'sec-websocket-protocol',
    'sec-websocket-accept',
})
# What a client says about where it is: only the proxy's word reaches the machine.
CLIENT_FORWARDING = frozenset({
    'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port', 'x-real-ip',
})
# A router answer small enough to read whole, to tell "nothing is listening" from an app's own 502.
ROUTER_ERROR_LIMIT = 4096


class Unreachable(Exception):
    """The machine's address did not answer: it is likely gone, and the address is stale."""


def connection_tokens(headers) -> set[str]:
    return {t.strip().lower() for v in headers.getall('Connection', []) for t in v.split(',') if t.strip()}


def is_websocket(request: web.Request) -> bool:
    return request.headers.get('Upgrade', '').lower() == 'websocket' and 'upgrade' in connection_tokens(request.headers)


def is_navigation(request: web.Request) -> bool:
    """A person going to a page, in a tab or a frame; not a page's own request."""
    if request.method != 'GET':
        return False
    mode = request.headers.get('Sec-Fetch-Mode')
    if mode is not None:
        return mode == 'navigate'
    return 'text/html' in request.headers.get('Accept', '').lower()


def is_framed(request: web.Request) -> bool:
    return request.headers.get('Sec-Fetch-Dest', '') in ('iframe', 'frame', 'embed', 'object')


def without_cookie(cookie_header: str, name: str) -> str:
    kept = [part.strip() for part in cookie_header.split(';')]
    return '; '.join(part for part in kept if part and part.split('=', 1)[0].strip() != name)


def strip_frame_ancestors(policy: str) -> str:
    """A Content-Security-Policy without its `frame-ancestors`: the proxy sets its own."""
    kept = [d.strip() for d in policy.split(';') if d.strip() and d.strip().split()[0].lower() != 'frame-ancestors']
    return '; '.join(kept)


def upstream_headers(request: web.Request, upstream: Upstream, target: str, *, cookie_name: str,
                     public_scheme: str, websocket: bool = False, withhold: frozenset = frozenset(),
                     owner: bool = False) -> CIMultiDict:
    """The request's headers as the machine gets them. `withhold` names headers, in lower case, that were
    meant for the proxy and go no further."""
    skip = HOP_BY_HOP | connection_tokens(request.headers) | CLIENT_FORWARDING | withhold | {
        'host', 'cookie', 'expect', TARGET_HEADER.lower(), OWNER_HEADER.lower(),
        *(name.lower() for name in upstream.headers)}
    if websocket:
        skip |= WS_HANDSHAKE
    headers = CIMultiDict((k, v) for k, v in request.headers.items() if k.lower() not in skip)
    cookie = without_cookie(request.headers.get('Cookie', ''), cookie_name)
    if cookie:
        headers['Cookie'] = cookie
    headers.update(upstream.headers)
    headers[TARGET_HEADER] = target
    if owner:
        headers[OWNER_HEADER] = '1'
    headers['X-Forwarded-Host'] = request.host
    headers['X-Forwarded-Proto'] = public_scheme
    headers['X-Forwarded-For'] = request.remote or ''
    return headers


def downstream_headers(headers, request: web.Request, upstream: Upstream, *, cookie_name: str, public_scheme: str,
                       frame_ancestors: Optional[str]) -> CIMultiDict:
    """The machine's answer as the browser gets it. `frame_ancestors` is who may frame this host; None for a
    host that is never a page."""
    skip = HOP_BY_HOP | connection_tokens(headers)
    upstream_netloc = urlsplit(upstream.url).netloc
    out = CIMultiDict()
    for name, value in headers.items():
        lower = name.lower()
        if lower in skip or lower == 'x-frame-options':
            continue
        if lower in ('content-security-policy', 'content-security-policy-report-only'):
            value = strip_frame_ancestors(value)
            if not value:
                continue
        elif lower == 'location':
            parts = urlsplit(value)
            if parts.netloc and parts.netloc == upstream_netloc:
                value = urlunsplit((public_scheme, request.host, parts.path, parts.query, parts.fragment))
        elif lower == 'set-cookie' and value.split('=', 1)[0].strip() == cookie_name:
            continue
        out.add(name, value)
    if frame_ancestors is not None:
        out.add('Content-Security-Policy', f'frame-ancestors {frame_ancestors}')
    return out


def _url(request: web.Request, upstream: Upstream, websocket: bool) -> URL:
    base = urlsplit(upstream.url)
    scheme = base.scheme
    if websocket:
        scheme = 'wss' if scheme == 'https' else 'ws'
    raw = request.raw_path if request.raw_path.startswith('/') else request.rel_url.raw_path_qs
    return URL(f"{scheme}://{base.netloc}{base.path.rstrip('/')}{raw}", encoded=True)


async def proxy_http(request: web.Request, session: ClientSession, upstream: Upstream, target: str, *,
                     cookie_name: str, public_scheme: str, frame_ancestors: Optional[str],
                     not_listening: Optional[Callable[[], web.Response]] = None,
                     withhold: frozenset = frozenset()) -> web.StreamResponse:
    """Stream one request to the machine and its response back. `not_listening` answers in place of the
    router's "nothing is listening on that port"; `withhold` names request headers the machine never sees."""
    headers = upstream_headers(
        request, upstream, target, cookie_name=cookie_name, public_scheme=public_scheme, withhold=withhold)
    response: Optional[web.StreamResponse] = None
    try:
        async with session.request(
            request.method, _url(request, upstream, False), headers=headers,
            data=request.content if request.body_exists else None, allow_redirects=False,
        ) as answer:
            out = downstream_headers(
                answer.headers, request, upstream, cookie_name=cookie_name, public_scheme=public_scheme,
                frame_ancestors=frame_ancestors)
            if not_listening is not None and answer.status == 502 and answer.content_type == 'application/json':
                length = answer.content_length
                if length is not None and length <= ROUTER_ERROR_LIMIT:
                    body = await answer.read()
                    if _router_code(body) == 'not_listening':
                        return not_listening()
                    return web.Response(body=body, status=502, headers=out)
            response = web.StreamResponse(status=answer.status, reason=answer.reason, headers=out)
            await response.prepare(request)
            # Bytes as they arrive: server-sent events, chunked answers, large files.
            async for chunk in answer.content.iter_any():
                await response.write(chunk)
            await response.write_eof()
            return response
    except ClientConnectorError as exc:
        raise Unreachable(str(exc)) from exc
    except (ClientError, asyncio.TimeoutError) as exc:
        if response is not None and response.prepared:
            # Mid-body the status is gone: drop the connection, so the browser sees a broken transfer.
            logger.warning("%s: the machine failed mid-response: %r", request.host, exc)
            if request.transport is not None:
                request.transport.close()
            return response
        raise Unreachable(str(exc)) from exc


def _router_code(body: bytes) -> str:
    try:
        parsed = json.loads(body)
    except ValueError:
        return ''
    return str(parsed.get('code') or '') if isinstance(parsed, dict) else ''


def _wire_code(code: Optional[int], fallback: int) -> int:
    """A close code that may be sent in a frame (1005, 1006 and 1015 are local only)."""
    if code is None or code in (0, 1005):
        return 1000
    if code in (1006, 1015) or code < 1000:
        return fallback
    return code


async def _pump(source, sink) -> tuple[Optional[int], str]:
    """Relay `source` to `sink` until `source` closes; its close code and reason."""
    while True:
        message = await source.receive()
        kind = message.type
        if kind == WSMsgType.TEXT:
            await sink.send_str(message.data)
        elif kind == WSMsgType.BINARY:
            await sink.send_bytes(message.data)
        elif kind == WSMsgType.PING:
            await sink.ping(message.data)
        elif kind == WSMsgType.PONG:
            await sink.pong(message.data)
        elif kind == WSMsgType.CLOSE:
            return message.data, message.extra or ''
        else:   # closing, closed or error: gone without a close frame to relay
            return source.close_code if kind != WSMsgType.ERROR else 1006, ''


async def close_with(request: web.Request, code: int, reason: str, protocol: Optional[str] = None) -> web.WebSocketResponse:
    """Accept a WebSocket only to say why it is closed: a browser shows a refused handshake as nothing at all."""
    socket = web.WebSocketResponse(protocols=[protocol] if protocol else ())
    await socket.prepare(request)
    await socket.close(code=code, message=reason.encode()[:123])
    return socket


async def proxy_websocket(request: web.Request, session: ClientSession, upstream: Upstream, target: str, *,
                          cookie_name: str, public_scheme: str, protocols: list[str],
                          answer_protocol: Optional[str] = None, compress: bool = True,
                          owner: bool = False) -> web.StreamResponse:
    """Bridge the browser's socket to the machine's: messages, pings and pongs both ways, and the close code
    and reason of whichever side closes first. `protocols` are offered to the machine; `answer_protocol` is
    what the browser is told when the machine chose none. `compress` is whether messages to the browser are
    deflated when it offers to take them so. `owner` is whether the window is the sandbox's owner's."""
    try:
        machine = await session.ws_connect(
            _url(request, upstream, True),
            headers=upstream_headers(request, upstream, target, cookie_name=cookie_name, public_scheme=public_scheme,
                                     websocket=True, owner=owner),
            protocols=protocols, max_msg_size=0, autoping=False, autoclose=False,
        )
    except ClientConnectorError as exc:
        raise Unreachable(str(exc)) from exc
    except WSServerHandshakeError as exc:
        # The machine answered, and not with a WebSocket: pass its verdict on.
        status = exc.status if 400 <= exc.status <= 599 else 502
        return web.json_response({'code': 'websocket_refused', 'target': target}, status=status)
    except (ClientError, asyncio.TimeoutError) as exc:
        raise Unreachable(str(exc)) from exc

    chosen = machine.protocol or answer_protocol
    browser = web.WebSocketResponse(protocols=[chosen] if chosen else (), max_msg_size=0, autoping=False, autoclose=False,
                                    compress=compress)
    try:
        await browser.prepare(request)
        to_machine = asyncio.ensure_future(_pump(browser, machine))
        to_browser = asyncio.ensure_future(_pump(machine, browser))
        try:
            done, _ = await asyncio.wait({to_machine, to_browser}, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in (to_machine, to_browser):
                task.cancel()
            await asyncio.gather(to_machine, to_browser, return_exceptions=True)
        # Who closed first decides the code; a relay that failed to send means the other side is gone.
        first = to_browser if to_browser in done else to_machine
        closer, other = (machine, browser) if first is to_browser else (browser, machine)
        if first.cancelled() or first.exception() is not None:
            code, reason = 1006, ''
            closer, other = other, closer
        else:
            code, reason = first.result()
        fallback = 1011 if closer is machine else 1001
        message = reason.encode()[:123]
        if not other.closed:
            await other.close(code=_wire_code(code, fallback), message=message)
        if not closer.closed:
            await closer.close(code=_wire_code(code, 1000), message=message)
    finally:
        if not machine.closed:
            await machine.close()
    return browser
