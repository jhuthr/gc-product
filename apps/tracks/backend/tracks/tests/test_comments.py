from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import CreateEntity, SetAttributes

from tracks.entities import Comment
from tracks.strategies import AddComment, EditComment
from tracks.tests.support import REFUSED, TracksTestCase


class CommentTests(TracksTestCase):
    async def discussed(self):
        """The team's project with a work item and an artifact on it."""
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        return andrew, carl, dana, item_id, await self.artifact(andrew, item_id)

    async def edit(self, principal, comment_id, **fields):
        return await self.run_as(principal, EditComment, comment_id, **fields)

    async def test_a_comment_on_an_item_or_an_artifact_starts_an_unresolved_thread(self):
        andrew, carl, _, item_id, artifact_id = await self.discussed()

        on_item = await self.comment(carl, item_id, 'Group by project?')
        on_artifact = await self.comment(carl, artifact_id, 'Diff is large')
        later = await self.comment(andrew, item_id, 'Second thread')

        thread = await self.get_entity(andrew, on_item)
        self.assertEqual((thread.body, thread.resolved, thread.edited, thread.parent_id),
                         ('Group by project?', False, False, item_id))
        self.assertEqual(thread.owner, carl.principal_entity_id)
        self.assertEqual((await self.get_entity(andrew, on_artifact)).parent_id, artifact_id)
        self.assertLess(thread.sibling_position, (await self.get_entity(andrew, later)).sibling_position)

    async def test_a_reply_joins_the_thread_and_threads_are_one_level_deep(self):
        andrew, carl, _, item_id, _ = await self.discussed()
        thread_id = await self.comment(andrew, item_id)

        reply_id = await self.comment(carl, thread_id, 'Yes')
        reply_to_reply = await self.comment(andrew, reply_id, 'Agreed')

        for comment_id in (reply_id, reply_to_reply):
            reply = await self.get_entity(andrew, comment_id)
            self.assertEqual((reply.parent_id, reply.resolved), (thread_id, None))

    async def test_a_comment_says_something(self):
        andrew, _, _, item_id, _ = await self.discussed()
        thread_id = await self.comment(andrew, item_id)

        for body in ('', '   ', '\n\t'):
            with self.assertRaises(InvalidRequest):
                await self.comment(andrew, item_id, body)
            with self.assertRaises(InvalidRequest):
                await self.edit(andrew, thread_id, body=body)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, AddComment, item_id)

        self.assertEqual(len(await self.listed(andrew, Comment, parent_id=item_id)), 1)

    async def test_comments_go_on_items_artifacts_and_comments_only(self):
        andrew, _, _, item_id, artifact_id = await self.discussed()
        project_id = (await self.get_entity(andrew, item_id)).parent_id
        board_id = await self.board(andrew, project_id)
        review_id = await self.request_review(andrew, artifact_id)

        for target in (project_id, board_id, review_id, None):
            with self.assertRaises(REFUSED):
                await self.comment(andrew, target)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(item_id, Comment.get_entity_type_id()))

    async def test_a_viewer_comments_and_replies(self):
        andrew, _, dana, item_id, artifact_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)

        own = await self.comment(dana, artifact_id, 'Looks right to me')
        reply = await self.comment(dana, thread_id, 'Same')

        self.assertEqual((await self.get_entity(andrew, own)).owner, dana.principal_entity_id)
        self.assertEqual((await self.get_entity(andrew, reply)).parent_id, thread_id)

    async def test_someone_who_cannot_read_the_subject_does_not_comment(self):
        andrew, _, _, item_id, _ = await self.discussed()
        stranger = await self.create_user('stranger')

        with self.assertRaises(REFUSED):
            await self.comment(stranger, item_id)

    async def test_only_the_author_edits_a_body(self):
        andrew, carl, _, item_id, _ = await self.discussed()
        thread_id = await self.comment(carl, item_id, 'Frist')

        with self.assertRaises(InvalidRequest):
            await self.edit(andrew, thread_id, body='Rewritten by the owner')
        await self.edit(carl, thread_id, body='First')

        thread = await self.get_entity(andrew, thread_id)
        self.assertEqual((thread.body, thread.edited), ('First', True))

    async def test_saving_the_same_body_is_not_an_edit(self):
        andrew, _, _, item_id, _ = await self.discussed()
        thread_id = await self.comment(andrew, item_id, 'As written')

        await self.edit(andrew, thread_id, body='As written')

        self.assertFalse((await self.get_entity(andrew, thread_id)).edited)

    async def test_anyone_who_reads_a_thread_resolves_and_reopens_it(self):
        andrew, carl, dana, item_id, _ = await self.discussed()
        thread_id = await self.comment(carl, item_id)

        await self.edit(dana, thread_id, resolved=True)
        thread = await self.get_entity(andrew, thread_id)
        self.assertEqual((thread.resolved, thread.resolved_by, thread.edited), (True, dana.principal_entity_id, False))

        await self.edit(andrew, thread_id, resolved=False)
        thread = await self.get_entity(andrew, thread_id)
        self.assertEqual((thread.resolved, thread.resolved_by), (False, None))

    async def test_only_a_thread_is_resolved(self):
        andrew, _, _, item_id, _ = await self.discussed()
        thread_id = await self.comment(andrew, item_id)
        reply_id = await self.comment(andrew, thread_id, 'Reply')

        with self.assertRaises(InvalidRequest):
            await self.edit(andrew, reply_id, resolved=True)
        with self.assertRaises(InvalidRequest):
            await self.edit(andrew, reply_id)

        self.assertIsNone((await self.get_entity(andrew, reply_id)).resolved)

    async def test_deleting_a_thread_deletes_its_replies(self):
        andrew, carl, _, item_id, _ = await self.discussed()
        thread_id = await self.comment(carl, item_id)
        reply_id = await self.comment(andrew, thread_id, 'Reply')

        await self.delete(carl, thread_id)

        self.assertTrue(await self.gone(andrew, thread_id))
        self.assertTrue(await self.gone(andrew, reply_id))
        self.assertFalse(await self.gone(andrew, item_id))

    async def test_an_author_or_an_editor_deletes_a_comment_and_a_viewer_does_not_delete_anothers(self):
        andrew, carl, dana, item_id, _ = await self.discussed()
        by_dana = await self.comment(dana, item_id, "Dana's")
        by_carl = await self.comment(carl, item_id, "Carl's")
        also_dana = await self.comment(dana, item_id, "Dana's other")

        with self.assertRaises(REFUSED):
            await self.delete(dana, by_carl)
        await self.delete(dana, by_dana)
        await self.delete(carl, also_dana)

        self.assertFalse(await self.gone(andrew, by_carl))
        self.assertTrue(await self.gone(andrew, by_dana))
        self.assertTrue(await self.gone(andrew, also_dana))

    async def test_a_comment_stays_with_its_subject(self):
        andrew, _, _, item_id, artifact_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)
        other_thread = await self.comment(andrew, artifact_id)
        reply_id = await self.comment(andrew, thread_id, 'Reply')

        for comment_id, parent_id in ((thread_id, artifact_id), (reply_id, other_thread), (reply_id, item_id)):
            with self.assertRaises(REFUSED):
                await self.reparent(andrew, comment_id, parent_id)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(thread_id, attribute_map={'body': 'x'}))

    async def test_work_on_the_subject_changes_no_comment(self):
        andrew, carl, _, item_id, artifact_id = await self.discussed()
        on_item, on_artifact = await self.comment(carl, item_id), await self.comment(carl, artifact_id)
        versions = [(await self.get_entity(andrew, c)).version for c in (on_item, on_artifact)]

        await self.update(andrew, item_id, status='started', title='Renamed')
        review_id = await self.request_review(andrew, artifact_id)
        await self.decide(andrew, review_id)

        self.assertEqual([(await self.get_entity(andrew, c)).version for c in (on_item, on_artifact)], versions)

    async def test_an_items_threads_are_its_own(self):
        andrew, carl, _, item_id, artifact_id = await self.discussed()
        child_id = await self.item(andrew, item_id, 'Child', 'feature')
        mine = await self.comment(carl, item_id)
        await self.comment(carl, artifact_id)
        await self.comment(carl, child_id)

        threads = await self.listed(andrew, Comment, parent_id=item_id)

        self.assertEqual([t.entity_id for t in threads], [mine])
