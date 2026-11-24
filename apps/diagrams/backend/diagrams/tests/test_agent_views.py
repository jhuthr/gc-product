"""What an agent reads and does over MCP, and the read token behind `look`."""
from graphcore.agent_frontend import AgentError
from graphcore.public.errors import Forbidden, NotFound
from graphcore.public.strategies import StrategyRequestPayload

from diagrams.tests.support import FLOW, DiagramsTestCase


def page_request(how: dict) -> StrategyRequestPayload:
    """What the render page sends with the token: the tool's request, unchanged."""
    sent = how['request']['strategy']
    return StrategyRequestPayload(strategy_name=sent['strategy_name'], target_entity_id=sent['target_entity_id'], param_config={})


class AgentViewTests(DiagramsTestCase):
    async def test_home_explains_diagrams_and_lists_mine(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)

        place = await self.open_place(alice, '/diagrams')

        self.assertIn('Mermaid', place.text)
        self.assertIn(diagram_id, place.text)
        self.assertEqual(place.tools, ('create_diagram',))

    async def test_a_diagram_shows_its_source_verbatim_and_how_to_embed_and_look(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)

        place = await self.open_place(alice, diagram_id)

        self.assertIn(f"```mermaid\n{FLOW}\n```", place.text)
        self.assertIn(f"line of its own in the document's body, with `update_document`:\n{diagram_id}", place.text)
        self.assertIn(f"/diagrams/render#id={diagram_id}&token=<token>", place.text)
        self.assertEqual(place.tools, ('look', 'update_diagram'))

    async def test_an_agent_fixes_a_diagram_by_quoting_it(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)

        await self.call_tool(alice, diagram_id, 'update_diagram', {'edits': [{'old': 'flowchart LR', 'new': 'flowchart TD'}]})

        self.assertIn('flowchart TD', (await self.open_place(alice, diagram_id)).text)

    async def test_a_broken_edit_tells_the_agent_the_line(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)

        with self.assertRaises(AgentError) as raised:
            await self.call_tool(alice, diagram_id, 'update_diagram', {'edits': [{'old': 'Pay[Pay]', 'new': 'Pay[Pay'}]})

        self.assertIn('line', str(raised.exception))

    async def test_look_runs_nothing_and_its_token_reads_that_diagram_only(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)
        other_id = await self.create_diagram(alice, title='Other')

        called = await self.call_tool(alice, diagram_id, 'look')
        how = called['result']
        outcome = await self.run_with_strategy_token(how['token'], page_request(how))

        self.assertEqual((outcome.ret_val['source'], outcome.ret_val['title']), (FLOW, 'Approval flow'))
        elsewhere = page_request(how)
        elsewhere.target_entity_id = other_id
        with self.assertRaises((Forbidden, NotFound)):
            await self.run_with_strategy_token(how['token'], elsewhere)
        edit = page_request(how)
        edit.strategy_name = 'UpdateDiagram'
        edit.param_config = {'title': 'Hijacked'}
        with self.assertRaises((Forbidden, NotFound)):
            await self.run_with_strategy_token(how['token'], edit)
