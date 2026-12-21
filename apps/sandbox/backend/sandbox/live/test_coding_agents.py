"""The coding agents on real Daytona machines of the `standard` image, driven as the Agents window drives them:
each runs on its provider's API key only while its owner lets it, and then does real work.

Beside test_live.py's DAYTONA_TEST_API_KEY, each agent needs its provider's key, `LIVE_ANTHROPIC_API_KEY`,
`LIVE_OPENAI_API_KEY`, `LIVE_GEMINI_API_KEY`, and is left out without it. `LIVE_CLAUDE_CODE_OAUTH_TOKEN` (the
output of `claude setup-token`) adds what Claude Code does with both. The project must have the image
(`manage.py sandbox_image standard --ensure`). The turns are billed to the keys: they are few and short.

The keys are stored as a test deployment's secrets at Daytona and deleted with the rest of what it made. A
ChatGPT or Google login needs a person, so those are tried by hand (docs/SANDBOX_CODING_AGENTS_TDD.md, G)."""
import asyncio
import base64
import contextlib
import json
import os
import struct
import time
import uuid
import zlib
from unittest import skipUnless

import aiohttp
from django.test import override_settings

from sandbox.coding_agents import API_KEYS
from sandbox.live.test_live import LiveTestCase
from sandbox.strategies import UpdateSandbox

HOSTS = {'claude': 'api.anthropic.com', 'codex': 'api.openai.com', 'antigravity': 'generativelanguage.googleapis.com'}
KEYS = {agent: os.environ.get(f'LIVE_{name}') for agent, name in API_KEYS.items()}
AGENTS = [agent for agent, key in KEYS.items() if key]
TOKEN = os.environ.get('LIVE_CLAUDE_CODE_OAUTH_TOKEN')
TURN = 180


def red_square() -> str:
    """A 64 by 64 PNG, all red, in base64."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))

    pixels = zlib.compress((b'\0' + b'\xff\0\0' * 64) * 64)
    return base64.b64encode(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', 64, 64, 8, 2, 0, 0, 0))
                            + chunk(b'IDAT', pixels) + chunk(b'IEND', b'')).decode()


class Window:
    """An Agents window, as the proxy gives it to the machine: what it says is kept, and waited for."""

    def __init__(self, socket: aiohttp.ClientWebSocketResponse):
        self.socket, self.said, self._more = socket, [], asyncio.Event()
        self.reader = asyncio.ensure_future(self._read())

    async def _read(self) -> None:
        async for message in self.socket:
            if message.type == aiohttp.WSMsgType.TEXT:
                self.said.append(json.loads(message.data))
                self._more.set()

    async def say(self, **message) -> None:
        await self.socket.send_json(message)

    async def until(self, wanted, *, since: int = 0, within: float = TURN):
        """The first message from `since` on that `wanted` answers for."""
        async with asyncio.timeout(within):
            while True:
                self._more.clear()
                for message in self.said[since:]:
                    if wanted(message):
                        return message
                if self.reader.done():
                    raise AssertionError('the window was closed')
                await self._more.wait()

    async def agent(self, name: str, wanted, within: float = 30) -> dict:
        """The agent's row in the last list of them, once it is as `wanted` says."""
        def row(message) -> bool:
            return message['type'] == 'agents' and any(each['name'] == name and wanted(each['auth']) for each in message['agents'])

        def last(_) -> bool:
            lists = [message for message in self.said if message['type'] == 'agents']
            return bool(lists) and row(lists[-1])

        try:
            await self.until(last, within=within)
        except TimeoutError:
            seen = [each['auth'] for message in self.said if message['type'] == 'agents' for each in message['agents'] if each['name'] == name]
            raise AssertionError(f'{name} stayed {seen[-1:]}') from None
        return self._row(name)

    def _row(self, name: str) -> dict:
        last = [message for message in self.said if message['type'] == 'agents'][-1]
        return next(each for each in last['agents'] if each['name'] == name)['auth']

    async def start(self, agent: str, cwd: str, message: str, **fields) -> str:
        """A new session's id. AssertionError with the refusal's code when it is refused."""
        ref, since = uuid.uuid4().hex, len(self.said)
        await self.say(type='new', ref=ref, agent=agent, cwd=cwd, message=message, **{'mode': 'auto', **fields})
        # A refusal names no `ref`: a window starts one session at a time.
        answer = await self.until(lambda m: m.get('ref') == ref or (m['type'], m.get('re')) == ('error', 'new'),
                                  since=since, within=90)
        if answer['type'] == 'error':
            raise Refused(answer['code'], answer['message'])
        await self.say(type='open', session=answer['session'])
        return answer['session']

    async def send(self, session: str, message: str, **fields) -> None:
        await self.say(type='send', session=session, message=message, **fields)

    async def ended(self, session: str, turn: int, within: float = TURN) -> dict:
        """The turn once it is over, with its steps."""
        def over(message) -> bool:
            if message['type'] == 'history' and message['session'] == session:
                return any(each['turn'] == turn and each['ended'] for each in message['turns'])
            event = message.get('event') or {}
            return message['type'] == 'update' and message['session'] == session \
                and event['kind'] == 'end' and event['turn'] == turn

        await self.until(over, within=within)
        since = len(self.said)
        await self.say(type='open', session=session)
        history = await self.until(lambda m: m['type'] == 'history' and m['session'] == session, since=since, within=30)
        return next(each for each in history['turns'] if each['turn'] == turn)

    async def close(self) -> None:
        await self.socket.close()
        self.reader.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await self.reader


