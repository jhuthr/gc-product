from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import CreateEntity, SetAttributes

from tracks.entities import Board, Project, WorkItem
from tracks.strategies import CreateProject, UpdateProject
from tracks.tests.support import REFUSED, TracksTestCase


class ProjectTests(TracksTestCase):
    async def test_a_personal_project_is_top_level_and_owned_by_its_creator(self):
        andrew = await self.create_user('andrew')

        project_id = await self.project(andrew, '  Tracks  ', description='Task management')

        project = await self.get_entity(andrew, project_id)
        self.assertEqual((project.name, project.description), ('Tracks', 'Task management'))
        self.assertIsNone(project.parent_id)
        self.assertEqual(project.owner, andrew.principal_entity_id)

    async def test_a_project_is_private_until_shared(self):
        andrew, stranger = await self.create_user('andrew'), await self.create_user('stranger')
        project_id = await self.project(andrew)

        self.assertTrue(await self.gone(stranger, project_id))
        self.assertEqual(await self.listed(stranger, Project), [])

    async def test_a_project_is_not_created_inside_another_project(self):
        andrew = await self.create_user('andrew')
        outer = await self.project(andrew, 'Outer')

        with self.assertRaises(REFUSED):
            await self.project(andrew, 'Inner', target=outer)

    async def test_a_project_needs_a_name(self):
        andrew = await self.create_user('andrew')

        for fields in ({}, {'name': ''}, {'name': '   '}, {'name': 'x' * 256}, {'name': 'ok', 'colour': 'red'}):
            with self.assertRaises(InvalidRequest):
                await self.run_as(andrew, CreateProject, None, **fields)

    async def test_update_sets_only_what_it_names(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew, description='Before')

        await self.run_as(andrew, UpdateProject, project_id, name='Renamed')
        self.assertEqual((await self.get_entity(andrew, project_id)).description, 'Before')
        await self.run_as(andrew, UpdateProject, project_id, description='After')

        project = await self.get_entity(andrew, project_id)
        self.assertEqual((project.name, project.description), ('Renamed', 'After'))
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateProject, project_id)

    async def test_only_tracks_strategies_write_a_project(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(project_id, attribute_map={'name': 'x'}))
        for cls in (WorkItem, Board, Project):
            with self.assertRaises(REFUSED):
                await self.run_strategy(andrew, CreateEntity.request_constructor(project_id, cls.get_entity_type_id()))
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(None, Project.get_entity_type_id()))

    async def test_deleting_a_project_deletes_everything_in_it(self):
        andrew, _, epic_id, _, story_id = await self.story()
        project_id = (await self.get_entity(andrew, epic_id)).parent_id
        artifact_id = await self.artifact(andrew, story_id)
        review_id = await self.request_review(andrew, artifact_id)
        comment_id = await self.comment(andrew, artifact_id)
        board_id = await self.board(andrew, project_id)
        status_id = await self.status(andrew, project_id)

        await self.delete(andrew, project_id)

        for entity_id in (project_id, epic_id, story_id, artifact_id, review_id, comment_id, board_id, status_id):
            self.assertTrue(await self.gone(andrew, entity_id), entity_id)
