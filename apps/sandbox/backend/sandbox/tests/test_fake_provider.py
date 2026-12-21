import asyncio
import json
import os
import tempfile
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from sandbox import coding_agents as agents
from sandbox import conf, keys, runs
from sandbox.providers.contract import ProviderContract
from sandbox.providers.fake import FakeCloud, FakeProvider
from sandbox.providers.port import ProviderError
from sandbox.tests.support import AsyncTestCase

START = datetime(2027, 1, 4, 12, 0, tzinfo=timezone.utc)


class FakeCase(AsyncTestCase):
    """A `fake` project of the test's own, on a clock the test moves."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        handle, self.path = tempfile.mkstemp(suffix='.json')
        os.close(handle)
        self.addCleanup(FakeCloud(self.path).remove)
        self.now = START
        for target, replacement in (('fake_state_path', lambda: self.path), ('now', lambda: self.now)):
            patcher = patch.object(conf, target, replacement)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.cloud = FakeCloud()

    def advance(self, **delta) -> None:
        self.now += timedelta(**delta)


class FakeContractTests(ProviderContract, FakeCase):
    def make_provider(self):
        return FakeProvider(None, {})


class FakeProviderTests(FakeCase):
    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.provider = FakeProvider(None, {})
        self.key = keys.key_of('gc://8dgz5jc2fy/dy4es0hc560f')

    async def create(self):
        from sandbox.providers.port import MachineSpec
        return await self.provider.create(MachineSpec('image', 1, 2, 10), self.key)

    async def test_two_adapters_share_one_project(self):
        machine = await self.create()

        self.assertEqual((await FakeProvider(None, {}).find(self.key)).machine.id, machine.id)

    async def test_a_scripted_failure_raises_the_given_number_of_times(self):
        self.cloud.fail('create', times=2, code='unavailable', message='down')

        for _ in range(2):
            with self.assertRaises(ProviderError) as failed:
                await self.create()
            self.assertEqual((failed.exception.code, failed.exception.retryable), ('unavailable', True))
        await self.create()

    async def test_the_provider_deletes_a_machine_at_the_end_of_its_lifetime(self):
        machine = await self.create()
        self.advance(hours=23, minutes=59)
        self.assertIsNotNone((await self.provider.find(self.key)).machine)

        self.advance(minutes=2)

        self.assertIsNone((await self.provider.find(self.key)).machine)
        with self.assertRaises(ProviderError):
            await self.provider.exec(machine, 'echo hello')

    async def test_a_renewed_machine_lives_a_full_lifetime_from_then(self):
        machine = await self.create()
        self.advance(hours=20)

        renewed = await self.provider.renew(machine)

        self.assertEqual(renewed.expires_at, self.now + conf.MACHINE_LIFETIME)
        self.advance(hours=23)
        self.assertIsNotNone((await self.provider.find(self.key)).machine)

    async def test_a_run_ends_at_once_unless_scripted_to_keep_running(self):
        machine = await self.create()
        self.cloud.script('claude -p', exit_code=None)
        self.cloud.script('make test', exit_code=2, output='1 failed\n')

        await runs.start(self.provider, machine, 'quick', 'true')
        await runs.start(self.provider, machine, 'tests', 'make test')
        await runs.start(self.provider, machine, 'agent', "claude -p 'fix it'", hold=True, cwd='/workspace/app',
                         env={'A': '1'})

        status = await runs.status(self.provider, machine)
        self.assertEqual({r.id: (r.state, r.exit_code, r.hold) for r in status.runs.values()}, {
            'quick': ('exited', 0, False), 'tests': ('exited', 2, False), 'agent': ('running', None, True),
        })
        self.assertTrue(status.held)
        self.assertEqual(await runs.tail(self.provider, machine, 'tests'), '1 failed\n')
        self.assertEqual(self.cloud.runs(self.key)['agent']['cwd'], '/workspace/app')
        self.assertEqual(self.cloud.runs(self.key)['agent']['env'], {'A': '1'})
        self.assertEqual(self.cloud.runs(self.key)['agent']['command'], "claude -p 'fix it'")

    async def test_starting_a_run_twice_starts_it_once(self):
        machine = await self.create()
        self.cloud.script('sleep', exit_code=None)

        await runs.start(self.provider, machine, 'r1', 'sleep 60')
        self.cloud.finish_run(self.key, 'r1', exit_code=0)
        await runs.start(self.provider, machine, 'r1', 'sleep 60')

        self.assertEqual((await runs.status(self.provider, machine)).runs['r1'].state, 'exited')

    async def test_waiting_returns_the_exit_code_or_none_at_the_timeout(self):
        machine = await self.create()
        self.cloud.script('sleep', exit_code=None)
        await runs.start(self.provider, machine, 'slow', 'sleep 900')
        await runs.start(self.provider, machine, 'quick', 'true')

        self.assertEqual((await runs.wait(self.provider, machine, 'quick', 600)).exit_code, 0)
        with patch.object(conf, 'now', side_effect=self._ticking(seconds=200)):
            self.assertIsNone(await runs.wait(self.provider, machine, 'slow', 600))
        with self.assertRaises(KeyError):
            await runs.wait(self.provider, machine, 'unknown', 5)
        self.assertIsNone(await runs.tail(self.provider, machine, 'unknown'))

    def _ticking(self, **step):
        """A clock that moves on each reading, as time passes while a caller waits."""
        def read():
            self.advance(**step)
            return self.now
        return read

    async def test_a_killed_run_has_ended(self):
        machine = await self.create()
        self.cloud.script('sleep', exit_code=None)
        await runs.start(self.provider, machine, 'slow', 'sleep 900')

        await runs.kill(self.provider, machine, 'slow')

        run = (await runs.status(self.provider, machine)).runs['slow']
        self.assertEqual((run.state, run.exit_code), ('exited', 143))

    async def test_the_machine_reports_when_it_was_last_used_by_its_own_clock(self):
        machine = await self.create()
        self.assertIsNone((await runs.status(self.provider, machine)).idle_for)

        self.cloud.touch(self.key)
        self.advance(minutes=4)

        status = await runs.status(self.provider, machine)
        self.assertEqual((status.idle_for, status.held), (timedelta(minutes=4), False))

    async def test_a_restored_machine_has_what_the_saved_one_had(self):
        machine = await self.create()
        self.cloud.script('sleep', exit_code=None)
        await runs.start(self.provider, machine, 'slow', 'sleep 900', hold=True)
        self.cloud.listen(self.key, 3000)
        snapshot = await self.provider.snapshot(machine, keys.snapshot_name(self.key, self.now))
        await self.provider.destroy(machine)
        self.advance(hours=3)

        restored = await self.provider.restore(snapshot, self.key)

        status = await runs.status(self.provider, restored)
        self.assertEqual((status.runs['slow'].state, status.ports, status.now), ('running', (3000,), self.now))
        self.assertEqual(restored.expires_at, self.now + conf.MACHINE_LIFETIME)

    async def test_syncing_secrets_gives_each_its_own_name(self):
        owner = 'gc://8dgz5jc2fy/k3j4h5g6f7d8'
        stored = keys.provider_secret(owner, 'GH_TOKEN')
        await self.provider.put_secret(stored, 'ghp_value', ['api.github.com'])
        machine = await self.create()

        await self.provider.attach_secrets(machine, [stored])
        await runs.sync_secrets(self.provider, machine)

        self.assertEqual(self.cloud.machines(self.key)[0]['inside']['aliases'], ['GH_TOKEN'])
        self.assertEqual(self.cloud.secrets()[stored], {'value': 'ghp_value', 'hosts': ['api.github.com']})

    async def test_a_secret_that_was_never_stored_cannot_be_attached(self):
        machine = await self.create()

        with self.assertRaises(ProviderError) as refused:
            await self.provider.attach_secrets(machine, ['gcs_8dgz5jc2fy_k3j4h5g6f7d8__NOPE'])
        self.assertEqual(refused.exception.code, 'refused')

    async def test_no_call_records_a_secrets_value(self):
        await self.provider.put_secret('gcs_8dgz5jc2fy_k3j4h5g6f7d8__T', 'hunter2', ['example.com'])

        self.assertNotIn('hunter2', repr(self.cloud.calls()))

    async def test_what_a_test_plants_is_in_the_inventory_without_a_key(self):
        machine_id = self.cloud.plant_machine()
        snapshot_id = self.cloud.plant_snapshot(name='left-behind')

        inventory = await self.provider.inventory()

        self.assertEqual([(m.id, m.key) for m in inventory.machines], [(machine_id, '')])
        self.assertEqual([(s.id, s.key) for s in inventory.snapshots], [(snapshot_id, '')])


class FakeCodingAgentsTests(FakeCase):
    """`gc-agent` as the image answers it, and what a test scripts of the daemon's sessions."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.provider = FakeProvider(None, {})
        self.key = keys.key_of('gc://8dgz5jc2fy/dy4es0hc560f')

    async def create(self):
        from sandbox.providers.port import MachineSpec
        return await self.provider.create(MachineSpec('image', 1, 2, 10), self.key)

    async def agent(self, machine, command: str) -> tuple[int, dict | str]:
        result = await self.provider.exec(machine, command)
        return result.exit_code, json.loads(result.output) if result.exit_code == 0 else result.output.strip()

    async def test_a_session_is_started_worked_and_read_as_gc_agent_prints_it(self):
        machine = await self.create()
        self.cloud.sign_in_agent(self.key, 'claude')

        code, started = await self.agent(machine, agents.start_command('claude', '/workspace/app', "fix it; rm -rf / `x`"))
        session = started['session']
        self.cloud.agent_step(self.key, session, 'execute', 'npm test', status='failed', note='exit 1',
                              input='npm test', output='1 failed')
        self.cloud.finish_turn(self.key, session, 'Fixed it.', steps=[
            {'kind': 'edit', 'title': 'src/auth.py', 'files': ['src/auth.py']}])
        _, waited = await self.agent(machine, agents.wait_command(session, 25))
        _, step = await self.agent(machine, agents.read_command(session, turn=1, step=1))
        _, listed = await self.agent(machine, agents.list_command())

        self.assertEqual((code, started['state'], started['turn'], started['cwd']), (0, 'working', 1, '/workspace/app'))
        self.assertEqual(self.cloud.coding_sessions(self.key)[session]['turns'][0]['message'], "fix it; rm -rf / `x`")
        self.assertEqual((waited['state'], waited['reply'], waited['via'], waited['timed_out']),
                         ('idle', 'Fixed it.', 'tools', False))
        self.assertEqual(waited['did'], {'steps': 3, 'kinds': {'execute': 1, 'edit': 1, 'said': 1}, 'failed': 1,
                                         'changed': ['src/auth.py'], 'changed_more': 0})
        self.assertEqual(step['lines'], ['npm test', '--- output ---', '1 failed'])
        self.assertEqual([s['session'] for s in listed['sessions']], [session])
        self.assertEqual([(a['name'], a['installed'], a['signed_in']) for a in listed['agents']],
                         [('claude', True, True), ('codex', True, False), ('antigravity', True, False)])

    async def test_its_refusals_are_gc_agents_exit_codes(self):
        machine = await self.create()
        self.cloud.install_agents(self.key, 'claude')
        session = self.cloud.session_from(self.key, 'Hello')

        self.assertEqual(await self.agent(machine, agents.send_command('claude:nope', 'hi')), (3, 'gc-agent: no session claude:nope'))
        self.assertEqual((await self.agent(machine, agents.send_command(session, 'hi')))[0], 4)
        no_secret = await self.agent(machine, agents.start_command('claude', '/workspace', 'hi'))
        self.assertEqual(no_secret[0], 5)
        self.assertIn('CLAUDE_CODE_OAUTH_TOKEN', no_secret[1])
        self.assertEqual((await self.agent(machine, agents.start_command('codex', '/workspace', 'hi')))[0], 6)
        self.assertEqual((await self.agent(machine, agents.start_command('gemini', '/workspace', 'hi')))[0], 2)
        self.assertEqual((await self.agent(machine, agents.read_command(session, turn=9)))[0], 2)

    async def test_a_secret_attached_to_the_machine_signs_its_coding_agent_in(self):
        name = keys.provider_secret('gc://8dgz5jc2fy/000000000001', 'CLAUDE_CODE_OAUTH_TOKEN')
        await self.provider.put_secret(name, 'the-real-value', ['api.anthropic.com'])
        machine = await self.create()
        await self.provider.attach_secrets(machine, [name])

        code, _ = await self.agent(machine, agents.start_command('claude', '/workspace', 'hi'))

        self.assertEqual(code, 0)

    async def test_gc_run_status_counts_the_turns_in_progress_but_not_one_waiting_on_a_person(self):
        machine = await self.create()
        first = self.cloud.session_from(self.key, 'One')
        second = self.cloud.session_from(self.key, 'Two')
        self.cloud.needs_input(self.key, second)

        working = await runs.status(self.provider, machine)
        self.cloud.finish_turn(self.key, first)

        self.assertEqual((working.agents_working, working.held), (1, True))
        self.assertEqual((await runs.status(self.provider, machine)).agents_working, 0)

    async def test_an_image_from_before_coding_agents_has_no_gc_agent(self):
        machine = await self.create()
        self.cloud.no_agents_command(self.key)

        result = await self.provider.exec(machine, agents.list_command())
        status = await runs.status(self.provider, machine)

        self.assertEqual(result.exit_code, 127)
        self.assertEqual(status.agents_working, 0)

    async def test_a_turn_a_person_sends_from_the_window_stops_the_one_in_progress_and_is_use(self):
        machine = await self.create()
        session = self.cloud.session_from(self.key, 'One', via='terminal')
        self.advance(minutes=5)

        turn = self.cloud.send_from(self.key, session, 'Use the helper instead')
        _, waited = await self.agent(machine, agents.wait_command(session, 5))
        _, first = await self.agent(machine, agents.read_command(session, turn=1))

        self.assertEqual((turn, waited['turn'], waited['via'], waited['state']), (2, 2, 'window', 'working'))
        self.assertEqual((first['via'], first['ended']), ('terminal', 'cancelled'))
        self.assertEqual((await runs.status(self.provider, machine)).idle_for, timedelta(0))


