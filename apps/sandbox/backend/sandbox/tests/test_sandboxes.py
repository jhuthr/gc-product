import json
from datetime import timedelta
from unittest.mock import patch

from django.test import override_settings

from graphcore.public.errors import Conflict, InvalidRequest, KernelError
from graphcore.public.strategies import DeleteEntity

from sandbox import conf, keys, runs
from sandbox.reconciler import actions
from sandbox.entities.sandbox import DesiredState, ObservedStatus, ProviderName, Sandbox
from sandbox.strategies import Heartbeat, Observe, Start, Stop, UpdateSandbox
from sandbox.strategies.sandboxes import GONE
from sandbox.tests.support import START, SandboxTestCase

OBSERVED = ('observed_status', 'saved_at', 'error')
DESIRED = ('desired_state', 'started_at', 'image', 'size', 'provider', 'name', 'ports', 'stop_after', 'keep_saved_for',
           'api_key_agents')


def fields(sandbox: Sandbox, names) -> tuple:
    return tuple(getattr(sandbox, name) for name in names)


class CreateTests(SandboxTestCase):
    async def test_create_starts_a_machine_of_the_default_image_and_size_labelled_with_the_sandboxs_key(self):
        ana = await self.creator()

        sandbox_id = await self.create_sandbox(ana, name=' Web app ')

        sandbox = await self.sandbox(sandbox_id)
        (machine,) = self.machines(sandbox_id)
        self.assertEqual(machine['key'], f'gc-{self.backend_id}-{sandbox_id.rsplit("/", 1)[1]}')
        self.assertEqual(machine['spec'], {'image': 'gc-sandbox-standard:test', 'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20})
        self.assertEqual(
            (sandbox.name, sandbox.image, sandbox.size, sandbox.provider, sandbox.desired_state, sandbox.started_at),
            ('Web app', 'standard', 'standard', ProviderName.FAKE, DesiredState.RUNNING, START),
        )
        self.assertEqual((sandbox.ports, sandbox.stop_after, sandbox.keep_saved_for), ([], 10, 14))
        self.assertEqual((sandbox.observed_status, sandbox.saved_at, sandbox.error), (ObservedStatus.RUNNING, None, None))

    async def test_a_named_image_and_size_decide_the_machine(self):
        ana = await self.creator()

        sandbox_id = await self.create_sandbox(ana, image='base', size='large')

        self.assertEqual(self.machines(sandbox_id)[0]['spec'],
                         {'image': 'gc-sandbox-base:test', 'vcpu': 4, 'memory_gib': 8, 'disk_gib': 40})
        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.image, sandbox.size), ('base', 'large'))

    async def test_an_image_or_size_that_is_not_configured_is_refused(self):
        ana = await self.creator()

        for wrong in ({'image': 'huge'}, {'size': 'huge'}, {'image': 'gc-sandbox-base:test'}):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.create_sandbox(ana, **wrong)

        self.assertEqual(self.cloud.machines(), [])

    async def test_with_no_image_or_size_configured_nothing_is_created(self):
        ana = await self.creator()

        with override_settings(SANDBOX_IMAGES={}, SANDBOX_SIZES={}):
            with self.assertRaises(InvalidRequest):
                await self.create_sandbox(ana)

    async def test_settings_outside_their_bounds_are_refused(self):
        ana = await self.creator()

        for wrong in (
            {'stop_after': 9}, {'stop_after': 1441}, {'keep_saved_for': 0}, {'keep_saved_for': 31},
            {'ports': [7780]}, {'ports': [22]}, {'ports': [0]}, {'ports': [65536]}, {'ports': list(range(3000, 3021))},
            {'name': 'x' * 256}, {'size': 'big'},
        ):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.create_sandbox(ana, **wrong)

        self.assertEqual(self.cloud.machines(), [])

    async def test_settings_within_their_bounds_are_kept(self):
        ana = await self.creator()

        sandbox = await self.sandbox(await self.create_sandbox(ana, ports=[8080, 3000], stop_after=1440, keep_saved_for=30))

        self.assertEqual((sandbox.ports, sandbox.stop_after, sandbox.keep_saved_for), ([3000, 8080], 1440, 30))

    @override_settings(SANDBOX_MAX_KEEP_SAVED_FOR_DAYS=60)
    async def test_the_deployments_limit_bounds_how_long_saved_state_is_kept(self):
        ana = await self.creator()

        sandbox = await self.sandbox(await self.create_sandbox(ana, keep_saved_for=60))

        self.assertEqual(sandbox.keep_saved_for, 60)
        with self.assertRaises(InvalidRequest):
            await self.create_sandbox(ana, keep_saved_for=61)

    async def test_a_provider_that_refuses_leaves_no_sandbox_behind(self):
        ana = await self.creator()
        self.cloud.fail('create', code='refused', retryable=False, message='Out of quota')

        with self.assertRaises(Conflict) as refused:
            await self.create_sandbox(ana)

        self.assertIn('Out of quota', str(refused.exception))
        self.assertEqual((await self.every_sandbox(), self.cloud.machines()), ([], []))

    async def test_create_returns_the_preview_link_of_each_port(self):
        ana = await self.creator()

        sandbox_id = await self.create_sandbox(ana, ports=[3000])

        local_id = sandbox_id.rsplit('/', 1)[1]
        client = (await self.sandbox(sandbox_id)).to_client()
        self.assertEqual(client['preview_urls'], {'3000': f'http://p3000-{local_id}.sbx.localhost:8144/'})
        self.assertEqual(client['window_urls'], {
            window: f'http://{window}-{local_id}.sbx.localhost:8144' for window in ('terminal', 'browser', 'agents', 'editor')
        })
        self.assertEqual(client['mcp_url'], f'http://mcp-{local_id}.sbx.localhost:8144/mcp')

    async def test_no_entity_stores_a_provider_id(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)

        stored = json.dumps((await self.sandbox(sandbox_id)).to_dict(), default=str)

        (snapshot,) = self.snapshots(sandbox_id)
        self.assertNotIn(snapshot['id'], stored)
        self.assertNotIn(snapshot['machine'], stored)

    async def test_nothing_is_observed_before_the_first_observation(self):
        ana = await self.creator()

        sandbox = await self.sandbox(await self.create_sandbox(ana, settle=False))

        self.assertEqual((sandbox.observed_status, sandbox.saved_at, sandbox.error), (None, None, None))
        self.assertEqual(self.queued, [sandbox.entity_id])


