"""Uploading a Markdown file as a document (STACKS_TDD.md, Uploading a file)."""
import json

from django.test import SimpleTestCase

from graphcore.public.errors import Forbidden, NotFound
from graphcore.public.strategies import StrategyRequestPayload

from stacks.strategies import UploadDocument
from stacks.tests.support import StacksTestCase
from stacks.uploads import title_of

FILE = "# Travel policy\n\nBook through the portal.\n\n```md\n# not a title\n```\n"


class TitleTests(SimpleTestCase):
    def test_the_first_level_one_heading_is_the_title(self):
        self.assertEqual(title_of('notes.md', "Intro line\n\n## Sub\n\n# Travel policy #\n"), 'Travel policy')

    def test_a_heading_inside_a_code_block_is_not_the_title(self):
        self.assertEqual(title_of('team-onboarding_guide.md', "```\n# shell comment\n```\nNo heading.\n"), 'team onboarding guide')

    def test_without_a_heading_the_file_name_without_folders_or_extension(self):
        self.assertEqual(title_of('docs/2026/Q4_plan.markdown', 'text'), 'Q4 plan')
        self.assertEqual(title_of('.md', ''), 'Untitled')


class UploadTests(StacksTestCase):
    async def test_an_upload_becomes_a_document_with_the_files_text(self):
        alice, _, folder_id, _ = await self.handbook()

        done = await self.run_strategy(alice, UploadDocument.request_constructor(folder_id, filename='travel.md', body=FILE))

        document = await self.get_entity(alice, done.ret_val['document_id'])
        self.assertEqual((document.title, document.body, document.parent_id), ('Travel policy', FILE, folder_id))
        self.assertEqual(done.ret_val['title'], 'Travel policy')

    async def test_a_given_title_wins(self):
        alice, stack_id, _, _ = await self.handbook()

        done = await self.run_strategy(alice, UploadDocument.request_constructor(stack_id, filename='a.md', body=FILE, title='Trips'))

        self.assertEqual((await self.get_entity(alice, done.ret_val['document_id'])).title, 'Trips')

    async def test_a_viewer_cannot_upload(self):
        alice, stack_id, _, _ = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')

        with self.assertRaises(Forbidden):
            await self.run_strategy(vera, UploadDocument.request_constructor(stack_id, filename='a.md', body='x'))


def shell_request(how: dict, filename: str, body: str) -> StrategyRequestPayload:
    """What an agent's shell sends: the tool's `request`, with the file read into `param_config`."""
    sent = how['request']['strategy']
    return StrategyRequestPayload(
        strategy_name=sent['strategy_name'], target_entity_id=sent['target_entity_id'],
        param_config={'filename': filename, 'body': body},
    )


class AgentUploadTests(StacksTestCase):
    async def test_stacks_and_folders_offer_upload_first_and_say_to_use_it_for_files(self):
        alice, stack_id, folder_id, _ = await self.handbook()

        for at in (stack_id, folder_id):
            place = await self.open_place(alice, at)
            self.assertEqual(place.tools[0], 'upload_document')
            self.assertIn('use `upload_document`', place.text)

    async def test_the_tool_runs_nothing_and_its_token_lets_the_shell_upload_once_there(self):
        alice, _, folder_id, _ = await self.handbook()

        called = await self.call_tool(alice, folder_id, 'upload_document')
        how = called['result']
        self.assertNotIn('created', called)
        self.assertEqual(how['request']['strategy']['target_entity_id'], folder_id)
        self.assertIn('filename', json.dumps(how['schema']))

        outcome = await self.run_with_strategy_token(how['token'], shell_request(how, 'travel.md', FILE))

        document = await self.get_entity(alice, outcome.ret_val['document_id'])
        self.assertEqual((document.title, document.parent_id, document.owner), ('Travel policy', folder_id, alice.principal_entity_id))

    async def test_the_token_covers_only_uploading_into_that_place(self):
        alice, stack_id, folder_id, document_id = await self.handbook()
        how = (await self.call_tool(alice, folder_id, 'upload_document'))['result']

        elsewhere = shell_request(how, 'a.md', 'x')
        elsewhere.target_entity_id = stack_id
        with self.assertRaises((Forbidden, NotFound)):
            await self.run_with_strategy_token(how['token'], elsewhere)
