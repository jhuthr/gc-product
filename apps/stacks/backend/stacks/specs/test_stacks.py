"""Stacks' requirements and worked examples (STACKS_TDD.md), as its clients see them."""
import asyncio
import json

from graphcore.public.live_testing import scenario

from stacks.specs.dsl import StacksDsl, shell_uploads

EXPENSES = (
    "# Expenses\n\nTravel expenses are reimbursed within 30 days of submission.\n\n"
    "## Travel\n\nBook through the portal.\n"
)


@scenario('R1', 'A personal stack is its owner’s alone')
async def _(s: StacksDsl):
    alice, bob = s.as_('Alice'), s.as_('Bob')

    notes = await alice.creates_a_stack('Notes')

    assert await alice.can_read(notes)
    assert not await bob.can_read(notes)


@scenario('R1', 'Deleting a stack deletes everything in it')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    policies = await alice.creates_a_folder('Policies', inside=handbook)
    expenses = await alice.writes_a_document('Expenses', inside=policies, body=EXPENSES)
    thread = await alice.comments_on(expenses, quote='30 days', body='Calendar days?')

    await alice.deletes(handbook)

    for gone in (handbook, policies, expenses, thread):
        assert not await alice.can_read(gone)


@scenario('R2', 'An editor files a document into another folder')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    policies = await alice.creates_a_folder('Policies', inside=handbook)
    archive = await alice.creates_a_folder('Archive', inside=handbook)
    expenses = await alice.writes_a_document('Expenses', inside=policies)

    await alice.moves(expenses, into=archive)

    assert await alice.documents_in(archive) == [expenses]
    assert await alice.documents_in(policies) == []


@scenario('R2', 'A folder with its contents moves to another stack, and the old stack’s members lose it')
async def _(s: StacksDsl):
    alice, vera = s.as_('Alice'), s.as_('Vera')
    handbook = await alice.creates_a_stack('Handbook')
    private = await alice.creates_a_stack('Private')
    await alice.shares(handbook, with_=vera, as_='viewer')
    drafts = await alice.creates_a_folder('Drafts', inside=handbook)
    memo = await alice.writes_a_document('Memo', inside=drafts)
    assert await vera.can_read(memo)

    await alice.moves_into(drafts, private, folder=True)

    assert await alice.documents_in(drafts) == [memo]
    assert await alice.can_read(memo)
    assert not await vera.can_read(drafts)
    assert not await vera.can_read(memo)


@scenario('R2', 'A folder does not move into itself or one of its own folders')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    outer = await alice.creates_a_folder('Outer', inside=handbook)
    inner = await alice.creates_a_folder('Inner', inside=outer)

    for target in (outer, inner):
        assert (await alice.tries_to_move_folder(outer, into=target))['status'] != 'succeeded'


@scenario('R2', 'An agent moves a document to another stack and deletes a folder with its contents')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    private = await alice.creates_a_stack('Private')
    memo = await alice.writes_a_document('Memo', inside=handbook)
    scratch = await alice.creates_a_folder('Scratch', inside=handbook)
    note = await alice.writes_a_document('Note', inside=scratch)

    moved = await alice.agent_calls(memo, 'move_document', parent_id=private)
    gone = await alice.agent_calls(scratch, 'delete_folder')

    assert moved['ok'] and gone['ok']
    assert memo in await alice.agent_opens(private)
    assert not await alice.can_read(scratch)
    assert not await alice.can_read(note)


@scenario('R3', 'Sharing a stack shares what is added to it later')
async def _(s: StacksDsl):
    alice, vera = s.as_('Alice'), s.as_('Vera')
    handbook = await alice.creates_a_stack('Handbook')
    await alice.shares(handbook, with_=vera, as_='viewer')

    later = await alice.writes_a_document('Leave', inside=handbook, body='Ask your lead.')

    assert await vera.can_read(later)
    assert (await vera.patches(later, ('Ask', 'Tell')))['status'] != 'succeeded'


@scenario('R3', 'A document shared on its own is readable without its stack')
async def _(s: StacksDsl):
    alice, dana = s.as_('Alice'), s.as_('Dana')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)

    await alice.shares(expenses, with_=dana, as_='editor')

    assert await dana.can_read(expenses)
    assert not await dana.can_read(handbook)
    assert (await dana.patches(expenses, ('portal', 'travel portal')))['status'] == 'succeeded'


@scenario('R4', 'Anchored discussion: a thread follows its passage through an edit')
async def _(s: StacksDsl):
    alice, carol = s.as_('Alice'), s.as_('Carol')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)
    await alice.shares(handbook, with_=carol, as_='viewer')

    thread = await carol.comments_on(expenses, quote='reimbursed within 30 days', body='Calendar or business days?')
    await alice.replies_to(thread, 'Calendar days; fixing the text.')
    await alice.patches(expenses, ('within 30 days', 'within 30 calendar days'))

    page = await carol.agent_opens(expenses)
    assert '## Open threads (1)' in page and thread in page and 'Detached' not in page
    await carol.resolves(thread)
    assert '## Open threads (0)' in await carol.agent_opens(expenses)