class UpdateTests(SandboxTestCase):
    async def test_update_changes_only_the_settings_given(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='One', ports=[3000])

        await self.run_strategy(ana, UpdateSandbox.request_constructor(sandbox_id, name=' Two ', stop_after=30))

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.name, sandbox.ports, sandbox.stop_after, sandbox.keep_saved_for), ('Two', [3000], 30, 14))
        await self.run_strategy(ana, UpdateSandbox.request_constructor(sandbox_id, ports=[], keep_saved_for=1))
        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.name, sandbox.ports, sandbox.stop_after, sandbox.keep_saved_for), ('Two', [], 30, 1))

    async def test_update_refuses_settings_outside_their_bounds_and_the_fields_fixed_at_create(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        before = fields(await self.sandbox(sandbox_id), DESIRED)

        for wrong in (
            {'stop_after': 5}, {'keep_saved_for': 31}, {'ports': [7781]}, {'api_key_agents': ['nobody']}, {'image': 'base'}, {'size': 'large'}, {'provider': 'daytona'},
            {'desired_state': 'stopped'}, {'observed_status': 'running'}, {'last_active_at': '2027-01-01T00:00:00Z'},
        ):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.run_strategy(ana, UpdateSandbox.request_constructor(sandbox_id, **wrong))

        self.assertEqual(fields(await self.sandbox(sandbox_id), DESIRED), before)


class ApiKeyChoiceTests(SandboxTestCase):
    """Which coding agents run on their provider's API key in a sandbox: none, until someone says so."""

    async def choose(self, principal, sandbox_id: str, *agents: str) -> dict:
        done = await self.run_strategy(principal, UpdateSandbox.request_constructor(sandbox_id, api_key_agents=list(agents)))
        return done.ret_val

    def allowed(self, sandbox_id: str) -> dict:
        return self.machines(sandbox_id)[0]['inside'].get('allowed')

    async def test_a_new_sandbox_lets_no_agent_use_a_stored_key(self):
        ana = await self.creator()
        await self.set_secret(ana, 'OPENAI_API_KEY', 'sk-x', ['api.openai.com'])

        sandbox_id = await self.create_sandbox(ana)

        self.assertEqual((await self.sandbox(sandbox_id)).api_key_agents, [])
        self.assertIsNone(self.allowed(sandbox_id))

    async def test_the_choice_is_told_at_create_at_once_and_again_at_every_start(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, api_key_agents=['codex'])
        self.assertEqual(self.allowed(sandbox_id), {'codex': ['OPENAI_API_KEY']})

        self.assertEqual(await self.choose(ana, sandbox_id, 'codex', 'claude'), {'reached': True})
        self.assertEqual((await self.sandbox(sandbox_id)).api_key_agents, ['claude', 'codex'])
        self.assertEqual(self.allowed(sandbox_id), {'claude': ['ANTHROPIC_API_KEY'], 'codex': ['OPENAI_API_KEY']})

        await self.stop(ana, sandbox_id)
        self.assertEqual(await self.choose(ana, sandbox_id, 'antigravity'), {})
        await self.start(ana, sandbox_id)
        self.assertEqual(self.allowed(sandbox_id), {'antigravity': ['GEMINI_API_KEY']})

    async def test_one_sandbox_s_choice_is_not_another_s(self):
        ana = await self.creator()
        one, two = await self.create_sandbox(ana), await self.create_sandbox(ana)

        await self.choose(ana, one, 'codex')

        self.assertEqual(self.allowed(one), {'codex': ['OPENAI_API_KEY']})
        self.assertIsNone(self.allowed(two))
        self.assertEqual((await self.sandbox(two)).api_key_agents, [])

    async def test_storing_or_deleting_a_key_leaves_the_choice_as_it_is(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, api_key_agents=['codex'])

        secret_id = await self.set_secret(ana, 'OPENAI_API_KEY', 'sk-x', ['api.openai.com'])
        await self.run_strategy(ana, DeleteEntity.request_constructor(secret_id))
        await self.run_pass()

        self.assertEqual((await self.sandbox(sandbox_id)).api_key_agents, ['codex'])
        self.assertEqual(self.allowed(sandbox_id), {'codex': ['OPENAI_API_KEY']})

    async def test_an_editor_can_choose_and_a_viewer_cannot(self):
        ana, carl, vic = await self.creator(), await self.create_user('carl'), await self.create_user('vic')
        sandbox_id = await self.create_sandbox(ana)
        await self.grant(ana, sandbox_id, carl, 'editor')
        await self.grant(ana, sandbox_id, vic, 'viewer')

        with self.assertRaises(KernelError):
            await self.choose(vic, sandbox_id, 'codex')
        self.assertIsNone(self.allowed(sandbox_id))
        await self.choose(carl, sandbox_id, 'codex')
        self.assertEqual(self.allowed(sandbox_id), {'codex': ['OPENAI_API_KEY']})

    async def test_a_machine_that_could_not_be_told_says_so_and_the_choice_is_kept(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.before_allow_keys(self.key(sandbox_id))

        self.assertEqual(await self.choose(ana, sandbox_id, 'codex'), {'reached': False})
        self.assertEqual((await self.sandbox(sandbox_id)).api_key_agents, ['codex'])
        await self.stop(ana, sandbox_id)
        await self.start(ana, sandbox_id)
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)
        self.assertIsNone(self.allowed(sandbox_id))

    async def test_a_change_that_is_not_one_tells_nobody(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, api_key_agents=['codex'])

        self.assertEqual(await self.choose(ana, sandbox_id, 'codex'), {})
        done = await self.run_strategy(ana, UpdateSandbox.request_constructor(sandbox_id, name='Renamed'))
        self.assertEqual(done.ret_val, {})


class StartStopTests(SandboxTestCase):
    async def test_stop_saves_the_machine_and_deletes_it(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        (machine,) = self.machines(sandbox_id)

        await self.stop(ana, sandbox_id)

        sandbox = await self.sandbox(sandbox_id)
        (snapshot,) = self.snapshots(sandbox_id)
        self.assertEqual(self.machines(sandbox_id), [])
        self.assertEqual((snapshot['machine'], snapshot['key']), (machine['id'], self.key(sandbox_id)))
        self.assertEqual(
            (sandbox.desired_state, sandbox.observed_status, sandbox.saved_at, sandbox.error),
            (DesiredState.STOPPED, ObservedStatus.STOPPED, START, None),
        )

    async def test_stop_only_says_what_is_wanted_and_a_worker_does_it(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        await self.stop(ana, sandbox_id, settle=False)

        self.assertEqual(((await self.sandbox(sandbox_id)).desired_state, len(self.machines(sandbox_id))), (DesiredState.STOPPED, 1))
        self.assertEqual(self.queued, [sandbox_id])

    async def test_stop_prunes_the_build_cache_before_the_snapshot(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.forget_calls()

        await self.stop(ana, sandbox_id)

        steps = [call for call in self.cloud.calls() if call[0] in ('exec', 'snapshot', 'destroy')]
        self.assertEqual([step[0] for step in steps], ['exec', 'snapshot', 'destroy'])
        self.assertEqual(steps[0][2], runs.PRUNE_COMMAND)

    async def test_start_brings_it_back_as_it_was_left(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, ports=[3000])
        run = await self.run_command(ana, sandbox_id, 'npm run dev', wait=False)
        self.cloud.script('npm run dev', exit_code=None)
        await self.stop(ana, sandbox_id)
        self.advance(hours=3)

        started = await self.start(ana, sandbox_id)

        sandbox = await self.sandbox(sandbox_id)
        (machine,) = self.machines(sandbox_id)
        self.assertEqual(machine['restored_from'], self.snapshots(sandbox_id)[0]['id'])
        self.assertIn(runs.machine_run_id(run['run_id']), machine['inside']['runs'])
        self.assertEqual(
            (sandbox.desired_state, sandbox.started_at, sandbox.observed_status, sandbox.saved_at),
            (DesiredState.RUNNING, self.now, ObservedStatus.RUNNING, None),
        )
        self.assertEqual(started['preview_urls'], sandbox.to_client()['preview_urls'])
        self.assertEqual(set(started['window_urls']), {'terminal', 'browser', 'agents', 'editor'})

    async def test_start_makes_the_machine_itself_without_waiting_for_a_worker(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)

        await self.start(ana, sandbox_id, settle=False)

        self.assertEqual(len(self.machines(sandbox_id)), 1)
        self.assertEqual(self.queued, [sandbox_id])

    async def test_start_on_a_running_sandbox_counts_as_use_at_most_once_a_minute(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        (machine,) = self.machines(sandbox_id)

        self.advance(seconds=59)
        await self.start(ana, sandbox_id)
        self.assertEqual((await self.sandbox(sandbox_id)).started_at, START)
        self.advance(seconds=1)
        await self.start(ana, sandbox_id)

        self.assertEqual((await self.sandbox(sandbox_id)).started_at, START + timedelta(minutes=1))
        self.assertEqual([m['id'] for m in self.machines(sandbox_id)], [machine['id']])

    async def test_start_on_a_sandbox_whose_saved_state_is_gone_is_refused(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)
        self.cloud.lose(self.key(sandbox_id))

        with self.assertRaises(Conflict) as refused:
            await self.start(ana, sandbox_id)

        self.assertEqual(str(refused.exception), GONE)
        await self.settle()
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.GONE)
        self.assertEqual(self.machines(sandbox_id), [])

    async def test_a_start_the_provider_refuses_says_so_and_the_next_pass_finishes_it(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)
        self.cloud.fail('restore', times=2, code='refused', retryable=False, message='No capacity in us')

        with self.assertRaises(Conflict) as refused:
            await self.start(ana, sandbox_id)
        await self.settle()

        sandbox = await self.sandbox(sandbox_id)
        self.assertIn('No capacity in us', str(refused.exception))
        self.assertEqual(
            (sandbox.desired_state, sandbox.observed_status, sandbox.error),
            (DesiredState.RUNNING, ObservedStatus.STOPPED, 'No capacity in us'),
        )
        await self.run_pass()
        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.observed_status, sandbox.error, len(self.machines(sandbox_id))), (ObservedStatus.RUNNING, None, 1))

    async def test_a_stop_and_a_start_before_the_worker_comes_leave_the_machine_alone(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        (machine,) = self.machines(sandbox_id)

        await self.stop(ana, sandbox_id, settle=False)
        await self.start(ana, sandbox_id, settle=False)
        await self.settle()

        self.assertEqual([m['id'] for m in self.machines(sandbox_id)], [machine['id']])
        self.assertEqual(self.snapshots(sandbox_id), [])

    async def test_stop_twice_is_one_stop(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        await self.stop(ana, sandbox_id)
        await self.stop(ana, sandbox_id)

        self.assertEqual((len(self.machines(sandbox_id)), len(self.snapshots(sandbox_id))), (0, 1))

    async def test_each_stop_saves_the_machine_as_it_is_then_and_keeps_one_snapshot(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)
        (first,) = self.snapshots(sandbox_id)
        await self.start(ana, sandbox_id)
        (machine,) = self.machines(sandbox_id)

        # In the same second as the first stop: the name of the first snapshot is taken.
        await self.stop(ana, sandbox_id)

        (second,) = self.snapshots(sandbox_id)
        self.assertNotEqual(second['id'], first['id'])
        self.assertEqual(second['machine'], machine['id'])
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.STOPPED)

    async def test_the_idle_rules_stop_is_refused_when_the_sandbox_was_used_after_it(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        seen = (await self.sandbox(sandbox_id)).started_at
        self.advance(minutes=10)
        await self.run_strategy(ana, Heartbeat.request_constructor(sandbox_id))

        with self.assertRaises(Conflict):
            await self.stop(ana, sandbox_id, idle_since=seen.isoformat())

        self.assertEqual((await self.sandbox(sandbox_id)).desired_state, DesiredState.RUNNING)
        await self.stop(ana, sandbox_id, idle_since=self.now.isoformat())
        self.assertEqual((await self.sandbox(sandbox_id)).desired_state, DesiredState.STOPPED)

    async def test_a_start_after_the_idle_rule_looked_also_refuses_its_stop(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        seen = (await self.sandbox(sandbox_id)).started_at
        self.advance(minutes=10)
        await self.start(ana, sandbox_id)

        with self.assertRaises(Conflict):
            await self.stop(ana, sandbox_id, idle_since=seen.isoformat())

    async def test_heartbeat_records_use_at_most_once_a_minute(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        await self.run_strategy(ana, Heartbeat.request_constructor(sandbox_id))
        self.advance(seconds=59)
        await self.run_strategy(ana, Heartbeat.request_constructor(sandbox_id))
        self.assertEqual((await self.sandbox(sandbox_id)).last_active_at, START)
        self.advance(seconds=1)
        await self.run_strategy(ana, Heartbeat.request_constructor(sandbox_id))

        self.assertEqual((await self.sandbox(sandbox_id)).last_active_at, START + timedelta(minutes=1))

    async def test_a_sandbox_never_has_two_machines_or_two_snapshots_once_a_step_is_done(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        for _ in range(3):
            await self.stop(ana, sandbox_id)
            self.assertEqual((len(self.machines(sandbox_id)), len(self.snapshots(sandbox_id))), (0, 1))
            self.advance(minutes=1)
            await self.start(ana, sandbox_id)
            self.assertEqual(len(self.machines(sandbox_id)), 1)
            self.advance(minutes=1)


class ObserveTests(SandboxTestCase):
    async def test_observe_takes_nothing_from_its_caller(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        self.assertEqual(Observe.get_request_schema()['properties'], {})
        for given in ({'observed_status': 'stopped'}, {'error': 'x'}, {'exit_code': 0}):
            request = Observe.request_constructor(sandbox_id)
            request.param_config.update(given)
            with self.assertRaises(InvalidRequest, msg=given):
                await self.run_strategy(ana, request)

    async def test_observe_records_what_the_provider_has(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)
        self.cloud.lose(self.key(sandbox_id))

        await self.run_strategy(ana, Observe.request_constructor(sandbox_id))

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.observed_status, sandbox.saved_at, sandbox.error), (ObservedStatus.GONE, None, None))

    async def test_observe_makes_the_provider_match_before_it_records(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id, settle=False)

        await self.run_strategy(ana, Observe.request_constructor(sandbox_id))

        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.STOPPED)
        self.assertEqual((len(self.machines(sandbox_id)), len(self.snapshots(sandbox_id))), (0, 1))

    async def test_a_failed_step_is_reported_in_error_and_cleared_when_it_succeeds(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.fail('snapshot', code='refused', retryable=False, message='Snapshot quota reached')

        await self.stop(ana, sandbox_id)

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.observed_status, sandbox.error), (ObservedStatus.RUNNING, 'Snapshot quota reached'))
        self.assertEqual(len(self.machines(sandbox_id)), 1)
        await self.run_pass()
        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.observed_status, sandbox.error), (ObservedStatus.STOPPED, None))

    async def test_a_provider_that_cannot_be_asked_is_an_error_status(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.fail('find', times=2, message='Daytona is down')

        await self.run_strategy(ana, Observe.request_constructor(sandbox_id))

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((sandbox.observed_status, sandbox.error), (ObservedStatus.ERROR, 'Daytona is down'))

    async def test_observing_twice_writes_once(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        version = (await self.sandbox(sandbox_id)).version

        await self.run_strategy(ana, Observe.request_constructor(sandbox_id))

        self.assertEqual((await self.sandbox(sandbox_id)).version, version)


class DeletedWhileObservedTests(SandboxTestCase):
    """A delete does not wait for the sandbox's lock, and a stop can take minutes at the provider: what Observe
    read before then is never saved over the delete."""

    async def test_a_sandbox_deleted_while_it_is_stopping_stays_deleted(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.script('sleep', exit_code=None)
        await self.run_command(ana, sandbox_id, 'sleep 100', wait=False)
        await self.stop(ana, sandbox_id, settle=False)
        converge = actions.converge

        async def deleted_meanwhile(sandbox):
            outcome = await converge(sandbox)
            await self.run_strategy(ana, DeleteEntity.request_constructor(sandbox_id))
            return outcome

        with patch.object(actions, 'converge', deleted_meanwhile):
            await self.settle()

        self.assertEqual(await self.every_sandbox(), [])
        self.assertEqual(await self.runs_of(sandbox_id), [])
        await self.run_pass()
        self.assertEqual((await self.every_sandbox(), self.machines(sandbox_id)), ([], []))

    async def test_a_run_whose_sandbox_was_deleted_while_it_was_observed_stays_deleted(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.script('sleep', exit_code=None)
        run_id = (await self.run_command(ana, sandbox_id, 'sleep 100', wait=False))['run_id']
        self.cloud.finish_run(self.key(sandbox_id), runs.machine_run_id(run_id), exit_code=0)
        status = runs.status

        async def deleted_meanwhile(provider, machine):
            found = await status(provider, machine)
            await self.run_strategy(ana, DeleteEntity.request_constructor(sandbox_id))
            return found

        with patch.object(runs, 'status', deleted_meanwhile):
            await self.run_strategy(ana, Observe.request_constructor(run_id))

        self.assertEqual((await self.every_sandbox(), await self.runs_of(sandbox_id)), ([], []))


class FieldKindTests(SandboxTestCase):
    """Each field has one kind, and only that kind's strategies write it (docs/SANDBOX_TDD.md, Field kinds)."""

    async def test_only_observe_writes_observed_fields(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        before = fields(await self.sandbox(sandbox_id), OBSERVED)

        self.advance(minutes=2)
        for request in (
            Stop.request_constructor(sandbox_id), Start.request_constructor(sandbox_id),
            UpdateSandbox.request_constructor(sandbox_id, name='Other', ports=[3000], stop_after=20),
            Heartbeat.request_constructor(sandbox_id),
        ):
            await self.run_strategy(ana, request)
            self.assertEqual(fields(await self.sandbox(sandbox_id), OBSERVED), before, request.strategy_name)
        await self.run_command(ana, sandbox_id)

        self.assertEqual(fields(await self.sandbox(sandbox_id), OBSERVED), before)

    async def test_observe_and_heartbeat_write_no_desired_field(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, settle=False)
        before = fields(await self.sandbox(sandbox_id), DESIRED)

        self.advance(minutes=5)
        await self.run_strategy(ana, Observe.request_constructor(sandbox_id))
        await self.run_strategy(ana, Heartbeat.request_constructor(sandbox_id))

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual(fields(sandbox, DESIRED), before)
        self.assertEqual(sandbox.last_active_at, self.now)

    async def test_only_heartbeat_writes_the_reported_field(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        self.advance(minutes=2)
        for request in (
            Stop.request_constructor(sandbox_id), Start.request_constructor(sandbox_id),
            UpdateSandbox.request_constructor(sandbox_id, name='Other'), Observe.request_constructor(sandbox_id),
        ):
            await self.run_strategy(ana, request)
        await self.settle()

        self.assertIsNone((await self.sandbox(sandbox_id)).last_active_at)

    async def test_fields_hold_their_types(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)

        sandbox = await self.sandbox(sandbox_id)

        self.assertIs(type(sandbox.desired_state), DesiredState)
        self.assertIs(type(sandbox.observed_status), ObservedStatus)
        self.assertIs(type(sandbox.provider), ProviderName)
        self.assertEqual(sandbox.saved_at.tzinfo is not None, True)
        self.assertIn(sandbox.image, conf.images())
        self.assertIn(sandbox.size, conf.sizes())
