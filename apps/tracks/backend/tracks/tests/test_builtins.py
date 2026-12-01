from graphcore.public.errors import Forbidden, InvalidRequest
from graphcore.public.strategies import CreateEntity, CreateGrant, ReorderChild, SetAttributes

from tracks.entities import ArtifactType, Status, WorkItemType
from tracks.strategies import (
    CreateStatus, CreateWorkItemType, DeleteStatus, DeleteType, UpdateArtifactType, UpdateStatus, UpdateWorkItemType,
)
from tracks.tests.support import REFUSED, TracksTestCase


class BuiltinTests(TracksTestCase):
    async def test_a_deployment_holds_one_entity_for_each_built_in_type_and_status(self):
        anyone = await self.create_user('anyone')

        builtin, held = await self.builtins(anyone)

        ordered = lambda cls: [e.slug for e in sorted(held[cls], key=lambda e: e.sibling_position)]
        self.assertEqual(ordered(WorkItemType), ['epic', 'feature', 'story', 'task', 'bug'])
        self.assertEqual(ordered(ArtifactType), ['product_scope', 'tdd', 'pr'])
        self.assertEqual(ordered(Status), ['not_started', 'started', 'blocked', 'completed'])
        self.assertEqual({e.slug: e.level for e in held[WorkItemType]},
                         {'epic': 1, 'feature': 2, 'story': 3, 'task': 3, 'bug': 3})
        self.assertIsNone(builtin.parent_id)

    async def test_a_new_project_holds_no_types_or_statuses_of_its_own(self):
        andrew = await self.create_user('andrew')

        project_id = await self.project(andrew)

        for cls in (WorkItemType, ArtifactType, Status):
            self.assertEqual(await self.listed(andrew, cls, parent_id=project_id), [])

    async def test_no_strategy_changes_a_built_in_type_or_status(self):
        admin = await self.create_user('admin')
        await self.make_admin(admin)
        _, held = await self.builtins(admin)
        epic = next(e for e in held[WorkItemType] if e.slug == 'epic')
        pr = next(e for e in held[ArtifactType] if e.slug == 'pr')
        blocked = next(e for e in held[Status] if e.slug == 'blocked')

        for request in (
            UpdateWorkItemType.request_constructor(epic.entity_id, name='Saga'),
            UpdateArtifactType.request_constructor(pr.entity_id, name='Pull request'),
            UpdateStatus.request_constructor(blocked.entity_id, name='Stuck'),
            DeleteType.request_constructor(epic.entity_id),
            DeleteType.request_constructor(pr.entity_id),
            DeleteStatus.request_constructor(blocked.entity_id),
        ):
            with self.assertRaises(InvalidRequest):
                await self.run_strategy(admin, request)
        with self.assertRaises(REFUSED):
            await self.run_strategy(admin, ReorderChild.request_constructor(epic.entity_id, to_end=True))
        with self.assertRaises(REFUSED):
            await self.run_strategy(admin, SetAttributes.request_constructor(epic.entity_id, attribute_map={'x': 1}))

        self.assertEqual((await self.get_entity(admin, epic.entity_id)).name, 'Epic')

    async def test_nothing_is_added_to_the_built_in_set_or_granted_on_it(self):
        admin, carl = await self.create_user('admin'), await self.create_user('carl')
        await self.make_admin(admin)
        builtin, _ = await self.builtins(admin)

        for request in (
            CreateStatus.request_constructor(builtin.entity_id, slug='in_qa', name='In QA'),
            CreateWorkItemType.request_constructor(builtin.entity_id, slug='spike', name='Spike', level=3),
            CreateEntity.request_constructor(builtin.entity_id, Status.get_entity_type_id()),
            CreateGrant.request_constructor(builtin.entity_id, carl.principal_entity_id, 'editor'),
        ):
            with self.assertRaises(REFUSED):
                await self.run_strategy(admin, request)

    async def test_everyone_reads_the_built_ins_and_only_reads_them(self):
        stranger = await self.create_user('stranger')
        builtin, held = await self.builtins(stranger)

        self.assertEqual(len(held[Status]), 4)
        with self.assertRaises((Forbidden, InvalidRequest)):
            await self.run_strategy(stranger, UpdateStatus.request_constructor(held[Status][0].entity_id, name='x'))
