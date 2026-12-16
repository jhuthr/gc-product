"""Stacks' invariants (STACKS_TDD.md, Invariants), one test each, through the real executor."""
from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest, NotFound
from graphcore.public.persistence import AllOf, ContainsValue, Equal
from graphcore.public.strategies import CreateEntity, CreateGrant, DeleteEntity, ReparentChild, SetAttributes

from stacks.entities import Comment, Document, Folder, Stack
from stacks.strategies import RenameFolder, UpdateComment, UpdateStack
from stacks.tests.support import EXPENSES, StacksTestCase

REFUSED = (Forbidden, NotFound, InvalidRequest)


class StackTests(StacksTestCase):
    async def test_a_stack_without_a_target_is_personal(self):
        alice = await self.create_user('alice')
        bob = await self.create_user('bob')

        stack_id = await self.create_stack(alice, name=' Notes ', description='Mine')

        stack = await self.get_entity(alice, stack_id)
        self.assertIsInstance(stack, Stack)
        self.assertEqual((stack.name, stack.description, stack.parent_id, stack.owner),
                         ('Notes', 'Mine', None, alice.principal_entity_id))
        self.assertNotIsInstance(await self.get_entity(bob, stack_id), Stack)

    async def test_a_stack_created_inside_a_target_is_its_child(self):
        alice = await self.create_user('alice')
        container = await self.create_entity(Entity, alice)

        stack_id = await self.create_stack(alice, target=container.entity_id)

        self.assertEqual((await self.get_entity(alice, stack_id)).parent_id, container.entity_id)

    async def test_an_editor_renames_a_stack_and_a_viewer_cannot(self):
        alice, stack_id, _, _ = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')

        await self.run_strategy(alice, UpdateStack.request_constructor(stack_id, name='Team handbook', description='Ours'))

        self.assertEqual((await self.get_entity(vera, stack_id)).name, 'Team handbook')
        with self.assertRaises(Forbidden):
            await self.run_strategy(vera, UpdateStack.request_constructor(stack_id, name='Mine'))

    async def test_deleting_a_stack_deletes_everything_in_it(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')

        await self.run_strategy(alice, DeleteEntity.request_constructor(stack_id))

        for gone in (stack_id, folder_id, document_id, thread_id):
            self.assertNotIsInstance(await self.get_entity(alice, gone), (Stack, Folder, Document, Comment))


class OrganizationTests(StacksTestCase):
    async def test_folders_nest_to_any_depth_and_hold_documents(self):
        alice = await self.create_user('alice')
        parent_id = await self.create_stack(alice)
        for depth in range(4):
            parent_id = await self.create_folder(alice, parent_id, name=f'Level {depth}')

        document_id = await self.create_document(alice, parent_id)

        document = await self.get_entity(alice, document_id)
        stack_id = (await self.listed(alice, type_ids=frozenset({Stack.get_entity_type_id()})))[0].entity_id
        self.assertIn(stack_id, document.ancestor_ids)

    async def test_every_folder_and_document_has_a_stack_above_it(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')

        for wrong_parent in (document_id, thread_id):
            with self.assertRaises(REFUSED):
                await self.create_folder(alice, wrong_parent)
            with self.assertRaises(REFUSED):
                await self.create_document(alice, wrong_parent)
        with self.assertRaises(REFUSED):
            await self.run_strategy(alice, CreateEntity.request_constructor(
                None, entity_type_id=Folder.get_entity_type_id()))
        with self.assertRaises(REFUSED):
            await self.run_strategy(alice, ReparentChild.request_constructor(document_id, None))

    async def test_an_editor_moves_a_document_between_folders(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        other_id = await self.create_folder(alice, stack_id, name='Archive')

        await self.run_strategy(alice, ReparentChild.request_constructor(document_id, other_id))

        self.assertEqual((await self.get_entity(alice, document_id)).parent_id, other_id)

    async def test_a_folder_is_renamed_only_by_its_strategy(self):
        alice, _, folder_id, document_id = await self.handbook()

        await self.run_strategy(alice, RenameFolder.request_constructor(folder_id, name=' HR '))
        await self.run_strategy(alice, SetAttributes.request_constructor(document_id, {'title': 'Hijacked'}))

        self.assertEqual((await self.get_entity(alice, folder_id)).name, 'HR')
        self.assertEqual((await self.get_entity(alice, document_id)).title, 'Expenses')


class SharingTests(StacksTestCase):
    async def test_a_grant_on_a_stack_reaches_what_is_created_after_it(self):
        alice, stack_id, folder_id, _ = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')

        later_id = await self.create_document(alice, folder_id, title='Leave')
        thread_id = await self.comment(alice, later_id, quote='30 days')

        self.assertIsInstance(await self.get_entity(vera, later_id), Document)
        self.assertIsInstance(await self.get_entity(vera, thread_id), Comment)
        with self.assertRaises(Forbidden):
            await self.update_document(vera, later_id, edits=[{'old': '30', 'new': '45'}])

    async def test_a_directly_shared_document_is_readable_without_its_stack(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        dana = await self.create_user('dana')

        await self.grant(alice, document_id, dana, 'editor')

        self.assertIsInstance(await self.get_entity(dana, document_id), Document)
        self.assertNotIsInstance(await self.get_entity(dana, stack_id), Stack)
        self.assertNotIsInstance(await self.get_entity(dana, folder_id), Folder)
        await self.update_document(dana, document_id, title='Expenses (draft)')

    async def test_a_moved_document_keeps_its_direct_grantees(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        dana = await self.create_user('dana')
        await self.grant(alice, document_id, dana, 'viewer')
        other_stack_id = await self.create_stack(alice, name='Archive')

        await self.run_strategy(alice, ReparentChild.request_constructor(document_id, other_stack_id))

        self.assertIsInstance(await self.get_entity(dana, document_id), Document)

    async def test_only_stacks_and_documents_hold_grants(self):
        alice, _, folder_id, document_id = await self.handbook()
        dana = await self.create_user('dana')
        thread_id = await self.comment(alice, document_id, quote='30 days')

        for unshared in (folder_id, thread_id):
            with self.assertRaises(Exception, msg=unshared):
                await self.run_strategy(alice, CreateGrant.request_constructor(
                    unshared, subject_id=dana.principal_entity_id, role_name='viewer'))


class CommentTests(StacksTestCase):
    async def test_a_viewer_comments_replies_and_resolves(self):
        alice, stack_id, _, document_id = await self.handbook()
        carol = await self.create_user('carol')
        await self.grant(alice, stack_id, carol, 'viewer')

        thread_id = await self.comment(carol, document_id, quote='reimbursed within 30 days')
        reply_id = await self.comment(alice, thread_id, body='Calendar.')
        await self.run_strategy(carol, UpdateComment.request_constructor(thread_id, resolved=True))

        thread, reply = await self.get_entity(carol, thread_id), await self.get_entity(carol, reply_id)
        self.assertEqual(thread.parent_id, document_id)
        self.assertEqual(thread.anchor['quote'], 'reimbursed within 30 days')
        self.assertEqual(thread.anchor['version'], (await self.get_entity(alice, document_id)).version)
        self.assertTrue(thread.resolved)
        self.assertEqual((reply.parent_id, reply.anchor, reply.resolved), (thread_id, None, None))

    async def test_a_reply_to_a_reply_joins_the_thread(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')
        reply_id = await self.comment(alice, thread_id, body='First.')

        second_id = await self.comment(alice, reply_id, body='Second.')

        self.assertEqual((await self.get_entity(alice, second_id)).parent_id, thread_id)

    async def test_every_thread_is_anchored_to_text_in_its_document(self):
        alice, _, _, document_id = await self.handbook()

        with self.assertRaises(InvalidRequest):
            await self.comment(alice, document_id)
        with self.assertRaises(Conflict):
            await self.comment(alice, document_id, quote='sixty days')
        with self.assertRaises(Conflict):
            await self.comment(alice, document_id, quote='Travel')
        thread_id = await self.comment(alice, document_id, quote='Travel', start=EXPENSES.rindex('Travel'))
        self.assertEqual((await self.get_entity(alice, thread_id)).anchor['start'], EXPENSES.rindex('Travel'))

    async def test_a_thread_on_an_outdated_version_is_refused(self):
        alice, _, _, document_id = await self.handbook()
        read = (await self.get_entity(alice, document_id)).version
        await self.update_document(alice, document_id, edits=[{'old': '30 days', 'new': '45 days'}])

        with self.assertRaises(Conflict):
            await self.comment(alice, document_id, quote='45 days', base_version=read)

    async def test_comments_are_created_only_by_their_strategy(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')

        with self.assertRaises(REFUSED):
            await self.run_strategy(alice, CreateEntity.request_constructor(
                document_id, entity_type_id=Comment.get_entity_type_id()))
        with self.assertRaises(Forbidden):
            await self.run_strategy(alice, SetAttributes.request_constructor(thread_id, {'resolved': True}))

    async def test_only_the_author_edits_a_comment(self):
        alice, stack_id, _, document_id = await self.handbook()
        carol = await self.create_user('carol')
        await self.grant(alice, stack_id, carol, 'viewer')
        thread_id = await self.comment(carol, document_id, quote='30 days')

        with self.assertRaises(Forbidden):
            await self.run_strategy(alice, UpdateComment.request_constructor(thread_id, body='Edited by Alice'))
        await self.run_strategy(carol, UpdateComment.request_constructor(thread_id, body='Business days?'))

        self.assertEqual((await self.get_entity(alice, thread_id)).body, 'Business days?')

    async def test_authors_delete_their_own_comments_and_editors_delete_any(self):
        alice, stack_id, _, document_id = await self.handbook()
        carol = await self.create_user('carol')
        dave = await self.create_user('dave')
        await self.grant(alice, stack_id, carol, 'viewer')
        await self.grant(alice, stack_id, dave, 'viewer')
        mine_id = await self.comment(carol, document_id, quote='30 days')
        theirs_id = await self.comment(dave, document_id, quote='portal')

        await self.run_strategy(carol, DeleteEntity.request_constructor(mine_id))
        with self.assertRaises(Forbidden):
            await self.run_strategy(carol, DeleteEntity.request_constructor(theirs_id))
        await self.run_strategy(alice, DeleteEntity.request_constructor(theirs_id))

        for gone in (mine_id, theirs_id):
            self.assertNotIsInstance(await self.get_entity(alice, gone), Comment)

    async def test_only_a_thread_is_resolved(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')
        reply_id = await self.comment(alice, thread_id, body='Yes.')

        with self.assertRaises(InvalidRequest):
            await self.run_strategy(alice, UpdateComment.request_constructor(reply_id, resolved=True))

    async def test_editing_the_body_never_writes_comments(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')
        before = (await self.get_entity(alice, thread_id)).version

        await self.update_document(alice, document_id, edits=[{'old': '30 days', 'new': '30 calendar days'}])

        self.assertEqual((await self.get_entity(alice, thread_id)).version, before)


class EditingTests(StacksTestCase):
    async def test_a_replacement_against_an_older_version_is_refused_with_the_current_one(self):
        alice, _, _, document_id = await self.handbook()
        read = (await self.get_entity(alice, document_id)).version
        current = await self.update_document(alice, document_id, body='Bob was first.', base_version=read)

        with self.assertRaises(Conflict) as raised:
            await self.update_document(alice, document_id, body='Alice overwrites.', base_version=read)

        self.assertEqual(raised.exception.details['version'], current)
        self.assertEqual((await self.get_entity(alice, document_id)).body, 'Bob was first.')

    async def test_a_replacement_needs_a_base_version_and_never_comes_with_edits(self):
        alice, _, _, document_id = await self.handbook()

        with self.assertRaises(InvalidRequest):
            await self.update_document(alice, document_id, body='No version.')
        with self.assertRaises(InvalidRequest):
            await self.update_document(alice, document_id, body='x', base_version=1, edits=[{'old': 'a', 'new': 'b'}])

    async def test_edits_to_different_passages_both_succeed_without_a_version(self):
        alice, _, _, document_id = await self.handbook()

        await self.update_document(alice, document_id, edits=[{'old': '30 days', 'new': '45 days'}])
        version = await self.update_document(alice, document_id, edits=[{'old': 'portal', 'new': 'travel portal'}])

        document = await self.get_entity(alice, document_id)
        self.assertIn('45 days', document.body)
        self.assertIn('travel portal', document.body)
        self.assertEqual(document.version, version)

    async def test_a_call_applies_all_its_edits_or_none_and_leaves_the_version(self):
        alice, _, _, document_id = await self.handbook()
        before = await self.get_entity(alice, document_id)

        with self.assertRaises(Conflict) as raised:
            await self.update_document(alice, document_id, edits=[
                {'old': '30 days', 'new': '45 days'},
                {'old': 'Travel', 'new': 'Trips'},
            ])

        after = await self.get_entity(alice, document_id)
        self.assertEqual((raised.exception.details['edit'], raised.exception.details['occurrences']), (1, 2))
        self.assertEqual((after.body, after.version), (before.body, before.version))

    async def test_the_same_passage_edited_twice_fails_the_second_time(self):
        alice, _, _, document_id = await self.handbook()
        await self.update_document(alice, document_id, edits=[{'old': '30 days', 'new': '45 days'}])

        with self.assertRaises(Conflict):
            await self.update_document(alice, document_id, edits=[{'old': '30 days', 'new': '60 days'}])

    async def test_edits_with_a_stale_base_version_are_refused(self):
        alice, _, _, document_id = await self.handbook()
        read = (await self.get_entity(alice, document_id)).version
        await self.update_document(alice, document_id, title='Expenses policy')

        with self.assertRaises(Conflict):
            await self.update_document(alice, document_id, base_version=read, edits=[{'old': 'portal', 'new': 'site'}])


class FindingTests(StacksTestCase):
    async def test_my_stacks_are_the_top_level_stacks_i_own(self):
        alice, stack_id, _, _ = await self.handbook()
        bob = await self.create_user('bob')
        await self.create_stack(bob, name="Bob's")

        mine = await self.listed(alice, type_ids=frozenset({Stack.get_entity_type_id()}),
                                 where=AllOf((Equal('parent_id', None), Equal('owner', alice.principal_entity_id))))

        self.assertEqual([s.entity_id for s in mine], [stack_id])

    async def test_shared_with_me_lists_stacks_and_documents_granted_to_me(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        other_stack_id = await self.create_stack(alice, name='Private')
        loose_id = await self.create_document(alice, other_stack_id, title='Loose')
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')
        await self.grant(alice, loose_id, vera, 'viewer')

        shared = await self.listed(vera, granted_to_me=True, type_ids=frozenset({
            Stack.get_entity_type_id(), Document.get_entity_type_id()}))

        self.assertEqual({e.entity_id for e in shared}, {stack_id, loose_id})

    async def test_every_document_in_a_stack_is_one_query(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        top_id = await self.create_document(alice, stack_id, title='Welcome')

        found = await self.listed(alice, type_ids=frozenset({Document.get_entity_type_id()}),
                                  where=ContainsValue('ancestor_ids', stack_id))

        self.assertEqual({d.entity_id for d in found}, {document_id, top_id})


class SelectionCommentTests(StacksTestCase):
    """A thread on any selection: its quote is the body between the selection's ends, formatting and all."""
    BODY = EXPENSES + "\n- Economy class\n- **Receipts** for everything\n\nQuestions go to finance.\n"

    async def test_a_thread_on_a_passage_across_formatting_paragraphs_and_a_list(self):
        alice, stack_id, _, _ = await self.handbook()
        document_id = await self.create_document(alice, stack_id, title='Travel', body=self.BODY)
        quote = 'the portal.\n\n- Economy class\n- **Receipts** for'
        thread_id = await self.comment(alice, document_id, quote=quote, start=self.BODY.index(quote))
        anchor = (await self.get_entity(alice, thread_id)).anchor
        self.assertEqual((anchor['quote'], anchor['start']), (quote, self.BODY.index(quote)))

    async def test_a_quote_may_be_long_but_not_without_limit(self):
        alice, stack_id, _, _ = await self.handbook()
        body = '\n\n'.join(f"Paragraph {i}: the **{i}th** rule of travel." for i in range(600))
        document_id = await self.create_document(alice, stack_id, title='Rules', body=body)
        quote = body[:9_000]
        thread_id = await self.comment(alice, document_id, quote=quote, start=0)
        self.assertEqual(len((await self.get_entity(alice, thread_id)).anchor['quote']), 9_000)
        with self.assertRaises(InvalidRequest):
            await self.comment(alice, document_id, quote=body[:10_001], start=0)
