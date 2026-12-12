"""Moving and deleting documents and folders: within a stack, across stacks, and by an agent."""
from graphcore.agent_frontend import AgentError
from graphcore.public.errors import Forbidden, InvalidRequest, NotFound
from graphcore.public.strategies import DeleteEntity, ReparentChild

from stacks.entities import Comment, Document, Folder
from stacks.tests.support import StacksTestCase

REFUSED = (Forbidden, NotFound, InvalidRequest)


class MoveTests(StacksTestCase):
    async def test_a_document_moves_up_to_the_stack_and_into_a_sibling_folder(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        sibling_id = await self.create_folder(alice, stack_id, name='Archive')

        await self.move(alice, document_id, stack_id)
        self.assertEqual((await self.get_entity(alice, document_id)).parent_id, stack_id)
        await self.move(alice, document_id, sibling_id)
        self.assertEqual((await self.get_entity(alice, document_id)).parent_id, sibling_id)

    async def test_a_folder_moves_with_everything_in_it(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        inner_id = await self.create_folder(alice, folder_id, name='Inner')
        deep_id = await self.create_document(alice, inner_id, title='Deep')
        target_id = await self.create_folder(alice, stack_id, name='Archive')

        await self.move(alice, folder_id, target_id)

        moved = await self.get_entity(alice, folder_id)
        self.assertEqual(moved.parent_id, target_id)
        for child_id in (document_id, deep_id):
            self.assertIn(target_id, (await self.get_entity(alice, child_id)).ancestor_ids)
        self.assertEqual((await self.get_entity(alice, deep_id)).parent_id, inner_id)

    async def test_a_document_and_a_folder_move_to_another_stack(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        other_id = await self.create_stack(alice, name='Private')
        thread_id = await self.comment(alice, document_id, quote='30 days')

        await self.move(alice, document_id, other_id)
        await self.move(alice, folder_id, other_id)

        document = await self.get_entity(alice, document_id)
        self.assertEqual((document.parent_id, (await self.get_entity(alice, folder_id)).parent_id), (other_id, other_id))
        self.assertIn(other_id, document.ancestor_ids)
        self.assertNotIn(stack_id, document.ancestor_ids)
        self.assertEqual((await self.get_entity(alice, thread_id)).parent_id, document_id)

    async def test_moving_out_of_a_shared_stack_withdraws_the_old_stacks_members(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'editor')
        private_id = await self.create_stack(alice, name='Private')
        self.assertIsInstance(await self.get_entity(vera, document_id), Document)

        await self.move(alice, document_id, private_id)
        await self.move(alice, folder_id, private_id)

        for moved in (document_id, folder_id):
            self.assertNotIsInstance(await self.get_entity(vera, moved), (Document, Folder))
        with self.assertRaises(Forbidden):
            await self.update_document(vera, document_id, title='Still mine?')

    async def test_a_folder_does_not_move_into_itself_or_a_folder_inside_it(self):
        alice, stack_id, folder_id, _ = await self.handbook()
        inner_id = await self.create_folder(alice, folder_id, name='Inner')
        deep_id = await self.create_folder(alice, inner_id, name='Deep')

        for target in (folder_id, inner_id, deep_id):
            with self.assertRaises(InvalidRequest):
                await self.move(alice, folder_id, target)
        self.assertEqual((await self.get_entity(alice, folder_id)).parent_id, stack_id)
        self.assertEqual((await self.get_entity(alice, deep_id)).parent_id, inner_id)

    async def test_the_kernels_reparent_is_closed_on_folders(self):
        alice, _, folder_id, _ = await self.handbook()
        inner_id = await self.create_folder(alice, folder_id, name='Inner')

        with self.assertRaises(REFUSED):
            await self.run_strategy(alice, ReparentChild.request_constructor(folder_id, inner_id))

    async def test_nothing_moves_into_a_document_or_a_comment(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        other_id = await self.create_document(alice, stack_id, title='Other')
        thread_id = await self.comment(alice, document_id, quote='30 days')

        for target in (document_id, thread_id):
            for moving in (other_id, folder_id):
                with self.assertRaises(REFUSED):
                    await self.move(alice, moving, target)

    async def test_moving_needs_to_write_the_item_and_to_create_in_the_target(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')
        private_id = await self.create_stack(alice, name='Private')
        veras_id = await self.create_stack(vera, name='Veras')

        with self.assertRaises(REFUSED):
            await self.move(vera, document_id, veras_id)  # a viewer does not move what she cannot change
        with self.assertRaises(REFUSED):
            await self.move(alice, document_id, await self.create_stack(vera, name='Not shared'))
        self.assertEqual((await self.get_entity(alice, document_id)).parent_id, folder_id)
        self.assertIsNotNone(private_id)

    async def test_an_agent_moves_a_document_and_a_folder_and_sees_them_there(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        other_id = await self.create_stack(alice, name='Private')

        document_place = await self.open_place(alice, document_id)
        self.assertIn('move_document', document_place.tools)
        result = await self.call_tool(alice, document_id, 'move_document', {'parent_id': other_id})
        await self.call_tool(alice, folder_id, 'move_folder', {'parent_id': other_id})

        self.assertTrue(result['ok'])
        outline = (await self.open_place(alice, other_id)).text
        self.assertIn(document_id, outline)
        self.assertIn(folder_id, outline)
        self.assertNotIn(document_id, (await self.open_place(alice, stack_id)).text)
        with self.assertRaises(AgentError):
            await self.call_tool(alice, folder_id, 'move_folder', {'parent_id': folder_id})


class DeleteTests(StacksTestCase):
    async def test_a_document_is_deleted_with_its_comments(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')

        await self.run_strategy(alice, DeleteEntity.request_constructor(document_id))

        for gone in (document_id, thread_id):
            self.assertNotIsInstance(await self.get_entity(alice, gone), (Document, Folder, Comment))
        self.assertIsInstance(await self.get_entity(alice, folder_id), Folder)

    async def test_a_folder_is_deleted_with_everything_in_it(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        inner_id = await self.create_folder(alice, folder_id, name='Inner')
        deep_id = await self.create_document(alice, inner_id, title='Deep')
        kept_id = await self.create_document(alice, stack_id, title='Kept')

        await self.run_strategy(alice, DeleteEntity.request_constructor(folder_id))

        for gone in (folder_id, document_id, inner_id, deep_id):
            self.assertNotIsInstance(await self.get_entity(alice, gone), (Document, Folder, Comment))
        self.assertIsInstance(await self.get_entity(alice, kept_id), Document)

    async def test_a_viewer_cannot_delete(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')

        for entry in (document_id, folder_id):
            with self.assertRaises(REFUSED):
                await self.run_strategy(vera, DeleteEntity.request_constructor(entry))

    async def test_an_agent_deletes_a_document_and_a_folder_with_contents(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        solo_id = await self.create_document(alice, stack_id, title='Solo')

        self.assertIn('delete_folder', (await self.open_place(alice, folder_id)).tools)
        await self.call_tool(alice, solo_id, 'delete_document', {})
        await self.call_tool(alice, folder_id, 'delete_folder', {})

        outline = (await self.open_place(alice, stack_id)).text
        for gone in (solo_id, folder_id, document_id):
            self.assertNotIn(gone, outline)
        with self.assertRaises(AgentError):
            await self.open_place(alice, document_id)
