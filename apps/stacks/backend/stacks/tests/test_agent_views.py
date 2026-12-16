"""What an agent reads and does over MCP: the same views and tools `/mcp` serves."""
from graphcore.agent_frontend import AgentError

from stacks.strategies import UpdateComment
from stacks.tests.support import EXPENSES, StacksTestCase


class HomeTests(StacksTestCase):
    async def test_home_lists_my_stacks_and_what_is_shared_with_me(self):
        alice, stack_id, _, document_id = await self.handbook()
        bob = await self.create_user('bob')
        bobs_id = await self.create_stack(bob, name='Bob notes')
        await self.grant(alice, document_id, bob, 'viewer')

        place = await self.open_place(bob, '/stacks')

        mine, shared = place.text.split('## Shared with me')
        self.assertIn(bobs_id, mine)
        self.assertIn(document_id, shared)
        self.assertNotIn(stack_id, place.text)
        self.assertEqual(place.tools, ('create_stack',))

    async def test_an_agent_creates_a_stack_from_home(self):
        alice = await self.create_user('alice')

        result = await self.call_tool(alice, '/stacks', 'create_stack', {'name': 'Research'})

        self.assertTrue(result['ok'])
        self.assertIn('Research', (await self.open_place(alice, '/stacks')).text)


class StackViewTests(StacksTestCase):
    async def test_a_stack_shows_its_outline_folders_first(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        welcome_id = await self.create_document(alice, stack_id, title='Welcome')

        place = await self.open_place(alice, stack_id)

        self.assertIn('Stack: Handbook', place.text)
        outline = place.text.split('## Contents', 1)[1]
        self.assertLess(outline.index(folder_id), outline.index(welcome_id))
        self.assertRegex(outline, r'├── Policies/  gc://\S+\n(│   | {4})└── Expenses  gc://')
        self.assertIn('## Working with documents', place.text)
        self.assertIn('update_document', place.text.split('## Working with documents')[1])
        self.assertIn('Stacks is a wiki', place.text)
        self.assertIn(document_id, outline)
        self.assertEqual(place.tools, ('upload_document', 'create_document', 'create_folder', 'create_diagram', 'upload_diagram', 'update_stack'))

    async def test_an_agent_creates_a_document_in_a_folder_of_the_stack(self):
        alice, stack_id, folder_id, _ = await self.handbook()

        result = await self.call_tool(alice, stack_id, 'create_document',
                                      {'title': 'Travel', 'body': 'Book early.', 'folder': folder_id})

        created = await self.get_entity(alice, result['result']['document_id'])
        self.assertEqual((created.title, created.parent_id), ('Travel', folder_id))

    async def test_a_folder_shows_its_contents_and_where_it_is(self):
        alice, stack_id, folder_id, document_id = await self.handbook()

        place = await self.open_place(alice, folder_id)

        self.assertIn('Folder: Policies', place.text)
        self.assertIn(stack_id, place.text)
        self.assertIn(document_id, place.text)


class DocumentViewTests(StacksTestCase):
    async def test_a_document_shows_its_version_its_body_verbatim_and_open_threads(self):
        alice, _, _, document_id = await self.handbook()
        open_id = await self.comment(alice, document_id, quote='30 days')
        done_id = await self.comment(alice, document_id, body='Fixed.', quote='portal')
        await self.run_strategy(alice, UpdateComment.request_constructor(done_id, resolved=True))
        version = (await self.get_entity(alice, document_id)).version

        place = await self.open_place(alice, document_id)

        self.assertIn(f'Version {version}', place.text)
        self.assertIn(EXPENSES.strip(), place.text)
        self.assertIn('## Open threads (1)', place.text)
        self.assertIn(open_id, place.text)
        self.assertIn('“30 days”', place.text)
        self.assertNotIn(done_id, place.text)
        self.assertEqual(place.tools, ('update_document', 'comment', 'move_document', 'delete_document'))

    async def test_an_agent_patches_a_passage_it_quotes(self):
        alice, _, _, document_id = await self.handbook()

        result = await self.call_tool(alice, document_id, 'update_document',
                                      {'edits': [{'old': 'within 30 days', 'new': 'within 45 days'}]})

        self.assertTrue(result['ok'])
        self.assertIn('within 45 days', (await self.get_entity(alice, document_id)).body)
        self.assertIn('within 45 days', (await self.open_place(alice, document_id)).text)

    async def test_an_ambiguous_patch_is_refused_and_names_the_edit_and_count(self):
        alice, _, _, document_id = await self.handbook()

        with self.assertRaises(AgentError) as raised:
            await self.call_tool(alice, document_id, 'update_document',
                                 {'edits': [{'old': 'Travel', 'new': 'Trips'}]})

        self.assertIn('Edit 0', str(raised.exception))
        self.assertIn('2 times', str(raised.exception))

    async def test_a_thread_whose_passage_is_gone_is_listed_as_detached(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='Book through the portal.')
        await self.update_document(alice, document_id, edits=[{'old': 'Book through the portal.\n', 'new': ''}])

        place = await self.open_place(alice, document_id)

        detached = place.text.split('## Detached threads', 1)
        self.assertEqual(len(detached), 2)
        self.assertIn(thread_id, detached[1])

    async def test_a_viewer_sees_the_tools_and_is_refused_an_edit(self):
        alice, stack_id, _, document_id = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')

        place = await self.open_place(vera, document_id)
        self.assertIn('update_document', place.tools)
        with self.assertRaises(AgentError) as raised:
            await self.call_tool(vera, document_id, 'update_document', {'title': 'Mine'})
        self.assertEqual(raised.exception.code, 'Refused')
        await self.call_tool(vera, document_id, 'comment', {'body': 'Which portal?', 'quote': 'portal'})

    async def test_a_stranger_cannot_open_a_document(self):
        _, _, _, document_id = await self.handbook()
        mallory = await self.create_user('mallory')

        with self.assertRaises(AgentError) as raised:
            await self.open_place(mallory, document_id)
        self.assertEqual(raised.exception.code, 'NotFound')


class ThreadViewTests(StacksTestCase):
    async def test_a_thread_shows_its_quote_and_replies_and_an_agent_replies(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days', body='Calendar or business days?')

        await self.call_tool(alice, thread_id, 'reply', {'body': 'Calendar days.'})
        place = await self.open_place(alice, thread_id)

        self.assertIn('Thread (open)', place.text)
        self.assertIn('Quote: “30 days”', place.text)
        self.assertIn('Calendar or business days?', place.text)
        self.assertIn('Calendar days.', place.text)
        self.assertEqual(place.tools, ('reply', 'update_comment'))

    async def test_an_agent_resolves_a_thread(self):
        alice, _, _, document_id = await self.handbook()
        thread_id = await self.comment(alice, document_id, quote='30 days')

        await self.call_tool(alice, thread_id, 'update_comment', {'resolved': True})

        self.assertIn('Thread (resolved)', (await self.open_place(alice, thread_id)).text)


class SelectionThreadListingTests(StacksTestCase):
    async def test_a_thread_across_paragraphs_is_one_line_of_the_list_and_whole_in_its_place(self):
        alice, _, _, document_id = await self.handbook()
        quote = '30 days of submission.\n\n## Travel\n\nBook'
        thread_id = await self.comment(alice, document_id, quote=quote)

        listed = await self.open_place(alice, document_id)
        self.assertIn('- “30 days of submission. ## Travel Book”', listed.text)
        self.assertIn(f"Quote: “{quote}”", (await self.open_place(alice, thread_id)).text)

    async def test_an_agent_quotes_as_before(self):
        alice, _, _, document_id = await self.handbook()
        await self.call_tool(alice, document_id, 'comment', {'body': 'Calendar days?', 'quote': '30 days'})
        for quote in ('Travel', 'sixty days'):
            with self.subTest(quote), self.assertRaises(AgentError):
                await self.call_tool(alice, document_id, 'comment', {'body': 'x', 'quote': quote})
