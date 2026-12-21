"""The proxy's request pipeline.

    1. Host                 `<label>.<preview domain>` names a window or a preview port of one sandbox, or 404
    2. /__gc/session        the hand-off: the backend is asked, as the viewer; the answer is a ticket.
                            `{"renew": true}` is an open window carrying on: it starts nothing
    3. /__gc/enter          a ticket becomes a session cookie on this host
       /__gc/ready          whether the machine's terminal, browser and editor answer yet, asked by the app page
                            as the viewer (Read is enough); it starts nothing and is no use of the sandbox
    4. the credential       terminal, browser, agents: a ticket in the WebSocket's subprotocols
                            editor, preview: the session cookie
                            mcp: the agent's own bearer token on every request, asked about at the backend
                            and remembered for a minute; it is never passed on to the machine
    5. the machine          asked of the provider, remembered for a moment; none means stopped or gone
    6. the relay            to the machine's router, with the header that names the target"""
from __future__ import annotations

import asyncio
import json
import logging
import time
from dataclasses import dataclass
from typing import Optional
from urllib.parse import quote

from aiohttp import ClientError, ClientSession, ClientTimeout, DummyCookieJar, TCPConnector, web
from aiohttp.http import SERVER_SOFTWARE

from sandbox import conf, keys
from sandbox.providers.port import ProviderError, Upstream
from sandbox.proxy import forward, pages, tokens
from sandbox.proxy.agents import Admissions, SignIn
from sandbox.proxy.backend import Backend, Refused
from sandbox.proxy.machines import GONE, STOPPED, Machines, NoMachine

logger = logging.getLogger(__name__)

SESSION_PATH = '/__gc/session'
ENTER_PATH = '/__gc/enter'
OK_PATH = '/__gc/ok'
READY_PATH = '/__gc/ready'
HEALTH_PATH = '/__gc/health'

# A ticket rides in `Sec-WebSocket-Protocol` as `gc.ticket.<ticket>`, beside `gc`, which the proxy answers with.
TICKET_PROTOCOL = 'gc.ticket.'
ANSWER_PROTOCOL = 'gc'

# Why the proxy closed a socket it accepted. The window views know these.
CLOSE_NO_TICKET = 4401
CLOSE_STOPPED = 4409
CLOSE_GONE = 4410
CLOSE_UNREACHABLE = 4502

# Windows that are one WebSocket and nothing else, opened by the app's own page.
SOCKET_WINDOWS = frozenset({'terminal', 'browser', 'agents'})
# The agents' address serves one path, Playwright MCP over Streamable HTTP, and says where to sign in.
MCP_PATH = '/mcp'
RESOURCE_METADATA = '/.well-known/oauth-protected-resource'
# The agent's token is for the deployment. The machine runs whatever its users run: it never sees it.
AGENT_WITHHELD = frozenset({'authorization'})
MAX_HEADER = 64 * 1024
# A hand-off says one thing in its body; more than this is not read.
HAND_OFF_BODY = 1024
# The machine's daemons a sandbox's page needs before it shows its windows (image/PROTOCOL.md, `/__gc/health`).
WINDOW_DAEMONS = ('terminal', 'browser', 'editor')
# How long the router is given to say how its daemons are: it checks each on loopback.
READY_TIMEOUT = 5


@dataclass(frozen=True)
class Config:
    backend_id: str
    # The proxy's own domain, with its port when it has one: `sbx.localhost:8144`.
    preview_domain: str
    scheme: str
    # The deployment's web origins: who may hand a viewer over, and who may frame a window.
    web_origins: tuple[str, ...]
    # The web app's address, base path included: where a person without a session is sent.
    web_url: str
    key: bytes
    # The backend's HTTP API as this process reaches it.
    backend_url: str

    @property
    def cookie(self) -> str:
        # `__Host-` binds a cookie to this exact host; a browser takes it only over HTTPS.
        return '__Host-gc_sbx' if self.scheme == 'https' else 'gc_sbx'

    @property
    def frame_ancestors(self) -> str:
        """Who may frame a window: the host itself and the deployment's pages."""
        return ' '.join(("'self'", *self.web_origins))

    def enter_url(self, label: str, next_path: str) -> str:
        return f"{self.web_url}/sandbox/enter?to={quote(label, safe='')}&next={quote(next_path, safe='')}"


