from graphcore.public.errors import Conflict, InvalidRequest

from tracks.entities import TypeColor, WorkItemType
from tracks.strategies import CreateWorkItemType, UpdateWorkItemType
from tracks.tests.support import REFUSED, TracksTestCase

TRY = {'name': 'Try', 'doer': 'owner', 'hands_over': 'document'}
CHECK = {'name': 'Check', 'kind': 'review'}


class WorkItemTypeTests(TracksTestCase):
    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def code(self, andrew, project_id) -> WorkItemType:
        return (await self.types(andrew, project_id))['code']

    async def test_a_type_is_added_with_a_look_stages_and_where_its_items_start(self):
        andrew, project_id = await self.board()

        type_id = await self.work_item_type(andrew, project_id, 'spike', '  Spike ', icon='flask', color='saffron',
                                            stages=[TRY, CHECK, {'name': 'Write up'}], start_in='next')

        kind = await self.get(andrew, type_id)
        self.assertEqual((kind.slug, kind.name, kind.icon, kind.color, kind.start_in, kind.parent_id),
                         ('spike', 'Spike', 'flask', TypeColor.SAFFRON, 'next', project_id))
        self.assertEqual(kind.stages, [
            {'id': 'try', 'name': 'Try', 'kind': 'work', 'doer': 'owner', 'hands_over': 'document'},
            {'id': 'check', 'name': 'Check', 'kind': 'review', 'doer': 'owner', 'hands_over': None},
            {'id': 'write_up', 'name': 'Write up', 'kind': 'work', 'doer': 'agent', 'hands_over': None}])
        await self.item(andrew, project_id, 'Try the new gateway', 'spike')

    async def test_a_type_needs_no_stages_and_then_starts_nothing_by_itself(self):
        andrew, project_id = await self.board()

        type_id = await self.work_item_type(andrew, project_id, 'chore', 'Chore')

        kind = await self.get(andrew, type_id)
        self.assertEqual((kind.stages, kind.start_in, kind.color, kind.icon), ([], None, TypeColor.NONE, ''))

    async def test_a_slug_is_unique_in_its_project_and_free_in_another(self):
        andrew, project_id = await self.board()
        other = await self.project(andrew, 'Growth')
        await self.work_item_type(andrew, project_id, 'spike', 'Spike')

        for slug in ('spike', 'code'):
            with self.assertRaises(Conflict, msg=slug) as refused:
                await self.work_item_type(andrew, project_id, slug, 'Again')
            self.assertEqual(refused.exception.details.get('slug'), slug)
        await self.work_item_type(andrew, other, 'spike', 'Spike')

        self.assertEqual(len(await self.types(andrew, project_id)), 8)

    async def test_a_slug_is_lowercase_and_a_type_is_added_only_to_a_project(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)

        for fields in ({'slug': 'Spike', 'name': 'Spike'}, {'slug': '1st', 'name': 'First'}, {'slug': 'x' * 33, 'name': 'X'},
                       {'slug': 'spike'}, {'name': 'Spike'}, {'slug': 'spike', 'name': ' '},
                       {'slug': 'spike', 'name': 'Spike', 'color': 'pink'}, {'slug': 'spike', 'name': 'Spike', 'level': 3}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, CreateWorkItemType, project_id, **fields)
        for target in (item_id, None):
            with self.assertRaises(REFUSED):
                await self.work_item_type(andrew, target)

    async def test_a_slug_never_changes(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        with self.assertRaises(InvalidRequest):
            await self.update_type(andrew, code.entity_id, slug='change')

        self.assertEqual((await self.get(andrew, code.entity_id)).slug, 'code')

    async def test_an_update_sets_only_the_fields_it_names(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        await self.update_type(andrew, code.entity_id, name=' Change ', color='moss')
        await self.update_type(andrew, code.entity_id, icon='hammer')

        kind = await self.get(andrew, code.entity_id)
        self.assertEqual((kind.name, kind.color, kind.icon, kind.start_in), ('Change', TypeColor.MOSS, 'hammer', 'now'))
        self.assertEqual(kind.stages, code.stages)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateWorkItemType, code.entity_id)

    async def test_start_in_names_a_horizon_of_the_project_or_nothing(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        with self.assertRaises(InvalidRequest) as refused:
            await self.update_type(andrew, code.entity_id, start_in='someday')
        self.assertEqual(refused.exception.details.get('known'), ['intake', 'now', 'next', 'later'])
        with self.assertRaises(InvalidRequest):
            await self.work_item_type(andrew, project_id, start_in='someday')
        await self.update_type(andrew, code.entity_id, start_in='next')
        self.assertEqual((await self.get(andrew, code.entity_id)).start_in, 'next')
        await self.update_type(andrew, code.entity_id, start_in=None)
        self.assertIsNone((await self.get(andrew, code.entity_id)).start_in)

    async def test_changing_where_a_type_starts_leaves_its_existing_items_as_they_are(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='next')

        await self.update_type(andrew, code.entity_id, start_in='next')

        item = await self.get(andrew, item_id)
        self.assertEqual((item.start_in, item.stage), ('now', None))
        later = await self.item(andrew, project_id, 'Refunds', 'code', horizon='next')
        self.assertEqual((await self.get(andrew, later)).stage, 'plan')

    async def test_a_stage_kept_by_id_is_renamed_reordered_and_changed(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        await self.update_type(andrew, code.entity_id, stages=[
            {'id': 'build', 'name': 'Make', 'doer': 'owner'},
            {'id': 'code_review', 'name': 'Look', 'kind': 'review'},
            {'id': 'plan', 'name': 'Plan', 'hands_over': 'pull_request'},
            {'id': 'plan_review', 'name': 'Plan review', 'kind': 'review'}])

        self.assertEqual((await self.get(andrew, code.entity_id)).stages, [
            {'id': 'build', 'name': 'Make', 'kind': 'work', 'doer': 'owner', 'hands_over': None},
            {'id': 'code_review', 'name': 'Look', 'kind': 'review', 'doer': 'owner', 'hands_over': None},
            {'id': 'plan', 'name': 'Plan', 'kind': 'work', 'doer': 'agent', 'hands_over': 'pull_request'},
            {'id': 'plan_review', 'name': 'Plan review', 'kind': 'review', 'doer': 'owner', 'hands_over': None}])

    async def test_a_stage_is_a_work_stage_unless_it_says_it_is_a_review(self):
        andrew, project_id = await self.board()

        type_id = await self.work_item_type(andrew, project_id, stages=[{'name': 'Try'}, {'name': 'Tidy', 'kind': 'work'}, CHECK])

        self.assertEqual([(s['id'], s['kind']) for s in (await self.get(andrew, type_id)).stages],
                         [('try', 'work'), ('tidy', 'work'), ('check', 'review')])

    async def test_a_review_does_not_come_before_the_work_it_reviews(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        for stages in ([CHECK], [CHECK, {'name': 'Try'}], [CHECK, CHECK, {'name': 'Try'}]):
            with self.assertRaises(InvalidRequest, msg=stages):
                await self.work_item_type(andrew, project_id, stages=stages)
            with self.assertRaises(InvalidRequest, msg=stages):
                await self.update_type(andrew, code.entity_id, stages=stages)
        with self.assertRaises(InvalidRequest):
            await self.update_type(andrew, code.entity_id, stages=[s for s in code.stages if s['id'] != 'plan'])

        self.assertEqual((await self.get(andrew, code.entity_id)).stages, code.stages)
        self.assertNotIn('experiment', await self.types(andrew, project_id))

    async def test_a_review_follows_any_work_stage_and_another_review(self):
        andrew, project_id = await self.board()

        type_id = await self.work_item_type(andrew, project_id, stages=[
            {'name': 'Try'}, {'name': 'Write up'}, CHECK, {'name': 'Sign off', 'kind': 'review'}])

        self.assertEqual([s['kind'] for s in (await self.get(andrew, type_id)).stages], ['work', 'work', 'review', 'review'])

    async def test_a_review_is_always_the_owners_and_hands_over_nothing(self):
        andrew, project_id = await self.board()

        type_id = await self.work_item_type(andrew, project_id, stages=[
            {'name': 'Try'}, {'name': 'Check', 'kind': 'review', 'doer': 'agent', 'hands_over': 'document'}])

        self.assertEqual((await self.get(andrew, type_id)).stages[1],
                         {'id': 'check', 'name': 'Check', 'kind': 'review', 'doer': 'owner', 'hands_over': None})

    async def test_a_work_stage_hands_over_a_artifact_of_its_project_or_nothing(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        for attempt in (lambda: self.work_item_type(andrew, project_id, stages=[{'name': 'Try', 'hands_over': 'report'}]),
                        lambda: self.update_type(andrew, code.entity_id, stages=[{'id': 'plan', 'name': 'Plan', 'hands_over': 'report'}])):
            with self.assertRaises(InvalidRequest) as refused:
                await attempt()
            self.assertEqual((refused.exception.details.get('unknown'), refused.exception.details.get('known')),
                             (['report'], ['pull_request', 'document']))
        self.assertEqual((await self.get(andrew, code.entity_id)).stages, code.stages)

        await self.artifacts(andrew, project_id, [
            {'id': 'pull_request', 'name': 'Pull request', 'form': 'text'}, {'id': 'document', 'name': 'Document', 'form': 'document'},
            {'name': 'Report', 'form': 'text'}])
        type_id = await self.work_item_type(andrew, project_id, stages=[
            {'name': 'Try', 'hands_over': 'report'}, {'name': 'Tidy', 'hands_over': None}])

        self.assertEqual([s['hands_over'] for s in (await self.get(andrew, type_id)).stages], ['report', None])

    async def test_a_artifact_of_another_project_is_not_handed_over_here(self):
        andrew, project_id = await self.board()
        other = await self.project(andrew, 'Growth')
        await self.artifacts(andrew, other, [
            {'id': 'pull_request', 'name': 'Pull request', 'form': 'text'}, {'id': 'document', 'name': 'Document', 'form': 'document'},
            {'name': 'Report', 'form': 'text'}])

        with self.assertRaises(InvalidRequest):
            await self.work_item_type(andrew, project_id, stages=[{'name': 'Try', 'hands_over': 'report'}])

    async def test_a_new_stage_gets_an_id_no_stage_of_the_type_has_or_had_in_this_request(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        await self.update_type(andrew, code.entity_id, stages=[
            {'id': 'plan', 'name': 'Plan'}, {'name': 'Plan'}, {'name': 'Build'}, {'name': 'Q&A check'}, {'name': '2nd look'}])

        self.assertEqual([s['id'] for s in (await self.get(andrew, code.entity_id)).stages],
                         ['plan', 'plan_2', 'build_2', 'q_a_check', 's_2nd_look'])

    async def test_an_id_given_must_be_a_stage_the_type_has_listed_once(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        with self.assertRaises(InvalidRequest) as refused:
            await self.update_type(andrew, code.entity_id, stages=[{'id': 'deploy', 'name': 'Deploy'}])
        self.assertEqual(refused.exception.details.get('unknown'), ['deploy'])
        with self.assertRaises(InvalidRequest):
            await self.update_type(andrew, code.entity_id, stages=[{'id': 'plan', 'name': 'Plan'}, {'id': 'plan', 'name': 'Plan B'}])
        with self.assertRaises(InvalidRequest):
            await self.work_item_type(andrew, project_id, stages=[{'id': 'try', 'name': 'Try'}])

        self.assertEqual((await self.get(andrew, code.entity_id)).stages, code.stages)

    async def test_a_stage_has_a_name_a_known_kind_and_a_known_doer(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        for stage in ({}, {'name': ' '}, {'name': 'Try', 'doer': 'reviewer'}, {'name': 'Try', 'kind': 'gate'},
                      {'name': 'Try', 'hands_over': 'A document'}, {'name': 'Try', 'produces': 'document'},
                      {'name': 'Try', 'approval': True}, {'name': 'Try', 'wip': 2}):
            with self.assertRaises(InvalidRequest, msg=stage):
                await self.update_type(andrew, code.entity_id, stages=[stage])
        with self.assertRaises(InvalidRequest):
            await self.update_type(andrew, code.entity_id, stages=[{'name': f'S{n}'} for n in range(21)])

    async def test_a_stage_open_items_are_in_is_not_removed(self):
        andrew, project_id, _, item_id = await self.code_task()
        code = await self.code(andrew, project_id)
        without_plan = [stage for stage in code.stages if stage['id'] not in ('plan', 'plan_review')]

        with self.assertRaises(Conflict) as refused:
            await self.update_type(andrew, code.entity_id, stages=without_plan)

        self.assertEqual((refused.exception.details.get('stage'), refused.exception.details.get('count')), ('plan', 1))
        self.assertEqual((await self.get(andrew, code.entity_id)).stages, code.stages)
        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

    async def test_a_stage_open_items_are_in_is_renamed_and_moved(self):
        andrew, project_id, _, item_id = await self.code_task()
        code = await self.code(andrew, project_id)
        plan, plan_review, build, code_review = code.stages

        await self.update_type(andrew, code.entity_id, stages=[build, {**plan, 'name': 'Design'}, plan_review, code_review])

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))
        self.assertEqual((await self.submit(andrew, item_id, 'Design'))['stage'], 'plan_review')
        self.assertEqual((await self.decide(andrew, item_id))['stage'], 'code_review')

    async def test_a_stage_only_done_or_other_items_are_in_is_removed(self):
        andrew, project_id, _, item_id = await self.code_task()
        code = await self.code(andrew, project_id)
        await self.complete(andrew, item_id)
        await self.item(andrew, project_id, 'Not started', 'code')

        await self.update_type(andrew, code.entity_id, stages=[])

        self.assertEqual((await self.get(andrew, code.entity_id)).stages, [])

    async def test_a_type_work_items_have_is_not_deleted(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)
        await self.complete(andrew, await self.item(andrew, project_id, 'Shipped', 'code'))

        with self.assertRaises(Conflict) as refused:
            await self.delete_type(andrew, code.entity_id)

        self.assertEqual(refused.exception.details.get('count'), 1)
        self.assertFalse(await self.gone(andrew, code.entity_id))

    async def test_a_type_no_item_has_is_deleted_and_its_slug_is_free_again(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code')
        code = await self.code(andrew, project_id)
        await self.update(andrew, item_id, type='task')

        await self.delete_type(andrew, code.entity_id)

        self.assertTrue(await self.gone(andrew, code.entity_id))
        self.assertEqual(sorted(await self.types(andrew, project_id)), ['bug', 'design_doc', 'epic', 'feature', 'research', 'task'])
        with self.assertRaises(InvalidRequest):
            await self.item(andrew, project_id, 'Refunds', 'code')
        await self.work_item_type(andrew, project_id, 'code', 'Code again')

    async def test_a_deleted_type_is_dropped_from_the_filters_of_the_projects_boards(self):
        andrew, project_id = await self.board()
        other = await self.project(andrew, 'Growth')
        mixed = await self.view(andrew, project_id, 'Mixed', filter={'types': ['bug', 'code'], 'labels': ['urgent']})
        only = await self.view(andrew, project_id, 'Code', filter={'types': ['code']})
        untouched = await self.view(andrew, project_id, 'Bugs', filter={'types': ['bug']})
        elsewhere = await self.view(andrew, other, 'Code', filter={'types': ['code']})
        version = (await self.get(andrew, untouched)).version

        await self.delete_type(andrew, (await self.code(andrew, project_id)).entity_id)

        self.assertEqual((await self.get(andrew, mixed)).filter, {'types': ['bug'], 'labels': ['urgent']})
        self.assertEqual((await self.get(andrew, only)).filter.get('types'), [])
        self.assertEqual((await self.get(andrew, untouched)).version, version)
        self.assertEqual((await self.get(andrew, elsewhere)).filter, {'types': ['code']})

    async def test_a_type_is_deleted_only_through_its_own_strategy(self):
        andrew, project_id = await self.board()
        code = await self.code(andrew, project_id)

        with self.assertRaises(REFUSED):
            await self.delete(andrew, code.entity_id)

        self.assertFalse(await self.gone(andrew, code.entity_id))
