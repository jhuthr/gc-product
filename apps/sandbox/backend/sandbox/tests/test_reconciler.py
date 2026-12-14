import asyncio
from datetime import timedelta

from graphcore.public.strategies import DeleteEntity

from sandbox import locks, runs
from sandbox.entities.sandbox import DesiredState, ObservedStatus, Sandbox
from sandbox.providers.port import Found, Machine, Snapshot
from sandbox.reconciler import idle
from sandbox.reconciler.plan import DeleteSnapshot, Destroy, Renew, Restore, Save, plan, status_of
from sandbox.runs import MachineStatus, RunState
from sandbox.strategies import Heartbeat, UpdateSandbox
from sandbox.tests.support import START, SandboxTestCase
from unittest import TestCase

KEY = 'gc-8dgz5jc2fy-dy4es0hc560f'


def machine(n=1, age=timedelta(0), left=timedelta(hours=24)) -> Machine:
    return Machine(id=f'm{n}', key=KEY, created_at=START - age, expires_at=START + left)


def snapshot(n=1, age=timedelta(0)) -> Snapshot:
    return Snapshot(id=f's{n}', key=KEY, name=f'{KEY}-{n}', created_at=START - age)


def sandbox(desired=DesiredState.RUNNING, **fields) -> Sandbox:
    made = Sandbox('gc://8dgz5jc2fy/dy4es0hc560f')
    made.desired_state = desired
    for name, value in fields.items():
        setattr(made, name, value)
    return made


RUNNING, STOPPED = DesiredState.RUNNING, DesiredState.STOPPED
BROKEN = Machine(id='m9', key=KEY, created_at=START, expires_at=START + timedelta(hours=24), broken=True)
NEW, OLD, OLDER = snapshot(3), snapshot(2, timedelta(hours=1)), snapshot(1, timedelta(hours=2))
EXPIRED = snapshot(4, timedelta(days=14, seconds=1))
KEPT = snapshot(5, timedelta(days=14))


