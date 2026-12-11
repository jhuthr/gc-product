from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.strategies import DeleteEntity

from sandbox import conf, runs
from sandbox.entities.sandbox import Run
from sandbox.strategies import Observe, RunCommand
from sandbox.tests.support import START, SandboxTestCase


class RunTests(SandboxTestCase):
    async def arrange(self, **fields):
        self.ana = await self.creator()
        self.sandbox_id = await self.create_sandbox(self.ana, **fields)
        return self.ana, self.sandbox_id

    def inside(self, run_id: str) -> dict:
        return self.cloud.runs(self.key(self.sandbox_id))[runs.machine_run_id(run_id)]

    async def test_a_waited_run_returns_its_exit_code_and_the_end_of_its_output(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('pytest', exit_code=1, output='2 failed\n')

        result = await self.run_command(ana, sandbox_id, 'pytest -q', cwd='/workspace/app')

        run = await self.run_of(result['run_id'])
        local_id = runs.machine_run_id(run.entity_id)
        self.assertEqual(
            {k: result[k] for k in ('exit_code', 'output', 'ended', 'log')},
            {'exit_code': 1, 'output': '2 failed\n', 'ended': True, 'log': f'/var/lib/gc/runs/{local_id}/log'},
        )
        self.assertEqual(
            (run.command, run.cwd, run.hold, run.started_at, run.exit_code, run.ended_at, run.parent_id),
            ('pytest -q', '/workspace/app', False, START, 1, START, sandbox_id),
        )
        self.assertEqual(run.owner, ana.principal_entity_id)

    async def test_a_run_is_started_in_the_machine_under_its_entitys_id(self):
        ana, sandbox_id = await self.arrange()

        result = await self.run_command(ana, sandbox_id, 'make build', cwd='/srv', env={'CI': '1'}, hold=True)

        inside = self.inside(result['run_id'])
        self.assertEqual(
            (inside['command'], inside['cwd'], inside['env'], inside['hold']), ('make build', '/srv', {'CI': '1'}, True),
        )
        self.assertTrue((await self.run_of(result['run_id'])).hold)

    async def test_a_background_run_returns_at_once_and_is_recorded_when_it_ends(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('npm run dev', exit_code=None)

        result = await self.run_command(ana, sandbox_id, 'npm run dev', wait=False)

        self.assertEqual((result['ended'], 'exit_code' in result), (False, False))
        self.assertIsNone((await self.run_of(result['run_id'])).ended_at)
        self.cloud.touch(self.key(sandbox_id))
        self.advance(minutes=3)
        self.cloud.finish_run(self.key(sandbox_id), runs.machine_run_id(result['run_id']), exit_code=0)
        self.cloud.touch(self.key(sandbox_id))
        passed = await self.run_pass()
        run = await self.run_of(result['run_id'])
        self.assertEqual((run.exit_code, run.ended_at), (0, self.now))
        self.assertEqual(passed.runs_observed, [result['run_id']])

    async def test_a_background_run_that_ended_at_once_is_recorded_without_waiting_for_a_pass(self):
        ana, sandbox_id = await self.arrange()

        result = await self.run_command(ana, sandbox_id, 'true', wait=False)
        await self.run_strategy(ana, Observe.request_constructor(result['run_id']))

        self.assertEqual((await self.run_of(result['run_id'])).exit_code, 0)

    async def test_a_wait_gives_up_after_its_timeout_and_the_run_carries_on(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('sleep', exit_code=None)
        self.cloud.forget_calls()

        result = await self.run_command(ana, sandbox_id, 'sleep 9999', timeout=60)

        waits = [call[2] for call in self.cloud.calls('exec') if ' wait ' in call[2]]
        local_id = runs.machine_run_id(result['run_id'])
        self.assertEqual(waits, [f'gc-run wait --id {local_id} --timeout {step}' for step in (25, 25, 10)])
        self.assertEqual((result['ended'], 'exit_code' in result), (False, False))
        self.assertEqual(self.inside(result['run_id'])['state'], 'running')

    async def test_a_wait_is_ten_minutes_at_most(self):
        ana, sandbox_id = await self.arrange()

        self.assertEqual(RunCommand.get_request_schema()['properties']['timeout']['maximum'], 600)
        self.assertLessEqual(conf.RUN_WAIT_MAX // 60, conf.MIN_STOP_AFTER)
        for wrong in ({'timeout': 601}, {'timeout': 0}, {'command': ''}, {'env': {'1BAD': 'x'}}, {'env': {'OK': 1}}):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.run_command(ana, sandbox_id, **{'command': 'true', **wrong})

    async def test_a_retry_with_the_same_request_id_returns_the_run_the_first_started(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('deploy', exit_code=0, output='done\n')

        first = await self.run_command(ana, sandbox_id, './deploy.sh', request_id='deploy-1')
        again = await self.run_command(ana, sandbox_id, './deploy.sh', request_id='deploy-1')

        self.assertEqual((again['run_id'], again['exit_code'], again['output']), (first['run_id'], 0, 'done\n'))
        self.assertEqual(len(self.cloud.runs(self.key(sandbox_id))), 1)
        self.assertEqual(len(await self.runs_of(sandbox_id)), 1)

    async def test_a_retry_of_a_background_run_does_not_start_it_twice(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('agent', exit_code=None)

        first = await self.run_command(ana, sandbox_id, 'agent', wait=False, request_id='a')
        again = await self.run_command(ana, sandbox_id, 'agent', wait=False, request_id='a')

        self.assertEqual(again['run_id'], first['run_id'])
        self.assertEqual(len(self.cloud.runs(self.key(sandbox_id))), 1)

    async def test_a_request_id_is_per_sandbox_and_runs_without_one_are_separate(self):
        ana, sandbox_id = await self.arrange()
        other_id = await self.create_sandbox(ana)

        first = await self.run_command(ana, sandbox_id, 'true', request_id='same')
        elsewhere = await self.run_command(ana, other_id, 'true', request_id='same')
        plain = [await self.run_command(ana, sandbox_id, 'true') for _ in range(2)]

        self.assertEqual(len({first['run_id'], elsewhere['run_id'], *(run['run_id'] for run in plain)}), 4)

    async def test_a_command_is_refused_on_a_sandbox_that_should_be_stopped(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id, settle=False)

        with self.assertRaises(Conflict) as refused:
            await self.run_command(ana, sandbox_id, 'true')

        self.assertIn('Start it first', str(refused.exception))
        self.assertEqual(await self.runs_of(sandbox_id), [])

    async def test_a_command_starts_the_machine_when_its_start_did_not_finish(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id)
        self.cloud.fail('restore', code='refused', retryable=False)
        with self.assertRaises(Conflict):
            await self.start(ana, sandbox_id, settle=False)

        result = await self.run_command(ana, sandbox_id, 'true')

        self.assertEqual((result['exit_code'], len(self.machines(sandbox_id))), (0, 1))

    async def test_the_output_returned_is_the_last_sixteen_kilobytes(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('big', exit_code=0, output='x' * 20000 + 'END')

        result = await self.run_command(ana, sandbox_id, 'big')

        self.assertEqual((len(result['output']), result['output'][-3:]), (16384, 'END'))

    async def test_a_stopped_sandboxs_runs_wait_with_it_and_carry_on_when_it_starts(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('agent', exit_code=None)
        result = await self.run_command(ana, sandbox_id, 'agent', wait=False)

        await self.stop(ana, sandbox_id)
        await self.run_strategy(ana, Observe.request_constructor(result['run_id']))
        self.assertIsNone((await self.run_of(result['run_id'])).ended_at)
        await self.start(ana, sandbox_id)

        self.assertEqual(self.inside(result['run_id'])['state'], 'running')
        self.assertIsNone((await self.run_of(result['run_id'])).ended_at)

    async def test_a_gone_sandboxs_unfinished_runs_end_with_no_exit_code(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('agent', exit_code=None)
        unfinished = await self.run_command(ana, sandbox_id, 'agent', wait=False)
        finished = await self.run_command(ana, sandbox_id, 'true')
        await self.stop(ana, sandbox_id)
        self.advance(days=15)

        await self.run_pass()

        run = await self.run_of(unfinished['run_id'])
        self.assertEqual((run.exit_code, run.ended_at), (None, self.now))
        self.assertEqual((await self.run_of(finished['run_id'])).ended_at, START)

    async def test_a_run_the_machine_no_longer_knows_ends_with_no_exit_code(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('agent', exit_code=None)
        result = await self.run_command(ana, sandbox_id, 'agent', wait=False)
        self.cloud.lose(self.key(sandbox_id))
        self.cloud.plant_machine(self.key(sandbox_id))

        await self.run_strategy(ana, Observe.request_constructor(result['run_id']))

        run = await self.run_of(result['run_id'])
        self.assertEqual((run.exit_code, run.ended_at), (None, self.now))

    async def test_an_ended_run_is_never_observed_again(self):
        ana, sandbox_id = await self.arrange()
        result = await self.run_command(ana, sandbox_id, 'true')
        version = (await self.run_of(result['run_id'])).version
        self.cloud.forget_calls()

        await self.run_strategy(ana, Observe.request_constructor(result['run_id']))

        self.assertEqual(((await self.run_of(result['run_id'])).version, self.cloud.calls()), (version, []))

    async def test_deleting_a_run_stops_its_process_at_the_next_pass(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('agent', exit_code=None)
        result = await self.run_command(ana, sandbox_id, 'agent', wait=False, hold=True)

        await self.run_strategy(ana, DeleteEntity.request_constructor(result['run_id']))
        passed = await self.run_pass()

        self.assertEqual(passed.runs_killed, [runs.machine_run_id(result['run_id'])])
        self.assertEqual(self.inside(result['run_id'])['state'], 'exited')

    async def test_a_run_someone_started_by_hand_in_the_machine_is_left_alone(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('mine', exit_code=None)
        (machine,) = self.machines(sandbox_id)
        from sandbox.providers import registry
        from sandbox.providers.port import Machine
        provider = registry.provider('fake')
        found = (await provider.find(self.key(sandbox_id))).machine
        self.assertIsInstance(found, Machine)
        await runs.start(provider, found, 'by-hand', 'mine')

        passed = await self.run_pass()

        self.assertEqual(passed.runs_killed, [])
        self.assertEqual(self.cloud.runs(self.key(sandbox_id))['by-hand']['state'], 'running')

    async def test_a_provider_outage_during_a_run_is_retried_not_reported_as_the_commands_failure(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.fail('find', times=1)

        result = await self.run_command(ana, sandbox_id, 'true', request_id='r')

        self.assertEqual(result['exit_code'], 0)
        self.assertEqual(len(await self.runs_of(sandbox_id)), 1)

    async def test_a_runs_fields_hold_their_types(self):
        ana, sandbox_id = await self.arrange()

        run = await self.run_of((await self.run_command(ana, sandbox_id))['run_id'])

        self.assertIsInstance(run, Run)
        self.assertEqual((type(run.exit_code), run.started_at.tzinfo is not None, run.sandbox_id), (int, True, sandbox_id))