@dataclass(frozen=True)
class Place:
    """What a host names: a window or a preview port of one sandbox."""
    label: str
    window: str
    port: Optional[int]
    local_id: str

    @property
    def claim(self) -> str:
        """What a ticket or a session for this host is given for."""
        return self.window if self.port is None else f'p{self.port}'

    @property
    def target(self) -> str:
        """The machine router's name for it (image/PROTOCOL.md)."""
        return self.window if self.port is None else f'port:{self.port}'


CONFIG = web.AppKey('config', Config)
HTTP = web.AppKey('http', ClientSession)
BACKEND = web.AppKey('backend', Backend)
MACHINES = web.AppKey('machines', Machines)
USED = web.AppKey('used', tokens.Once)
ADMISSIONS = web.AppKey('admissions', Admissions)
SIGN_IN = web.AppKey('sign_in', SignIn)


def place_of(host: str, cfg: Config) -> Optional[Place]:
    host, suffix = host.lower(), f'.{cfg.preview_domain}'
    if not host.endswith(suffix):
        return None
    label = host[:-len(suffix)]
    parsed = keys.parse_host_label(label)
    if parsed is None:
        return None
    window, port, local_id = parsed
    if port is not None and port in conf.RESERVED_PORTS:
        return None
    return Place(label=label, window=window, port=port, local_id=local_id)


def _json(status: int, body: dict, headers: Optional[dict] = None) -> web.Response:
    return web.json_response(body, status=status, headers={'Cache-Control': 'no-store', **(headers or {})})


def _html(cfg: Config, status: int, body: str) -> web.Response:
    """One of the proxy's own pages: it loads nothing, and only the deployment's pages may frame it."""
    return web.Response(status=status, text=body, content_type='text/html', headers={
        'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': (
            "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; "
            f"frame-ancestors {cfg.frame_ancestors}"),
    })


def _redirect(location: str, extra: Optional[dict] = None) -> web.Response:
    return web.Response(status=302, headers={
        'Location': location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', **(extra or {}),
    })


def _safe_next(value: str) -> Optional[str]:
    """`next` is a path on this host, never an address."""
    value = value or '/'
    if not value.startswith('/') or value.startswith('//') or '\\' in value or any(ord(c) < 32 for c in value):
        return None
    return value


def _offered(request: web.Request) -> list[str]:
    return [p.strip() for v in request.headers.getall('Sec-WebSocket-Protocol', []) for p in v.split(',') if p.strip()]


# The hand-off.

def _cors(request: web.Request, cfg: Config) -> Optional[dict]:
    origin = request.headers.get('Origin', '').rstrip('/')
    if origin not in cfg.web_origins:
        return None
    return {'Access-Control-Allow-Origin': origin, 'Vary': 'Origin'}


def _from_page(request: web.Request):
    """A request the app's page sends with the viewer's token: `(cors, bearer)`, or the answer that turns it away
    (a preflight is answered here too)."""
    cfg = request.app[CONFIG]
    cors = _cors(request, cfg)
    if cors is None:
        return _json(403, {'code': 'forbidden', 'error': "Sandboxes are opened from this deployment's own pages."})
    if request.method == 'OPTIONS':
        return web.Response(status=204, headers={
            **cors, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'authorization, content-type',
            'Access-Control-Max-Age': '600',
        })
    if request.method != 'POST':
        return _json(405, {'code': 'invalid_request', 'error': 'POST required'}, cors)
    kind, _, bearer = request.headers.get('Authorization', '').partition(' ')
    if kind.lower() != 'bearer' or not bearer.strip():
        return _json(401, {'code': 'unauthenticated', 'error': 'Sign in to open this sandbox.'}, cors)
    return cors, bearer.strip()