class ActionTableTests(TestCase):
    """One row each of the action table (docs/SANDBOX_TDD.md, Reconciler)."""

    ROWS = (
        ('running, a machine', RUNNING, Found((machine(),)), []),
        ('running, a machine with half its lifetime left', RUNNING,
         Found((machine(left=timedelta(hours=12)),)), []),
        ('running, a machine nearer its end', RUNNING,
         Found((machine(left=timedelta(hours=11, minutes=59)),)), [Renew(machine(left=timedelta(hours=11, minutes=59)))]),
        ('running, a machine and the snapshot it came from', RUNNING, Found((machine(),), (NEW,)), []),
        ('running, a snapshot', RUNNING, Found((), (NEW,)), [Restore(NEW)]),
        ('running, several snapshots', RUNNING, Found((), (NEW, OLD, OLDER)),
         [Restore(NEW), DeleteSnapshot(OLD), DeleteSnapshot(OLDER)]),
        ('running, an expired snapshot is still started from', RUNNING, Found((), (EXPIRED,)), [Restore(EXPIRED)]),
        ('running, nothing', RUNNING, Found(), []),
        ('running, two machines', RUNNING, Found((machine(2), machine(1, timedelta(minutes=5)))),
         [Destroy(machine(1, timedelta(minutes=5)))]),
        ('running, a machine that cannot run and a snapshot', RUNNING, Found((BROKEN,), (NEW,)),
         [Destroy(BROKEN), Restore(NEW)]),
        ('running, a machine that cannot run beside one that can', RUNNING, Found((BROKEN, machine(1))),
         [Destroy(BROKEN)]),
        ('running, only a machine that cannot run', RUNNING, Found((BROKEN,)), [Destroy(BROKEN)]),
        ('stopped, a machine that cannot run and a snapshot', STOPPED, Found((BROKEN,), (NEW,)), [Destroy(BROKEN)]),
        ('stopped, a machine', STOPPED, Found((machine(),)), [Save(machine())]),
        ('stopped, a machine and the snapshot it came from', STOPPED, Found((machine(),), (OLD,)),
         [Save(machine()), DeleteSnapshot(OLD)]),
        ('stopped, a snapshot', STOPPED, Found((), (NEW,)), []),
        ('stopped, a snapshot on its last day', STOPPED, Found((), (KEPT,)), []),
        ('stopped, a snapshot kept too long', STOPPED, Found((), (EXPIRED,)), [DeleteSnapshot(EXPIRED, expired=True)]),
        ('stopped, several snapshots', STOPPED, Found((), (NEW, OLD)), [DeleteSnapshot(OLD)]),
        ('stopped, nothing', STOPPED, Found(), []),
        ('stopped, two machines', STOPPED, Found((machine(2), machine(1, timedelta(minutes=5)))),
         [Destroy(machine(1, timedelta(minutes=5))), Save(machine(2))]),
    )

    def test_each_row(self):
        for title, desired, found, steps in self.ROWS:
            with self.subTest(title):
                self.assertEqual(plan(sandbox(desired, keep_saved_for=14), found, START), steps)

    def test_expiry_follows_keep_saved_for_and_the_providers_own_timestamp(self):
        found = Found((), (snapshot(1, timedelta(days=3)),))

        self.assertEqual(plan(sandbox(STOPPED, keep_saved_for=3), found, START), [])
        self.assertEqual(plan(sandbox(STOPPED, keep_saved_for=2), found, START),
                         [DeleteSnapshot(found.snapshot, expired=True)])

    def test_the_plan_never_reads_an_observed_field(self):
        for title, desired, found, steps in self.ROWS:
            for observed in ObservedStatus:
                wrong = sandbox(desired, keep_saved_for=14, observed_status=observed, saved_at=START, error='stale')
                self.assertEqual(plan(wrong, found, START), steps, (title, observed))

    def test_the_status_is_what_the_provider_has(self):
        self.assertEqual(status_of(Found((machine(),), (NEW,))), (ObservedStatus.RUNNING, None))
        self.assertEqual(status_of(Found((), (OLD, OLDER))), (ObservedStatus.STOPPED, OLD.created_at))
        self.assertEqual(status_of(Found()), (ObservedStatus.GONE, None))


def status(quiet=None, held=False) -> MachineStatus:
    held_runs = {'r': RunState(id='r', state=runs.RUNNING, hold=True)} if held else {}
    return MachineStatus(now=START, last_activity=None if quiet is None else START - quiet, runs=held_runs)