class Refused(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(f'{code}: {message}')
        self.code = code


def reply(turn: dict) -> str:
    return ' '.join(step['text'] or '' for step in turn['steps'] if step['kind'] == 'said')


@skipUnless(AGENTS, 'no LIVE_ API key is set')
class CodingAgentsTests(LiveTestCase):
    """C6: what a coding agent runs on, and the work it does on it."""

    def setUp(self):
        super().setUp()
        settings = override_settings(
            SANDBOX_IMAGES={'standard': {'build': 'standard'}},
            SANDBOX_SIZES={'standard': {'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20}},
        )
        settings.enable()
        self.addCleanup(settings.disable)

    @contextlib.asynccontextmanager
    async def window(self, session: aiohttp.ClientSession, sandbox_id: str, owner: bool = True):
        url, headers = await self.router(sandbox_id, 'agents')
        if owner:
            headers = {**headers, 'X-GC-Owner': '1'}
        socket = await session.ws_connect(url.replace('https://', 'wss://', 1) + '/', headers=headers, max_msg_size=0)
        window = Window(socket)
        try:
            yield window
        finally:
            await window.close()

    async def store(self, ana, agent: str, **fields) -> str:
        return await self.set_secret(ana, API_KEYS[agent], KEYS[agent], [HOSTS[agent]], **fields)

    async def choose(self, ana, sandbox_id: str, *agents: str) -> None:
        """Lets these coding agents, and no others, run on their API keys in the sandbox."""
        done = await self.run_strategy(ana, UpdateSandbox.request_constructor(sandbox_id, api_key_agents=list(agents)))
        self.assertTrue(done.ret_val.get('reached', True))

    async def allow(self, ana, sandbox_id: str, agent: str, on: bool = True) -> None:
        """Turns one agent's switch, as its row in the settings does; one at a time, as the agents run at once."""
        async with self.__dict__.setdefault('_choosing', asyncio.Lock()):
            chosen = set((await self.sandbox(sandbox_id)).api_key_agents)
            await self.choose(ana, sandbox_id, *sorted(chosen | {agent} if on else chosen - {agent}))

    async def each(self, http: aiohttp.ClientSession, sandbox_id: str, what) -> None:
        """`what` for every agent at once, each in a window of its own; every agent that failed is reported."""
        async def in_a_window(agent: str) -> None:
            async with self.window(http, sandbox_id) as window:
                await what(agent, window)

        started = time.monotonic()
        done = await asyncio.gather(*(in_a_window(agent) for agent in AGENTS), return_exceptions=True)
        for agent, outcome in zip(AGENTS, done):
            print(f'  {self._testMethodName}: {agent}: {"ok" if outcome is None else type(outcome).__name__}', flush=True)
            with self.subTest(agent=agent):
                if outcome is not None:
                    raise outcome
        print(f'  {self._testMethodName}: {time.monotonic() - started:.0f} s', flush=True)

    def completed(self, turn: dict) -> dict:
        self.assertEqual(turn['ended'], 'end_turn', (turn['error'], reply(turn)[:300]))
        return turn

    async def nothing_leaked(self, ana, sandbox_id: str) -> None:
        """No key, and no placeholder of one, in what the daemons wrote."""
        found = await self.output(ana, sandbox_id, (
            "sed -n \"s/^export [A-Z_]*='\\(.*\\)'$/\\1/p\" /var/lib/gc/secrets.env > /tmp/placeholders; "
            "test -s /tmp/placeholders && grep -rlF -f /tmp/placeholders /var/log/gc /var/lib/gc/agents | wc -l; "
            "rm /tmp/placeholders"))
        self.assertEqual(found, '0')
        logs = await self.output(ana, sandbox_id, 'cat /var/log/gc/agents.log | tail -c 60000')
        for value in (*filter(None, KEYS.values()), *filter(None, [TOKEN])):
            self.assertNotIn(value, logs)

    async def test_a_key_is_for_the_agent_it_was_allowed_and_no_longer_once_it_is_taken_back(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='keys')
        # As a person does: the key is stored for a project, and no agent is let use it.
        for agent in AGENTS:
            await self.store(ana, agent)

        async with aiohttp.ClientSession() as http:
            async def one(agent: str, window: Window) -> None:
                folder = f'/workspace/{agent}'
                await self.output(ana, sandbox_id, f'mkdir -p {folder}')
                found = await window.agent(agent, lambda auth: auth['using'] is None)
                self.assertFalse(found['key_allowed'])
                with self.assertRaises(Refused) as refused:
                    await window.start(agent, folder, 'Say hello')
                self.assertEqual(refused.exception.code, 'no_secret')

                await self.allow(ana, sandbox_id, agent)
                await window.agent(agent, lambda auth: auth['using'] == 'api_key')
                session = await window.start(agent, folder, (
                    'Create the file word.txt in the current folder holding exactly the word indigo, then run '
                    '`wc -c word.txt` and tell me the number it prints.'))
                self.completed(await window.ended(session, 1))
                self.assertEqual(await self.output(ana, sandbox_id, f'cat {folder}/word.txt'), 'indigo')
                await window.send(session, 'Which word did you write? Answer with the word alone.')
                self.assertIn('indigo', reply(self.completed(await window.ended(session, 2))).lower())

                await self.allow(ana, sandbox_id, agent, on=False)
                await window.agent(agent, lambda auth: auth['using'] is None)
                since = len(window.said)
                await window.send(session, 'Say hello')
                answer = await window.until(lambda m: m['type'] == 'error' and m['re'] == 'send', since=since, within=60)
                self.assertEqual(answer['code'], 'no_secret')

            await self.each(http, sandbox_id, one)
        await self.nothing_leaked(ana, sandbox_id)

    async def test_an_agent_sees_an_image_uses_the_browser_asks_and_is_stopped(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='work', api_key_agents=list(AGENTS))
        for agent in AGENTS:
            await self.store(ana, agent)
        await self.output(ana, sandbox_id, "mkdir -p /srv/page && echo '<h1>Marigold 4417</h1>' > /srv/page/index.html")
        await self.run_command(ana, sandbox_id, 'python3 -m http.server 3999 --directory /srv/page', wait=False)

        async with aiohttp.ClientSession() as http:
            async def one(agent: str, window: Window) -> None:
                folder = f'/workspace/{agent}'
                await self.output(ana, sandbox_id, f'mkdir -p {folder}')
                await window.agent(agent, lambda auth: auth['using'] == 'api_key')
                session = await window.start(
                    agent, folder, 'What colour is this image? Answer with one word.',
                    images=[{'mime': 'image/png', 'data': red_square()}])
                self.assertIn('red', reply(self.completed(await window.ended(session, 1))).lower())

                async with browser:   # one browser, shared: an agent at a time
                    await window.send(session, (
                        'With your browser MCP tools (not curl), open http://localhost:3999 and tell me its heading.'))
                    turn = self.completed(await window.ended(session, 2))
                self.assertIn('4417', reply(turn))

                since = len(window.said)
                await window.say(type='mode', session=session, mode='ask')
                await window.send(session, f'Run exactly this shell command: touch /root/asked-{agent}')
                asked = await window.until(
                    lambda m: m['type'] == 'update' and m['session'] == session and m['event']['kind'] == 'ask',
                    since=since)
                self.assertEqual(await self.output(ana, sandbox_id, f'ls /root/asked-{agent} 2>/dev/null | wc -l'), '0')
                ask = asked['event']['ask']
                option = next(each for each in ask['options'] if each['kind'].startswith('allow'))
                await window.say(type='answer', session=session, id=ask['id'], option=option['id'])
                self.completed(await window.ended(session, 3))
                self.assertEqual(await self.output(ana, sandbox_id, f'ls /root/asked-{agent} | wc -l'), '1')

                await window.say(type='mode', session=session, mode='auto')
                since = len(window.said)
                await window.send(session, 'Run the shell command `sleep 171` in the foreground and wait for it.')
                await window.until(
                    lambda m: m['type'] == 'update' and m['session'] == session and m['event']['kind'] == 'step'
                    and m['event']['step']['kind'] == 'execute', since=since)
                await window.say(type='stop', session=session)
                turn = await window.ended(session, 4, within=30)
                self.assertEqual(turn['ended'], 'cancelled')

            browser = asyncio.Lock()
            await self.each(http, sandbox_id, one)
        await self.nothing_leaked(ana, sandbox_id)

    async def test_a_session_goes_on_after_a_stop_and_a_start(self):
        ana = await self.creator()
        for agent in AGENTS:
            await self.store(ana, agent)
        # Chosen at create: a new machine is told which agents run on a key as it is made.
        sandbox_id = await self.create_sandbox(ana, name='kept', api_key_agents=list(AGENTS))
        sessions = {}

        async with aiohttp.ClientSession() as http:
            async def begin(agent: str, window: Window) -> None:
                await window.agent(agent, lambda auth: auth['using'] == 'api_key')
                sessions[agent] = await window.start(agent, '/workspace', 'Remember the word cobalt. Answer with ok.')
                self.completed(await window.ended(sessions[agent], 1))

            async def carry_on(agent: str, window: Window) -> None:
                await window.agent(agent, lambda auth: auth['using'] == 'api_key')
                await window.say(type='open', session=sessions[agent])
                await window.send(sessions[agent], 'Which word did I ask you to remember? Answer with it alone.')
                self.assertIn('cobalt', reply(self.completed(await window.ended(sessions[agent], 2))).lower())

            await self.each(http, sandbox_id, begin)
            await self.stop(ana, sandbox_id)
            await self.start(ana, sandbox_id)
            await self.each(http, sandbox_id, carry_on)

    @skipUnless(TOKEN and KEYS['claude'], 'needs LIVE_CLAUDE_CODE_OAUTH_TOKEN and LIVE_ANTHROPIC_API_KEY')
    async def test_claude_code_runs_on_the_plan_until_it_is_let_use_the_key(self):
        ana = await self.creator()
        await self.set_secret(ana, 'CLAUDE_CODE_OAUTH_TOKEN', TOKEN, [HOSTS['claude']])
        await self.store(ana, 'claude')
        sandbox_id = await self.create_sandbox(ana, name='both')

        async with aiohttp.ClientSession() as http, self.window(http, sandbox_id) as window:
            session = None
            for turn, (allowed, using, has, has_not) in enumerate((
                ((), 'plan', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'),
                (('claude',), 'api_key', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'),
                ((), 'plan', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'),
            ), 1):
                await self.choose(ana, sandbox_id, *allowed)
                await window.agent('claude', lambda auth: auth['using'] == using)
                if session is None:
                    session = await window.start('claude', '/workspace', 'Answer with the word ok.')
                else:
                    await window.send(session, 'Answer with the word ok.')
                self.completed(await window.ended(session, turn))
                names = await self.output(ana, sandbox_id, (
                    "for p in $(pgrep -f claude-agent-acp); do tr '\\0' '\\n' < /proc/$p/environ | cut -d= -f1; done"))
                self.assertIn(has, names.split())
                self.assertNotIn(has_not, names.split())
        await self.nothing_leaked(ana, sandbox_id)
