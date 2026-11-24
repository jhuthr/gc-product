"""Diagrams' invariants (DIAGRAMS_TDD.md, Invariants), through the real executor and the real syntax check."""
from django.test import SimpleTestCase

from graphcore.public.errors import Conflict, Forbidden, InvalidRequest
from graphcore.public.strategies import SetAttributes

from diagrams.entities import Diagram
from diagrams.strategies.diagrams import title_from_filename
from diagrams.syntax import problems
from diagrams.tests.support import FLOW, DiagramsTestCase


class TitleTests(SimpleTestCase):
    def test_an_uploaded_diagram_is_named_after_its_file(self):
        self.assertEqual(title_from_filename('docs/expense_approval-flow.mmd'), 'expense approval flow')
        self.assertEqual(title_from_filename('.mmd'), 'Untitled diagram')


class CheckerTests(SimpleTestCase):
    def test_the_syntax_check_can_run_here(self):
        self.assertEqual(problems(), [])


class DiagramTests(DiagramsTestCase):
    async def test_a_diagram_without_a_target_is_personal(self):
        alice = await self.create_user('alice')
        bob = await self.create_user('bob')

        diagram_id = await self.create_diagram(alice)

        diagram = await self.get_entity(alice, diagram_id)
        self.assertIsInstance(diagram, Diagram)
        self.assertEqual((diagram.title, diagram.source, diagram.parent_id), ('Approval flow', FLOW, None))
        self.assertNotIsInstance(await self.get_entity(bob, diagram_id), Diagram)

    async def test_source_that_does_not_parse_is_refused_with_the_line(self):
        alice = await self.create_user('alice')

        with self.assertRaises(InvalidRequest) as raised:
            await self.create_diagram(alice, source="flowchart LR\n  A[Submit --> B\n")

        self.assertIn('line', str(raised.exception))

    async def test_an_edit_that_breaks_the_source_saves_nothing(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)
        before = await self.get_entity(alice, diagram_id)

        with self.assertRaises(InvalidRequest):
            await self.update_diagram(alice, diagram_id, edits=[{'old': 'Submit[Submit expense]', 'new': 'Submit[Submit expense'}])

        after = await self.get_entity(alice, diagram_id)
        self.assertEqual((after.source, after.version), (before.source, before.version))

    async def test_edits_change_the_source_by_quoting_it(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)

        await self.update_diagram(alice, diagram_id, edits=[{'old': 'flowchart LR', 'new': 'flowchart TD'}], title='Approvals')

        diagram = await self.get_entity(alice, diagram_id)
        self.assertTrue(diagram.source.startswith('flowchart TD'))
        self.assertEqual(diagram.title, 'Approvals')

    async def test_a_stale_replacement_is_refused_with_the_current_version(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)
        read = (await self.get_entity(alice, diagram_id)).version
        current = await self.update_diagram(alice, diagram_id, title='Renamed')

        with self.assertRaises(Conflict) as raised:
            await self.update_diagram(alice, diagram_id, source='flowchart LR\n  A --> B', base_version=read)

        self.assertEqual(raised.exception.details['version'], current)

    async def test_title_and_source_change_only_through_diagrams_strategies(self):
        alice = await self.create_user('alice')
        diagram_id = await self.create_diagram(alice)

        await self.run_strategy(alice, SetAttributes.request_constructor(diagram_id, {'source': 'x', 'title': 'x'}))

        diagram = await self.get_entity(alice, diagram_id)
        self.assertEqual((diagram.title, diagram.source), ('Approval flow', FLOW))

    async def test_a_viewer_reads_and_cannot_edit(self):
        alice = await self.create_user('alice')
        vera = await self.create_user('vera')
        diagram_id = await self.create_diagram(alice)
        await self.grant(alice, diagram_id, vera, 'viewer')

        self.assertIsInstance(await self.get_entity(vera, diagram_id), Diagram)
        with self.assertRaises(Forbidden):
            await self.update_diagram(vera, diagram_id, title='Mine')
