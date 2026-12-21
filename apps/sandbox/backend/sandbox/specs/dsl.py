"""The sandbox app's vocabulary: people create sandboxes, start and stop them,
run commands in them, store secrets and share them, and hand coding work to
the coding agents in them; coding agents work, people step in from the
Agents window or a terminal; time passes and the reconciler makes its passes. The only module that names the app's strategies,
types and seams.

The stack runs on the `fake` provider, in a project of the scenario's own that
the stack's web process and worker share."""
from __future__ import annotations

import json
import os
import tempfile
import time
from datetime import datetime, timedelta, timezone
from typing import Optional

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer
from graphcore.public.live_testing import Actor, Dsl, HttpError, eventually, strategy

from sandbox import keys
from sandbox.conf import Image, Size
from sandbox.providers.fake import FakeCloud, FakeProvider
from sandbox.proxy import tokens
from sandbox.proxy.agents import Admissions
from sandbox.proxy.app import Config, make_app
from sandbox.proxy.machines import Machines

SANDBOX = 'sandbox.Sandbox'
RUN = 'sandbox.Run'
SECRET = 'sandbox.Secret'
CONTAINER = 'graphcore.Entity'
PROVIDERS = 'sandbox.conf.providers'
IMAGES = 'sandbox.conf.images'
SIZES = 'sandbox.conf.sizes'
PREVIEW_DOMAIN = 'sandbox.conf.preview_domain'
CLOCK = 'sandbox.conf.now'
DOMAIN = 'sbx.localhost:8144'
# Where the web client is served: the only pages that may hand a person over to the preview proxy.
WEB = 'http://localhost:3044'
# The app's own place, where an agent creates sandboxes and stores secrets.
HOME = '/sandbox'
SETTLE = 30


