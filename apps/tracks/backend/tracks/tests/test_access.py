from graphcore.public.strategies import CreateGrant

from tracks.entities import Artifact, Board, Project, WorkItem
from tracks.strategies import UpdateArtifact, UpdateBoard, UpdateProject, UpdateStatus, UpdateWorkItemType
from tracks.tests.support import REFUSED, TracksTestCase


class AccessTests(TracksTestCase):
    async def shared(self):
        andrew, carl, dana, project_id = await self.team()
        epic_id = await self.item(andrew, project_id)
        artifact_id = await self.artifact(andrew, epic_id)
        board_id = await self.board(andrew, project_id)
        return andrew, carl, dana, project_id, epic_id, artifact_id, board_id

    async def test_a_grant_on_a_project_reaches_everything_in_it(self):
        andrew, carl, dana, project_id, epic_id, artifact_id, board_id = await self.shared()
        review_id = await self.request_review(andrew, artifact_id)
        comment_id = await self.comment(andrew, epic_id)

        for reader in (carl, dana):
            for entity_id in (project_id, epic_id, artifact_id, board_id, review_id, comment_id):
                self.assertFalse(await self.gone(reader, entity_id))
        self.assertEqual(len(await self.listed(dana, WorkItem)), 1)

    async def test_a_stranger_sees_nothing_of_a_project(self):
        andrew, _, _, project_id, epic_id, artifact_id, board_id = await self.shared()
        stranger = await self.create_user('stranger')

        for entity_id in (project_id, epic_id, artifact_id, board_id):
            self.assertTrue(await self.gone(stranger, entity_id))
        for cls in (Project, WorkItem, Artifact, Board):
            self.assertEqual(await self.listed(stranger, cls), [])
        with self.assertRaises(REFUSED):
            await self.item(stranger, project_id)

    async def test_a_viewer_reads_and_changes_nothing(self):
        andrew, _, dana, project_id, epic_id, artifact_id, board_id = await self.shared()
        status_id = await self.status(andrew, project_id)
        type_id = await self.work_item_type(andrew, project_id)

        attempts = (
            lambda: self.item(dana, project_id),
            lambda: self.item(dana, epic_id, 'Child', 'feature'),
            lambda: self.update(dana, epic_id, status='started'),
            lambda: self.board(dana, project_id),
            lambda: self.run_as(dana, UpdateBoard, board_id, name='Mine'),
            lambda: self.status(dana, project_id, slug='x', name='X'),
            lambda: self.work_item_type(dana, project_id, slug='x', name='X'),
            lambda: self.artifact_type(dana, project_id, slug='x', name='X'),
            lambda: self.run_as(dana, UpdateStatus, status_id, name='X'),
            lambda: self.run_as(dana, UpdateWorkItemType, type_id, name='X'),
            lambda: self.artifact(dana, epic_id),
            lambda: self.run_as(dana, UpdateArtifact, artifact_id, title='X'),
            lambda: self.run_as(dana, UpdateProject, project_id, name='X'),
            lambda: self.delete(dana, epic_id),
            lambda: self.delete(dana, board_id),
            lambda: self.delete(dana, project_id),
            lambda: self.move(dana, epic_id, project_id),
            lambda: self.project(dana, 'Inside', target=project_id),
        )
        for number, attempt in enumerate(attempts):
            with self.assertRaises(REFUSED, msg=f'attempt {number}'):
                await attempt()

    async def test_an_editor_does_the_work_but_does_not_share_or_delete_the_project(self):
        andrew, carl, dana, project_id, epic_id, artifact_id, board_id = await self.shared()

        feature_id = await self.item(carl, epic_id, 'Inbox view', 'feature')
        await self.update(carl, epic_id, status='started')
        await self.run_as(carl, UpdateBoard, board_id, name="Carl's view")
        await self.status(carl, project_id)
        await self.work_item_type(carl, project_id)
        await self.run_as(carl, UpdateArtifact, artifact_id, title='Retitled')
        await self.run_as(carl, UpdateProject, project_id, description='Edited')
        await self.move(carl, feature_id, project_id)
        await self.delete(carl, feature_id)

        with self.assertRaises(REFUSED):
            await self.grant(carl, project_id, dana, 'editor')
        with self.assertRaises(REFUSED):
            await self.delete(carl, project_id)

    async def test_only_projects_are_shared(self):
        andrew, carl, _, project_id, epic_id, artifact_id, board_id = await self.shared()
        status_id = await self.status(andrew, project_id)
        comment_id = await self.comment(andrew, epic_id)
        review_id = await self.request_review(andrew, artifact_id)

        for entity_id in (epic_id, artifact_id, board_id, status_id, comment_id, review_id):
            with self.assertRaises(REFUSED, msg=entity_id):
                await self.run_strategy(andrew, CreateGrant.request_constructor(
                    entity_id, carl.principal_entity_id, 'admin'))

    async def test_revoking_a_grant_closes_the_project(self):
        andrew, carl, _, project_id, epic_id, *_ = await self.shared()
        self.assertFalse(await self.gone(carl, epic_id))

        await self.api.revoke(andrew, project_id, carl.principal_entity_id)

        self.assertTrue(await self.gone(carl, epic_id))

    async def test_what_an_editor_created_stays_the_projects_when_they_leave(self):
        andrew, carl, _, project_id, *_ = await self.shared()
        item_id = await self.item(carl, project_id, "Carl's item")

        await self.update(andrew, item_id, status='started')
        await self.delete(andrew, item_id)

        self.assertTrue(await self.gone(andrew, item_id))

    async def test_only_someone_who_manages_access_deletes_a_project(self):
        andrew, carl, dana, project_id, epic_id, *_ = await self.shared()
        await self.grant(andrew, project_id, dana, 'admin')

        with self.assertRaises(REFUSED):
            await self.delete(carl, project_id)
        self.assertFalse(await self.gone(andrew, epic_id))
        await self.delete(dana, project_id)

        self.assertTrue(await self.gone(andrew, project_id))
        self.assertTrue(await self.gone(andrew, epic_id))
