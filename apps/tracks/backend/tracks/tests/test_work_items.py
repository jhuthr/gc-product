from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.strategies import CreateEntity, ReorderChild, SetAttributes

from tracks.entities import WorkItem
from tracks.strategies import CreateWorkItem, UpdateWorkItem
from tracks.tests.support import REFUSED, REMOTE, TracksTestCase

STACK = 'gc://stacks/3fA9'


class WorkItemTests(TracksTestCase):
    async def test_an_item_starts_not_started_last_among_its_siblings(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        first = await self.item(andrew, project_id, '  Review inbox  ')
        second = await self.item(andrew, project_id, 'Boards')

        item = await self.get_entity(andrew, first)
        self.assertEqual((item.title, item.type, item.status, item.description), ('Review inbox', 'epic', 'not_started', ''))
        self.assertEqual((item.assignee, item.fields, item.refs), (None, {}, []))
        self.assertEqual(item.parent_id, project_id)
        self.assertLess(item.sibling_position, (await self.get_entity(andrew, second)).sibling_position)

    async def test_items_nest_to_any_depth_under_any_type(self):
        andrew, _, _, _, story_id = await self.story()

        task_id = await self.item(andrew, story_id, 'Query', 'task')
        epic_id = await self.item(andrew, task_id, 'An epic under a task', 'epic')

        self.assertEqual((await self.get_entity(andrew, epic_id)).parent_id, task_id)

    async def test_an_item_is_created_only_in_a_project_or_an_item(self):
        andrew, project_id, _, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        board_id = await self.board(andrew, project_id)

        for target in (artifact_id, board_id, None):
            with self.assertRaises(REFUSED):
                await self.item(andrew, target)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(project_id, WorkItem.get_entity_type_id()))

    async def test_type_and_status_must_resolve_in_the_project(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        with self.assertRaises(InvalidRequest) as refused:
            await self.item(andrew, project_id, type='saga')
        self.assertEqual(refused.exception.details.get('unknown'), ['saga'])
        self.assertIn('epic', refused.exception.details.get('known'))
        with self.assertRaises(InvalidRequest):
            await self.item(andrew, project_id, status='doing')
        item_id = await self.item(andrew, project_id)
        with self.assertRaises(InvalidRequest):
            await self.update(andrew, item_id, type='saga')
        with self.assertRaises(InvalidRequest):
            await self.update(andrew, item_id, status='doing')

        self.assertEqual(len(await self.listed(andrew, WorkItem, parent_id=project_id)), 1)

    async def test_a_title_is_required_and_bounded(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        for fields in ({'type': 'epic'}, {'title': '', 'type': 'epic'}, {'title': 'x' * 256, 'type': 'epic'},
                       {'title': 'ok'}, {'title': 'ok', 'type': 'epic', 'priority': 1}):
            with self.assertRaises(InvalidRequest):
                await self.run_as(andrew, CreateWorkItem, project_id, **fields)

    async def test_any_status_follows_any_other(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)

        for status in ('completed', 'not_started', 'blocked', 'started', 'completed'):
            await self.update(andrew, item_id, status=status)
            self.assertEqual((await self.get_entity(andrew, item_id)).status, status)

    async def test_each_call_sets_only_the_fields_it_names(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, description='As written', fields={'estimate': 3})

        await self.update(andrew, item_id, status='started')
        await self.update(carl, item_id, title='Review queue')
        await self.update(andrew, item_id, type='feature')

        item = await self.get_entity(andrew, item_id)
        self.assertEqual((item.title, item.type, item.status, item.description, item.fields),
                         ('Review queue', 'feature', 'started', 'As written', {'estimate': 3}))

    async def test_fields_merge_and_null_removes(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id, fields={'estimate': 3, 'team': 'core', 'gone': None})

        await self.update(andrew, item_id, fields={'estimate': 5, 'team': None, 'risk': 'low'})

        self.assertEqual((await self.get_entity(andrew, item_id)).fields, {'estimate': 5, 'risk': 'low'})

    async def test_a_field_value_is_text_a_number_or_true_or_false(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id, fields={'estimate': 3, 'urgent': True, 'team': 'core'})

        for bad in ({'notes': {'nested': 1}}, {'notes': [1, 2]}, {'': 'blank'}, {'notes': 'x' * 10_001}):
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.update(andrew, item_id, fields=bad)
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.item(andrew, project_id, fields=bad)

        self.assertEqual((await self.get_entity(andrew, item_id)).fields, {'estimate': 3, 'urgent': True, 'team': 'core'})

    async def test_references_are_entity_identifiers_replaced_whole(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        other = await self.item(andrew, project_id, 'Other')
        item_id = await self.item(andrew, project_id, refs=[STACK])

        await self.update(andrew, item_id, refs=[other, 'gc://elsewhere/9Zz'])

        self.assertEqual((await self.get_entity(andrew, item_id)).refs, [other, 'gc://elsewhere/9Zz'])
        for bad in (['https://example.com/doc'], ['not an id'], [STACK, STACK]):
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.update(andrew, item_id, refs=bad)
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.item(andrew, project_id, refs=bad)
        await self.update(andrew, item_id, refs=[])
        self.assertEqual((await self.get_entity(andrew, item_id)).refs, [])

    async def test_an_item_outlives_what_it_refers_to(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        other = await self.item(andrew, project_id, 'Other')
        item_id = await self.item(andrew, project_id, refs=[other])

        await self.delete(andrew, other)

        self.assertEqual((await self.get_entity(andrew, item_id)).refs, [other])

    async def test_a_reference_grants_no_access_and_writes_nothing_on_its_target(self):
        andrew, stranger = await self.create_user('andrew'), await self.create_user('stranger')
        private = await self.item(andrew, await self.project(andrew, 'Private'))
        before = (await self.get_entity(andrew, private)).version
        theirs = await self.project(stranger, 'Theirs')

        item_id = await self.item(stranger, theirs, refs=[private])

        self.assertEqual((await self.get_entity(stranger, item_id)).refs, [private])
        self.assertTrue(await self.gone(stranger, private))
        self.assertEqual((await self.get_entity(andrew, private)).version, before)

    async def test_replacing_a_description_needs_the_version_it_was_made_against(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)
        version = (await self.get_entity(andrew, item_id)).version

        with self.assertRaises(InvalidRequest):
            await self.update(andrew, item_id, description='No version')
        new_version = await self.update(andrew, item_id, description='First', base_version=version)

        item = await self.get_entity(andrew, item_id)
        self.assertEqual((item.description, item.version), ('First', new_version))
        self.assertGreater(new_version, version)

    async def test_a_description_is_never_overwritten_from_an_older_version(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        version = (await self.get_entity(andrew, item_id)).version
        current = await self.update(andrew, item_id, description="Andrew's", base_version=version)

        with self.assertRaises(Conflict) as refused:
            await self.update(carl, item_id, description="Carl's", base_version=version)

        self.assertEqual(refused.exception.details.get('version'), current)
        self.assertEqual((await self.get_entity(andrew, item_id)).description, "Andrew's")
        await self.update(carl, item_id, description="Carl's, on Andrew's", base_version=current)

    async def test_a_given_base_version_is_enforced_for_any_field(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)
        version = (await self.get_entity(andrew, item_id)).version
        await self.update(andrew, item_id, status='started')

        with self.assertRaises(Conflict):
            await self.update(andrew, item_id, title='Stale', base_version=version)
        with self.assertRaises(InvalidRequest):
            await self.update(andrew, item_id, base_version=version + 1)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateWorkItem, item_id)

        self.assertEqual((await self.get_entity(andrew, item_id)).title, 'Review inbox')

    async def test_an_item_is_assigned_to_a_person_or_nobody(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, assignee=carl.principal_entity_id)
        self.assertEqual((await self.get_entity(andrew, item_id)).assignee, carl.principal_entity_id)

        await self.update(andrew, item_id, assignee=None)
        self.assertIsNone((await self.get_entity(andrew, item_id)).assignee)

        for not_a_person in (project_id, item_id, 'gc://nowhere/0', REMOTE):
            with self.assertRaises(InvalidRequest, msg=not_a_person):
                await self.update(andrew, item_id, assignee=not_a_person)
        with self.assertRaises(InvalidRequest):
            await self.item(andrew, project_id, assignee=project_id)

    async def test_only_tracks_strategies_write_an_item(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)

        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(item_id, attribute_map={'status': 'nope'}))

    async def test_siblings_reorder(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        ids = [await self.item(andrew, project_id, title) for title in ('One', 'Two', 'Three')]

        await self.run_strategy(andrew, ReorderChild.request_constructor(ids[2], before_child_id=ids[0]))

        ordered = sorted(await self.listed(andrew, WorkItem, parent_id=project_id), key=lambda e: e.sibling_position)
        self.assertEqual([e.title for e in ordered], ['Three', 'One', 'Two'])

    async def test_deleting_an_item_deletes_what_is_under_it(self):
        andrew, _, epic_id, feature_id, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        comment_id = await self.comment(andrew, story_id)

        await self.delete(andrew, feature_id)

        for entity_id in (feature_id, story_id, artifact_id, comment_id):
            self.assertTrue(await self.gone(andrew, entity_id))
        self.assertFalse(await self.gone(andrew, epic_id))


class MoveTests(TracksTestCase):
    async def test_an_item_moves_with_everything_under_it(self):
        andrew, project_id, epic_id, feature_id, story_id = await self.story()
        other_epic = await self.item(andrew, project_id, 'Boards')
        artifact_id = await self.artifact(andrew, story_id)

        await self.move(andrew, feature_id, other_epic)

        self.assertEqual((await self.get_entity(andrew, feature_id)).parent_id, other_epic)
        self.assertEqual((await self.get_entity(andrew, story_id)).parent_id, feature_id)
        self.assertEqual((await self.get_entity(andrew, artifact_id)).parent_id, story_id)

    async def test_an_item_moves_up_to_its_project(self):
        andrew, project_id, _, feature_id, _ = await self.story()

        await self.move(andrew, feature_id, project_id)

        self.assertEqual((await self.get_entity(andrew, feature_id)).parent_id, project_id)

    async def test_an_item_does_not_move_into_itself_or_under_its_own_descendant(self):
        andrew, _, epic_id, _, story_id = await self.story()

        for parent_id in (epic_id, story_id):
            with self.assertRaises(InvalidRequest):
                await self.move(andrew, epic_id, parent_id)
            with self.assertRaises(REFUSED):
                await self.reparent(andrew, epic_id, parent_id)

        self.assertFalse(await self.gone(andrew, story_id))
        self.assertEqual(len((await self.get_entity(andrew, story_id)).ancestor_ids), 3)

    async def test_moving_an_item_to_where_it_is_changes_nothing(self):
        andrew, project_id, epic_id, *_ = await self.story()
        version = (await self.get_entity(andrew, epic_id)).version

        await self.move(andrew, epic_id, project_id)

        self.assertEqual((await self.get_entity(andrew, epic_id)).version, version)

    async def test_an_item_moves_only_into_an_item_or_a_project(self):
        andrew, project_id, epic_id, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        board_id = await self.board(andrew, project_id)
        comment_id = await self.comment(andrew, story_id)

        for parent_id in (artifact_id, board_id, comment_id):
            with self.assertRaises(REFUSED):
                await self.move(andrew, epic_id, parent_id)

    async def test_a_move_to_another_project_keeps_the_item_as_it_is(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')
        await self.status(andrew, project_id)
        await self.work_item_type(andrew, project_id)
        item_id = await self.item(andrew, project_id, 'Try it', 'spike', status='in_qa')
        builtin_id = await self.item(andrew, project_id, 'Plain', 'task', status='blocked')

        await self.move(andrew, item_id, other_id)
        await self.move(andrew, builtin_id, other_id)

        moved = await self.get_entity(andrew, item_id)
        self.assertEqual((moved.parent_id, moved.type, moved.status), (other_id, 'spike', 'in_qa'))
        await self.update(andrew, item_id, title='Still editable')
        await self.update(andrew, builtin_id, status='blocked', type='task')
        with self.assertRaises(InvalidRequest):
            await self.update(andrew, item_id, status='in_qa')
        await self.update(andrew, item_id, status='started', type='task')

    async def test_a_moved_item_has_its_new_projects_access(self):
        andrew, carl, dana, project_id = await self.team()
        private_id = await self.project(andrew, 'Private')
        item_id = await self.item(andrew, project_id)
        self.assertFalse(await self.gone(dana, item_id))

        await self.move(andrew, item_id, private_id)

        self.assertTrue(await self.gone(dana, item_id))
        self.assertTrue(await self.gone(carl, item_id))

    async def test_a_move_needs_create_on_the_new_parent(self):
        andrew, carl, _, project_id = await self.team()
        theirs = await self.project(carl, "Carl's")
        await self.grant(carl, theirs, andrew, 'viewer')
        item_id = await self.item(andrew, project_id)

        with self.assertRaises(REFUSED):
            await self.move(andrew, item_id, theirs)

        self.assertEqual((await self.get_entity(andrew, item_id)).parent_id, project_id)

    async def test_an_artifact_moves_to_another_item_with_its_reviews_and_comments(self):
        andrew, project_id, epic_id, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        review_id = await self.request_review(andrew, artifact_id)
        comment_id = await self.comment(andrew, artifact_id)

        await self.reparent(andrew, artifact_id, epic_id)

        self.assertEqual((await self.get_entity(andrew, artifact_id)).parent_id, epic_id)
        self.assertEqual((await self.get_entity(andrew, review_id)).parent_id, artifact_id)
        self.assertEqual((await self.get_entity(andrew, comment_id)).parent_id, artifact_id)
        with self.assertRaises(REFUSED):
            await self.reparent(andrew, artifact_id, project_id)