class Person(Actor):
    async def _run(self, strategy_name: str, target: Optional[str] = None, /, **params) -> dict:
        outcome = await self._try(strategy_name, target, **params)
        assert outcome['status'] == 'succeeded', outcome
        return outcome['ret_val']

    async def _try(self, strategy_name: str, target: Optional[str] = None, /, **params) -> dict:
        """The outcome, with a request the API refused outright shaped like one that failed."""
        try:
            return await self.execute_one(strategy(strategy_name, target, **params))
        except HttpError as error:
            return {'status': 'refused', 'error': error.body}

    # Sandboxes.

    async def creates_a_sandbox(self, name: str = 'Scratch', inside: Optional[str] = None, **settings) -> str:
        sandbox = (await self._run('CreateSandbox', inside, name=name, **settings))['sandbox_id']
        self.dsl.cleanup(lambda: self._try('DeleteEntity', sandbox))
        return sandbox

    async def tries_to_create_a_sandbox(self, inside: Optional[str] = None, **settings) -> dict:
        return await self._try('CreateSandbox', inside, **settings)

    # Environments.

    async def saves_an_environment(self, name: str = 'Acme app', **settings) -> str:
        environment = (await self._run('CreateEnvironment', None, name=name, **settings))['environment_id']
        self.dsl.cleanup(lambda: self._try('DeleteEntity', environment))
        return environment

    async def changes_the_environment(self, environment: str, **settings) -> None:
        await self._run('UpdateEnvironment', environment, **settings)

    async def tries_to_change_the_environment(self, environment: str, **settings) -> dict:
        return await self._try('UpdateEnvironment', environment, **settings)

    async def creates_a_sandbox_from(self, environment: str, **settings) -> dict:
        """What creating answered: the sandbox, and the run of the environment's setup script if it has one."""
        created = await self._run('CreateSandbox', None, environment=environment, **settings)
        self.dsl.cleanup(lambda: self._try('DeleteEntity', created['sandbox_id']))
        return created

    async def makes_a_container(self) -> str:
        """Something of another app's a sandbox can be placed in, such as a task."""
        made = (await self._run('CreateEntity', entity_type_id=CONTAINER))['child_entity']
        self.dsl.cleanup(lambda: self._try('DeleteEntity', made))
        return made

    async def starts(self, sandbox: str) -> dict:
        return await self._run('Start', sandbox)

    async def tries_to_start(self, sandbox: str) -> dict:
        return await self._try('Start', sandbox)

    async def stops(self, sandbox: str) -> None:
        await self._run('Stop', sandbox)

    async def tries_to_stop(self, sandbox: str) -> dict:
        return await self._try('Stop', sandbox)

    async def changes(self, sandbox: str, **settings) -> None:
        await self._run('UpdateSandbox', sandbox, **settings)

    async def deletes(self, entity: str) -> None:
        await self._run('DeleteEntity', entity)

    async def options(self) -> dict:
        return await self._run('ListOptions')

    async def sandbox(self, sandbox: str) -> dict:
        return await self.get(sandbox)

    async def sees_it(self, sandbox: str, **fields) -> dict:
        """The sandbox once its fields have these values: a worker brings them up to date."""
        async def matches():
            shown = await self.get(sandbox)
            return shown if all(shown.get(name) == value for name, value in fields.items()) else None
        return await eventually(matches, timeout=SETTLE, message=f'{sandbox} never showed {fields}')

    async def can_read(self, entity_id: str) -> bool:
        try:
            entity = await self.get(entity_id)
        except HttpError:
            return False
        return not entity.get('forbidden') and not entity.get('deleted')

    # Runs.

    async def runs(self, sandbox: str, command: str, **options) -> dict:
        return await self._run('RunCommand', sandbox, command=command, **options)

    async def tries_to_run(self, sandbox: str, command: str, **options) -> dict:
        return await self._try('RunCommand', sandbox, command=command, **options)

    async def the_run(self, run: str) -> dict:
        return await self.get(run)

    async def runs_of(self, sandbox: str) -> list[dict]:
        return await self.find(RUN, parent_id=sandbox)

    async def sees_the_run(self, run: str, **fields) -> dict:
        async def matches():
            shown = await self.get(run)
            return shown if all(shown.get(name) == value for name, value in fields.items()) else None
        return await eventually(matches, timeout=SETTLE, message=f'{run} never showed {fields}')

    # Secrets.

    async def lets_agents_use_api_keys(self, sandbox: str, agents: list[str]) -> dict:
        """Chooses the coding agents that run on their provider's API key in a sandbox."""
        outcome = await self._try('UpdateSandbox', sandbox, api_key_agents=agents)
        assert outcome['status'] == 'succeeded', outcome
        return outcome

    async def stores_a_secret(self, name: str, value: str, hosts: list[str]) -> dict:
        """The outcome of storing it, with the id of the stored request."""
        outcome = await self._try('SetSecret', name=name, value=value, hosts=hosts)
        assert outcome['status'] == 'succeeded', outcome
        secret = outcome['ret_val']['secret_id']
        self.dsl.cleanup(lambda: self._try('DeleteEntity', secret))
        return outcome

    async def secrets(self) -> list[dict]:
        return await self.find(SECRET)

    # Sharing.

    async def shares(self, entity: str, with_: 'Person', role: str = 'viewer') -> None:
        await self._run('CreateGrant', entity, subject_id=await with_.entity_id(), role_name=role)

    async def tries_to_share(self, entity: str, with_: 'Person', role: str = 'viewer') -> dict:
        return await self._try('CreateGrant', entity, subject_id=await with_.entity_id(), role_name=role)

    # Windows, through the preview proxy.

    async def opens(self, sandbox: str, window: str = 'terminal', port: Optional[int] = None) -> dict:
        """What a window's page does first: hands this person over to the preview proxy.
        The proxy's answer, with its `status`."""
        proxy = await self.dsl.the_proxy()
        async with proxy.http.post(
            f'{proxy.url}/__gc/session', headers={
                'Host': proxy.host(sandbox, window, port), 'Origin': WEB, 'Authorization': f'Bearer {self.token}'},
        ) as answer:
            return {'status': answer.status, **await answer.json()}

    async def loads(self, sandbox: str, port: int, path: str = '/') -> dict:
        """Opens the preview link for a port in a tab and loads a page: the request as the machine got it."""
        proxy = await self.dsl.the_proxy()
        host = {'Host': proxy.host(sandbox, 'preview', port)}
        handed = await self.opens(sandbox, 'preview', port)
        assert handed['status'] == 200, handed
        async with proxy.http.get(
            f'{proxy.url}/__gc/enter', params={'ticket': handed['ticket'], 'next': path}, headers=host,
            allow_redirects=False,
        ) as entered:
            assert entered.status == 302, await entered.text()
            cookie = entered.headers['Set-Cookie'].split(';', 1)[0]
            where = entered.headers['Location']
        async with proxy.http.get(f'{proxy.url}{where}', headers={**host, 'Cookie': cookie}) as answer:
            assert answer.status == 200, await answer.text()
            return await answer.json()

    async def types_in_the_terminal(self, sandbox: str, text: str) -> dict:
        """Opens the terminal and types: the machine that answered, and what came back."""
        proxy = await self.dsl.the_proxy()
        handed = await self.opens(sandbox, 'terminal')
        assert handed['status'] == 200, handed
        async with proxy.http.ws_connect(
            proxy.url, headers={'Host': proxy.host(sandbox, 'terminal'), 'Origin': WEB},
            protocols=['gc', f"gc.ticket.{handed['ticket']}"],
        ) as socket:
            asked = json.loads(await socket.receive_str(timeout=SETTLE))
            await socket.send_str(text)
            return {**asked, 'echo': await socket.receive_str(timeout=SETTLE)}

    async def drives_the_browser(self, sandbox: str, token: Optional[str] = '') -> dict:
        """An agent outside the sandbox, with this person's token (`None`: with none), calls a tool of the
        sandbox's browser. The proxy's status, with the request as the machine got it or the refusal."""
        proxy = await self.dsl.the_proxy()
        token = self.token if token == '' else token
        async with proxy.http.post(
            f'{proxy.url}/mcp', json={'jsonrpc': '2.0', 'id': 1, 'method': 'tools/list'}, headers={
                'Host': proxy.host(sandbox, 'mcp'), **({'Authorization': f'Bearer {token}'} if token else {})},
        ) as answer:
            return {'status': answer.status, 'challenge': answer.headers.get('WWW-Authenticate', ''), **await answer.json()}

    # An agent connected over MCP as this person.

    async def agent_calls(self, at: str, tool: str, **params) -> dict:
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        assert not result.get('isError'), result
        return json.loads(result['content'][0]['text'])

    async def agent_is_refused(self, at: str, tool: str, **params) -> bool:
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        return bool(result.get('isError'))

    async def agent_refusal(self, at: str, tool: str, **params) -> str:
        """What the agent is told when the call is refused."""
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        assert result.get('isError'), result
        return ' '.join(part.get('text', '') for part in result.get('content') or [])

    async def agent_opens(self, at: str) -> str:
        result = await self.mcp_tool('open', at=at)
        assert not result.get('isError'), result
        return result['content'][0]['text']

    # Coding agents: an agent over MCP at a sandbox's coding agents place, and the web client through the
    # same strategies.

    async def agent_works_with_coding_agents(self, sandbox: str, tool: str, **params) -> dict:
        """An agent's call of a tool at the sandbox's coding agents place: the tool's result."""
        return (await self.agent_calls(coding_agents_place(sandbox), tool, **params))['result']

    async def agent_is_refused_coding_agents(self, sandbox: str, tool: str, **params) -> str:
        return await self.agent_refusal(coding_agents_place(sandbox), tool, **params)

    async def agent_hands_a_task(self, sandbox: str, prompt: str, **params) -> str:
        """An agent starts a session with a coding agent: the session."""
        return (await self.agent_works_with_coding_agents(sandbox, 'start_session', prompt=prompt, **params))['session']

    async def agent_waits_for(self, sandbox: str, session: str, timeout: int = 5) -> dict:
        return await self.agent_works_with_coding_agents(sandbox, 'wait', session=session, timeout=timeout)

    async def agent_reads(self, sandbox: str, session: str, **params) -> dict:
        return await self.agent_works_with_coding_agents(sandbox, 'read_session', session=session, **params)

    async def lists_sessions(self, sandbox: str, **params) -> dict:
        """The web client's list of a sandbox's sessions, through the HTTP API."""
        return await self._run('ListCodingSessions', sandbox, **params)

    async def tries_to_list_sessions(self, sandbox: str, **params) -> dict:
        return await self._try('ListCodingSessions', sandbox, **params)

    async def starts_a_session(self, sandbox: str, prompt: str, **params) -> dict:
        return await self._run('StartCodingSession', sandbox, prompt=prompt, **params)

    async def tries_to_start_a_session(self, sandbox: str, prompt: str, **params) -> dict:
        return await self._try('StartCodingSession', sandbox, prompt=prompt, **params)

    async def connects_to_the_agents_window(self, sandbox: str, message: str, headers: Optional[dict] = None) -> dict:
        """Opens the Agents window and sends on its socket: the machine that answered, and what came back."""
        proxy = await self.dsl.the_proxy()
        handed = await self.opens(sandbox, 'agents')
        assert handed['status'] == 200, handed
        async with proxy.http.ws_connect(
            proxy.url, headers={'Host': proxy.host(sandbox, 'agents'), 'Origin': WEB, **(headers or {})},
            protocols=['gc', f"gc.ticket.{handed['ticket']}"],
        ) as socket:
            asked = json.loads(await socket.receive_str(timeout=SETTLE))
            await socket.send_str(message)
            return {**asked, 'echo': await socket.receive_str(timeout=SETTLE)}


