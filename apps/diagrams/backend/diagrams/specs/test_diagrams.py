"""Diagrams' requirements and worked examples (DIAGRAMS_TDD.md), as its clients see them."""
from graphcore.public.live_testing import scenario

from diagrams.specs.dsl import DiagramsDsl, render_page_reads

FLOW = "flowchart TD\n  Submit[Submit expense] --> Review{Under $500?}\n  Review -->|yes| Pay[Pay]\n  Review -->|no| Lead[Lead approves]\n"


@scenario('R1', 'An agent draws a personal diagram over MCP')
async def _(d: DiagramsDsl):
    alice = d.as_('Alice')

    made = await alice.agent_calls('/diagrams', 'create_diagram', title='Approval flow', source=FLOW)

    diagram = made['result']['diagram_id']
    await alice.deletes_later(diagram)
    assert 'Approval flow' in await alice.agent_opens('/diagrams')
    assert f"```mermaid\n{FLOW}\n```" in await alice.agent_opens(diagram)


@scenario('R2', 'A broken edit is refused with its line, and nothing is saved')
async def _(d: DiagramsDsl):
    alice = d.as_('Alice')
    diagram = (await alice.agent_calls('/diagrams', 'create_diagram', title='Flow', source=FLOW))['result']['diagram_id']
    await alice.deletes_later(diagram)
    before = await alice.reads(diagram)

    broken = await alice.agent_calls(diagram, 'update_diagram', edits=[{'old': 'Pay[Pay]', 'new': 'Pay[Pay'}])

    assert 'line' in broken['refused'], broken
    after = await alice.reads(diagram)
    assert (after['source'], after['version']) == (before['source'], before['version'])


@scenario('R3', 'An agent changes the layout by quoting one line')
async def _(d: DiagramsDsl):
    alice = d.as_('Alice')
    diagram = (await alice.agent_calls('/diagrams', 'create_diagram', title='Flow', source=FLOW))['result']['diagram_id']
    await alice.deletes_later(diagram)

    done = await alice.agent_calls(diagram, 'update_diagram', edits=[{'old': 'flowchart TD', 'new': 'flowchart LR'}])

    assert done.get('ok'), done
    assert (await alice.reads(diagram))['source'].startswith('flowchart LR')


@scenario('R4', 'Look: the render page reads the diagram with the token alone, and can do nothing else')
async def _(d: DiagramsDsl):
    alice = d.as_('Alice')
    diagram = (await alice.agent_calls('/diagrams', 'create_diagram', title='Flow', source=FLOW))['result']['diagram_id']
    await alice.deletes_later(diagram)

    how = (await alice.agent_calls(diagram, 'look'))['result']
    status, read = await render_page_reads(how, diagram)

    assert status == 200 and read['results'][0]['status'] == 'succeeded', read
    assert read['results'][0]['ret_val']['source'] == FLOW
    status, edit = await render_page_reads(how, diagram, as_strategy='UpdateDiagram', title='Hijacked')
    assert status in (401, 403, 404) or edit['results'][0]['status'] != 'succeeded', edit
    assert (await alice.reads(diagram))['title'] == 'Flow'