async def hand_off(request: web.Request, place: Place) -> web.Response:
    cfg = request.app[CONFIG]
    asked = _from_page(request)
    if isinstance(asked, web.StreamResponse):
        return asked
    cors, bearer = asked
    # `{"renew": true}`: an open window carrying on by itself, which starts nothing.
    try:
        given = json.loads(await request.content.read(HAND_OFF_BODY) or b'{}')
    except ValueError:
        return _json(400, {'code': 'invalid_request', 'error': 'The body must be JSON.'}, cors)
    renew = isinstance(given, dict) and given.get('renew') is True
    sandbox_id = keys.entity_id(cfg.backend_id, place.local_id)
    try:
        admitted = await request.app[BACKEND].admit(
            bearer, sandbox_id, place.window, place.port, renew=renew)
    except Refused as refused:
        logger.info("refused %s: %s %s", place.label, refused.status, refused.code)
        return _json(refused.status, {'code': refused.code, 'error': refused.message}, cors)
    ticket = tokens.mint(
        cfg.key, tokens.TICKET, sandbox=place.local_id, window=place.claim, provider=admitted.provider,
        owner=admitted.owner, seconds=tokens.TICKET_SECONDS)
    # The machine was just started or found running: whatever was remembered of it is older than that.
    request.app[MACHINES].forget(admitted.provider, place.local_id)
    return _json(200, {
        'ticket': ticket, 'expires_in': tokens.TICKET_SECONDS, 'session_seconds': tokens.SESSION_SECONDS,
    }, cors)


async def readiness(request: web.Request, place: Place) -> web.Response:
    """Whether the sandbox's windows can be shown: `ready` once its machine's terminal, browser and editor all
    answer; `starting` while it should be running and they do not yet (no machine yet, the router not answering,
    a daemon still coming up); `stopped` or `gone` otherwise. Asked as the viewer, who needs only to see the
    sandbox. It starts nothing, reaches the router's own health path and no daemon, and is no use of the sandbox."""
    cfg = request.app[CONFIG]
    asked = _from_page(request)
    if isinstance(asked, web.StreamResponse):
        return asked
    cors, bearer = asked
    sandbox_id = keys.entity_id(cfg.backend_id, place.local_id)
    try:
        entity = await request.app[BACKEND].see(bearer, sandbox_id)
    except Refused as refused:
        return _json(refused.status, {'code': refused.code, 'error': refused.message}, cors)
    wanted = entity.get('desired_state') == 'running'
    provider_name = str(entity.get('provider') or '')
    machines = request.app[MACHINES]
    try:
        upstream = await machines.upstream(provider_name, place.local_id)
    except NoMachine as none:
        state = GONE if none.state == GONE else ('starting' if wanted else STOPPED)
        return _json(200, {'state': state, 'daemons': {}}, cors)
    except ProviderError as exc:
        logger.info("%s: the provider could not say where the machine is: %s", place.label, exc)
        return _json(200, {'state': 'starting' if wanted else STOPPED, 'daemons': {}}, cors)
    daemons = await _daemons(request.app[HTTP], upstream)
    if daemons is None:
        # A machine just made may not answer for a moment; one that went away is asked of the provider again.
        machines.forget(provider_name, place.local_id)
        return _json(200, {'state': 'starting' if wanted else STOPPED, 'daemons': {}}, cors)
    shown = {each: daemons.get(each) is True for each in WINDOW_DAEMONS}
    state = ('ready' if all(shown.values()) else 'starting') if wanted else STOPPED
    return _json(200, {'state': state, 'daemons': shown}, cors)