class IdleRuleTests(TestCase):
    """`decide` at START for a sandbox started and last recorded in use the given minutes before."""

    def decide(self, started=30, active=None, quiet=None, held=False, stop_after=10):
        made = sandbox(
            RUNNING, stop_after=stop_after, started_at=START - timedelta(minutes=started),
            last_active_at=None if active is None else START - timedelta(minutes=active),
        )
        return idle.decide(made, status(None if quiet is None else timedelta(minutes=quiet), held), START)

    def test_use_in_the_last_ninety_seconds_is_recorded(self):
        self.assertEqual(self.decide(quiet=1), idle.Decision(heartbeat=True))
        self.assertEqual(self.decide(quiet=1.4, active=5), idle.Decision(heartbeat=True))
        self.assertEqual(self.decide(quiet=1.5, active=5), idle.Decision())

    def test_use_is_recorded_at_most_once_a_minute(self):
        self.assertEqual(self.decide(quiet=0, active=0.5), idle.Decision())
        self.assertEqual(self.decide(quiet=0, active=1), idle.Decision(heartbeat=True))

    def test_an_agent_run_in_progress_is_use_however_quiet_the_machine(self):
        self.assertEqual(self.decide(started=600, active=2, quiet=500, held=True), idle.Decision(heartbeat=True))
        self.assertEqual(self.decide(started=600, held=True), idle.Decision(heartbeat=True))

    def test_a_coding_agents_turn_in_progress_is_use_however_quiet_the_machine(self):
        made = sandbox(RUNNING, stop_after=10, started_at=START - timedelta(minutes=600),
                       last_active_at=START - timedelta(minutes=2))
        working = MachineStatus(now=START, last_activity=START - timedelta(minutes=500), runs={}, agents_working=1)

        self.assertTrue(working.held)
        self.assertEqual(idle.decide(made, working, START), idle.Decision(heartbeat=True))

    def test_gc_run_status_reports_the_coding_agents_turns_in_progress_and_none_when_it_does_not_say(self):
        def parsed(extra: str) -> MachineStatus:
            return runs.parse_status('{"now": null, "last_activity": null, "runs": [], "ports": []' + extra + '}')

        self.assertEqual(parsed(', "agents": {"working": 2}').agents_working, 2)
        for missing in ('', ', "agents": {}', ', "agents": null', ', "agents": {"working": "x"}'):
            with self.subTest(missing=missing):
                self.assertEqual(parsed(missing).agents_working, 0)
                self.assertFalse(parsed(missing).held)

    def test_it_is_never_stopped_within_stop_after_of_a_heartbeat_or_a_start(self):
        self.assertEqual(self.decide(started=9.9), idle.Decision())
        self.assertEqual(self.decide(started=600, active=9.9, quiet=600), idle.Decision())
        self.assertEqual(self.decide(started=59, stop_after=60), idle.Decision())

    def test_it_is_stopped_once_unused_for_stop_after_and_the_stop_carries_the_last_use_seen(self):
        self.assertEqual(self.decide(started=10), idle.Decision(stop_since=START - timedelta(minutes=10)))
        self.assertEqual(self.decide(started=600, active=25, quiet=30),
                         idle.Decision(stop_since=START - timedelta(minutes=25)))
        self.assertEqual(self.decide(started=60, stop_after=60), idle.Decision(stop_since=START - timedelta(minutes=60)))

    def test_the_machines_own_record_of_use_holds_off_a_stop_after_a_late_pass(self):
        self.assertEqual(self.decide(started=600, active=45, quiet=5), idle.Decision())
        self.assertEqual(self.decide(started=600, active=45, quiet=10),
                         idle.Decision(stop_since=START - timedelta(minutes=45)))

    def test_it_reads_no_observed_field(self):
        made = sandbox(RUNNING, stop_after=10, started_at=START - timedelta(minutes=30))
        for observed in ObservedStatus:
            made.observed_status, made.error = observed, 'stale'
            self.assertEqual(idle.decide(made, status(), START), idle.Decision(stop_since=made.started_at))