@scenario('R5', 'Stale edit: the second save is refused and the merge saves')
async def _(s: StacksDsl):
    alice, bob = s.as_('Alice'), s.as_('Bob')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)
    await alice.shares(handbook, with_=bob, as_='editor')
    read_at = (await alice.opens(expenses))['version']
    assert (await bob.opens(expenses))['version'] == read_at

    bobs = await bob.saves(expenses, EXPENSES + "\nBob's note.\n", read_at=read_at)
    alices = await alice.saves(expenses, EXPENSES + "\nAlice's note.\n", read_at=read_at)

    assert bobs['status'] == 'succeeded'
    assert alices['error_code'] == 'conflict', alices
    current = alices['error_details']['version']
    merged = await alice.saves(expenses, EXPENSES + "\nBob's note.\nAlice's note.\n", read_at=current)
    assert merged['status'] == 'succeeded'
    assert "Bob's note.\nAlice's note." in (await bob.opens(expenses))['body']


@scenario('R5', 'Two saves against the same version at once: one wins, none is lost silently')
async def _(s: StacksDsl):
    alice, bob = s.as_('Alice'), s.as_('Bob')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)
    await alice.shares(handbook, with_=bob, as_='editor')
    read_at = (await alice.opens(expenses))['version']

    outcomes = await asyncio.gather(
        alice.saves(expenses, 'Alice wrote this.', read_at=read_at),
        bob.saves(expenses, 'Bob wrote this.', read_at=read_at),
    )

    statuses = sorted(o['status'] for o in outcomes)
    assert statuses == ['failed', 'succeeded'], outcomes
    winner = next(o for o in outcomes if o['status'] == 'succeeded')
    assert (await alice.opens(expenses))['version'] == winner['ret_val']['version']


@scenario('R6', 'Patches to different passages at once both land')
async def _(s: StacksDsl):
    alice, bob = s.as_('Alice'), s.as_('Bob')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)
    await alice.shares(handbook, with_=bob, as_='editor')

    outcomes = await asyncio.gather(
        alice.patches(expenses, ('30 days', '45 days')),
        bob.patches(expenses, ('the portal', 'the travel portal')),
    )

    assert [o['status'] for o in outcomes] == ['succeeded', 'succeeded'], outcomes
    body = (await alice.opens(expenses))['body']
    assert '45 days' in body and 'the travel portal' in body


@scenario('R6', 'Agent patch: an agent changes a phrase by quoting it')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)

    assert 'reimbursed within 30 days' in await alice.agent_opens(expenses)
    done = await alice.agent_calls(expenses, 'update_document',
                                   edits=[{'old': 'within 30 days', 'new': 'within 45 days'}])
    twice = await alice.agent_calls(expenses, 'update_document', edits=[{'old': 'Travel', 'new': 'Trips'}])

    assert done.get('ok'), done
    assert 'within 45 days' in (await alice.opens(expenses))['body']
    assert 'Edit 0' in twice['refused'] and '2 times' in twice['refused'], twice


@scenario('R7', 'Shared with me lists what others shared, wherever it is')
async def _(s: StacksDsl):
    alice, vera = s.as_('Alice'), s.as_('Vera')
    handbook = await alice.creates_a_stack('Handbook')
    private = await alice.creates_a_stack('Private')
    loose = await alice.writes_a_document('Loose', inside=private)
    own = await vera.creates_a_stack('Vera notes')

    await alice.shares(handbook, with_=vera)
    await alice.shares(loose, with_=vera)

    mine, shared = (await vera.agent_opens('/stacks')).split('## Shared with me')
    assert own in mine
    assert handbook in shared and loose in shared and private not in shared


@scenario('R8', 'The web client and an agent are refused the same edit')
async def _(s: StacksDsl):
    alice, vera = s.as_('Alice'), s.as_('Vera')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)
    await alice.shares(handbook, with_=vera, as_='viewer')

    by_web = await vera.patches(expenses, ('30 days', '60 days'))
    by_agent = await vera.agent_calls(expenses, 'update_document', edits=[{'old': '30 days', 'new': '60 days'}])

    assert by_web['status'] != 'succeeded'
    assert 'refused' in by_agent, by_agent
    assert '30 days' in (await alice.opens(expenses))['body']


@scenario('R5', 'Another tab sees a saved body')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    expenses = await alice.writes_a_document('Expenses', inside=handbook, body=EXPENSES)
    other_tab = await alice.connects()
    await other_tab.subscribe(expenses)

    await alice.patches(expenses, ('30 days', '45 days'))

    await other_tab.sees(expenses, body=EXPENSES.replace('30 days', '45 days'))


@scenario('R6', 'Agent upload: a file on disk becomes a document without passing through the conversation')
async def _(s: StacksDsl):
    alice = s.as_('Alice')
    handbook = await alice.creates_a_stack('Handbook')
    policies = await alice.creates_a_folder('Policies', inside=handbook)
    travel = "# Travel policy\n\nBook through the portal at least 14 days ahead.\n"

    called = await alice.agent_calls(policies, 'upload_document')
    assert 'body' not in json.dumps(called.get('result', {}).get('request', {})), called
    outcome = await shell_uploads(called['result'], 'travel.md', travel)

    assert outcome['status'] == 'succeeded', outcome
    document = await alice.opens(outcome['ret_val']['document_id'])
    assert (document['title'], document['body'], document['parent_id']) == ('Travel policy', travel, policies)
    assert 'Travel policy' in await alice.agent_opens(policies)
