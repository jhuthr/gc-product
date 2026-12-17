from graphcore.public.errors import Forbidden
from graphcore.public.strategies import CreateEntity, CreateGrant, ReorderChild, SetAttributes

from tracks.entities import BoardView, Catalog, Comment, Project, StageRun, WorkItem, WorkItemType
from tracks.strategies import UpdateProject
from tracks.tests.support import PLAN, REFUSED, TracksTestCase

NOW = [{'id': 'now', 'name': 'Now'}]
KEPT = [{'id': 'pull_request', 'name': 'Pull request', 'form': 'text'}, {'id': 'document', 'name': 'Document', 'form': 'document'}]


class AccessTests(TracksTestCase):
    async def shared(self):
        """The team's project with a code task of Andrew's waiting for his decision, a thread and a view."""
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', agent=project_id)
        await self.submit(andrew, item_id, PLAN)
        return andrew, carl, dana, project_id, item_id

    async def everything(self, andrew, project_id, item_id) -> dict:
        """One entity of every Tracks type in the project, by type name."""
        return {
            'Project': project_id, 'WorkItem': item_id, 'StageRun': (await self.get(andrew, item_id)).run,
            'WorkItemType': (await self.types(andrew, project_id))['code'].entity_id,
            'BoardView': await self.view(andrew, project_id), 'Comment': await self.comment(andrew, item_id),
        }

    async def test_a_grant_on_a_project_reaches_everything_in_it(self):
        andrew, carl, dana, project_id, item_id = await self.shared()
        inside = await self.everything(andrew, project_id, item_id)

        for reader in (carl, dana):
            for name, entity_id in inside.items():
                self.assertFalse(await self.gone(reader, entity_id), name)
        self.assertEqual(len(await self.listed(dana, WorkItem)), 1)

    async def test_a_stranger_sees_nothing_of_a_project(self):
        andrew, _, _, project_id, item_id = await self.shared()
        inside = await self.everything(andrew, project_id, item_id)
        stranger = await self.create_user('stranger')

        for name, entity_id in inside.items():
            self.assertTrue(await self.gone(stranger, entity_id), name)
        for cls in (Project, WorkItem, StageRun, WorkItemType, BoardView, Comment):
            listed = await self.listed(stranger, cls)
            if cls is WorkItemType:  # The type catalog's, which everyone reads.
                [built_in] = await self.listed(stranger, Catalog)
                listed = [t for t in listed if t.parent_id != built_in.entity_id]
            self.assertEqual(listed, [], cls.__name__)

    async def test_a_stranger_changes_nothing_of_a_project(self):
        andrew, _, _, project_id, item_id = await self.shared()
        inside = await self.everything(andrew, project_id, item_id)
        stranger = await self.create_user('stranger')

        for number, attempt in enumerate(self.writes(stranger, inside) + [
                lambda: self.comment(stranger, item_id), lambda: self.comment(stranger, inside['Comment'])]):
            with self.assertRaises(REFUSED, msg=f'attempt {number}'):
                await attempt()

    def writes(self, who, inside: dict) -> list:
        """Every change Tracks has except commenting, as `who`."""
        project_id, item_id = inside['Project'], inside['WorkItem']
        return [
            lambda: self.item(who, project_id),
            lambda: self.update(who, item_id, title='Mine'),
            lambda: self.place(who, item_id, horizon='next'),
            lambda: self.start(who, item_id),
            lambda: self.start(who, item_id, when_ready=True),
            lambda: self.submit(who, item_id, PLAN),
            lambda: self.decide(who, item_id),
            lambda: self.move_to(who, item_id, 'build'),
            lambda: self.complete(who, item_id),
            lambda: self.reopen(who, item_id),
            lambda: self.run_strategy(who, ReorderChild.request_constructor(item_id, to_start=True)),
            lambda: self.delete(who, item_id),
            lambda: self.run_as(who, UpdateProject, project_id, name='Mine'),
            lambda: self.horizons(who, project_id, NOW, move_items_to='now'),
            lambda: self.artifacts(who, project_id, [*KEPT, {'name': 'Report', 'form': 'text'}]),
            lambda: self.work_item_type(who, project_id),
            lambda: self.update_type(who, inside['WorkItemType'], name='Mine'),
            lambda: self.delete_type(who, inside['WorkItemType']),
            lambda: self.view(who, project_id),
            lambda: self.update_view(who, inside['BoardView'], name='Mine'),
            lambda: self.delete(who, inside['BoardView']),
            lambda: self.delete(who, project_id),
            lambda: self.grant(who, project_id, who, 'admin'),
        ]

    async def test_a_viewer_reads_and_changes_nothing(self):
        andrew, _, dana, project_id, item_id = await self.shared()
        inside = await self.everything(andrew, project_id, item_id)
        versions = [(await self.get(andrew, entity_id)).version for entity_id in inside.values()]

        for number, attempt in enumerate(self.writes(dana, inside)):
            with self.assertRaises(REFUSED, msg=f'attempt {number}'):
                await attempt()

        self.assertEqual([(await self.get(andrew, entity_id)).version for entity_id in inside.values()], versions)
        self.assertEqual(len(await self.listed(andrew, WorkItem, parent_id=project_id)), 1)

    async def test_an_editor_does_the_work(self):
        andrew, carl, dana, project_id, item_id = await self.shared()
        code = (await self.types(andrew, project_id))['code']

        own = await self.item(carl, project_id, "Carl's", 'code')
        await self.update(carl, own, title='Renamed', waits_for=[item_id])
        await self.place(carl, own, horizon='next', before=item_id)
        await self.start(carl, own)
        await self.submit(carl, own, PLAN)
        await self.move_to(carl, own, 'build')
        await self.artifacts(carl, project_id, [*KEPT, {'name': 'Report', 'form': 'text'}])
        await self.complete(carl, item_id)
        await self.reopen(carl, item_id)
        await self.run_as(carl, UpdateProject, project_id, description='Edited')
        await self.horizons(carl, project_id, [{'id': 'now', 'name': 'Now'}, {'id': 'next', 'name': 'Soon'},
                                               {'id': 'later', 'name': 'Later'}])
        spike = await self.work_item_type(carl, project_id)
        await self.update_type(carl, code.entity_id, name='Change')
        await self.delete_type(carl, spike)
        view_id = await self.view(carl, project_id)
        await self.update_view(carl, view_id, name="Carl's view")
        await self.delete(carl, view_id)
        await self.delete(carl, own)

        self.assertTrue(await self.gone(andrew, own))

    async def test_an_editor_does_not_share_or_delete_the_project(self):
        andrew, carl, dana, project_id, item_id = await self.shared()

        with self.assertRaises(REFUSED):
            await self.grant(carl, project_id, dana, 'editor')
        with self.assertRaises(REFUSED):
            await self.delete(carl, project_id)

        self.assertFalse(await self.gone(andrew, item_id))

    async def test_only_someone_who_manages_access_deletes_a_project(self):
        andrew, carl, dana, project_id, item_id = await self.shared()
        await self.grant(andrew, project_id, dana, 'admin')

        await self.delete(dana, project_id)

        self.assertTrue(await self.gone(andrew, project_id))
        self.assertTrue(await self.gone(andrew, item_id))

    async def test_an_editor_who_is_not_the_owner_does_not_decide(self):
        andrew, carl, _, project_id, item_id = await self.shared()

        with self.assertRaises(Forbidden):
            await self.decide(carl, item_id)

        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))

    async def test_an_owner_who_only_reads_the_project_does_not_decide(self):
        andrew, _, dana, project_id, item_id = await self.shared()
        await self.update(andrew, item_id, owned_by=dana.principal_entity_id)

        with self.assertRaises(REFUSED):
            await self.decide(dana, item_id)

        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))

    async def test_an_editor_who_owns_an_item_decides_its_stages(self):
        andrew, carl, _, project_id, _ = await self.shared()
        item_id = await self.item(carl, project_id, "Carl's", 'code', horizon='now', agent=project_id)
        await self.submit(andrew, item_id, PLAN)

        with self.assertRaises(Forbidden):
            await self.decide(andrew, item_id)
        decided = await self.decide(carl, item_id)

        self.assertEqual(decided['stage'], 'build')

    async def test_the_kernels_generic_writes_do_not_create_tracks_entities(self):
        andrew, _, _, project_id, item_id = await self.shared()
        before = {cls: len(await self.listed(andrew, cls)) for cls in (Project, WorkItem, WorkItemType, BoardView, StageRun, Comment)}

        for target, cls in ((None, Project), (project_id, WorkItem), (project_id, WorkItemType), (project_id, BoardView),
                            (item_id, StageRun), (item_id, Comment)):
            with self.assertRaises(REFUSED, msg=cls.__name__):
                await self.run_strategy(andrew, CreateEntity.request_constructor(target, cls.get_entity_type_id()))

        self.assertEqual({cls: len(await self.listed(andrew, cls)) for cls in before}, before)

    async def test_the_kernels_generic_writes_do_not_change_tracks_entities(self):
        andrew, _, _, project_id, item_id = await self.shared()
        inside = await self.everything(andrew, project_id, item_id)
        changes = {
            'Project': {'prefix': 'ZZ'}, 'WorkItem': {'stage': 'build', 'run': None}, 'StageRun': {'decision': 'approved'},
            'WorkItemType': {'stages': []}, 'BoardView': {'name': 'Mine'}, 'Comment': {'body': 'Rewritten'},
        }
        versions = {name: (await self.get(andrew, entity_id)).version for name, entity_id in inside.items()}

        for name, attribute_map in changes.items():
            with self.assertRaises(REFUSED, msg=name):
                await self.run_strategy(andrew, SetAttributes.request_constructor(inside[name], attribute_map=attribute_map))

        self.assertEqual({name: (await self.get(andrew, entity_id)).version for name, entity_id in inside.items()}, versions)

    async def test_a_run_is_changed_and_deleted_only_through_its_item(self):
        andrew, _, _, project_id, item_id = await self.shared()
        run_id = (await self.get(andrew, item_id)).run

        with self.assertRaises(REFUSED):
            await self.delete(andrew, run_id)
        with self.assertRaises(REFUSED):
            await self.reparent(andrew, run_id, project_id)
        with self.assertRaises(REFUSED):
            await self.comment(andrew, run_id)

        self.assertFalse(await self.gone(andrew, run_id))

    async def test_only_projects_are_shared(self):
        andrew, carl, _, project_id, item_id = await self.shared()
        inside = await self.everything(andrew, project_id, item_id)

        for name, entity_id in inside.items():
            if name == 'Project':
                continue
            with self.assertRaises(REFUSED, msg=name):
                await self.run_strategy(andrew, CreateGrant.request_constructor(entity_id, carl.principal_entity_id, 'admin'))

    async def test_revoking_a_grant_closes_the_project(self):
        andrew, carl, _, project_id, item_id = await self.shared()
        self.assertFalse(await self.gone(carl, item_id))

        await self.api.revoke(andrew, project_id, carl.principal_entity_id)

        self.assertTrue(await self.gone(carl, item_id))
        with self.assertRaises(REFUSED):
            await self.update(carl, item_id, title='Still here')

    async def test_what_an_editor_created_stays_the_projects_when_they_leave(self):
        andrew, carl, _, project_id, _ = await self.shared()
        item_id = await self.item(carl, project_id, "Carl's item")
        await self.api.revoke(andrew, project_id, carl.principal_entity_id)

        await self.update(andrew, item_id, title='Ours')
        await self.delete(andrew, item_id)

        self.assertTrue(await self.gone(andrew, item_id))

    async def test_an_item_names_only_an_agent_its_editor_can_read(self):
        andrew, carl, _, project_id, item_id = await self.shared()
        private = await self.project(andrew, "Andrew's own")

        with self.assertRaises(REFUSED):
            await self.update(carl, item_id, agent=private)
        await self.update(andrew, item_id, agent=private)

        self.assertEqual((await self.get(carl, item_id)).agent, private)