def coding_agents_place(sandbox: str) -> str:
    """Where an agent works with a sandbox's coding agents: the Agents window's address."""
    return f'/sandbox/{sandbox}/coding-agents'


class _Proxy:
    """The preview proxy, serving this scenario's deployment, and what stands in for the router of
    every machine: it answers with the request it was asked."""

    def __init__(self, backend_url: str, project: FakeCloud):
        self.backend_url, self.project = backend_url, project
        self.http: aiohttp.ClientSession
        self.url = ''
        self._servers: list[TestServer] = []
        # How far the proxy's clock is ahead of the world's: what it remembers, it remembers for a moment.
        self.ahead = 0.0

    def _now(self) -> float:
        return time.monotonic() + self.ahead

    async def start(self, backend_id: str) -> '_Proxy':
        machine = web.Application()
        machine.router.add_route('*', '/{tail:.*}', self._machine)
        router = await self._serve(machine)
        provider = _ProjectProvider(self.project, str(router.make_url('')).rstrip('/'))
        config = Config(
            backend_id=backend_id, preview_domain=DOMAIN, scheme='http', web_origins=(WEB,), web_url=WEB,
            key=tokens.signing_key('a-spec-secret'), backend_url=self.backend_url)
        proxy = await self._serve(make_app(
            config, machines=Machines(backend_id, now=self._now, provider=lambda name: provider),
            admissions=Admissions(now=self._now)))
        self.url = str(proxy.make_url('')).rstrip('/')
        self.http = aiohttp.ClientSession(cookie_jar=aiohttp.DummyCookieJar())
        return self

    async def _serve(self, app: web.Application) -> TestServer:
        server = TestServer(app)
        await server.start_server()
        self._servers.append(server)
        return server

    async def stop(self) -> None:
        await self.http.close()
        for server in reversed(self._servers):
            await server.close()

    @staticmethod
    def host(sandbox: str, window: str, port: Optional[int] = None) -> str:
        return f'{keys.host_label(sandbox, window, port)}.{DOMAIN}'

    @staticmethod
    async def _machine(request: web.Request) -> web.StreamResponse:
        asked = {'machine': request.headers.get('X-Fake-Machine'), 'target': request.headers.get('X-GC-Target'),
                 'owner': request.headers.get('X-GC-Owner') == '1',
                 'path': request.rel_url.raw_path_qs, 'cookie': request.headers.get('Cookie', ''),
                 'authorization': request.headers.get('Authorization', '')}
        if request.headers.get('Upgrade', '').lower() != 'websocket':
            return web.json_response(asked)
        socket = web.WebSocketResponse()
        await socket.prepare(request)
        await socket.send_str(json.dumps(asked))
        async for message in socket:
            if message.type == aiohttp.WSMsgType.TEXT:
                await socket.send_str(f'echo:{message.data}')
        return socket


