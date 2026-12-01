from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.strategies import CreateEntity, DeleteEntity, ReorderChild, ReparentChild, SetAttributes

from tracks.entities import ArtifactType, Status, TypeColor, WorkItemType
from tracks.strategies import (
    DeleteStatus, DeleteType, UpdateArtifact, UpdateArtifactType, UpdateBoard, UpdateStatus, UpdateWorkItemType,
)
from tracks.tests.support import REFUSED, TracksTestCase


class TypeTests(TracksTestCase):
    async def test_a_custom_work_item_type_belongs_to_its_project(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')

        type_id = await self.work_item_type(
            andrew, project_id, name=' Spike ', icon='flask', color='saffron',
            custom_fields=[{'name': 'question', 'label': ' Question '}])

        spike = await self.get_entity(andrew, type_id)
        self.assertEqual((spike.slug, spike.name, spike.level, spike.icon, spike.color),
                         ('spike', 'Spike', 3, 'flask', TypeColor.SAFFRON))
        self.assertEqual(spike.custom_fields, [{'name': 'question', 'label': 'Question'}])
        self.assertEqual(spike.parent_id, project_id)
        await self.item(andrew, project_id, 'Try it', 'spike')
        with self.assertRaises(InvalidRequest):
            await self.item(andrew, other_id, 'Try it', 'spike')

    async def test_a_custom_type_cannot_take_a_built_in_slug(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        with self.assertRaises(Conflict):
            await self.work_item_type(andrew, project_id, slug='epic', name='Saga', level=1)
        with self.assertRaises(Conflict):
            await self.artifact_type(andrew, project_id, slug='pr', name='Pull request')

    async def test_a_slug_is_used_once_per_kind_in_a_project(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')
        await self.work_item_type(andrew, project_id)

        with self.assertRaises(Conflict) as refused:
            await self.work_item_type(andrew, project_id, name='Another spike')

        self.assertEqual(refused.exception.details.get('slug'), 'spike')
        await self.work_item_type(andrew, other_id)
        await self.artifact_type(andrew, project_id, slug='spike', name='Spike write-up')
        self.assertEqual(len(await self.listed(andrew, WorkItemType, parent_id=project_id)), 1)

    async def test_a_slug_is_well_formed(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        for slug in ('', 'Spike', '1st', 'has space', 'kebab-case', 'x' * 33):
            with self.assertRaises(InvalidRequest, msg=slug):
                await self.work_item_type(andrew, project_id, slug=slug)

    async def test_a_slug_never_changes(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        type_id = await self.work_item_type(andrew, project_id)

        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateWorkItemType, type_id, slug='research')

        self.assertEqual((await self.get_entity(andrew, type_id)).slug, 'spike')

    async def test_a_custom_type_is_changed_field_by_field(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        type_id = await self.work_item_type(andrew, project_id, icon='flask')
        artifact_type_id = await self.artifact_type(andrew, project_id)

        await self.run_as(andrew, UpdateWorkItemType, type_id, name='Research spike', level=2, color='moss')
        await self.run_as(andrew, UpdateWorkItemType, type_id,
                          custom_fields=[{'name': 'question', 'label': 'Question'}])
        await self.run_as(andrew, UpdateArtifactType, artifact_type_id, name='Findings', icon='book')

        spike = await self.get_entity(andrew, type_id)
        self.assertEqual((spike.name, spike.level, spike.icon, spike.color),
                         ('Research spike', 2, 'flask', TypeColor.MOSS))
        self.assertEqual([f['name'] for f in spike.custom_fields], ['question'])
        findings = await self.get_entity(andrew, artifact_type_id)
        self.assertEqual((findings.name, findings.icon), ('Findings', 'book'))

    async def test_a_custom_field_name_is_used_once_in_a_type(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        twice = [{'name': 'question', 'label': 'Question'}, {'name': 'question', 'label': 'Again'}]

        with self.assertRaises(InvalidRequest):
            await self.work_item_type(andrew, project_id, custom_fields=twice)
        type_id = await self.work_item_type(andrew, project_id)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateWorkItemType, type_id, custom_fields=twice)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateWorkItemType, type_id, color='pink')
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateWorkItemType, type_id, level=0)

    async def test_a_type_in_use_is_not_deleted(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        type_id = await self.work_item_type(andrew, project_id)
        artifact_type_id = await self.artifact_type(andrew, project_id)
        epic_id = await self.item(andrew, project_id)
        spike_id = await self.item(andrew, epic_id, 'Try it', 'spike')
        artifact_id = await self.artifact(andrew, spike_id, type='research')

        with self.assertRaises(Conflict) as refused:
            await self.run_as(andrew, DeleteType, type_id)
        self.assertEqual(refused.exception.details.get('count'), 1)
        with self.assertRaises(Conflict):
            await self.run_as(andrew, DeleteType, artifact_type_id)

        await self.run_as(andrew, UpdateArtifact, artifact_id, type='pr')
        await self.update(andrew, spike_id, type='task')
        await self.run_as(andrew, DeleteType, artifact_type_id)
        await self.run_as(andrew, DeleteType, type_id)
        self.assertTrue(await self.gone(andrew, type_id))
        self.assertTrue(await self.gone(andrew, artifact_type_id))

    async def test_use_in_another_project_does_not_keep_a_type(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')
        type_id = await self.work_item_type(andrew, project_id)
        await self.work_item_type(andrew, other_id)
        await self.item(andrew, other_id, 'Try it', 'spike')

        await self.run_as(andrew, DeleteType, type_id)

        self.assertTrue(await self.gone(andrew, type_id))

    async def test_delete_type_deletes_only_types(self):
        andrew, project_id, epic_id, *_ = await self.story()

        for target in (project_id, epic_id):
            with self.assertRaises(REFUSED):
                await self.run_as(andrew, DeleteType, target)

    async def test_a_custom_type_stays_in_its_project(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')
        type_id = await self.work_item_type(andrew, project_id)
        epic_id = await self.item(andrew, project_id)

        for parent_id in (other_id, epic_id):
            with self.assertRaises(REFUSED):
                await self.run_strategy(andrew, ReparentChild.request_constructor(type_id, parent_id))
        for target in (epic_id, type_id):
            with self.assertRaises(REFUSED):
                await self.work_item_type(andrew, target, slug='nested')

    async def test_custom_types_list_after_the_built_in_ones_in_sibling_order(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.work_item_type(andrew, project_id)
        chore_id = await self.work_item_type(andrew, project_id, slug='chore', name='Chore')

        await self.run_strategy(andrew, ReorderChild.request_constructor(chore_id, to_start=True))

        with self.assertRaises(InvalidRequest) as refused:
            await self.item(andrew, project_id, type='nothing')
        self.assertEqual(refused.exception.details.get('known'),
                         ['epic', 'feature', 'story', 'task', 'bug', 'chore', 'spike'])


class StatusTests(TracksTestCase):
    async def test_a_custom_status_is_usable_in_its_project_only(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')

        status_id = await self.status(andrew, project_id, name=' In QA ')

        self.assertEqual((await self.get_entity(andrew, status_id)).name, 'In QA')
        await self.item(andrew, project_id, status='in_qa')
        with self.assertRaises(InvalidRequest) as refused:
            await self.item(andrew, other_id, status='in_qa')
        self.assertEqual(refused.exception.details.get('known'), ['not_started', 'started', 'blocked', 'completed'])

    async def test_a_status_slug_is_used_once(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.status(andrew, project_id)

        with self.assertRaises(Conflict):
            await self.status(andrew, project_id, name='QA again')
        with self.assertRaises(Conflict):
            await self.status(andrew, project_id, slug='blocked', name='Stuck')

        self.assertEqual(len(await self.listed(andrew, Status, parent_id=project_id)), 1)

    async def test_a_custom_status_is_renamed_and_keeps_its_slug(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        status_id = await self.status(andrew, project_id)

        await self.run_as(andrew, UpdateStatus, status_id, name='Testing')
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateStatus, status_id, slug='testing')

        status = await self.get_entity(andrew, status_id)
        self.assertEqual((status.slug, status.name), ('in_qa', 'Testing'))

    async def test_a_status_in_use_is_not_deleted(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        status_id = await self.status(andrew, project_id)
        first = await self.item(andrew, project_id, status='in_qa')
        second = await self.item(andrew, first, 'Inbox view', 'feature', status='in_qa')

        with self.assertRaises(Conflict) as refused:
            await self.run_as(andrew, DeleteStatus, status_id)
        self.assertEqual(refused.exception.details.get('count'), 2)

        await self.update(andrew, first, status='started')
        await self.update(andrew, second, status='completed')
        await self.run_as(andrew, DeleteStatus, status_id)
        self.assertTrue(await self.gone(andrew, status_id))

    async def test_a_status_a_board_has_as_a_column_is_not_deleted_until_the_board_drops_it(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        status_id = await self.status(andrew, project_id)
        board_id = await self.board(andrew, project_id)
        await self.board(andrew, project_id, name='Triage', statuses=['not_started'])
        item_id = await self.item(andrew, project_id, status='in_qa')

        with self.assertRaises(Conflict) as refused:
            await self.run_as(andrew, DeleteStatus, status_id)

        self.assertEqual((refused.exception.details.get('count'), refused.exception.details.get('boards')), (1, [board_id]))
        for says in ('1 work item in this project has it', 'The board "Delivery" has it as a column',
                     "remove the column in the board's settings"):
            self.assertIn(says, str(refused.exception))
        await self.update(andrew, item_id, status='started')
        with self.assertRaises(Conflict):
            await self.run_as(andrew, DeleteStatus, status_id)

        columns = (await self.get_entity(andrew, board_id)).statuses
        await self.run_as(andrew, UpdateBoard, board_id, statuses=[slug for slug in columns if slug != 'in_qa'])
        await self.run_as(andrew, DeleteStatus, status_id)
        self.assertTrue(await self.gone(andrew, status_id))

    async def test_a_type_a_board_shows_is_not_deleted_until_the_board_drops_it(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        type_id = await self.work_item_type(andrew, project_id)
        first = await self.board(andrew, project_id, types=['spike', 'story'])
        second = await self.board(andrew, project_id, name='Spikes', types=['spike'])
        await self.board(andrew, project_id, name='Everything')

        with self.assertRaises(Conflict) as refused:
            await self.run_as(andrew, DeleteType, type_id)

        self.assertEqual(set(refused.exception.details.get('boards')), {first, second})
        self.assertIn("show this type: remove it from each board's types", str(refused.exception))
        await self.run_as(andrew, UpdateBoard, first, types=['story'])
        await self.run_as(andrew, UpdateBoard, second, types=[])
        await self.run_as(andrew, DeleteType, type_id)
        self.assertTrue(await self.gone(andrew, type_id))

    async def test_types_and_statuses_are_created_only_by_their_strategies(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        status_id = await self.status(andrew, project_id)

        for cls in (Status, WorkItemType, ArtifactType):
            with self.assertRaises(REFUSED):
                await self.run_strategy(andrew, CreateEntity.request_constructor(project_id, cls.get_entity_type_id()))
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(status_id, attribute_map={'slug': 'x'}))
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, DeleteEntity.request_constructor(status_id))
