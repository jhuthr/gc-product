import asyncio

from graphcore.public.errors import Conflict, InvalidRequest

from tracks.entities import StageRun, WorkItem
from tracks.strategies import CreateWorkItem, SetLink, UpdateWorkItem
from tracks.tests.support import REFUSED, REMOTE, TracksTestCase, from_now


class WorkItemTests(TracksTestCase):
    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def test_a_new_item_is_its_creators_in_the_intake_and_has_not_started(self):
        andrew, project_id = await self.board()

        item_id = await self.item(andrew, project_id, '  Render invoices as PDF  ')

        item = await self.get(andrew, item_id)
        self.assertEqual((item.title, item.type, item.horizon, item.owned_by, item.parent_id),
                         ('Render invoices as PDF', 'task', 'intake', andrew.principal_entity_id, project_id))
        self.assertEqual((item.description, item.labels, item.waits_for, item.agent, item.parent_item, item.not_before),
                         ('', [], [], None, None, None))
        self.assertEqual((item.stage, item.run, item.done_at), (None, None, None))
        self.assertIsNotNone(item.opened_at)

    async def test_a_new_item_takes_its_types_start_in_unless_the_request_names_one(self):
        andrew, project_id = await self.board()

        task = await self.item(andrew, project_id, 'A', 'task')
        code = await self.item(andrew, project_id, 'B', 'code')
        given = await self.item(andrew, project_id, 'C', 'code', start_in='next')
        by_hand = await self.item(andrew, project_id, 'D', 'code', start_in=None)

        self.assertEqual([(await self.get(andrew, i)).start_in for i in (task, code, given, by_hand)],
                         [None, 'now', 'next', None])

    async def test_a_new_item_goes_last_on_the_board(self):
        andrew, project_id = await self.board()

        for title in 'ABC':
            await self.item(andrew, project_id, title)

        self.assertEqual(await self.order(andrew, project_id, 'intake'), ['A', 'B', 'C'])

    async def test_items_are_numbered_from_one_in_each_project(self):
        andrew, project_id = await self.board()
        other = await self.project(andrew, 'Growth')

        made = [await self.run_as(andrew, CreateWorkItem, project_id, title=t, type='task') for t in 'AB']
        elsewhere = await self.run_as(andrew, CreateWorkItem, other, title='C', type='task')

        self.assertEqual([(m['number'], m['label']) for m in made], [(1, 'BILL-1'), (2, 'BILL-2')])
        self.assertEqual((elsewhere['number'], elsewhere['label']), (1, 'GROW-1'))
        self.assertEqual((await self.get(andrew, made[1]['work_item_id'])).number, 2)

    async def test_creating_an_item_does_not_write_the_project(self):
        andrew, project_id = await self.board()
        version = (await self.get(andrew, project_id)).version

        for title in 'AB':
            await self.item(andrew, project_id, title)

        self.assertEqual((await self.get(andrew, project_id)).version, version)

    async def test_a_deleted_items_number_is_not_reused(self):
        andrew, project_id = await self.board()
        await self.item(andrew, project_id, 'A')
        await self.delete(andrew, await self.item(andrew, project_id, 'B'))

        third = await self.item(andrew, project_id, 'C')

        self.assertEqual((await self.get(andrew, third)).number, 3)

    async def test_a_refused_create_takes_no_number(self):
        andrew, project_id = await self.board()

        with self.assertRaises(InvalidRequest):
            await self.item(andrew, project_id, type='saga')
        item_id = await self.item(andrew, project_id)

        self.assertEqual((await self.get(andrew, item_id)).number, 1)

    async def test_items_created_at_the_same_moment_never_share_a_number(self):
        andrew, carl, _, project_id = await self.team()

        await asyncio.gather(*[self.item(who, project_id, f'Item {n}')
                               for n, who in enumerate((andrew, carl, andrew, carl, andrew, carl))])

        numbers = sorted(item.number for item in await self.listed(andrew, WorkItem, parent_id=project_id))
        self.assertEqual(numbers, [1, 2, 3, 4, 5, 6])
        self.assertEqual((await self.item(carl, project_id, 'Next')) and
                         (await self.get(andrew, await self.item(andrew, project_id, 'Then'))).number, 8)

    async def test_an_item_is_created_only_in_a_project(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)
        view_id = await self.view(andrew, project_id)

        for target in (item_id, view_id, None):
            with self.assertRaises(REFUSED, msg=target):
                await self.item(andrew, target, 'Inside')

        self.assertEqual(len(await self.listed(andrew, WorkItem)), 1)

    async def test_the_type_and_the_horizon_must_be_the_projects(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)

        with self.assertRaises(InvalidRequest) as refused:
            await self.item(andrew, project_id, type='saga')
        self.assertEqual(refused.exception.details.get('unknown'), ['saga'])
        self.assertIn('epic', refused.exception.details.get('known'))
        with self.assertRaises(InvalidRequest) as refused:
            await self.item(andrew, project_id, horizon='someday')
        self.assertEqual(refused.exception.details.get('known'), ['intake', 'now', 'next', 'later'])
        for fields in ({'type': 'saga'}, {'start_in': 'someday'}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.update(andrew, item_id, **fields)
        with self.assertRaises(InvalidRequest):
            await self.item(andrew, project_id, start_in='someday')

        self.assertEqual(len(await self.listed(andrew, WorkItem, parent_id=project_id)), 1)

    async def test_a_title_and_a_type_are_required_and_no_other_field_is_known(self):
        andrew, project_id = await self.board()

        for fields in ({'type': 'task'}, {'title': '', 'type': 'task'}, {'title': '  ', 'type': 'task'},
                       {'title': 'x' * 256, 'type': 'task'}, {'title': 'ok'},
                       {'title': 'ok', 'type': 'task', 'status': 'started'},
                       {'title': 'ok', 'type': 'task', 'stage': 'plan'}, {'title': 'ok', 'type': 'task', 'number': 7}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, CreateWorkItem, project_id, **fields)

    async def test_progress_is_not_set_through_an_update(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, type='code')

        for fields in ({'stage': 'build'}, {'done_at': from_now()}, {'horizon': 'now'}, {'number': 9},
                       {'run': item_id}, {}, {'base_version': 1}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, UpdateWorkItem, item_id, **fields)

    async def test_labels_are_distinct_trimmed_and_replaced_whole(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, labels=['billing', 'q3'])

        await self.update(andrew, item_id, labels=['urgent'])
        for labels in (['a', 'a'], [''], [' padded '], ['x' * 33], [str(n) for n in range(31)], 'urgent'):
            with self.assertRaises(InvalidRequest, msg=labels):
                await self.update(andrew, item_id, labels=labels)

        self.assertEqual((await self.get(andrew, item_id)).labels, ['urgent'])

    async def test_an_update_sets_only_the_fields_it_names(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, description='As written', labels=['billing'])

        await self.update(andrew, item_id, title=' Invoices as PDF ')
        await self.update(carl, item_id, type='bug')
        await self.update(andrew, item_id, labels=[])

        item = await self.get(andrew, item_id)
        self.assertEqual((item.title, item.type, item.description, item.labels, item.owned_by, item.horizon),
                         ('Invoices as PDF', 'bug', 'As written', [], andrew.principal_entity_id, 'intake'))

    async def test_an_update_returns_the_new_version(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)

        result = await self.update(andrew, item_id, title='Renamed')

        self.assertEqual(result['version'], (await self.get(andrew, item_id)).version)

    async def test_the_owner_is_a_person_the_caller_can_see(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, owned_by=carl.principal_entity_id)
        self.assertEqual((await self.get(andrew, item_id)).owned_by, carl.principal_entity_id)

        for owner in (project_id, item_id, REMOTE, 'gc://nowhere/missing', 'carl', None):
            with self.assertRaises(InvalidRequest, msg=owner):
                await self.update(andrew, item_id, owned_by=owner)
            with self.assertRaises(InvalidRequest, msg=owner):
                await self.item(andrew, project_id, owned_by=owner)
        await self.update(carl, item_id, owned_by=andrew.principal_entity_id)

        self.assertEqual((await self.get(andrew, item_id)).owned_by, andrew.principal_entity_id)

    async def test_the_agent_is_any_entity_the_caller_can_read_or_none(self):
        andrew, project_id, agent_id = await self.with_agent()
        carl = await self.create_user('carl')
        hidden = await self.project(carl, "Carl's")
        item_id = await self.item(andrew, project_id, agent=agent_id)
        self.assertEqual((await self.get(andrew, item_id)).agent, agent_id)

        for agent in (hidden, REMOTE, 'atlas'):
            with self.assertRaises(InvalidRequest, msg=agent):
                await self.update(andrew, item_id, agent=agent)
        self.assertEqual((await self.get(andrew, item_id)).agent, agent_id)
        await self.update(andrew, item_id, agent=None)

        self.assertIsNone((await self.get(andrew, item_id)).agent)

    async def test_not_before_is_a_moment_or_nothing(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, not_before='2031-05-01T09:00:00+02:00')
        self.assertEqual((await self.get(andrew, item_id)).not_before.isoformat(), '2031-05-01T07:00:00+00:00')

        for moment in ('tomorrow', '2031-05-01', 17):
            with self.assertRaises(InvalidRequest, msg=moment):
                await self.update(andrew, item_id, not_before=moment)
        await self.update(andrew, item_id, not_before=None)

        self.assertIsNone((await self.get(andrew, item_id)).not_before)

    async def test_the_type_changes_while_the_item_is_not_in_a_stage(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code')

        await self.update(andrew, item_id, type='bug')

        item = await self.get(andrew, item_id)
        self.assertEqual((item.type, item.start_in), ('bug', 'now'))

    async def test_the_type_does_not_change_while_the_item_is_in_a_stage(self):
        andrew, project_id, _, item_id = await self.code_task()

        with self.assertRaises(Conflict):
            await self.update(andrew, item_id, type='task')
        await self.update(andrew, item_id, type='code', title='Same type named again')

        self.assertEqual((await self.get(andrew, item_id)).type, 'code')

    async def test_an_item_marked_done_part_way_keeps_its_type_until_it_leaves_the_stage(self):
        andrew, project_id, _, item_id = await self.code_task()
        await self.complete(andrew, item_id)

        with self.assertRaises(Conflict):
            await self.update(andrew, item_id, type='task')

        self.assertEqual((await self.get(andrew, item_id)).type, 'code')

    async def test_an_item_that_finished_its_stages_changes_type(self):
        andrew, project_id = await self.board()
        await self.work_item_type(andrew, project_id, 'chore', 'Chore', stages=[{'name': 'Do'}])
        item_id = await self.item(andrew, project_id, 'Rotate keys', 'chore')
        await self.start(andrew, item_id)
        await self.submit(andrew, item_id)

        await self.update(andrew, item_id, type='task')

        item = await self.get(andrew, item_id)
        self.assertEqual((item.type, item.stage, item.done_at is not None), ('task', None, True))

    async def test_replacing_the_description_needs_the_version_it_was_read_at(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, description='Visa only.')
        version = (await self.get(andrew, item_id)).version

        with self.assertRaises(InvalidRequest):
            await self.update(andrew, item_id, description='Visa and Amex.')
        await self.update(andrew, item_id, description='Visa and Mastercard.', base_version=version)

        self.assertEqual((await self.get(andrew, item_id)).description, 'Visa and Mastercard.')

    async def test_a_description_written_against_a_stale_version_is_refused_with_the_current_one(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, description='Visa only.')
        read = (await self.get(andrew, item_id)).version
        await self.update(carl, item_id, description='Visa and Mastercard.', base_version=read)

        with self.assertRaises(Conflict) as refused:
            await self.update(andrew, item_id, description='Visa and Amex.', base_version=read)

        item = await self.get(andrew, item_id)
        self.assertEqual(refused.exception.details.get('version'), item.version)
        self.assertEqual(item.description, 'Visa and Mastercard.')

    async def test_any_update_that_names_a_stale_version_is_refused(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)
        read = (await self.get(andrew, item_id)).version
        await self.update(andrew, item_id, labels=['q3'])

        with self.assertRaises(Conflict):
            await self.update(andrew, item_id, title='Renamed', base_version=read)
        await self.update(andrew, item_id, title='Renamed')

        self.assertEqual((await self.get(andrew, item_id)).title, 'Renamed')

    async def test_an_item_is_not_moved_to_another_project(self):
        andrew, project_id = await self.board()
        other = await self.project(andrew, 'Growth')
        item_id = await self.item(andrew, project_id)

        with self.assertRaises(REFUSED):
            await self.reparent(andrew, item_id, other)

        self.assertEqual((await self.get(andrew, item_id)).parent_id, project_id)

    async def test_deleting_an_item_deletes_its_runs_and_its_threads(self):
        andrew, project_id, _, item_id = await self.code_task()
        run_id = (await self.get(andrew, item_id)).run
        thread_id = await self.comment(andrew, item_id)

        await self.delete(andrew, item_id)

        for entity_id in (item_id, run_id, thread_id):
            self.assertTrue(await self.gone(andrew, entity_id))
        self.assertEqual(await self.listed(andrew, StageRun), [])


class HierarchyTests(TracksTestCase):
    async def family(self):
        """Andrew's project with an epic, a feature under it and a task under that."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        epic = await self.item(andrew, project_id, 'Checkout', 'epic')
        feature = await self.item(andrew, project_id, 'Payments', 'feature', parent_item=epic)
        task = await self.item(andrew, project_id, 'Card form', 'task', parent_item=feature)
        return andrew, project_id, epic, feature, task

    async def test_an_item_under_another_still_sits_directly_in_the_project(self):
        andrew, project_id, epic, feature, task = await self.family()

        for item_id, above in ((epic, None), (feature, epic), (task, feature)):
            item = await self.get(andrew, item_id)
            self.assertEqual((item.parent_id, item.parent_item), (project_id, above))

    async def test_any_type_goes_under_any_type(self):
        andrew, project_id, epic, feature, task = await self.family()

        upside_down = await self.item(andrew, project_id, 'An epic under a task', 'epic', parent_item=task)

        self.assertEqual((await self.get(andrew, upside_down)).parent_item, task)

    async def test_an_item_is_put_under_another_and_taken_out_again(self):
        andrew, project_id, epic, feature, task = await self.family()

        await self.update(andrew, task, parent_item=epic)
        self.assertEqual((await self.get(andrew, task)).parent_item, epic)
        await self.update(andrew, task, parent_item=None)

        self.assertIsNone((await self.get(andrew, task)).parent_item)

    async def test_an_item_does_not_go_under_itself_or_under_an_item_inside_it(self):
        andrew, project_id, epic, feature, task = await self.family()

        for item_id, above in ((epic, epic), (epic, feature), (epic, task), (feature, task)):
            with self.assertRaises(InvalidRequest, msg=(item_id, above)):
                await self.update(andrew, item_id, parent_item=above)

        self.assertIsNone((await self.get(andrew, epic)).parent_item)

    async def test_the_item_above_is_a_work_item_of_the_same_project(self):
        andrew, project_id, epic, feature, task = await self.family()
        other = await self.project(andrew, 'Growth')
        elsewhere = await self.item(andrew, other, 'Elsewhere', 'epic')
        thread = await self.comment(andrew, epic)

        for above in (elsewhere, project_id, thread, REMOTE, 'gc://nowhere/missing'):
            with self.assertRaises(InvalidRequest, msg=above):
                await self.update(andrew, task, parent_item=above)
            with self.assertRaises(InvalidRequest, msg=above):
                await self.item(andrew, project_id, parent_item=above)

        self.assertEqual((await self.get(andrew, task)).parent_item, feature)

    async def test_deleting_an_item_deletes_the_items_under_it_at_any_depth(self):
        andrew, project_id, epic, feature, task = await self.family()
        beside = await self.item(andrew, project_id, 'Beside')

        await self.delete(andrew, epic)

        for item_id in (epic, feature, task):
            self.assertTrue(await self.gone(andrew, item_id))
        self.assertFalse(await self.gone(andrew, beside))

    async def test_deleting_an_item_leaves_the_item_above_it(self):
        andrew, project_id, epic, feature, task = await self.family()

        await self.delete(andrew, task)

        self.assertFalse(await self.gone(andrew, feature))
        self.assertFalse(await self.gone(andrew, epic))


class WaitsForTests(TracksTestCase):
    async def chain(self):
        """Andrew's project with three tasks: C waits for B, B waits for A."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        a = await self.item(andrew, project_id, 'A')
        b = await self.item(andrew, project_id, 'B', waits_for=[a])
        c = await self.item(andrew, project_id, 'C', waits_for=[b])
        return andrew, project_id, a, b, c

    async def test_waits_for_is_replaced_whole(self):
        andrew, project_id, a, b, c = await self.chain()

        await self.update(andrew, c, waits_for=[a])
        self.assertEqual((await self.get(andrew, c)).waits_for, [a])
        await self.update(andrew, c, waits_for=[])

        self.assertEqual((await self.get(andrew, c)).waits_for, [])

    async def test_an_item_does_not_wait_for_itself_or_for_an_item_that_waits_for_it(self):
        andrew, project_id, a, b, c = await self.chain()

        for item_id, waits_for in ((a, [a]), (a, [b]), (a, [c]), (b, [c])):
            with self.assertRaises(InvalidRequest, msg=(item_id, waits_for)):
                await self.update(andrew, item_id, waits_for=waits_for)

        self.assertEqual((await self.get(andrew, a)).waits_for, [])

    async def test_two_items_wait_for_the_same_one(self):
        andrew, project_id, a, b, c = await self.chain()

        await self.update(andrew, c, waits_for=[a, b])

        self.assertEqual((await self.get(andrew, c)).waits_for, [a, b])

    async def test_what_an_item_waits_for_is_a_work_item_of_the_same_project_named_once(self):
        andrew, project_id, a, b, c = await self.chain()
        other = await self.project(andrew, 'Growth')
        elsewhere = await self.item(andrew, other, 'Elsewhere')

        for waits_for in ([elsewhere], [project_id], [a, REMOTE], ['gc://nowhere/missing'], [a, a], a):
            with self.assertRaises(InvalidRequest, msg=waits_for):
                await self.update(andrew, c, waits_for=waits_for)
            with self.assertRaises(InvalidRequest, msg=waits_for):
                await self.item(andrew, project_id, waits_for=waits_for)

        self.assertEqual((await self.get(andrew, c)).waits_for, [b])

    async def test_deleting_an_item_leaves_what_waited_for_it(self):
        andrew, project_id, a, b, c = await self.chain()

        await self.delete(andrew, a)

        self.assertFalse(await self.gone(andrew, b))
        self.assertEqual((await self.get(andrew, b)).waits_for, [a])

    # --- links -----------------------------------------------------------------------------------------

    async def test_an_item_links_to_an_entity_that_lives_elsewhere_by_a_key(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        elsewhere = await self.project(carl, 'Specs')                     # Carl's own; it stays where it is

        await self.run_as(carl, SetLink, item_id, key='design_doc', entity_id=elsewhere)

        item = await self.get(andrew, item_id)
        self.assertEqual(item.links, {'design_doc': elsewhere})
        self.assertIn(elsewhere, item.reference_ids)                     # found from the entity it names
        self.assertEqual((await self.get(carl, elsewhere)).parent_id, None)

    async def test_setting_a_key_again_replaces_it_and_null_removes_it(self):
        andrew, _, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        first, second = await self.project(andrew, 'One'), await self.project(andrew, 'Two')
        await self.run_as(andrew, SetLink, item_id, key='design_doc', entity_id=first)
        await self.run_as(andrew, SetLink, item_id, key='spec', entity_id=first)

        await self.run_as(andrew, SetLink, item_id, key='design_doc', entity_id=second)
        await self.run_as(andrew, SetLink, item_id, key='spec', entity_id=None)

        self.assertEqual((await self.get(andrew, item_id)).links, {'design_doc': second})

    async def test_a_link_is_to_something_the_linker_can_read_and_never_to_the_item_itself(self):
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        private = await self.project(andrew, 'Only Andrew')

        with self.assertRaises(InvalidRequest):
            await self.run_as(carl, SetLink, item_id, key='spec', entity_id=private)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, SetLink, item_id, key='spec', entity_id=item_id)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, SetLink, item_id, key='Not a key', entity_id=private)
        with self.assertRaises(REFUSED):                                 # a viewer changes nothing
            await self.run_as(dana, SetLink, item_id, key='spec', entity_id=project_id)
        self.assertEqual((await self.get(andrew, item_id)).links, {})

    async def test_someone_who_cannot_read_the_linked_entity_still_reads_the_item_and_the_key(self):
        andrew, _, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        private = await self.project(andrew, 'Only Andrew')
        await self.run_as(andrew, SetLink, item_id, key='design_doc', entity_id=private)

        self.assertEqual((await self.get(dana, item_id)).links, {'design_doc': private})
        self.assertIn('you cannot read it', (await self.open_place(dana, item_id)).text)
        self.assertIn('Only Andrew', (await self.open_place(andrew, item_id)).text)
