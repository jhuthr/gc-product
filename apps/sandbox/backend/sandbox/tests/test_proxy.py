"""The preview proxy, with a browser, the deployment's API and a machine's
router each played by a local server, on the `fake` provider."""
import asyncio
import gzip
import hashlib
import json
import os
import tempfile
import time
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer

from sandbox import conf, keys
from sandbox.providers import registry
from sandbox.providers.fake import FakeCloud
from sandbox.proxy import app as proxy_app
from sandbox.proxy import agents, machines, tokens
from sandbox.proxy.app import Config, make_app
from sandbox.tests.support import AsyncTestCase

BACKEND_ID = '8dgz5jc2fy'
LOCAL = 'dy4es0hc560f'
OTHER = 'zzzzzzzzzzzz'
SANDBOX = keys.entity_id(BACKEND_ID, LOCAL)
A_SECRET = 'aaaaaaaaaaaa'
SECRET_ENTITY = keys.entity_id(BACKEND_ID, A_SECRET)
KEY = keys.key_of(SANDBOX)
DOMAIN = 'sbx.example.test'
WEB = 'https://gc.example.test'
SECRET = tokens.signing_key('a-test-secret')

TERMINAL, BROWSER, EDITOR = f'terminal-{LOCAL}', f'browser-{LOCAL}', f'editor-{LOCAL}'
AGENTS = f'agents-{LOCAL}'
MCP = f'mcp-{LOCAL}'
ISSUER = 'https://id.example.test/realms/gc'
APP = f'p3000-{LOCAL}'
NAVIGATE = {'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document', 'Accept': 'text/html'}
FRAMED = {'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe', 'Accept': 'text/html'}


class Deployment:
    """The deployment's HTTP API as four people find it: an owner, an editor and a viewer of the sandbox, and a
    stranger."""
    PEOPLE = {'owner-token': 'owner', 'editor-token': 'editor', 'viewer-token': 'viewer', 'stranger-token': 'stranger'}

    def __init__(self):
        self.calls: list[tuple] = []
        # A failed outcome for Start, when a test wants one: (error_code, error).
        self.start_fails = None
        # What the sandbox should be, as the entity says.
        self.desired = 'running'
        # The scopes its metadata tells a client to ask for, when it names any.
        self.scopes: list[str] = []
        self.metadata_asked = 0
        # Whether it says who a token is.
        self.knows = True

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get('/graphcore/api/get_entity/{entity:.*}', self.get_entity)
        app.router.add_get('/graphcore/api/auth/me/', self.me)
        app.router.add_post('/graphcore/api/execute_strategy_req/', self.execute)
        app.router.add_get('/.well-known/oauth-protected-resource/mcp', self.metadata)
        return app

    async def metadata(self, request):
        self.metadata_asked += 1
        return web.json_response({
            'resource': f'http://{request.host}/mcp', 'authorization_servers': [ISSUER],
            'bearer_methods_supported': ['header'], **({'scopes_supported': self.scopes} if self.scopes else {})})

    def _who(self, request):
        return self.PEOPLE.get(request.headers.get('Authorization', '').removeprefix('Bearer '))

    async def me(self, request):
        who = self._who(request)
        if who is None or not self.knows:
            return web.json_response({'error': 'Invalid token'}, status=503 if who else 401)
        self.calls.append((who, 'me', ''))
        return web.json_response({'principal_entity_id': keys.entity_id(BACKEND_ID, who)})

    async def get_entity(self, request):
        who = self._who(request)
        if who is None:
            return web.json_response({'error': 'Invalid token'}, status=401)
        self.calls.append((who, 'get_entity', request.match_info['entity'].rstrip('/')))
        if who == 'stranger':
            return web.json_response({'error': 'Not found'}, status=404)
        if request.match_info['entity'].rstrip('/') == SECRET_ENTITY:
            return web.json_response({'entity_id': SECRET_ENTITY, 'entity_type_id': 'sandbox.Secret', 'provider': 'fake'})
        return web.json_response({'entity_id': SANDBOX, 'entity_type_id': 'sandbox.Sandbox', 'provider': 'fake',
                                  'name': 'Web app', 'owner': keys.entity_id(BACKEND_ID, 'owner'), 'ports': [3000, 8000], 'desired_state': self.desired})

    async def execute(self, request):
        who = self._who(request)
        if who is None:
            return web.json_response({'error': 'Invalid token'}, status=401)
        asked = (await request.json())['strategy'][0]
        name = asked['strategy_name']
        self.calls.append((who, name, asked['target_entity_id']))
        if name == 'Observe' and who == 'viewer':
            return self._failed('forbidden', 'Observe needs Write on the sandbox')
        if name == 'Start' and self.start_fails:
            return self._failed(*self.start_fails)
        return web.json_response({'results': [{'status': 'succeeded', 'ret_val': {}}]})

    @staticmethod
    def _failed(code, error):
        return web.json_response({'results': [{'status': 'failed', 'error_code': code, 'error': error, 'error_details': {}}]})