class PassTests(SandboxTestCase):
    async def arrange(self, **fields):
        self.ana = await self.creator()
        self.sandbox_id = await self.create_sandbox(self.ana, **fields)
        return self.ana, self.sandbox_id

    def use(self, sandbox_id=None) -> None:
        """Someone types in a terminal."""
        self.cloud.touch(self.key(sandbox_id or self.sandbox_id))

    async def test_a_pass_over_settled_sandboxes_changes_nothing(self):
        ana, sandbox_id = await self.arrange()
        stopped_id = await self.create_sandbox(ana)
        await self.stop(ana, stopped_id)
        versions = [(await self.sandbox(each)).version for each in (sandbox_id, stopped_id)]
        self.advance(minutes=1)
        self.cloud.forget_calls()

        passed = await self.run_pass()

        self.assertEqual((passed.observed, passed.heartbeats, passed.stopped, passed.sandboxes), ([], [], [], 2))
        self.assertEqual([(await self.sandbox(each)).version for each in (sandbox_id, stopped_id)], versions)
        self.assertEqual(sorted({call[0] for call in self.cloud.calls()}), ['exec', 'inventory'])
        self.assertEqual(len(self.cloud.calls('exec')), 1)

    async def test_a_sandbox_that_should_be_stopped_is_stopped(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id, settle=False)
        self.queued.clear()

        passed = await self.run_pass()

        self.assertEqual(passed.observed, [sandbox_id])
        self.assertEqual((len(self.machines(sandbox_id)), len(self.snapshots(sandbox_id))), (0, 1))
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.STOPPED)

    async def test_a_sandbox_that_should_be_running_is_started(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id)
        self.cloud.fail('restore', code='refused', retryable=False)
        with self.assertRaises(Exception):
            await self.start(ana, sandbox_id, settle=False)
        self.queued.clear()

        await self.run_pass()

        self.assertEqual(len(self.machines(sandbox_id)), 1)
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)

    async def test_an_unused_sandbox_is_stopped_after_stop_after_minutes(self):
        ana, sandbox_id = await self.arrange()

        self.advance(minutes=9, seconds=59)
        early = await self.run_pass()
        self.advance(seconds=1)
        passed = await self.run_pass()

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual((early.stopped, passed.stopped), ([], [sandbox_id]))
        self.assertEqual((sandbox.desired_state, sandbox.observed_status), (DesiredState.STOPPED, ObservedStatus.STOPPED))
        self.assertEqual((len(self.machines(sandbox_id)), len(self.snapshots(sandbox_id))), (0, 1))

    async def test_use_keeps_it_on_and_it_stops_stop_after_minutes_after_the_last_use(self):
        ana, sandbox_id = await self.arrange()

        for _ in range(30):
            self.advance(minutes=1)
            self.use()
            self.assertEqual((await self.run_pass()).stopped, [])
        last_use = self.now
        self.assertEqual((await self.sandbox(sandbox_id)).last_active_at, last_use)
        self.advance(minutes=9, seconds=59)
        self.assertEqual((await self.run_pass()).stopped, [])
        self.advance(seconds=1)

        self.assertEqual((await self.run_pass()).stopped, [sandbox_id])

    async def test_a_longer_stop_after_is_respected(self):
        ana, sandbox_id = await self.arrange(stop_after=60)

        self.advance(minutes=59)
        self.assertEqual((await self.run_pass()).stopped, [])
        self.advance(minutes=1)

        self.assertEqual((await self.run_pass()).stopped, [sandbox_id])

    async def test_an_agent_run_keeps_it_on_with_no_window_open_and_it_stops_once_idle_after_the_run_ends(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('claude', exit_code=None)
        run = await self.run_command(ana, sandbox_id, 'claude -p "fix the tests"', wait=False, hold=True)

        for _ in range(6):
            self.advance(minutes=30)
            self.assertEqual((await self.run_pass()).stopped, [])
        self.cloud.finish_run(self.key(sandbox_id), runs.machine_run_id(run['run_id']), exit_code=0)
        ended = await self.run_pass()
        self.advance(minutes=9, seconds=59)
        self.assertEqual((await self.run_pass()).stopped, [])
        self.advance(seconds=1)

        self.assertEqual((ended.runs_observed, (await self.run_pass()).stopped), ([run['run_id']], [sandbox_id]))
        self.assertEqual((await self.run_of(run['run_id'])).exit_code, 0)

    async def test_a_coding_agent_at_work_keeps_it_on_and_it_stops_once_idle_after_the_turn_ends(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.sign_in_agent(self.key(sandbox_id), 'claude')
        session = self.cloud.session_from(self.key(sandbox_id), 'Fix the tests', via='window')

        for _ in range(6):
            self.advance(minutes=30)
            self.assertEqual((await self.run_pass()).stopped, [])
        heartbeat = (await self.sandbox(sandbox_id)).last_active_at
        self.cloud.finish_turn(self.key(sandbox_id), session, 'Fixed')
        self.advance(minutes=9, seconds=59)
        self.assertEqual((await self.run_pass()).stopped, [])
        self.advance(seconds=1)

        self.assertEqual(heartbeat, self.now - timedelta(minutes=10))
        self.assertEqual((await self.run_pass()).stopped, [sandbox_id])

    async def test_a_session_waiting_on_a_persons_approval_does_not_keep_it_on(self):
        ana, sandbox_id = await self.arrange()
        session = self.cloud.session_from(self.key(sandbox_id), 'Fix the tests', via='window')
        self.cloud.needs_input(self.key(sandbox_id), session)

        self.advance(minutes=10)

        self.assertEqual((await self.run_pass()).stopped, [sandbox_id])

    async def test_a_background_run_that_is_not_an_agent_run_does_not_keep_it_on(self):
        ana, sandbox_id = await self.arrange()
        self.cloud.script('server', exit_code=None)
        await self.run_command(ana, sandbox_id, 'server', wait=False)

        self.advance(minutes=10)

        self.assertEqual((await self.run_pass()).stopped, [sandbox_id])

    async def test_a_viewer_opening_a_preview_link_counts_as_use(self):
        ana, sandbox_id = await self.arrange()
        carl = await self.create_user('carl')
        await self.grant(ana, sandbox_id, carl, 'viewer')

        self.advance(minutes=8)
        await self.start(carl, sandbox_id)
        self.advance(minutes=8)
        self.assertEqual((await self.run_pass()).stopped, [])
        self.advance(minutes=2)

        self.assertEqual((await self.run_pass()).stopped, [sandbox_id])

    async def test_a_heartbeat_between_the_pass_reading_and_its_stop_keeps_the_sandbox_on(self):
        ana, sandbox_id = await self.arrange()
        self.advance(minutes=10)
        from sandbox.reconciler import passes
        from unittest.mock import patch
        original = passes.run_as

        async def racing(owner_id, payload):
            if payload.strategy_name == 'Stop':
                await original(owner_id, Heartbeat.request_constructor(sandbox_id))
            return await original(owner_id, payload)

        with patch.object(passes, 'run_as', racing):
            passed = await self.run_pass()

        self.assertEqual(passed.stopped, [])
        self.assertEqual((await self.sandbox(sandbox_id)).desired_state, DesiredState.RUNNING)
        self.assertEqual(len(self.machines(sandbox_id)), 1)

    async def test_a_running_machine_is_renewed_before_the_provider_would_delete_it(self):
        ana, sandbox_id = await self.arrange(stop_after=1440)
        (machine,) = self.machines(sandbox_id)

        for _ in range(4):
            self.advance(hours=13)
            self.use()
            await self.run_pass()

        (now,) = self.machines(sandbox_id)
        self.assertEqual(now['id'], machine['id'])
        self.assertEqual(len(self.cloud.calls('renew')), 4)
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)

    async def test_a_machine_the_provider_will_not_renew_is_stopped_and_started_before_it_is_deleted(self):
        ana, sandbox_id = await self.arrange(stop_after=1440)
        self.cloud.script('server', exit_code=None)
        run = await self.run_command(ana, sandbox_id, 'server', wait=False)
        (machine,) = self.machines(sandbox_id)
        self.cloud.fail('renew', times=100, code='refused', retryable=False, message='Lifetime is fixed')

        self.advance(hours=13)
        self.use()
        await self.run_pass()
        self.assertEqual([m['id'] for m in self.machines(sandbox_id)], [machine['id']])
        self.advance(hours=10, minutes=1)
        self.use()
        await self.run_pass()

        (now,) = self.machines(sandbox_id)
        self.assertNotEqual(now['id'], machine['id'])
        self.assertEqual(now['inside']['runs'][runs.machine_run_id(run['run_id'])]['state'], 'running')
        self.assertEqual((await self.sandbox(sandbox_id)).desired_state, DesiredState.RUNNING)

    async def test_saved_state_kept_longer_than_keep_saved_for_is_deleted_and_the_sandbox_is_gone(self):
        ana, sandbox_id = await self.arrange(keep_saved_for=3)
        await self.stop(ana, sandbox_id)

        self.advance(days=3)
        await self.run_pass()
        self.assertEqual(len(self.snapshots(sandbox_id)), 1)
        self.advance(seconds=1)
        passed = await self.run_pass()

        sandbox = await self.sandbox(sandbox_id)
        self.assertEqual(passed.observed, [sandbox_id])
        self.assertEqual((self.snapshots(sandbox_id), sandbox.observed_status, sandbox.saved_at), ([], ObservedStatus.GONE, None))
        self.assertEqual((await self.run_pass()).observed, [])

    async def test_raising_keep_saved_for_in_time_keeps_the_saved_state(self):
        ana, sandbox_id = await self.arrange(keep_saved_for=3)
        await self.stop(ana, sandbox_id)
        self.advance(days=2)
        await self.run_strategy(ana, UpdateSandbox.request_constructor(sandbox_id, keep_saved_for=10))

        self.advance(days=7)
        await self.run_pass()

        self.assertEqual(len(self.snapshots(sandbox_id)), 1)

    async def test_expiry_counts_from_the_last_stop(self):
        ana, sandbox_id = await self.arrange(keep_saved_for=3)
        await self.stop(ana, sandbox_id)
        self.advance(days=2)
        await self.start(ana, sandbox_id)
        await self.stop(ana, sandbox_id)

        self.advance(days=2)
        await self.run_pass()

        self.assertEqual(len(self.snapshots(sandbox_id)), 1)
        self.assertEqual((await self.sandbox(sandbox_id)).saved_at, self.now - timedelta(days=2))

    async def test_a_snapshot_the_provider_still_holds_is_deleted_once_it_lets_go(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id)
        await self.start(ana, sandbox_id)
        self.cloud.fail('delete_snapshot', times=2, code='in_use')

        await self.stop(ana, sandbox_id)

        self.assertEqual((len(self.snapshots(sandbox_id)), self.pauses), (1, [1.0, 1.0]))

    async def test_a_snapshot_held_for_longer_is_deleted_by_a_later_pass(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id)
        await self.start(ana, sandbox_id)
        self.cloud.fail('delete_snapshot', times=6, code='in_use')

        await self.stop(ana, sandbox_id)
        self.assertEqual(len(self.snapshots(sandbox_id)), 2)
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.STOPPED)
        await self.run_pass()

        self.assertEqual(len(self.snapshots(sandbox_id)), 1)

    async def test_a_second_machine_for_one_sandbox_is_destroyed(self):
        ana, sandbox_id = await self.arrange()
        (machine,) = self.machines(sandbox_id)
        self.advance(seconds=5)
        self.cloud.plant_machine(self.key(sandbox_id), created_at=self.now - timedelta(minutes=1))

        await self.run_pass()

        self.assertEqual([m['id'] for m in self.machines(sandbox_id)], [machine['id']])

    async def test_a_machine_that_failed_at_the_provider_is_replaced_from_the_saved_state(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)
        await self.start(ana, sandbox_id)
        (failed,) = self.machines(sandbox_id)
        self.cloud.break_machine(self.key(sandbox_id))

        await self.run_pass()

        (machine,) = self.machines(sandbox_id)
        self.assertNotEqual(machine['id'], failed['id'])
        self.assertEqual(machine['restored_from'], self.snapshots(sandbox_id)[0]['id'])
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)

    async def test_a_machine_that_failed_with_nothing_saved_leaves_the_sandbox_gone(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        self.cloud.break_machine(self.key(sandbox_id))

        await self.run_pass()

        self.assertEqual(self.machines(sandbox_id), [])
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.GONE)

    async def test_a_provider_that_cannot_be_listed_is_left_alone_for_the_pass(self):
        ana, sandbox_id = await self.arrange()
        await self.stop(ana, sandbox_id, settle=False)
        self.queued.clear()
        self.cloud.plant_machine('')
        self.cloud.fail('inventory', message='Daytona is down')
        self.cloud.forget_calls()

        passed = await self.run_pass()

        self.assertEqual((passed.unreachable, passed.observed, passed.swept), (['fake'], [], {}))
        self.assertEqual([call[0] for call in self.cloud.calls()], ['inventory'])
        self.assertEqual(len(self.cloud.machines()), 2)

    async def test_a_deleted_sandboxs_machine_and_saved_state_are_deleted_within_a_pass(self):
        ana, sandbox_id = await self.arrange()
        stopped_id = await self.create_sandbox(ana)
        await self.stop(ana, stopped_id)
        kept_id = await self.create_sandbox(ana)

        for each in (sandbox_id, stopped_id):
            await self.run_strategy(ana, DeleteEntity.request_constructor(each))
        passed = await self.run_pass()

        self.assertEqual((len(passed.swept['fake'].machines), len(passed.swept['fake'].snapshots)), (1, 1))
        self.assertEqual([m['key'] for m in self.cloud.machines()], [self.key(kept_id)])
        self.assertEqual(self.cloud.snapshots(), [])

    async def test_deleting_a_container_deletes_the_machines_of_the_sandboxes_in_it(self):
        ana = await self.creator()
        container = await self.container(ana)
        sandbox_id = await self.create_sandbox(ana, container)

        await self.run_strategy(ana, DeleteEntity.request_constructor(container))
        await self.run_pass()

        self.assertIsNone(await self.sandbox(sandbox_id))
        self.assertEqual(self.cloud.machines(), [])

    async def test_one_sandbox_that_fails_does_not_hold_up_the_others(self):
        ana, sandbox_id = await self.arrange()
        other_id = await self.create_sandbox(ana)
        for each in (sandbox_id, other_id):
            await self.stop(ana, each, settle=False)
        self.queued.clear()
        self.cloud.fail('snapshot', code='refused', retryable=False, message='Quota')

        await self.run_pass()

        both = [await self.sandbox(each) for each in (sandbox_id, other_id)]
        self.assertEqual(
            sorted((each.observed_status, each.error or '') for each in both),
            [(ObservedStatus.RUNNING, 'Quota'), (ObservedStatus.STOPPED, '')],
        )


