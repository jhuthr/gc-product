import asyncio

from graphcore.public.errors import Conflict, InvalidRequest

from tracks.strategies import CreateWorkItem
from tracks.tests.support import TracksTestCase, from_now
from tracks.upkeep import start_due


class StartRuleTests(TracksTestCase):
    """An item starts by itself when it has not started, its type has stages, it sits in the horizon its
    `start_in` names, nothing it waits for is open and its `not_before` has passed."""

    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def stage_of(self, principal, item_id):
        return (await self.get(principal, item_id)).stage

    async def test_an_item_created_ready_in_its_start_horizon_starts_at_once(self):
        andrew, project_id = await self.board()

        made = await self.run_as(andrew, CreateWorkItem, project_id, title='Prorate', type='code', horizon='now')

        self.assertTrue(made['started'])
        item = await self.get(andrew, made['work_item_id'])
        self.assertEqual(item.stage, 'plan')
        [run] = await self.runs(andrew, item.entity_id)
        self.assertEqual((item.run, run.stage, run.stage_name, run.kind, run.attempt, run.hands_over),
                         (run.entity_id, 'plan', 'Plan', 'work', 1, 'document'))
        self.assertIsNotNone(run.started_at)

    async def test_an_item_created_elsewhere_has_not_started(self):
        andrew, project_id = await self.board()

        made = await self.run_as(andrew, CreateWorkItem, project_id, title='Prorate', type='code', horizon='next')

        self.assertFalse(made['started'])
        self.assertEqual(await self.runs(andrew, made['work_item_id']), [])

    async def test_placing_an_item_in_its_start_horizon_starts_it(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code')

        self.assertFalse((await self.place(andrew, item_id, horizon='next'))['started'])
        placed = await self.place(andrew, item_id, horizon='now')

        self.assertTrue(placed['started'])
        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

    async def test_the_horizon_that_starts_an_item_is_the_items_own(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', start_in='next')
        self.assertIsNone(await self.stage_of(andrew, item_id))

        await self.place(andrew, item_id, horizon='next')

        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_an_item_with_no_start_horizon_starts_only_by_hand(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', start_in=None)

        for horizon in ('next', 'now'):
            await self.place(andrew, item_id, horizon=horizon)
        await self.update(andrew, item_id, title='Still waiting')
        self.assertIsNone(await self.stage_of(andrew, item_id))
        await self.start(andrew, item_id)

        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_an_item_whose_type_has_no_stages_never_starts(self):
        andrew, project_id = await self.board()

        item_id = await self.item(andrew, project_id, 'Fix typo', 'task', horizon='now', start_in='now')
        await self.place(andrew, item_id, horizon='next')
        await self.place(andrew, item_id, horizon='now')

        self.assertEqual(await self.progress(andrew, item_id), (None, False))
        self.assertEqual(await self.runs(andrew, item_id), [])

    async def test_setting_the_start_horizon_to_where_the_item_sits_starts_it(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='next')

        updated = await self.update(andrew, item_id, start_in='next')

        self.assertTrue(updated['started'])
        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_giving_an_item_a_type_with_stages_starts_it_when_it_is_ready(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'task', horizon='now', start_in='now')

        await self.update(andrew, item_id, type='code')

        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_an_item_does_not_start_while_something_it_waits_for_is_open(self):
        andrew, project_id = await self.board()
        first = await self.item(andrew, project_id, 'Schema', 'task')
        second = await self.item(andrew, project_id, 'Migration', 'task')

        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[first, second])
        await self.complete(andrew, first)

        self.assertIsNone(await self.stage_of(andrew, item_id))

    async def test_an_item_starts_when_the_last_thing_it_waits_for_is_done(self):
        andrew, project_id = await self.board()
        first = await self.item(andrew, project_id, 'Schema', 'task')
        second = await self.item(andrew, project_id, 'Migration', 'task')
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[first, second])

        await self.complete(andrew, first)
        await self.complete(andrew, second)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))
        self.assertEqual(len(await self.runs(andrew, item_id)), 1)

    async def test_an_item_created_waiting_for_done_items_starts_at_once(self):
        andrew, project_id = await self.board()
        first = await self.item(andrew, project_id, 'Schema', 'task')
        await self.complete(andrew, first)

        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[first])

        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_finishing_a_blocker_starts_only_the_items_whose_whole_rule_holds(self):
        andrew, project_id = await self.board()
        blocker = await self.item(andrew, project_id, 'Schema', 'task')
        ready = await self.item(andrew, project_id, 'Ready', 'code', horizon='now', waits_for=[blocker])
        elsewhere = await self.item(andrew, project_id, 'Elsewhere', 'code', horizon='next', waits_for=[blocker])
        by_hand = await self.item(andrew, project_id, 'By hand', 'code', horizon='now', start_in=None, waits_for=[blocker])
        held = await self.item(andrew, project_id, 'Held', 'code', horizon='now', waits_for=[blocker],
                               not_before=from_now(hours=1))
        stageless = await self.item(andrew, project_id, 'Stageless', 'task', horizon='now', start_in='now', waits_for=[blocker])
        unrelated = await self.item(andrew, project_id, 'Unrelated', 'code', horizon='next')

        await self.complete(andrew, blocker)

        self.assertEqual(await self.stage_of(andrew, ready), 'plan')
        for item_id in (elsewhere, by_hand, held, stageless, unrelated):
            self.assertIsNone(await self.stage_of(andrew, item_id), item_id)

    async def test_a_blocker_that_finishes_its_last_stage_starts_what_waited_for_it(self):
        andrew, project_id, agent_id, blocker = await self.code_task()
        waiting = await self.item(andrew, project_id, 'Refunds', 'code', horizon='now', waits_for=[blocker])
        await self.submit(andrew, blocker, 'Plan')
        await self.decide(andrew, blocker)
        await self.submit(andrew, blocker, 'https://example.com/pull/1')
        self.assertIsNone(await self.stage_of(andrew, waiting))

        self.assertTrue((await self.decide(andrew, blocker))['done'])

        self.assertEqual(await self.stage_of(andrew, waiting), 'plan')

    async def test_a_chain_starts_one_link_at_a_time(self):
        andrew, project_id = await self.board()
        a = await self.item(andrew, project_id, 'A', 'task')
        b = await self.item(andrew, project_id, 'B', 'code', horizon='now', waits_for=[a])
        c = await self.item(andrew, project_id, 'C', 'code', horizon='now', waits_for=[b])

        await self.complete(andrew, a)
        self.assertEqual((await self.stage_of(andrew, b), await self.stage_of(andrew, c)), ('plan', None))
        await self.complete(andrew, b)

        self.assertEqual(await self.stage_of(andrew, c), 'plan')

    async def test_what_an_editor_finishes_starts_the_owners_waiting_item(self):
        andrew, carl, _, project_id = await self.team()
        blocker = await self.item(andrew, project_id, 'Schema', 'task')
        waiting = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[blocker])

        await self.complete(carl, blocker)

        [run] = await self.runs(andrew, waiting)
        self.assertEqual((run.stage, run.doer), ('plan', andrew.principal_entity_id))

    async def test_removing_the_last_open_blocker_from_waits_for_starts_the_item(self):
        andrew, project_id = await self.board()
        blocker = await self.item(andrew, project_id, 'Schema', 'task')
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[blocker])

        await self.update(andrew, item_id, waits_for=[])

        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_reopening_a_blocker_does_not_stop_what_it_started(self):
        andrew, project_id = await self.board()
        blocker = await self.item(andrew, project_id, 'Schema', 'task')
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[blocker])
        await self.complete(andrew, blocker)

        await self.reopen(andrew, blocker)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

    async def test_a_deleted_blocker_no_longer_blocks_the_next_time_the_rule_is_checked(self):
        andrew, project_id = await self.board()
        blocker = await self.item(andrew, project_id, 'Schema', 'task')
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', waits_for=[blocker])

        await self.delete(andrew, blocker)
        self.assertIsNone(await self.stage_of(andrew, item_id))
        started = await self.start(andrew, item_id, when_ready=True)

        self.assertTrue(started['started'])

    async def test_an_item_does_not_start_before_its_not_before(self):
        andrew, project_id = await self.board()

        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', not_before=from_now(hours=1))
        await self.place(andrew, item_id, horizon='next')
        await self.place(andrew, item_id, horizon='now')

        self.assertIsNone(await self.stage_of(andrew, item_id))

    async def test_an_item_whose_not_before_has_passed_starts_like_any_other(self):
        andrew, project_id = await self.board()

        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', not_before=from_now(minutes=-1))

        self.assertEqual(await self.stage_of(andrew, item_id), 'plan')

    async def test_clearing_or_passing_not_before_in_an_update_starts_the_item(self):
        andrew, project_id = await self.board()
        cleared = await self.item(andrew, project_id, 'A', 'code', horizon='now', not_before=from_now(hours=1))
        moved = await self.item(andrew, project_id, 'B', 'code', horizon='now', not_before=from_now(hours=1))

        await self.update(andrew, cleared, not_before=None)
        await self.update(andrew, moved, not_before=from_now(minutes=-1))

        self.assertEqual((await self.stage_of(andrew, cleared), await self.stage_of(andrew, moved)), ('plan', 'plan'))

    async def test_a_done_item_does_not_start(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code')
        await self.complete(andrew, item_id)

        placed = await self.place(andrew, item_id, horizon='now')

        self.assertFalse(placed['started'])
        self.assertEqual(await self.progress(andrew, item_id), (None, True))

    async def test_an_item_in_a_stage_is_not_started_again(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        await self.submit(andrew, item_id, 'Plan')

        await self.place(andrew, item_id, horizon='next')
        await self.place(andrew, item_id, horizon='now')
        await self.update(andrew, item_id, title='Renamed')

        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))
        self.assertEqual(len(await self.runs(andrew, item_id)), 2)

    async def test_leaving_the_start_horizon_does_not_stop_a_started_item(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        await self.place(andrew, item_id, horizon='later')

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))