class _ProjectProvider(FakeProvider):
    """The `fake` provider on the scenario's project, as the proxy's process would be configured with it."""

    def __init__(self, project: FakeCloud, upstream: str):
        super().__init__(None, {'upstream': upstream})
        self._project = project

    @property
    def cloud(self) -> FakeCloud:
        return self._project


class SandboxDsl(Dsl):
    actor_class = Person

    def as_(self, name: str) -> Person:
        self.project
        return super().as_(name)

    # The deployment: its provider project and its clock.

    @property
    def project(self) -> FakeCloud:
        """The deployment's project at its provider, new and empty for this scenario."""
        if getattr(self, '_project', None) is None:
            handle, path = tempfile.mkstemp(prefix='gc-sandbox-spec-', suffix='.json')
            os.close(handle)
            self.now = datetime.now(timezone.utc).replace(microsecond=0)
            self._clock = self.patch(CLOCK, return_value=self.now).start()
            self.patch(PROVIDERS, return_value={'fake': {'state': path}}).start()
            self.patch(IMAGES, return_value={
                'standard': Image('standard', 'gc-sandbox-standard:test'),
                'base': Image('base', 'gc-sandbox-base:test'),
            }).start()
            self.patch(SIZES, return_value={
                'standard': Size('standard', 4, 4, 20),
                'large': Size('large', 4, 8, 40),
            }).start()
            self.patch(PREVIEW_DOMAIN, return_value=DOMAIN).start()
            self._project = FakeCloud(path, now=lambda: self.now)
            self.cleanup(self._project.remove)
        return self._project

    async def the_proxy(self) -> _Proxy:
        """The deployment's preview proxy: it asks the stack's API, as the person, who may open what."""
        if getattr(self, '_proxy', None) is None:
            self._proxy = await _Proxy(self.stack.base_url, self.project).start(await self.backend_id())
            self.cleanup(self._proxy.stop)
        return self._proxy

    def time_passes(self, **delta) -> None:
        self.project
        self.now += timedelta(**delta)
        if getattr(self, '_proxy', None) is not None:
            # The proxy's own moments pass too: where a machine was, and which agents it had let in.
            self._proxy.ahead += timedelta(**delta).total_seconds()
        self._clock.stop()
        self._clock = self.patch(CLOCK, return_value=self.now).start()

    async def the_reconciler_passes(self) -> None:
        """One pass, as the scheduler starts one every thirty seconds."""
        await self.operator.run_periodic('sandbox', 'reconcile')

    # People.

    async def creator(self, name: str) -> Person:
        """A person the deployment's admin let create sandboxes."""
        person = self.as_(name)
        root = self.as_('Root')
        if not getattr(self, '_root', False):
            self._root = True
            await self.operator.manage('graphcore_createadmin', await root.entity_id())
        deployment = (await root.me())['deployment_entity_id']
        await root.shares(deployment, with_=person, role='sandbox.creator')
        return person

    # What the provider has, and what happens in a machine.

    def machines_of(self, sandbox: str) -> list[dict]:
        return self.project.machines(keys.key_of(sandbox))

    def snapshots_of(self, sandbox: str) -> list[dict]:
        return self.project.snapshots(keys.key_of(sandbox))

    def machine_of(self, sandbox: str) -> dict:
        [machine] = self.machines_of(sandbox)
        return machine

    def secrets_in(self, sandbox: str) -> list[str]:
        """The names a machine's shells and runs see its owner's secrets under."""
        return self.machine_of(sandbox)['inside']['aliases']

    def a_command(self, containing: str, exits: Optional[int] = 0, prints: str = '') -> None:
        """What a command does in a machine; `exits=None` keeps it running."""
        self.project.script(containing, exit_code=exits, output=prints)

    def the_run_ends(self, sandbox: str, run: str, exit_code: int = 0, prints: Optional[str] = None) -> None:
        self.project.finish_run(keys.key_of(sandbox), run.rsplit('/', 1)[1], exit_code=exit_code, output=prints)

    # What happens in a machine's agents daemon: coding agents at work, and people at the Agents window or a
    # terminal.

    def the_coding_agent_does(self, sandbox: str, session: str, kind: str, title: str, **step) -> int:
        """One step of the turn in progress: a file read or edited, a command run. Its number."""
        return self.project.agent_step(keys.key_of(sandbox), session, kind, title, **step)

    def the_coding_agent_answers(self, sandbox: str, session: str, reply: str, **finish) -> None:
        """The turn in progress ends with this reply."""
        self.project.finish_turn(keys.key_of(sandbox), session, reply, **finish)

    def someone_in_the_agents_window_sends(self, sandbox: str, session: str, message: str) -> int:
        """A person stops the turn in progress in the Agents window and sends another message. The turn."""
        return self.project.send_from(keys.key_of(sandbox), session, message, via='window')

    def someone_starts_a_session_in_the_terminal(self, sandbox: str, message: str, agent: str = 'claude') -> str:
        """`claude` run by hand in the sandbox's terminal: the session, its first turn in progress."""
        return self.project.session_from(keys.key_of(sandbox), message, via='terminal', agent=agent)

    def the_coding_agent_asks_a_person(self, sandbox: str, session: str, title: str = 'Run npm install') -> None:
        """A person switched the session to ask first, and its turn waits on an approval in the window."""
        self.project.needs_input(keys.key_of(sandbox), session, title)

    def someone_approves_in_the_agents_window(self, sandbox: str, session: str) -> None:
        self.project.approve(keys.key_of(sandbox), session)

    def sessions_in(self, sandbox: str) -> dict[str, dict]:
        """The sessions the machine's agents daemon keeps, by id."""
        return self.project.coding_sessions(keys.key_of(sandbox))

    def someone_uses(self, sandbox: str) -> None:
        """A keystroke in a terminal, a page load in a preview."""
        self.project.touch(keys.key_of(sandbox))

    def run_in(self, sandbox: str, run: str) -> dict:
        return self.project.runs(keys.key_of(sandbox))[run.rsplit('/', 1)[1]]

    def the_provider_fails(self, step: str, message: str, times: int = 1) -> None:
        self.project.fail(step, times=times, code='refused', retryable=False, message=message)

    def the_provider_takes(self, step: str, seconds: float) -> None:
        self.project.delay(step, seconds)

    async def the_provider_begins(self, step: str) -> None:
        """Once the provider is in the middle of a step it was made to take time over."""
        async def begun():
            return self.project.under_way(step)
        await eventually(begun, timeout=SETTLE, message=f'the provider never began {step}')

    async def backend_id(self) -> str:
        return (await self.as_('Root').entity_id()).split('/')[2]

    async def a_machine_nobody_owns(self) -> str:
        """A machine this deployment made for a sandbox that no longer exists."""
        return self.project.plant_machine(f'gc-{await self.backend_id()}-zzzzzzzzzzzz')

    async def a_machine_another_deployment_made(self) -> str:
        """A machine in the same project, made by a deployment with another backend id."""
        ours = await self.backend_id()
        return self.project.plant_machine(f"gc-{ours[:-1] + ('0' if ours[-1] != '0' else '1')}-zzzzzzzzzzzz")

    def a_machine_made_by_hand(self) -> str:
        return self.project.plant_machine('')