async def _daemons(http: ClientSession, upstream: Upstream) -> Optional[dict]:
    """What the machine's router says of its daemons, or None when it does not answer."""
    try:
        async with http.get(
            f"{upstream.url.rstrip('/')}{HEALTH_PATH}", headers=dict(upstream.headers),
            timeout=ClientTimeout(total=READY_TIMEOUT), allow_redirects=False,
        ) as response:
            if response.status != 200:
                return None
            body = await response.json(content_type=None)
    except (ClientError, asyncio.TimeoutError, ValueError):
        return None
    found = body.get('daemons') if isinstance(body, dict) else None
    return found if isinstance(found, dict) else None


# Sessions.

def _session_of(request: web.Request, place: Place) -> dict:
    cfg = request.app[CONFIG]
    return tokens.verify(
        cfg.key, request.cookies.get(cfg.cookie, ''), tokens.SESSION, sandbox=place.local_id, window=place.claim)


def _session_cookie(cfg: Config, session: str, framed: bool) -> str:
    parts = [f'{cfg.cookie}={session}', 'Path=/', f'Max-Age={tokens.SESSION_SECONDS}', 'HttpOnly']
    if framed:
        # In the app's frame this host is a third party: only a partitioned cookie is kept, and only a secure one.
        parts += ['Secure', 'SameSite=None', 'Partitioned']
    else:
        parts += ['SameSite=Lax'] + (['Secure'] if cfg.scheme == 'https' else [])
    return '; '.join(parts)


def _no_session(request: web.Request, place: Place) -> web.Response:
    """A request with nothing that lets it in, answered by what kind of request it is."""
    cfg = request.app[CONFIG]
    path = request.rel_url.raw_path_qs if request.method == 'GET' else '/'
    if forward.is_navigation(request) and not forward.is_framed(request):
        # A link opened in a tab: the app's page signs the person in and hands them over.
        return _redirect(cfg.enter_url(place.label, path))
    if forward.is_navigation(request):
        return _html(cfg, 401, pages.page(
            'This window needs opening again', 'Its session ended.', state='expired',
            action=('Open in a new tab', cfg.enter_url(place.label, path)), web_origins=cfg.web_origins))
    return _json(401, {'code': 'no_session', 'error': 'Open this sandbox from the app again.'})


async def enter(request: web.Request, place: Place) -> web.Response:
    cfg = request.app[CONFIG]
    if request.method != 'GET':
        return _json(405, {'code': 'invalid_request', 'error': 'GET required'})
    if place.window in SOCKET_WINDOWS:
        return _json(404, {'code': 'not_found', 'error': 'This window keeps no session.'})
    next_path = _safe_next(request.query.get('next', ''))
    if next_path is None:
        return _json(400, {'code': 'invalid_request', 'error': '`next` must be a path on this host.'})
    try:
        claims = tokens.verify(
            cfg.key, request.query.get('ticket', ''), tokens.TICKET, sandbox=place.local_id, window=place.claim)
        request.app[USED].use(claims)
    except tokens.Denied as denied:
        # A reloaded frame replays its used ticket: a session it already has still lets it through.
        try:
            _session_of(request, place)
            return _redirect(next_path)
        except tokens.Denied:
            logger.info("enter denied %s: %s", place.label, denied.reason)
            return _no_session(request, place)
    session = tokens.mint(
        cfg.key, tokens.SESSION, sandbox=place.local_id, window=place.claim, provider=claims['p'],
        seconds=tokens.SESSION_SECONDS)
    return _redirect(next_path, {'Set-Cookie': _session_cookie(cfg, session, forward.is_framed(request))})


# Requests that go to the machine.