class StartByHandTests(TracksTestCase):
    async def waiting(self, **fields):
        """Andrew's code task that its own rule does not start: it sits in Later."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        return andrew, project_id, await self.item(andrew, project_id, 'Prorate', 'code', **fields)

    async def test_starting_by_hand_ignores_the_horizon_the_blockers_and_not_before(self):
        andrew, project_id, blocker = await self.waiting()
        item_id = await self.item(andrew, project_id, 'Refunds', 'code', horizon='later', start_in=None,
                                  waits_for=[blocker], not_before=from_now(days=3))

        started = await self.start(andrew, item_id)

        item = await self.get(andrew, item_id)
        self.assertEqual((started['stage'], started['started'], started['run_id']), ('plan', True, item.run))
        self.assertEqual((item.stage, item.horizon), ('plan', 'later'))

    async def test_an_item_of_a_type_without_stages_has_nothing_to_start(self):
        andrew, project_id, _ = await self.waiting()
        item_id = await self.item(andrew, project_id, 'Fix typo', 'task')

        with self.assertRaises(InvalidRequest):
            await self.start(andrew, item_id)

        self.assertEqual(await self.progress(andrew, item_id), (None, False))

    async def test_an_item_that_has_started_is_not_started_again(self):
        andrew, project_id, item_id = await self.waiting()
        await self.start(andrew, item_id)

        with self.assertRaises(Conflict):
            await self.start(andrew, item_id)

        self.assertEqual(len(await self.runs(andrew, item_id)), 1)

    async def test_a_done_item_is_reopened_before_it_is_started(self):
        andrew, project_id, item_id = await self.waiting()
        await self.complete(andrew, item_id)

        with self.assertRaises(Conflict):
            await self.start(andrew, item_id)
        await self.reopen(andrew, item_id)
        await self.start(andrew, item_id)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

    async def test_when_ready_leaves_an_item_its_rule_does_not_start(self):
        andrew, project_id, blocker = await self.waiting()
        elsewhere = await self.item(andrew, project_id, 'Elsewhere', 'code', horizon='next')
        blocked = await self.item(andrew, project_id, 'Blocked', 'code', horizon='now', waits_for=[blocker])
        held = await self.item(andrew, project_id, 'Held', 'code', horizon='now', not_before=from_now(hours=1))
        by_hand = await self.item(andrew, project_id, 'By hand', 'code', horizon='now', start_in=None)
        stageless = await self.item(andrew, project_id, 'Stageless', 'task', horizon='now', start_in='now')

        for item_id in (elsewhere, blocked, held, by_hand, stageless):
            version = (await self.get(andrew, item_id)).version
            result = await self.start(andrew, item_id, when_ready=True)
            self.assertEqual((result['started'], result['stage']), (False, None), item_id)
            self.assertEqual((await self.get(andrew, item_id)).version, version)

    async def test_when_ready_on_a_started_or_done_item_changes_nothing(self):
        andrew, project_id, done = await self.waiting()
        await self.complete(andrew, done)
        started = await self.item(andrew, project_id, 'Refunds', 'code', horizon='now')

        self.assertFalse((await self.start(andrew, done, when_ready=True))['started'])
        self.assertEqual((await self.start(andrew, started, when_ready=True))['stage'], 'plan')

        self.assertEqual(len(await self.runs(andrew, started)), 1)
        self.assertEqual(await self.progress(andrew, done), (None, True))

    async def test_the_first_stage_falls_to_the_agent_or_to_the_owner_without_one(self):
        andrew, project_id, agent_id = await self.with_agent()
        with_agent = await self.item(andrew, project_id, 'A', 'code', horizon='now', agent=agent_id)
        without = await self.item(andrew, project_id, 'B', 'code', horizon='now')

        [by_agent], [by_owner] = await self.runs(andrew, with_agent), await self.runs(andrew, without)

        self.assertEqual((by_agent.doer, by_owner.doer), (agent_id, andrew.principal_entity_id))


class UpkeepTests(TracksTestCase):
    async def held(self, **fields):
        """Andrew's code task in Now, held back for an hour."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        fields = {'horizon': 'now', 'not_before': from_now(hours=1), **fields}
        return andrew, project_id, await self.item(andrew, project_id, 'Retry payments', 'code', **fields)

    async def soon(self, andrew, project_id, title='Due', **fields):
        """A code task whose `not_before` passes within the second; the caller waits for it."""
        return await self.item(andrew, project_id, title, 'code', not_before=from_now(seconds=1),
                               **{'horizon': 'now', **fields})

    async def test_upkeep_leaves_an_item_whose_moment_has_not_come(self):
        andrew, project_id, item_id = await self.held()

        self.assertEqual(await start_due(), 0)

        self.assertEqual(await self.progress(andrew, item_id), (None, False))

    async def test_upkeep_starts_an_item_once_its_moment_has_passed(self):
        andrew, project_id, _ = await self.held()
        item_id = await self.soon(andrew, project_id)
        self.assertEqual(await self.progress(andrew, item_id), (None, False))
        await asyncio.sleep(1.1)

        self.assertEqual(await start_due(), 1)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))
        [run] = await self.runs(andrew, item_id)
        self.assertEqual(run.doer, andrew.principal_entity_id)
        self.assertEqual(await start_due(), 0)

    async def test_upkeep_starts_only_what_the_rest_of_the_rule_allows(self):
        andrew, project_id, blocker = await self.held()
        elsewhere = await self.soon(andrew, project_id, 'Elsewhere', horizon='next')
        blocked = await self.soon(andrew, project_id, 'Blocked', waits_for=[blocker])
        by_hand = await self.soon(andrew, project_id, 'By hand', start_in=None)
        stageless = await self.item(andrew, project_id, 'Stageless', 'task', horizon='now', start_in='now',
                                    not_before=from_now(seconds=1))
        done = await self.soon(andrew, project_id, 'Done')
        await self.complete(andrew, done)
        await asyncio.sleep(1.1)

        self.assertEqual(await start_due(), 0)

        for item_id in (elsewhere, blocked, by_hand, stageless):
            self.assertEqual(await self.progress(andrew, item_id), (None, False), item_id)
        self.assertEqual(await self.progress(andrew, done), (None, True))

    async def test_upkeep_starts_due_items_in_every_project(self):
        andrew, project_id, _ = await self.held()
        carl = await self.create_user('carl')
        other = await self.project(carl, 'Growth')
        mine = await self.soon(andrew, project_id)
        theirs = await self.soon(carl, other)
        await asyncio.sleep(1.1)

        self.assertEqual(await start_due(), 2)

        self.assertEqual(await self.progress(andrew, mine), ('plan', False))
        self.assertEqual(await self.progress(carl, theirs), ('plan', False))

    async def test_upkeep_starts_an_item_as_its_owner_so_one_whose_owner_lost_the_project_waits(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Due', 'code', horizon='now', owned_by=carl.principal_entity_id,
                                  not_before=from_now(seconds=1))
        await self.api.revoke(andrew, project_id, carl.principal_entity_id)
        await asyncio.sleep(1.1)

        self.assertEqual(await start_due(), 0)
        self.assertEqual(await self.progress(andrew, item_id), (None, False))
        await self.update(andrew, item_id, owned_by=andrew.principal_entity_id)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))