class _Process:
    """What `docker exec` answers, without docker."""

    def __init__(self, returncode=0, output=b'', hangs=False):
        self.returncode, self.output, self.hangs, self.killed = returncode, output, hangs, False

    async def communicate(self):
        if self.hangs:
            await asyncio.sleep(3600)
        return self.output, None

    def kill(self):
        self.killed = True

    async def wait(self):
        return self.returncode


class LocalContainerTests(FakeCase):
    """With `container` set, a command runs in a local container of the base image, as a provider runs it
    in a machine. Everything else about the project stays the file's."""

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.provider = FakeProvider(None, {'container': 'gc-machine'})
        self.key = keys.key_of('gc://8dgz5jc2fy/dy4es0hc560f')
        self.ran = []

    def docker(self, process):
        async def run(*argv, **_):
            self.ran.append(list(argv))
            return process
        patcher = patch('sandbox.providers.fake.asyncio.create_subprocess_exec', run)
        patcher.start()
        self.addCleanup(patcher.stop)
        return process

    async def create(self, secrets=()):
        from sandbox.providers.port import MachineSpec
        return await self.provider.create(MachineSpec('image', 1, 2, 10), self.key, secrets=secrets)

    async def test_a_command_runs_in_the_container_and_its_answer_comes_back(self):
        machine = await self.create()
        self.docker(_Process(3, b'no such run\n'))

        result = await self.provider.exec(machine, 'gc-run tail --id r1')

        self.assertEqual((result.exit_code, result.output), (3, 'no such run\n'))
        self.assertEqual(self.ran, [['docker', 'exec', 'gc-machine', 'sh', '-c', 'gc-run tail --id r1']])

    async def test_gc_agent_runs_in_the_container_unchanged(self):
        machine = await self.create()
        self.docker(_Process(0, b'{"agents": [], "sessions": [], "more": 0}\n'))
        command = agents.send_command('claude:7f3a', "it's `done`")

        result = await self.provider.exec(machine, command)

        self.assertEqual(result.exit_code, 0)
        self.assertEqual(self.ran, [['docker', 'exec', 'gc-machine', 'sh', '-c', command]])

    async def test_an_attached_secret_is_there_as_a_placeholder_never_its_value(self):
        name = keys.provider_secret('gc://8dgz5jc2fy/000000000001', 'API_KEY')
        await self.provider.put_secret(name, 'the-real-value', ['example.com'])
        machine = await self.create(secrets=[name])
        self.docker(_Process(0, b'{}'))

        await self.provider.exec(machine, runs.SYNC_SECRETS_COMMAND)

        self.assertIn(f'{name}=placeholder-{name}', self.ran[0])
        self.assertNotIn('the-real-value', ' '.join(self.ran[0]))

    async def test_a_machine_the_project_does_not_have_runs_nothing(self):
        machine = await self.create()
        await self.provider.destroy(machine)
        self.docker(_Process())

        with self.assertRaises(ProviderError) as failed:
            await self.provider.exec(machine, 'true')

        self.assertEqual(failed.exception.code, 'not_found')
        self.assertEqual(self.ran, [])

    async def test_a_container_that_is_not_running_is_the_provider_not_answering(self):
        machine = await self.create()
        self.docker(_Process(1, b'Error response from daemon: container abc is not running\n'))

        with self.assertRaises(ProviderError) as failed:
            await self.provider.exec(machine, 'true')

        self.assertEqual((failed.exception.code, failed.exception.retryable), ('unavailable', True))

    async def test_a_command_that_does_not_finish_is_ended(self):
        machine = await self.create()
        process = self.docker(_Process(hangs=True))

        with self.assertRaises(ProviderError) as failed:
            await self.provider.exec(machine, 'sleep 99', timeout=-10)

        self.assertEqual(failed.exception.code, 'unavailable')
        self.assertTrue(process.killed)
