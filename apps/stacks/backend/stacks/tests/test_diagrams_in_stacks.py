"""Diagrams inside stacks and folders (DIAGRAMS_TDD.md, Containment and placement), as Stacks admits them."""
from diagrams.entities import Diagram
from stacks.tests.support import StacksTestCase
from stacks.tests.test_uploads import shell_request

FLOW = "flowchart LR\n  A[Submit] --> B[Approve]\n"


class DiagramsInStacksTests(StacksTestCase):
    async def test_an_agent_draws_a_diagram_in_a_folder_and_the_stack_shows_it(self):
        alice, stack_id, folder_id, _ = await self.handbook()

        called = await self.call_tool(alice, folder_id, 'create_diagram', {'title': 'Approval flow', 'source': FLOW})

        diagram_id = called['result']['diagram_id']
        self.assertEqual((await self.get_entity(alice, diagram_id)).parent_id, folder_id)
        place = await self.open_place(alice, stack_id)
        self.assertRegex(place.text, rf'Approval flow \(diagram\)  {diagram_id}')
        self.assertIn('`create_diagram`', place.text)
        self.assertIn('create_diagram', place.tools)

    async def test_a_viewer_of_the_stack_reads_its_diagrams(self):
        alice, stack_id, folder_id, _ = await self.handbook()
        vera = await self.create_user('vera')
        await self.grant(alice, stack_id, vera, 'viewer')
        diagram_id = (await self.call_tool(alice, folder_id, 'create_diagram', {'title': 'Flow', 'source': FLOW}))['result']['diagram_id']

        self.assertIsInstance(await self.get_entity(vera, diagram_id), Diagram)

    async def test_a_mermaid_file_uploads_from_the_shell_and_is_checked(self):
        alice, _, folder_id, _ = await self.handbook()
        how = (await self.call_tool(alice, folder_id, 'upload_diagram'))['result']

        request = shell_request(how, 'expense_approval-flow.mmd', FLOW)
        request.param_config = {'filename': 'expense_approval-flow.mmd', 'source': FLOW}
        outcome = await self.run_with_strategy_token(how['token'], request)

        diagram = await self.get_entity(alice, outcome.ret_val['diagram_id'])
        self.assertEqual((diagram.title, diagram.source, diagram.parent_id), ('expense approval flow', FLOW, folder_id))