def _absent(request: web.Request, place: Place, state: str, websocket: bool):
    cfg = request.app[CONFIG]
    if websocket:
        return forward.close_with(
            request, CLOSE_STOPPED if state == STOPPED else CLOSE_GONE, state,
            ANSWER_PROTOCOL if ANSWER_PROTOCOL in _offered(request) else None)
    if not forward.is_navigation(request):
        return _json(503 if state == STOPPED else 410, {'code': state, 'error': f'The sandbox is {state}.'})
    if state == STOPPED:
        return _html(cfg, 503, pages.page(
            'This sandbox is stopped', 'Start it to carry on where it was left.', state=STOPPED,
            action=('Start', cfg.enter_url(place.label, request.rel_url.raw_path_qs)), web_origins=cfg.web_origins))
    return _html(cfg, 410, pages.page(
        'This sandbox is gone', 'Its saved state was kept as long as its settings said, and then deleted.',
        state=GONE, web_origins=cfg.web_origins))


def _unreachable(request: web.Request, place: Place, websocket: bool, why: str):
    cfg = request.app[CONFIG]
    if websocket:
        return forward.close_with(
            request, CLOSE_UNREACHABLE, 'unreachable', ANSWER_PROTOCOL if ANSWER_PROTOCOL in _offered(request) else None)
    if forward.is_navigation(request):
        return _html(cfg, 502, pages.page(
            'Connecting to the sandbox', 'This page tries again by itself.', state='unreachable', refresh=3,
            web_origins=cfg.web_origins, note=why))
    return _json(502, {'code': 'unreachable', 'error': 'The sandbox is not answering.'})


async def _maybe(result):
    return await result if hasattr(result, '__await__') else result


async def to_machine(request: web.Request, place: Place, provider_name: str, websocket: bool,
                     protocols: Optional[list[str]] = None, *, owner: bool = False,
                     not_there=None) -> web.StreamResponse:
    """Relay the request to the sandbox's machine. `not_there()` is told when the sandbox has no machine,
    or the one it had does not answer."""
    cfg, machines = request.app[CONFIG], request.app[MACHINES]
    agent = place.window == keys.MCP
    try:
        upstream: Upstream = await machines.upstream(provider_name, place.local_id)
    except NoMachine as none:
        if not_there is not None:
            not_there()
        if agent:
            # No page for an agent: what happened, and what calling again does.
            return _json(503 if none.state == STOPPED else 410, {'code': none.state, 'error': (
                'The sandbox is stopped. Calling again starts it.' if none.state == STOPPED
                else 'The sandbox is gone.')})
        return await _maybe(_absent(request, place, none.state, websocket))
    except ProviderError as exc:
        logger.warning("%s: the provider could not say where the machine is: %s", place.label, exc)
        return await _maybe(_unreachable(request, place, websocket, 'The provider is not answering.'))
    relay = dict(cookie_name=cfg.cookie, public_scheme=cfg.scheme)
    try:
        if websocket:
            offered = _offered(request) if protocols is None else protocols
            return await forward.proxy_websocket(
                request, request.app[HTTP], upstream, place.target, protocols=offered,
                answer_protocol=ANSWER_PROTOCOL if ANSWER_PROTOCOL in _offered(request) else None,
                # A browser window's messages are JPEGs, many a second: deflating them costs time on the way
                # to the screen and makes them no smaller.
                compress=place.window != 'browser', owner=owner, **relay)
        def not_listening() -> web.Response:
            return _html(cfg, 502, pages.page(
                f'Nothing is listening on port {place.port} yet',
                'Start your app in the sandbox. This page shows it as soon as it answers.',
                state='not_listening', refresh=2, web_origins=cfg.web_origins))

        answer = await forward.proxy_http(
            request, request.app[HTTP], upstream, place.target,
            # Nothing frames an agent's address: it is no page.
            frame_ancestors="'none'" if agent else cfg.frame_ancestors,
            not_listening=not_listening if place.port is not None and forward.is_navigation(request) else None,
            withhold=AGENT_WITHHELD if agent else frozenset(), **relay)
        if answer.status >= 500:
            # The machine may be gone and this its provider's answer: ask again before the next request.
            machines.suspect(provider_name, place.local_id)
        return answer
    except forward.Unreachable as exc:
        machines.forget(provider_name, place.local_id)
        if not_there is not None:
            not_there()
        logger.info("%s: the machine did not answer: %s", place.label, exc)
        return await _maybe(_unreachable(request, place, websocket, ''))