class Router:
    """A machine's router: it answers with what it was asked, and a few paths behave as apps do."""

    def __init__(self):
        self.requests: list[dict] = []
        self.release = asyncio.Event()
        # What `/__gc/health` says of each daemon; None answers it with an error, as a router coming up might.
        self.daemons: dict | None = {'terminal': True, 'browser': True, 'editor': True, 'docker': True}

    def app(self) -> web.Application:
        app = web.Application(client_max_size=0)
        app.router.add_route('*', '/{tail:.*}', self.handle)
        return app

    async def handle(self, request):
        seen = {'method': request.method, 'path': request.rel_url.raw_path_qs, 'headers': dict(request.headers)}
        self.requests.append(seen)
        if request.headers.get('Upgrade', '').lower() == 'websocket':
            return await self.socket(request, seen)
        path = request.path
        if path == '/__gc/health' and 'X-GC-Target' not in request.headers:
            if self.daemons is None:
                return web.Response(status=502, text='Bad gateway')
            return web.json_response({'ok': all(self.daemons.values()), 'daemons': self.daemons})
        if path == '/redirect':
            return web.Response(status=302, headers={'Location': f'http://{request.host}/landed?x=1'})
        if path == '/elsewhere':
            return web.Response(status=302, headers={'Location': 'https://example.org/away'})
        if path == '/framing':
            response = web.Response(text='page', content_type='text/html', headers={
                'X-Frame-Options': 'DENY', 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'"})
            response.headers.add('Set-Cookie', 'app_session=abc; Path=/')
            response.headers.add('Set-Cookie', '__Host-gc_sbx=forged; Path=/')
            return response
        if path == '/upload':
            digest, size = hashlib.sha256(), 0
            async for chunk in request.content.iter_any():
                digest.update(chunk)
                size += len(chunk)
            return web.json_response({'size': size, 'sha256': digest.hexdigest()})
        if path == '/stream' or (path == '/mcp' and 'text/event-stream' in request.headers.get('Accept', '')):
            response = web.StreamResponse(headers={'Content-Type': 'text/event-stream'})
            await response.prepare(request)
            await response.write(b'data: one\n\n')
            await self.release.wait()
            await response.write(b'data: two\n\n')
            return response
        if path == '/packed':
            return web.Response(body=gzip.compress(b'hello ' * 500), content_type='text/plain',
                                headers={'Content-Encoding': 'gzip'})
        if path == '/not-listening':
            return web.json_response({'code': 'not_listening', 'target': 'port:3000'}, status=502)
        if path == '/app-502':
            return web.json_response({'code': 'my_own_error'}, status=502)
        if path == '/boom':
            return web.Response(status=500, text='boom')
        return web.json_response(seen)

    async def socket(self, request, seen):
        offered = [p.strip() for p in request.headers.get('Sec-WebSocket-Protocol', '').split(',') if p.strip()]
        socket = web.WebSocketResponse(protocols=[p for p in offered if p == 'tty.v1'])
        await socket.prepare(request)
        await socket.send_str(json.dumps(seen))
        async for message in socket:
            if message.type == aiohttp.WSMsgType.TEXT and message.data.startswith('close:'):
                _, code, reason = message.data.split(':', 2)
                await socket.close(code=int(code), message=reason.encode())
            elif message.type == aiohttp.WSMsgType.TEXT:
                await socket.send_str(f'echo:{message.data}')
            elif message.type == aiohttp.WSMsgType.BINARY:
                await socket.send_bytes(message.data[::-1])
        return socket


class ProxyCase(AsyncTestCase):
    scheme = 'https'

    async def asyncSetUp(self):
        self.deployment, self.router = Deployment(), Router()
        self.api = await self._serve(self.deployment.app())
        self.machine = await self._serve(self.router.app())
        upstream = str(self.machine.make_url('')).rstrip('/')
        handle, self.path = tempfile.mkstemp(suffix='.json')
        os.close(handle)
        self.addCleanup(FakeCloud(self.path).remove)
        for name, value in (
            ('fake_state_path', lambda: self.path),
            ('providers', lambda: {'fake': {'upstream': upstream}}),
        ):
            patcher = patch.object(conf, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        registry.reset()
        self.addCleanup(registry.reset)
        self.cloud = FakeCloud()
        self.cloud.plant_machine(KEY)
        self.config = Config(
            backend_id=BACKEND_ID, preview_domain=DOMAIN, scheme=self.scheme, web_origins=(WEB,), web_url=WEB,
            key=SECRET, backend_url=str(self.api.make_url('')).rstrip('/'),
        )
        self.proxy = await self._serve(make_app(self.config))
        self.http = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar(), auto_decompress=False)
        self.addAsyncCleanup(self.http.close)

    async def _serve(self, app) -> TestServer:
        server = TestServer(app)
        await server.start_server()
        self.addAsyncCleanup(server.close)
        return server

    # A browser.

    async def request(self, label, path='/', *, method='GET', headers=None, cookie=None, data=None, host=None):
        sent = {'Host': host or f'{label}.{DOMAIN}', **(headers or {})}
        if cookie:
            sent['Cookie'] = cookie
        return await self.http.request(method, self.proxy.make_url(path), headers=sent, data=data, allow_redirects=False)

    async def hand_off(self, label, token='owner-token', origin=WEB, method='POST', body=None):
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        if origin:
            headers['Origin'] = origin
        if body is not None:
            headers['Content-Type'] = 'application/json'
        return await self.request(label, '/__gc/session', method=method, headers=headers, data=body)

    async def ticket(self, label, token='owner-token') -> str:
        answer = await self.hand_off(label, token)
        self.assertEqual(answer.status, 200, await answer.text())
        return (await answer.json())['ticket']

    async def session(self, label, token='owner-token') -> str:
        """The cookie a browser holds after going in with a ticket."""
        answer = await self.request(label, f'/__gc/enter?ticket={await self.ticket(label, token)}&next=/', headers=NAVIGATE)
        self.assertEqual(answer.status, 302, await answer.text())
        return answer.headers['Set-Cookie'].split(';', 1)[0]

    async def socket(self, label, *, ticket=None, cookie=None, origin=WEB, protocols=(), compress=0, headers=None):
        headers = {'Host': f'{label}.{DOMAIN}', **(headers or {})}
        if origin:
            headers['Origin'] = origin
        if cookie:
            headers['Cookie'] = cookie
        offered = list(protocols) + (['gc', f'gc.ticket.{ticket}'] if ticket else [])
        return await self.http.ws_connect(self.proxy.make_url('/'), headers=headers, protocols=offered, compress=compress)

    async def ready(self, label=TERMINAL, token='owner-token', origin=WEB, method='POST'):
        headers = {'Authorization': f'Bearer {token}'} if token else {}
        if origin:
            headers['Origin'] = origin
        return await self.request(label, '/__gc/ready', method=method, headers=headers)

    def saw(self) -> dict:
        """The last request the machine got."""
        return self.router.requests[-1]

    def asked(self, name=None) -> list:
        return [call for call in self.deployment.calls if name is None or call[1] == name]


class HostTests(ProxyCase):
    async def test_a_host_that_names_no_sandbox_is_not_found(self):
        for host in ('example.com', DOMAIN, f'nothing.{DOMAIN}', f'p3000-{LOCAL}.other.test', f'p0-{LOCAL}.{DOMAIN}',
                     f'a.{APP}.{DOMAIN}'):
            answer = await self.request('', '/', host=host)
            self.assertEqual(answer.status, 404, host)

    async def test_the_machines_own_ports_are_never_a_preview(self):
        for port in (22, 7780, 7781, 7782, 7783, 7784, 8931, 9222):
            answer = await self.request(f'p{port}-{LOCAL}', '/')
            self.assertEqual(answer.status, 404, port)

    async def test_the_proxy_says_it_is_up_on_a_host_of_its_own(self):
        answer = await self.request('', '/__gc/health', host=DOMAIN)

        self.assertEqual((answer.status, await answer.json()), (200, {'ok': True}))
        self.assertEqual(answer.headers['Server'], 'gc')


class ReadinessTests(ProxyCase):
    """What a sandbox's page asks before it shows the windows: whether the machine's daemons answer yet."""

    async def answer(self, *args, **kwargs):
        answer = await self.ready(*args, **kwargs)
        return answer.status, await answer.json()

    async def test_a_machine_whose_terminal_browser_and_editor_answer_is_ready(self):
        status, body = await self.answer()

        self.assertEqual((status, body['state']), (200, 'ready'))
        self.assertEqual(body['daemons'], {'terminal': True, 'browser': True, 'editor': True})
        health = self.saw()
        self.assertEqual((health['method'], health['path']), ('GET', '/__gc/health'))
        self.assertNotIn('X-GC-Target', health['headers'])

    async def test_it_starts_nothing_and_needs_only_to_see_the_sandbox(self):
        status, body = await self.answer(BROWSER, 'viewer-token')

        self.assertEqual((status, body['state']), (200, 'ready'))
        self.assertEqual(self.asked(), [('viewer', 'get_entity', SANDBOX)])

    async def test_a_daemon_still_coming_up_is_starting(self):
        self.router.daemons = {'terminal': True, 'browser': False, 'editor': True, 'docker': False}

        status, body = await self.answer()

        self.assertEqual((status, body['state']), (200, 'starting'))
        self.assertEqual(body['daemons'], {'terminal': True, 'browser': False, 'editor': True})

    async def test_docker_is_not_waited_for(self):
        self.router.daemons = {'terminal': True, 'browser': True, 'editor': True, 'docker': False}

        self.assertEqual((await self.answer())[1]['state'], 'ready')

    async def test_a_router_not_answering_yet_is_starting_and_asked_again(self):
        self.router.daemons = None

        status, body = await self.answer()
        self.router.daemons = {'terminal': True, 'browser': True, 'editor': True, 'docker': True}

        self.assertEqual((status, body), (200, {'state': 'starting', 'daemons': {}}))
        self.assertEqual((await self.answer())[1]['state'], 'ready')

    async def test_a_sandbox_wanted_running_with_no_machine_yet_is_starting(self):
        self.cloud.lose(KEY)
        self.cloud.plant_snapshot(KEY)

        self.assertEqual(await self.answer(), (200, {'state': 'starting', 'daemons': {}}))

    async def test_a_stopped_sandbox_is_stopped_even_while_its_machine_is_still_there(self):
        self.deployment.desired = 'stopped'

        self.assertEqual((await self.answer())[1]['state'], 'stopped')
        self.cloud.lose(KEY)
        self.cloud.plant_snapshot(KEY)
        machines_ = self.proxy.app[proxy_app.MACHINES]
        machines_.forget('fake', LOCAL)
        self.assertEqual(await self.answer(), (200, {'state': 'stopped', 'daemons': {}}))

    async def test_a_sandbox_with_nothing_saved_is_gone(self):
        self.cloud.lose(KEY)

        self.assertEqual(await self.answer(), (200, {'state': 'gone', 'daemons': {}}))

    async def test_someone_it_is_not_shared_with_learns_nothing(self):
        status, body = await self.answer(token='stranger-token')

        self.assertEqual((status, body['code']), (404, 'not_found'))
        self.assertEqual(self.router.requests, [])

    async def test_only_the_deployments_own_pages_ask_with_a_token(self):
        self.assertEqual((await self.ready(origin='https://evil.example.test')).status, 403)
        self.assertEqual((await self.ready(token=None)).status, 401)
        self.assertEqual((await self.ready(method='GET')).status, 405)
        preflight = await self.ready(method='OPTIONS', token=None)
        self.assertEqual((preflight.status, preflight.headers['Access-Control-Allow-Origin']), (204, WEB))
        self.assertEqual(self.asked(), [])

    async def test_a_preview_port_has_no_readiness_of_its_own(self):
        cookie = await self.session(APP)

        answer = await self.request(APP, '/__gc/ready', method='POST', cookie=cookie)

        # Passed to the app on the port, as any other path there is.
        self.assertEqual((answer.status, self.saw()['path']), (200, '/__gc/ready'))


class HandOffTests(ProxyCase):
    async def test_a_window_asks_the_backend_as_the_viewer_whether_they_may_change_the_sandbox(self):
        answer = await self.hand_off(TERMINAL)

        body = await answer.json()
        self.assertEqual((answer.status, body['expires_in'], body['session_seconds']), (200, 30, 3600))
        self.assertEqual(self.asked(), [
            ('owner', 'get_entity', SANDBOX), ('owner', 'Start', SANDBOX), ('owner', 'Observe', SANDBOX)])
        self.assertEqual((answer.headers['Access-Control-Allow-Origin'], answer.headers['Cache-Control']), (WEB, 'no-store'))

    async def test_a_preview_asks_only_whether_they_may_see_it(self):
        answer = await self.hand_off(APP, 'viewer-token')

        self.assertEqual(answer.status, 200)
        self.assertEqual([call[1] for call in self.asked()], ['get_entity', 'Start'])

    async def test_an_open_window_carrying_on_starts_nothing_and_is_no_use_of_the_sandbox(self):
        terminal = await self.hand_off(TERMINAL, body='{"renew": true}')
        preview = await self.hand_off(APP, 'viewer-token', body='{"renew": true}')

        self.assertEqual((terminal.status, preview.status), (200, 200))
        self.assertIn('ticket', await terminal.json())
        self.assertEqual(self.asked(), [
            ('owner', 'get_entity', SANDBOX), ('owner', 'Observe', SANDBOX), ('viewer', 'get_entity', SANDBOX)])

    async def test_an_open_window_never_starts_a_sandbox_someone_stopped(self):
        self.deployment.desired = 'stopped'

        answer = await self.hand_off(APP, body='{"renew": true}')

        body = await answer.json()
        self.assertEqual((answer.status, body['code']), (409, 'stopped'))
        self.assertNotIn('ticket', body)
        self.assertEqual(self.asked('Start'), [])
        # Opened by a person, the same window starts it.
        self.assertEqual((await self.hand_off(APP)).status, 200)
        self.assertEqual(len(self.asked('Start')), 1)

    async def test_carrying_on_is_no_way_past_what_a_viewer_may_open(self):
        answer = await self.hand_off(TERMINAL, 'viewer-token', body='{"renew": true}')

        self.assertEqual((answer.status, (await answer.json())['code']), (403, 'forbidden'))

    async def test_a_hand_off_whose_body_is_not_json_is_refused(self):
        answer = await self.hand_off(TERMINAL, body='renew')

        self.assertEqual((answer.status, (await answer.json())['code']), (400, 'invalid_request'))
        self.assertEqual(self.asked(), [])

    async def test_only_an_exact_yes_is_carrying_on(self):
        for body in ('{"renew": "true"}', '{"renew": 1}', '[true]', '{}'):
            self.deployment.calls.clear()
            self.assertEqual((await self.hand_off(APP, body=body)).status, 200, body)
            self.assertEqual(len(self.asked('Start')), 1, body)

    async def test_someone_who_can_only_see_the_sandbox_is_refused_its_terminal_browser_and_editor(self):
        for label, window in ((TERMINAL, 'terminal'), (BROWSER, 'browser'), (EDITOR, 'editor')):
            answer = await self.hand_off(label, 'viewer-token')

            body = await answer.json()
            self.assertEqual((answer.status, body['code']), (403, 'forbidden'), label)
            self.assertIn(f'opening its {window} needs permission to change it', body['error'])
            self.assertNotIn('ticket', body)

    async def test_the_agents_window_is_a_writing_window(self):
        owner = await self.hand_off(AGENTS)
        self.deployment.calls.clear()
        viewer = await self.hand_off(AGENTS, 'viewer-token')

        self.assertEqual(owner.status, 200)
        self.assertIn('ticket', await owner.json())
        body = await viewer.json()
        self.assertEqual((viewer.status, body['code']), (403, 'forbidden'))
        self.assertIn('opening its coding agents needs permission to change it', body['error'])
        self.assertNotIn('ticket', body)
        self.assertEqual([call[1] for call in self.asked()], ['get_entity', 'Start', 'Observe'])

    async def test_someone_it_is_not_shared_with_learns_nothing_from_the_address(self):
        stranger = await self.hand_off(APP, 'stranger-token')
        nothing = await self.hand_off(f'p3000-{OTHER}', 'stranger-token')

        self.assertEqual((stranger.status, await stranger.json()), (nothing.status, await nothing.json()))
        self.assertEqual(stranger.status, 404)
        self.assertEqual(self.asked('Start'), [])

    async def test_an_address_made_from_something_that_is_not_a_sandbox_opens_nothing(self):
        answer = await self.hand_off(f'terminal-{A_SECRET}')

        self.assertEqual((answer.status, (await answer.json())['code']), (404, 'not_found'))
        self.assertEqual(self.asked('Start'), [])

    async def test_only_the_deployments_own_pages_hand_a_viewer_over(self):
        for origin in (None, 'https://evil.example', f'https://{APP}.{DOMAIN}'):
            answer = await self.hand_off(TERMINAL, origin=origin)
            self.assertEqual(answer.status, 403, origin)
            self.assertNotIn('Access-Control-Allow-Origin', answer.headers)
        self.assertEqual(self.asked(), [])

    async def test_a_hand_off_without_a_token_or_with_one_the_backend_rejects_is_unauthenticated(self):
        for token in (None, 'expired-token'):
            answer = await self.hand_off(TERMINAL, token)
            self.assertEqual((answer.status, (await answer.json())['code']), (401, 'unauthenticated'), token)

    async def test_the_browser_is_told_the_pages_may_send_a_token(self):
        allowed = await self.hand_off(TERMINAL, token=None, method='OPTIONS')
        refused = await self.hand_off(TERMINAL, token=None, method='OPTIONS', origin='https://evil.example')

        self.assertEqual((allowed.status, allowed.headers['Access-Control-Allow-Origin']), (204, WEB))
        self.assertIn('authorization', allowed.headers['Access-Control-Allow-Headers'])
        self.assertEqual(refused.status, 403)

    async def test_a_port_the_sandbox_does_not_name_is_not_served(self):
        answer = await self.hand_off(f'p5173-{LOCAL}')

        self.assertEqual(answer.status, 404)
        self.assertIn("Port 5173 is not one of this sandbox's preview ports", (await answer.json())['error'])
        self.assertEqual(self.asked('Start'), [])

    async def test_why_a_sandbox_could_not_be_started_reaches_the_page(self):
        for failure, status in ((('conflict', 'Its saved state was deleted'), 409),
                                (('transient', 'Daytona is not answering'), 503),
                                (('strategy_failed', 'Something else'), 502)):
            self.deployment.start_fails = failure
            answer = await self.hand_off(APP)
            self.assertEqual((answer.status, (await answer.json())['error']), (status, failure[1]))

    async def test_a_hand_off_is_a_post(self):
        answer = await self.hand_off(TERMINAL, method='GET')

        self.assertEqual(answer.status, 405)

    async def test_a_backend_that_is_down_is_said_plainly(self):
        await self.api.close()

        answer = await self.hand_off(APP)

        self.assertEqual((answer.status, (await answer.json())['error']),
                         (502, 'The deployment is not answering. Try again in a moment.'))


class SessionTests(ProxyCase):
    async def test_a_ticket_becomes_a_cookie_bound_to_the_host_and_the_browser_goes_on(self):
        answer = await self.request(APP, f'/__gc/enter?ticket={await self.ticket(APP)}&next=/dash?tab=2', headers=NAVIGATE)

        cookie = answer.headers['Set-Cookie']
        self.assertEqual((answer.status, answer.headers['Location']), (302, '/dash?tab=2'))
        self.assertTrue(cookie.startswith('__Host-gc_sbx='))
        for attribute in ('Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax', 'Max-Age=3600'):
            self.assertIn(attribute, cookie)
        self.assertNotIn('Domain', cookie)
        self.assertNotIn('Partitioned', cookie)

    async def test_in_the_apps_frame_the_cookie_is_partitioned(self):
        answer = await self.request(EDITOR, f'/__gc/enter?ticket={await self.ticket(EDITOR)}', headers=FRAMED)

        cookie = answer.headers['Set-Cookie']
        for attribute in ('Secure', 'SameSite=None', 'Partitioned', 'HttpOnly'):
            self.assertIn(attribute, cookie)

    async def test_a_ticket_is_good_once(self):
        ticket = await self.ticket(APP)
        first = await self.request(APP, f'/__gc/enter?ticket={ticket}', headers=NAVIGATE)

        second = await self.request(APP, f'/__gc/enter?ticket={ticket}', headers=NAVIGATE)

        self.assertIn('Set-Cookie', first.headers)
        self.assertNotIn('Set-Cookie', second.headers)
        self.assertTrue(second.headers['Location'].startswith(f'{WEB}/sandbox/enter?'))

    async def test_a_reloaded_frame_goes_on_with_the_session_it_has(self):
        ticket = await self.ticket(EDITOR)
        first = await self.request(EDITOR, f'/__gc/enter?ticket={ticket}&next=/', headers=FRAMED)
        cookie = first.headers['Set-Cookie'].split(';', 1)[0]

        again = await self.request(EDITOR, f'/__gc/enter?ticket={ticket}&next=/', headers=FRAMED, cookie=cookie)

        self.assertEqual((again.status, again.headers['Location']), (302, '/'))

    async def test_a_ticket_is_good_for_half_a_minute(self):
        old = tokens.mint(SECRET, tokens.TICKET, sandbox=LOCAL, window='p3000', provider='fake', seconds=-1)

        answer = await self.request(APP, f'/__gc/enter?ticket={old}', headers=NAVIGATE)

        self.assertNotIn('Set-Cookie', answer.headers)
        self.assertEqual(tokens.TICKET_SECONDS, 30)

    async def test_a_ticket_opens_only_the_window_of_the_sandbox_it_was_given_for(self):
        ticket = await self.ticket(APP)

        for label in (f'p8000-{LOCAL}', EDITOR, f'p3000-{OTHER}'):
            answer = await self.request(label, f'/__gc/enter?ticket={ticket}', headers=NAVIGATE)
            self.assertNotIn('Set-Cookie', answer.headers, label)

    async def test_a_ticket_another_deployment_signed_is_refused(self):
        forged = tokens.mint(tokens.signing_key('another'), tokens.TICKET, sandbox=LOCAL, window='p3000',
                             provider='fake', seconds=30)

        answer = await self.request(APP, f'/__gc/enter?ticket={forged}', headers=NAVIGATE)

        self.assertNotIn('Set-Cookie', answer.headers)

    async def test_next_is_a_path_on_this_host_and_nothing_else(self):
        for attempt in ('//evil.example/x', 'https://evil.example', '/\\evil.example', 'javascript:alert(1)'):
            answer = await self.http.get(
                self.proxy.make_url('/__gc/enter').with_query({'ticket': await self.ticket(APP), 'next': attempt}),
                headers={'Host': f'{APP}.{DOMAIN}', **NAVIGATE}, allow_redirects=False)
            self.assertEqual(answer.status, 400, attempt)
            self.assertNotIn('Location', answer.headers)

    async def test_a_session_on_one_host_opens_no_other(self):
        cookie = await self.session(APP)

        for label in (f'p8000-{LOCAL}', EDITOR):
            answer = await self.request(label, '/', cookie=cookie)
            self.assertEqual(answer.status, 401, label)

    async def test_the_terminal_and_the_browser_keep_no_session(self):
        answer = await self.request(TERMINAL, f'/__gc/enter?ticket={await self.ticket(TERMINAL)}', headers=NAVIGATE)

        self.assertEqual(answer.status, 404)
        self.assertNotIn('Set-Cookie', answer.headers)

    async def test_the_page_can_ask_how_long_a_session_has_left(self):
        with_session = await self.request(APP, '/__gc/ok', cookie=await self.session(APP))
        without = await self.request(APP, '/__gc/ok')

        body = await with_session.json()
        self.assertEqual((with_session.status, body['ok'], without.status), (200, True, 401))
        self.assertTrue(3500 < body['expires_in'] <= 3600)
        self.assertEqual(len(self.router.requests), 0)

    async def test_a_link_opened_in_a_tab_without_a_session_goes_through_the_app(self):
        answer = await self.request(APP, '/reports?year=2027', headers=NAVIGATE)

        where = urlsplit(answer.headers['Location'])
        self.assertEqual((answer.status, f'{where.scheme}://{where.netloc}{where.path}'), (302, f'{WEB}/sandbox/enter'))
        self.assertEqual(parse_qs(where.query), {'to': [APP], 'next': ['/reports?year=2027']})

    async def test_a_frame_without_a_session_tells_the_page_that_holds_it(self):
        answer = await self.request(EDITOR, '/', headers=FRAMED)

        text = await answer.text()
        self.assertEqual(answer.status, 401)
        self.assertIn('"state": "expired"', text)
        self.assertIn(json.dumps([WEB]), text)
        self.assertIn(f"frame-ancestors 'self' {WEB}", answer.headers['Content-Security-Policy'])

    async def test_a_pages_own_request_without_a_session_is_refused_plainly(self):
        answer = await self.request(APP, '/api/items', headers={'Sec-Fetch-Mode': 'cors'})

        self.assertEqual((answer.status, (await answer.json())['code']), (401, 'no_session'))
        self.assertEqual(len(self.router.requests), 0)


class LocalSessionTests(ProxyCase):
    scheme = 'http'

    async def test_over_http_on_a_laptop_the_cookie_is_one_a_browser_keeps(self):
        answer = await self.request(APP, f'/__gc/enter?ticket={await self.ticket(APP)}', headers=NAVIGATE)

        cookie = answer.headers['Set-Cookie']
        self.assertTrue(cookie.startswith('gc_sbx='))
        self.assertNotIn('Secure', cookie)


class RelayTests(ProxyCase):
    async def test_a_request_reaches_the_machines_router_named_for_its_port(self):
        cookie = await self.session(APP)

        answer = await self.request(
            APP, '/api/items?page=2', cookie=f'{cookie}; theme=dark',
            headers={'X-GC-Target': 'terminal', 'X-Forwarded-For': '10.9.9.9', 'X-Forwarded-Host': 'evil.example',
                     'Authorization': 'Bearer the-apps-own', 'X-Fake-Machine': 'forged'},
        )

        saw = (await answer.json())['headers']
        self.assertEqual((answer.status, self.saw()['path']), (200, '/api/items?page=2'))
        self.assertEqual((saw['X-GC-Target'], saw['X-Forwarded-Host'], saw['X-Forwarded-Proto']),
                         ('port:3000', f'{APP}.{DOMAIN}', 'https'))
        self.assertEqual((saw['Cookie'], saw['Authorization']), ('theme=dark', 'Bearer the-apps-own'))
        self.assertNotEqual(saw['X-Forwarded-For'], '10.9.9.9')
        self.assertEqual(saw['X-Fake-Machine'], self.cloud.machines(KEY)[0]['id'])

    async def test_the_editor_is_named_as_the_editor(self):
        await self.request(EDITOR, '/', cookie=await self.session(EDITOR))

        self.assertEqual(self.saw()['headers']['X-GC-Target'], 'editor')

    async def test_only_the_deployments_pages_may_frame_what_the_machine_serves(self):
        answer = await self.request(APP, '/framing', cookie=await self.session(APP))

        policies = answer.headers.getall('Content-Security-Policy')
        self.assertNotIn('X-Frame-Options', answer.headers)
        self.assertEqual(policies, ["default-src 'self'", f"frame-ancestors 'self' {WEB}"])
        self.assertEqual(answer.headers.getall('Set-Cookie'), ['app_session=abc; Path=/'])

    async def test_a_redirect_to_the_machines_own_address_stays_on_the_public_host(self):
        cookie = await self.session(APP)

        own = await self.request(APP, '/redirect', cookie=cookie)
        away = await self.request(APP, '/elsewhere', cookie=cookie)

        self.assertEqual(own.headers['Location'], f'https://{APP}.{DOMAIN}/landed?x=1')
        self.assertEqual(away.headers['Location'], 'https://example.org/away')

    async def test_an_upload_reaches_the_machine_whole(self):
        body = os.urandom(6 * 1024 * 1024)

        answer = await self.request(APP, '/upload', method='POST', cookie=await self.session(APP), data=body)

        self.assertEqual(await answer.json(), {'size': len(body), 'sha256': hashlib.sha256(body).hexdigest()})

    async def test_an_answer_streams_as_the_machine_sends_it(self):
        answer = await self.request(APP, '/stream', cookie=await self.session(APP))

        first = await asyncio.wait_for(answer.content.readuntil(b'\n\n'), timeout=5)
        self.router.release.set()
        rest = await asyncio.wait_for(answer.content.read(), timeout=5)

        self.assertEqual((first, rest), (b'data: one\n\n', b'data: two\n\n'))

    async def test_a_compressed_answer_passes_through_as_it_is(self):
        answer = await self.request(APP, '/packed', cookie=await self.session(APP), headers={'Accept-Encoding': 'gzip'})

        body = await answer.read()
        self.assertEqual(answer.headers['Content-Encoding'], 'gzip')
        self.assertEqual(gzip.decompress(body), b'hello ' * 500)
        self.assertEqual(self.saw()['headers']['Accept-Encoding'], 'gzip')

    async def test_a_port_nothing_listens_on_is_a_page_that_tries_again(self):
        cookie = await self.session(APP)

        page = await self.request(APP, '/not-listening', cookie=cookie, headers=NAVIGATE)
        fetched = await self.request(APP, '/not-listening', cookie=cookie)

        text = await page.text()
        self.assertEqual(page.status, 502)
        self.assertIn('Nothing is listening on port 3000 yet', text)
        # It asks again by itself, quietly: a reload every few seconds would count as someone using the machine.
        self.assertIn('fetch(location.href', text)
        self.assertIn('<noscript><meta http-equiv="refresh"', text)
        self.assertIn("connect-src 'self'", page.headers['Content-Security-Policy'])
        self.assertEqual((fetched.status, await fetched.json()), (502, {'code': 'not_listening', 'target': 'port:3000'}))

    async def test_an_apps_own_error_is_the_apps(self):
        answer = await self.request(APP, '/app-502', cookie=await self.session(APP), headers=NAVIGATE)

        self.assertEqual((answer.status, await answer.json()), (502, {'code': 'my_own_error'}))

    async def test_where_the_machine_is_is_asked_once_for_many_requests(self):
        cookie = await self.session(APP)
        self.cloud.forget_calls()

        await asyncio.gather(*(self.request(APP, f'/asset-{n}.js', cookie=cookie) for n in range(12)))

        self.assertEqual((len(self.cloud.calls('find')), len(self.cloud.calls('upstream'))), (1, 1))
        self.assertEqual(len(self.router.requests), 12)


class SocketTests(ProxyCase):
    async def test_a_terminal_socket_opens_with_a_ticket_and_relays_both_ways(self):
        socket = await self.socket(TERMINAL, ticket=await self.ticket(TERMINAL), protocols=['tty.v1'])

        seen = json.loads(await socket.receive_str())
        await socket.send_str('ls')
        text = await socket.receive_str()
        await socket.send_bytes(b'abc')
        binary = await socket.receive_bytes()
        await socket.close()

        self.assertEqual((socket.protocol, text, binary), ('tty.v1', 'echo:ls', b'cba'))
        self.assertEqual(seen['headers']['X-GC-Target'], 'terminal')
        self.assertEqual(seen['headers']['Sec-WebSocket-Protocol'], 'tty.v1')

    async def test_the_browser_is_answered_with_the_proxys_protocol_when_the_machine_chooses_none(self):
        socket = await self.socket(BROWSER, ticket=await self.ticket(BROWSER))

        seen = json.loads(await socket.receive_str())
        await socket.close()

        self.assertEqual(socket.protocol, 'gc')
        self.assertNotIn('Sec-WebSocket-Protocol', seen['headers'])

    async def test_a_browser_windows_frames_are_not_deflated_and_a_terminals_text_is(self):
        # Every browser offers to take its messages deflated. A browser window's are JPEGs, which get no smaller.
        window = await self.socket(BROWSER, ticket=await self.ticket(BROWSER), compress=15)
        terminal = await self.socket(TERMINAL, ticket=await self.ticket(TERMINAL), compress=15)
        await window.receive_str()
        await window.send_bytes(b'\xff\xd8' * 4096)
        frame = await window.receive_bytes()
        await window.close()
        await terminal.close()

        self.assertEqual((window.compress, terminal.compress), (0, 15))
        self.assertEqual(frame, b'\xd8\xff' * 4096)

    async def test_a_second_socket_needs_a_ticket_of_its_own(self):
        ticket = await self.ticket(TERMINAL)
        first = await self.socket(TERMINAL, ticket=ticket)
        await first.receive_str()

        second = await self.socket(TERMINAL, ticket=ticket)
        closed = await second.receive()

        self.assertEqual((closed.type, second.close_code), (aiohttp.WSMsgType.CLOSE, proxy_app.CLOSE_NO_TICKET))
        await first.close()

    async def test_a_socket_without_a_ticket_is_closed_with_a_reason_the_page_can_read(self):
        socket = await self.socket(TERMINAL)

        await socket.receive()

        self.assertEqual(socket.close_code, 4401)
        self.assertEqual(len(self.router.requests), 0)

    async def test_a_terminal_socket_from_another_sites_page_is_refused(self):
        with self.assertRaises(aiohttp.WSServerHandshakeError) as refused:
            await self.socket(TERMINAL, ticket=await self.ticket(TERMINAL), origin='https://evil.example')

        self.assertEqual(refused.exception.status, 403)

    async def test_an_agents_socket_opens_with_a_ticket_and_names_the_agents_daemon(self):
        socket = await self.socket(AGENTS, ticket=await self.ticket(AGENTS))

        seen = json.loads(await socket.receive_str())
        await socket.send_str('{"type":"open","session":"claude:1"}')
        text = await socket.receive_str()
        await socket.close()

        self.assertEqual(seen['headers']['X-GC-Target'], 'agents')
        self.assertEqual(text, 'echo:{"type":"open","session":"claude:1"}')

    async def test_the_machine_is_told_which_agents_window_is_the_owners(self):
        for token, forged, owner in (('owner-token', None, '1'), ('editor-token', None, None),
                                     ('editor-token', '1', None), ('owner-token', '0', '1')):
            with self.subTest(token=token, forged=forged):
                socket = await self.socket(AGENTS, ticket=await self.ticket(AGENTS, token),
                                           headers={'x-gc-owner': forged} if forged else None)
                seen = json.loads(await socket.receive_str())
                await socket.close()
                said = {name.lower(): value for name, value in seen['headers'].items()}
                self.assertEqual(said.get('x-gc-owner'), owner)

    async def test_nobody_is_the_owner_while_the_deployment_does_not_say_who_they_are(self):
        self.deployment.knows = False
        socket = await self.socket(AGENTS, ticket=await self.ticket(AGENTS))

        seen = json.loads(await socket.receive_str())
        await socket.close()

        self.assertNotIn('X-GC-Owner', seen['headers'])

    async def test_no_other_window_says_whose_it_is(self):
        terminal = await self.socket(TERMINAL, ticket=await self.ticket(TERMINAL), headers={'X-GC-Owner': '1'})
        seen = json.loads(await terminal.receive_str())
        await terminal.close()
        await self.request(APP, '/', cookie=await self.session(APP), headers={'X-GC-Owner': '1'})

        self.assertNotIn('X-GC-Owner', seen['headers'])
        self.assertNotIn('X-GC-Owner', self.saw()['headers'])
        self.assertEqual(self.asked('me'), [])

    async def test_an_agents_socket_without_a_ticket_or_from_another_site_is_refused(self):
        socket = await self.socket(AGENTS)
        await socket.receive()
        with self.assertRaises(aiohttp.WSServerHandshakeError) as refused:
            await self.socket(AGENTS, ticket=await self.ticket(AGENTS), origin='https://evil.example')

        self.assertEqual((socket.close_code, refused.exception.status), (4401, 403))
        self.assertEqual(len(self.router.requests), 0)

    async def test_the_agents_host_serves_nothing_but_its_socket(self):
        self.assertEqual((await self.request(AGENTS, '/')).status, 404)

    async def test_the_terminal_host_serves_nothing_but_its_socket(self):
        answer = await self.request(TERMINAL, '/')

        self.assertEqual(answer.status, 404)

    async def test_an_editors_sockets_ride_on_its_session(self):
        cookie = await self.session(EDITOR)
        own = f'https://{EDITOR}.{DOMAIN}'

        socket = await self.socket(EDITOR, cookie=cookie, origin=own)
        seen = json.loads(await socket.receive_str())
        await socket.close()
        with self.assertRaises(aiohttp.WSServerHandshakeError) as refused:
            await self.socket(EDITOR, cookie=cookie, origin='https://evil.example')

        self.assertEqual((seen['headers']['X-GC-Target'], refused.exception.status), ('editor', 403))
        self.assertNotIn('gc_sbx', seen['headers'].get('Cookie', ''))

    async def test_the_machines_close_code_and_reason_reach_the_browser(self):
        socket = await self.socket(TERMINAL, ticket=await self.ticket(TERMINAL))
        await socket.receive_str()

        await socket.send_str('close:4000:session ended')
        closed = await socket.receive()

        self.assertEqual((closed.data, closed.extra), (4000, 'session ended'))


class AgentTests(ProxyCase):
    """`mcp-<id>`: an agent outside the sandbox, at its browser, with a bearer token and nothing else."""

    async def call(self, token='owner-token', *, method='POST', path='/mcp', headers=None, label=MCP):
        sent = {'Authorization': f'Bearer {token}'} if token else {}
        return await self.request(label, path, method=method, headers={**sent, **(headers or {})},
                                  data=b'{"jsonrpc":"2.0","id":1,"method":"tools/list"}' if method == 'POST' else None)

    async def test_an_agents_call_reaches_the_machines_mcp_and_its_token_goes_no_further(self):
        answer = await self.call(headers={'Mcp-Session-Id': 'abc', 'Origin': 'https://elsewhere.example'})

        saw = (await answer.json())['headers']
        self.assertEqual((answer.status, self.saw()['method'], self.saw()['path']), (200, 'POST', '/mcp'))
        self.assertEqual((saw['X-GC-Target'], saw['Mcp-Session-Id']), ('mcp', 'abc'))
        self.assertNotIn('Authorization', saw)
        self.assertNotIn('owner-token', json.dumps(self.saw()))
        self.assertEqual(answer.headers['Content-Security-Policy'], "frame-ancestors 'none'")

    async def test_an_agent_is_let_in_as_a_terminal_is(self):
        await self.call()

        self.assertEqual(self.asked(), [
            ('owner', 'get_entity', SANDBOX), ('owner', 'Start', SANDBOX), ('owner', 'Observe', SANDBOX)])

    async def test_someone_who_can_only_see_the_sandbox_cannot_drive_its_browser(self):
        seen, stranger = await self.call('viewer-token'), await self.call('stranger-token')

        self.assertEqual((seen.status, stranger.status), (403, 404))
        self.assertIn('driving its browser needs permission to change it', (await seen.json())['error'])
        self.assertEqual(self.router.requests, [])

    async def test_a_run_of_calls_is_one_question_to_the_backend(self):
        for _ in range(5):
            self.assertEqual((await self.call()).status, 200)

        self.assertEqual((len(self.asked('Start')), len(self.asked('Observe')), len(self.router.requests)), (1, 1, 5))

    async def test_one_token_let_in_lets_no_other_in(self):
        await self.call()

        self.assertEqual(((await self.call('viewer-token')).status, (await self.call('nobody-token')).status), (403, 401))
        self.assertEqual(len(self.router.requests), 1)

    async def test_being_let_in_to_one_sandbox_is_not_being_let_in_to_another(self):
        await self.call()

        await self.call(label=f'mcp-{OTHER}')

        self.assertEqual(len(self.asked('get_entity')), 2)

    async def test_without_a_token_an_agent_is_told_where_to_sign_in(self):
        self.deployment.scopes = ['gc']

        answer = await self.call(token=None)
        named = answer.headers['WWW-Authenticate']
        metadata = await self.request(MCP, '/.well-known/oauth-protected-resource/mcp')
        at_the_root = await self.request(MCP, '/.well-known/oauth-protected-resource')

        self.assertEqual((answer.status, (await answer.json())['code']), (401, 'unauthenticated'))
        self.assertEqual(
            named, f'Bearer resource_metadata="https://{MCP}.{DOMAIN}/.well-known/oauth-protected-resource/mcp", scope="gc"')
        self.assertEqual(await metadata.json(), {
            'resource': f'https://{MCP}.{DOMAIN}/mcp', 'authorization_servers': [ISSUER],
            'bearer_methods_supported': ['header'], 'scopes_supported': ['gc']})
        self.assertEqual(await at_the_root.json(), await metadata.json())
        self.assertEqual((self.deployment.metadata_asked, self.router.requests, self.asked()), (1, [], []))

    async def test_a_token_the_backend_rejects_is_told_so(self):
        answer = await self.call('nobody-token')

        self.assertEqual(answer.status, 401)
        self.assertIn('error="invalid_token"', answer.headers['WWW-Authenticate'])
        self.assertEqual(self.router.requests, [])

    async def test_where_to_sign_in_is_not_made_up_when_the_backend_cannot_say(self):
        await self.api.close()

        metadata, answer = await self.request(MCP, '/.well-known/oauth-protected-resource/mcp'), await self.call(token=None)

        self.assertEqual((metadata.status, answer.status), (503, 401))
        self.assertIn('resource_metadata=', answer.headers['WWW-Authenticate'])

    async def test_a_clients_listening_stream_starts_nothing(self):
        listening = await self.call(method='GET')

        self.assertEqual((listening.status, self.saw()['method']), (200, 'GET'))
        self.assertEqual([call[1] for call in self.asked()], ['get_entity', 'Observe'])

        await self.call()
        self.assertEqual(len(self.asked('Start')), 1)

    async def test_listening_never_starts_a_sandbox_someone_stopped(self):
        self.deployment.desired = 'stopped'

        listening = await self.call(method='GET')

        self.assertEqual((listening.status, (await listening.json())['code']), (409, 'stopped'))
        self.assertEqual((self.asked('Start'), self.router.requests), ([], []))

    def lose_the_machine(self):
        """The sandbox's machine is deleted, and the half minute the proxy remembers its address is over."""
        self.cloud.lose(KEY)
        self.proxy.app[proxy_app.MACHINES].forget('fake', LOCAL)

    async def test_a_call_to_a_sandbox_that_stopped_says_so_and_the_next_starts_it(self):
        await self.call()
        self.lose_the_machine()
        self.cloud.plant_snapshot(KEY)

        stopped = await self.call()
        self.cloud.plant_machine(KEY)
        again = await self.call()

        self.assertEqual((stopped.status, (await stopped.json())['code'], again.status), (503, 'stopped', 200))
        self.assertEqual(len(self.asked('Start')), 2)

    async def test_a_sandbox_with_nothing_saved_is_gone_for_an_agent_too(self):
        await self.call()
        self.lose_the_machine()

        answer = await self.call()

        self.assertEqual((answer.status, (await answer.json())['code']), (410, 'gone'))

    async def test_a_machine_that_stopped_answering_is_started_by_the_next_call(self):
        await self.call()
        await self.machine.close()

        lost = await self.call()
        await self.call()

        self.assertEqual((lost.status, (await lost.json())['code']), (502, 'unreachable'))
        self.assertEqual(len(self.asked('Start')), 2)

    async def test_the_address_serves_mcp_and_nothing_else(self):
        for path in ('/', '/sse', '/mcp/', '/json/version', '/__gc/session', '/__gc/enter', '/__gc/ok'):
            answer = await self.call(path=path)
            self.assertEqual(answer.status, 404, path)
        with self.assertRaises(aiohttp.WSServerHandshakeError) as refused:
            await self.http.ws_connect(self.proxy.make_url('/mcp'), headers={
                'Host': f'{MCP}.{DOMAIN}', 'Authorization': 'Bearer owner-token'})

        self.assertEqual(refused.exception.status, 404)
        self.assertEqual((self.router.requests, self.asked()), ([], []))

    async def test_a_session_of_another_window_is_no_way_in(self):
        cookie = await self.session(EDITOR)
        self.deployment.calls.clear()

        answer = await self.request(MCP, '/mcp', method='POST', cookie=cookie)

        self.assertEqual((answer.status, self.asked()), (401, []))

    async def test_what_the_machine_says_reaches_the_agent_as_it_is_said(self):
        answer = await self.call(method='GET', headers={'Accept': 'text/event-stream'})

        first = await asyncio.wait_for(answer.content.readuntil(b'\n\n'), 5)
        self.router.release.set()
        rest = await asyncio.wait_for(answer.content.read(), 5)

        self.assertEqual((answer.headers['Content-Type'], first, rest), ('text/event-stream', b'data: one\n\n', b'data: two\n\n'))


class AdmissionTests(AsyncTestCase):
    """What the proxy remembers of an agent's token."""

    def setUp(self):
        self.clock = 1000.0
        self.known = agents.Admissions(now=lambda: self.clock, wall=lambda: self.clock + 5000)

    def jwt(self, **claims) -> str:
        import base64
        body = base64.urlsafe_b64encode(json.dumps(claims).encode()).decode().rstrip('=')
        return f'e30.{body}.sig'

    async def test_an_answer_is_good_for_a_minute(self):
        self.known.remember('a-token', LOCAL, 'fake', acting=True)

        self.clock += 59
        self.assertEqual(self.known.provider('a-token', LOCAL, acting=True), 'fake')
        self.clock += 2
        self.assertIsNone(self.known.provider('a-token', LOCAL, acting=True))

    async def test_it_never_outlasts_the_token(self):
        soon, ended = self.jwt(exp=self.clock + 5000 + 10), self.jwt(exp=self.clock + 5000 - 1)
        self.known.remember(soon, LOCAL, 'fake', acting=True)
        self.known.remember(ended, LOCAL, 'fake', acting=True)

        self.assertIsNone(self.known.provider(ended, LOCAL, acting=True))
        self.clock += 9
        self.assertEqual(self.known.provider(soon, LOCAL, acting=True), 'fake')
        self.clock += 2
        self.assertIsNone(self.known.provider(soon, LOCAL, acting=True))

    async def test_an_answer_that_started_nothing_does_not_cover_an_act(self):
        self.known.remember('a-token', LOCAL, 'fake', acting=False)

        self.assertEqual(self.known.provider('a-token', LOCAL, acting=False), 'fake')
        self.assertIsNone(self.known.provider('a-token', LOCAL, acting=True))

    async def test_it_is_for_one_token_and_one_sandbox_and_can_be_forgotten(self):
        self.known.remember('a-token', LOCAL, 'fake', acting=True)

        self.assertIsNone(self.known.provider('b-token', LOCAL, acting=True))
        self.assertIsNone(self.known.provider('a-token', OTHER, acting=True))
        self.known.forget('a-token', LOCAL)
        self.assertIsNone(self.known.provider('a-token', LOCAL, acting=True))

    async def test_the_token_itself_is_not_kept(self):
        self.known.remember('a-very-secret-token', LOCAL, 'fake', acting=True)

        self.assertNotIn('a-very-secret-token', repr(vars(self.known)))

    async def test_only_a_jwt_that_says_when_it_ends_shortens_it(self):
        for token in ('opaque', 'a.b.c', self.jwt(sub='x'), self.jwt(exp='soon'), self.jwt(exp=True), 'e30.W10.sig'):
            self.assertIsNone(agents.token_ends(token), token)
        self.assertEqual(agents.token_ends(self.jwt(exp=1234)), 1234.0)


class AbsentTests(ProxyCase):
    async def stop(self):
        """The sandbox is stopped after the viewer was let in: saved, and its machine deleted."""
        cookie, ticket = await self.session(APP), await self.ticket(TERMINAL)
        self.cloud.lose(KEY)
        self.cloud.plant_snapshot(KEY)
        return cookie, ticket

    async def test_a_stopped_sandbox_is_a_page_with_a_way_to_start_it(self):
        cookie, _ = await self.stop()

        page = await self.request(APP, '/dash', cookie=cookie, headers=NAVIGATE)
        fetched = await self.request(APP, '/api', cookie=cookie)

        text = await page.text()
        self.assertEqual((page.status, fetched.status, (await fetched.json())['code']), (503, 503, 'stopped'))
        self.assertIn('This sandbox is stopped', text)
        self.assertIn(f'{WEB}/sandbox/enter?to={APP}&amp;next=%2Fdash', text)
        self.assertIn('"state": "stopped"', text)

    async def test_a_socket_to_a_stopped_sandbox_closes_saying_so(self):
        _, ticket = await self.stop()

        socket = await self.socket(TERMINAL, ticket=ticket)
        await socket.receive()

        self.assertEqual(socket.close_code, proxy_app.CLOSE_STOPPED)

    async def test_a_sandbox_with_nothing_saved_is_gone(self):
        cookie, ticket = await self.session(APP), await self.ticket(TERMINAL)
        self.cloud.lose(KEY)

        page = await self.request(APP, '/', cookie=cookie, headers=NAVIGATE)
        socket = await self.socket(TERMINAL, ticket=ticket)
        await socket.receive()

        self.assertEqual((page.status, socket.close_code), (410, proxy_app.CLOSE_GONE))
        self.assertIn('This sandbox is gone', await page.text())

    async def test_starting_it_again_is_seen_at_once(self):
        cookie, _ = await self.stop()
        await self.request(APP, '/', cookie=cookie)
        self.cloud.plant_machine(KEY)

        await self.hand_off(APP)
        answer = await self.request(APP, '/', cookie=cookie)

        self.assertEqual(answer.status, 200)

    async def test_a_machine_that_does_not_answer_is_asked_for_again(self):
        cookie = await self.session(APP)
        await self.request(APP, '/', cookie=cookie)
        await self.machine.close()
        self.cloud.forget_calls()

        page = await self.request(APP, '/', cookie=cookie, headers=NAVIGATE)
        fetched = await self.request(APP, '/', cookie=cookie)

        self.assertEqual((page.status, fetched.status, (await fetched.json())['code']), (502, 502, 'unreachable'))
        self.assertIn('fetch(location.href', await page.text())
        self.assertEqual(len(self.cloud.calls('find')), 1)

    async def test_a_provider_that_cannot_say_is_not_taken_for_a_stopped_sandbox(self):
        cookie = await self.session(APP)
        self.cloud.fail('find', message='Daytona is down')

        answer = await self.request(APP, '/', cookie=cookie)

        self.assertEqual((answer.status, (await answer.json())['code']), (502, 'unreachable'))

    async def test_a_server_error_makes_the_proxy_ask_where_the_machine_is_but_not_at_every_one(self):
        cookie = await self.session(APP)
        clock = [1000.0]
        self.proxy.app[proxy_app.MACHINES]._now = lambda: clock[0]
        await self.request(APP, '/', cookie=cookie)
        self.cloud.forget_calls()

        await self.request(APP, '/boom', cookie=cookie)
        await self.request(APP, '/boom', cookie=cookie)
        clock[0] += machines.SUSPECT_SECONDS + 1
        await self.request(APP, '/boom', cookie=cookie)
        await self.request(APP, '/', cookie=cookie)

        self.assertEqual(len(self.cloud.calls('find')), 1)


class TokenTests(AsyncTestCase):
    async def test_a_token_is_read_only_for_what_it_was_given_for(self):
        token = tokens.mint(SECRET, tokens.TICKET, sandbox=LOCAL, window='editor', provider='fake', seconds=30)

        claims = tokens.verify(SECRET, token, tokens.TICKET, sandbox=LOCAL, window='editor')

        self.assertEqual((claims['s'], claims['w'], claims['p']), (LOCAL, 'editor', 'fake'))
        for kind, sandbox, window in ((tokens.SESSION, LOCAL, 'editor'), (tokens.TICKET, OTHER, 'editor'),
                                      (tokens.TICKET, LOCAL, 'terminal')):
            with self.assertRaises(tokens.Denied):
                tokens.verify(SECRET, token, kind, sandbox=sandbox, window=window)

    async def test_a_changed_or_malformed_token_is_refused(self):
        token = tokens.mint(SECRET, tokens.TICKET, sandbox=LOCAL, window='editor', provider='fake', seconds=30)
        body, signature = token.split('.')

        for bad in ('', 'x', 'a.b', f'{body}.', f'{body[:-2]}xx.{signature}', f'{body}.{signature[:-2]}xx'):
            with self.assertRaises(tokens.Denied, msg=bad):
                tokens.verify(SECRET, bad, tokens.TICKET, sandbox=LOCAL, window='editor')

    async def test_a_token_ends(self):
        token = tokens.mint(SECRET, tokens.SESSION, sandbox=LOCAL, window='editor', provider='fake', seconds=60, now=1000)

        tokens.verify(SECRET, token, tokens.SESSION, sandbox=LOCAL, window='editor', now=1059)
        with self.assertRaises(tokens.Denied):
            tokens.verify(SECRET, token, tokens.SESSION, sandbox=LOCAL, window='editor', now=1061)

    async def test_used_tickets_are_remembered_only_until_they_would_have_ended(self):
        once = tokens.Once()
        claims = {'j': 'abc', 'e': int(time.time()) + 30}

        once.use(claims)
        with self.assertRaises(tokens.Denied):
            once.use(claims)
        once.use({'j': 'other', 'e': int(time.time()) + 30}, now=time.time() + 60)

        self.assertEqual(list(once._used), ['other'])

    async def test_the_proxy_opens_the_sandbox_entity_type(self):
        from sandbox.entities.sandbox import Sandbox
        from sandbox.proxy.backend import SANDBOX_TYPE

        self.assertEqual(SANDBOX_TYPE, Sandbox.get_entity_type_id())

    async def test_the_proxys_key_is_its_own(self):
        self.assertNotEqual(tokens.signing_key('a'), tokens.signing_key('b'))
        self.assertNotEqual(tokens.signing_key('a'), b'a')
