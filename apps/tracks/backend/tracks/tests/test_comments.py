from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import CreateEntity, SetAttributes

from tracks.entities import Comment
from tracks.strategies import AddComment, EditComment
from tracks.tests.support import PLAN, REFUSED, TracksTestCase


class CommentTests(TracksTestCase):
    async def discussed(self):
        """The team's project with a work item in it."""
        andrew, carl, dana, project_id = await self.team()
        return andrew, carl, dana, await self.item(andrew, project_id)

    async def edit(self, principal, comment_id, **fields):
        return await self.run_as(principal, EditComment, comment_id, **fields)

    async def test_a_comment_on_an_item_starts_an_unresolved_thread(self):
        andrew, carl, _, item_id = await self.discussed()

        first = await self.comment(carl, item_id, 'Group by customer?')
        later = await self.comment(andrew, item_id, 'Second thread')

        thread = await self.get(andrew, first)
        self.assertEqual((thread.body, thread.resolved, thread.edited, thread.parent_id),
                         ('Group by customer?', False, False, item_id))
        self.assertEqual(thread.owner, carl.principal_entity_id)
        self.assertIsNotNone(thread.posted_at)
        self.assertLess(thread.sibling_position, (await self.get(andrew, later)).sibling_position)

    async def test_a_reply_joins_the_thread_and_threads_are_one_level_deep(self):
        andrew, carl, _, item_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)

        reply_id = await self.comment(carl, thread_id, 'Yes')
        reply_to_reply = await self.comment(andrew, reply_id, 'Agreed')

        for comment_id in (reply_id, reply_to_reply):
            reply = await self.get(andrew, comment_id)
            self.assertEqual((reply.parent_id, reply.resolved), (thread_id, None))

    async def test_a_comment_says_something(self):
        andrew, _, _, item_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)

        for body in ('', '   ', '\n\t', 'x' * 100_001):
            with self.assertRaises(InvalidRequest):
                await self.comment(andrew, item_id, body)
            with self.assertRaises(InvalidRequest):
                await self.edit(andrew, thread_id, body=body)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, AddComment, item_id)

        self.assertEqual(len(await self.listed(andrew, Comment, parent_id=item_id)), 1)

    async def test_comments_go_on_work_items_and_comments_only(self):
        andrew, _, _, item_id = await self.discussed()
        project_id = (await self.get(andrew, item_id)).parent_id
        view_id = await self.view(andrew, project_id)
        code_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now')
        run_id = (await self.get(andrew, code_id)).run
        type_id = (await self.types(andrew, project_id))['code'].entity_id

        for target in (project_id, view_id, run_id, type_id, None):
            with self.assertRaises(REFUSED, msg=target):
                await self.comment(andrew, target)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(item_id, Comment.get_entity_type_id()))

    async def test_a_viewer_comments_and_replies(self):
        andrew, _, dana, item_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)

        own = await self.comment(dana, item_id, 'Looks right to me')
        reply = await self.comment(dana, thread_id, 'Same')

        self.assertEqual((await self.get(andrew, own)).owner, dana.principal_entity_id)
        self.assertEqual((await self.get(andrew, reply)).parent_id, thread_id)

    async def test_someone_who_cannot_read_the_item_does_not_comment(self):
        andrew, _, _, item_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)
        stranger = await self.create_user('stranger')

        for target in (item_id, thread_id):
            with self.assertRaises(REFUSED):
                await self.comment(stranger, target)
        with self.assertRaises(REFUSED):
            await self.edit(stranger, thread_id, resolved=True)

    async def test_only_the_author_edits_a_body(self):
        andrew, carl, _, item_id = await self.discussed()
        thread_id = await self.comment(carl, item_id, 'Frist')

        with self.assertRaises(InvalidRequest):
            await self.edit(andrew, thread_id, body='Rewritten by the owner')
        await self.edit(carl, thread_id, body='First')

        thread = await self.get(andrew, thread_id)
        self.assertEqual((thread.body, thread.edited), ('First', True))

    async def test_saving_the_same_body_is_not_an_edit(self):
        andrew, _, _, item_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id, 'As written')

        await self.edit(andrew, thread_id, body='As written')

        self.assertFalse((await self.get(andrew, thread_id)).edited)

    async def test_anyone_who_reads_a_thread_resolves_and_reopens_it(self):
        andrew, carl, dana, item_id = await self.discussed()
        thread_id = await self.comment(carl, item_id)

        await self.edit(dana, thread_id, resolved=True)
        thread = await self.get(andrew, thread_id)
        self.assertEqual((thread.resolved, thread.resolved_by, thread.edited), (True, dana.principal_entity_id, False))

        await self.edit(andrew, thread_id, resolved=False)
        thread = await self.get(andrew, thread_id)
        self.assertEqual((thread.resolved, thread.resolved_by), (False, None))

    async def test_only_a_thread_is_resolved(self):
        andrew, _, _, item_id = await self.discussed()
        thread_id = await self.comment(andrew, item_id)
        reply_id = await self.comment(andrew, thread_id, 'Reply')

        with self.assertRaises(InvalidRequest):
            await self.edit(andrew, reply_id, resolved=True)
        with self.assertRaises(InvalidRequest):
            await self.edit(andrew, reply_id)

        self.assertIsNone((await self.get(andrew, reply_id)).resolved)

    async def test_deleting_a_thread_deletes_its_replies(self):
        andrew, carl, _, item_id = await self.discussed()
        thread_id = await self.comment(carl, item_id)
        reply_id = await self.comment(andrew, thread_id, 'Reply')

        await self.delete(carl, thread_id)

        self.assertTrue(await self.gone(andrew, thread_id))
        self.assertTrue(await self.gone(andrew, reply_id))
        self.assertFalse(await self.gone(andrew, item_id))

    async def test_an_author_or_an_editor_deletes_a_comment_and_a_viewer_does_not_delete_anothers(self):
        andrew, carl, dana, item_id = await self.discussed()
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

    async def test_a_comment_stays_where_it_was_made_and_changes_only_through_its_strategy(self):
        andrew, _, _, item_id = await self.discussed()
        project_id = (await self.get(andrew, item_id)).parent_id
        other_item = await self.item(andrew, project_id, 'Other')
        thread_id = await self.comment(andrew, item_id)
        other_thread = await self.comment(andrew, other_item)
        reply_id = await self.comment(andrew, thread_id, 'Reply')

        for comment_id, parent_id in ((thread_id, other_item), (reply_id, other_thread), (reply_id, item_id)):
            with self.assertRaises(REFUSED):
                await self.reparent(andrew, comment_id, parent_id)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(thread_id, attribute_map={'body': 'x'}))

        self.assertEqual((await self.get(andrew, thread_id)).parent_id, item_id)

    async def test_work_on_the_item_changes_no_comment(self):
        andrew, carl, _, plain = await self.discussed()
        project_id = (await self.get(andrew, plain)).parent_id
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', agent=project_id)
        thread_id = await self.comment(carl, item_id)
        version = (await self.get(andrew, thread_id)).version

        await self.update(andrew, item_id, title='Renamed')
        await self.place(andrew, item_id, horizon='now')
        await self.submit(andrew, item_id, PLAN)
        await self.decide(andrew, item_id)
        await self.complete(andrew, item_id)

        self.assertEqual((await self.get(andrew, thread_id)).version, version)

    async def test_an_items_threads_are_its_own(self):
        andrew, carl, _, item_id = await self.discussed()
        project_id = (await self.get(andrew, item_id)).parent_id
        under = await self.item(andrew, project_id, 'Under it', parent_item=item_id)
        mine = await self.comment(carl, item_id)
        await self.comment(carl, under)

        threads = await self.listed(andrew, Comment, parent_id=item_id)

        self.assertEqual([t.entity_id for t in threads], [mine])