# The agents' address.

def _resource(request: web.Request) -> str:
    return f'{request.app[CONFIG].scheme}://{request.host}'


async def _challenge(request: web.Request, message: str, error: str = '') -> web.Response:
    """A 401 that says where an agent signs in: an MCP client follows it by itself."""
    value = f'Bearer resource_metadata="{_resource(request)}{RESOURCE_METADATA}{MCP_PATH}"'
    if error:
        value += f', error="{error}"'
    found = await request.app[SIGN_IN].metadata()
    if found and found.get('scopes_supported'):
        value += f', scope="{" ".join(found["scopes_supported"])}"'
    return _json(401, {'code': 'unauthenticated', 'error': message}, {'WWW-Authenticate': value})


async def agent_door(request: web.Request, place: Place) -> web.StreamResponse:
    """`mcp-<id>`: Playwright MCP onto the sandbox's browser, for an agent that is not in the sandbox. It
    does there what a terminal can do, so it is let in as a terminal is; a call starts a stopped sandbox,
    as opening a window does, and a client's listening stream starts nothing."""
    if request.path in (RESOURCE_METADATA, RESOURCE_METADATA + MCP_PATH):
        found = await request.app[SIGN_IN].metadata()
        if found is None:
            return _json(503, {'code': 'transient', 'error': 'The deployment is not answering. Try again in a moment.'})
        return _json(200, {
            'resource': f'{_resource(request)}{MCP_PATH}', 'bearer_methods_supported': ['header'], **found,
        }, {'Cache-Control': 'max-age=60', 'Access-Control-Allow-Origin': '*'})
    if request.path != MCP_PATH or forward.is_websocket(request):
        return _json(404, {'code': 'not_found', 'error': f"This address serves the sandbox's browser to agents at {MCP_PATH}."})
    kind, _, bearer = request.headers.get('Authorization', '').partition(' ')
    bearer = bearer.strip()
    if kind.lower() != 'bearer' or not bearer:
        return await _challenge(request, "Sign in to use this sandbox's browser.")
    admissions, acting = request.app[ADMISSIONS], request.method == 'POST'
    provider = admissions.provider(bearer, place.local_id, acting=acting)
    if provider is None:
        sandbox_id = keys.entity_id(request.app[CONFIG].backend_id, place.local_id)
        try:
            admitted = await request.app[BACKEND].admit(bearer, sandbox_id, place.window, renew=not acting)
        except Refused as refused:
            logger.info("refused %s: %s %s", place.label, refused.status, refused.code)
            if refused.status == 401:
                return await _challenge(request, "Sign in again to use this sandbox's browser.", 'invalid_token')
            return _json(refused.status, {'code': refused.code, 'error': refused.message})
        provider = admitted.provider
        admissions.remember(bearer, place.local_id, provider, acting=acting)
        if acting:
            # The machine was just started or found running: whatever was remembered of it is older than that.
            request.app[MACHINES].forget(provider, place.local_id)

    # A machine that is not there: the next call asks the backend again, which starts a sandbox that stopped.
    return await to_machine(
        request, place, provider, False, not_there=lambda: admissions.forget(bearer, place.local_id))