class LockTests(SandboxTestCase):
    async def test_a_pass_that_finds_another_pass_running_does_nothing(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id, settle=False)
        self.queued.clear()
        self.cloud.forget_calls()

        async with locks.pass_lock() as held:
            passed = await self.run_pass()

        self.assertEqual((held, passed.skipped, self.cloud.calls(), len(self.machines(sandbox_id))), (True, True, [], 1))
        self.assertFalse((await self.run_pass()).skipped)

    async def test_a_start_waits_for_the_stop_in_progress_and_then_acts_on_what_it_finds(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id, settle=False)
        self.queued.clear()

        async with locks.sandbox_lock(sandbox_id):
            starting = asyncio.ensure_future(self.start(ana, sandbox_id, settle=False))
            await asyncio.sleep(0.5)
            waiting = not starting.done()
            # The stop in progress, as the worker holding the lock would carry it out.
            from sandbox.reconciler import actions
            stopped = await self.sandbox(sandbox_id)
            stopped.desired_state = DesiredState.STOPPED
            await actions.converge(stopped)
            saved = (len(self.machines(sandbox_id)), len(self.snapshots(sandbox_id)))
        await starting

        self.assertEqual((waiting, saved), (True, (0, 1)))
        (machine,) = self.machines(sandbox_id)
        self.assertEqual(machine['restored_from'], self.snapshots(sandbox_id)[0]['id'])

    async def test_the_locks_are_named_for_the_app_and_the_sandbox(self):
        async with locks.sandbox_lock('gc://8dgz5jc2fy/dy4es0hc560f') as first:
            async with locks.sandbox_lock('gc://8dgz5jc2fy/zzzzzzzzzzzz') as second:
                self.assertEqual((first, second), (True, True))