async def handle(request: web.Request) -> web.StreamResponse:
    cfg = request.app[CONFIG]
    place = place_of(request.host, cfg)
    if place is None:
        if request.path == HEALTH_PATH:
            return _json(200, {'ok': True})
        return _json(404, {'code': 'not_found', 'error': 'No sandbox has this address.'})
    if place.window == keys.MCP:
        return await agent_door(request, place)
    if request.path == SESSION_PATH:
        return await hand_off(request, place)
    if request.path == ENTER_PATH:
        return await enter(request, place)
    if request.path == READY_PATH and place.port is None:
        return await readiness(request, place)
    websocket = forward.is_websocket(request)

    if place.window in SOCKET_WINDOWS:
        if not websocket:
            return _json(404, {'code': 'not_found', 'error': f'The {place.window} is a WebSocket.'})
        if request.headers.get('Origin', '').rstrip('/') not in cfg.web_origins:
            return _json(403, {'code': 'forbidden', 'error': 'Origin not allowed.'})
        offered = _offered(request)
        ticket = next((p[len(TICKET_PROTOCOL):] for p in offered if p.startswith(TICKET_PROTOCOL)), '')
        try:
            claims = tokens.verify(cfg.key, ticket, tokens.TICKET, sandbox=place.local_id, window=place.claim)
            request.app[USED].use(claims)
        except tokens.Denied as denied:
            logger.info("socket denied %s: %s", place.label, denied.reason)
            return await forward.close_with(
                request, CLOSE_NO_TICKET, 'ticket', ANSWER_PROTOCOL if ANSWER_PROTOCOL in offered else None)
        passed_on = [p for p in offered if p != ANSWER_PROTOCOL and not p.startswith(TICKET_PROTOCOL)]
        return await to_machine(request, place, claims['p'], True, passed_on, owner=claims.get('o') == 1)

    try:
        claims = _session_of(request, place)
    except tokens.Denied:
        if websocket:
            return await forward.close_with(request, CLOSE_NO_TICKET, 'session')
        return _no_session(request, place)
    if request.path == OK_PATH:
        # Whether this host still has a session, and for how long: what the app page asks before it renews one.
        return _json(200, {'ok': True, 'expires_in': max(0, int(claims['e'] - time.time()))})
    origin = request.headers.get('Origin')
    if websocket and origin is not None and origin.rstrip('/') != f'{cfg.scheme}://{request.host}':
        # A page elsewhere opening this host's sockets with this host's cookie.
        return _json(403, {'code': 'forbidden', 'error': 'Origin not allowed.'})
    return await to_machine(request, place, claims['p'], websocket)


def make_app(cfg: Config, *, machines: Optional[Machines] = None,
             admissions: Optional[Admissions] = None) -> web.Application:
    app = web.Application(client_max_size=0)
    app[CONFIG] = cfg
    app[MACHINES] = machines or Machines(cfg.backend_id)
    app[USED] = tokens.Once()
    app[ADMISSIONS] = admissions or Admissions()

    async def open_session(app: web.Application) -> None:
        app[HTTP] = ClientSession(
            connector=TCPConnector(limit=0),
            cookie_jar=DummyCookieJar(),    # never carry one viewer's cookies to another
            auto_decompress=False,          # bytes pass through with their Content-Encoding
            timeout=ClientTimeout(total=None, sock_connect=10),
            skip_auto_headers=('User-Agent', 'Accept-Encoding', 'Accept'),
            max_line_size=MAX_HEADER, max_field_size=MAX_HEADER,
        )
        app[BACKEND] = Backend(app[HTTP], cfg.backend_url)
        app[SIGN_IN] = SignIn(app[BACKEND])

    async def close_session(app: web.Application) -> None:
        await app[HTTP].close()

    async def no_banner(request: web.Request, response: web.StreamResponse) -> None:
        # The proxy's own answers do not name what serves them; a machine's answer keeps the machine's.
        if response.headers.get('Server') == SERVER_SOFTWARE:
            response.headers['Server'] = 'gc'

    app.on_response_prepare.append(no_banner)
    app.on_startup.append(open_session)
    app.on_cleanup.append(close_session)
    app.router.add_route('*', '/{tail:.*}', handle)
    return app
