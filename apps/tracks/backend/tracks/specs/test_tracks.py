"""Tracks' executable specification: one scenario or more for every requirement in docs/TRACKS_TDD.md.

R1 projects and sharing · R2 horizons are the project's own and carry no behaviour · R3 placing work in a
horizon and an order · R4 types with stages, configurable and never forced · R5 an item starts by its own
rule · R6 work stages hand over artifacts and review stages are the owner's · R7 sent back and attempts · R8 done,
reopen and what was waiting · R9 hierarchy and waits-for links · R10 boards, shared or personal · R11 comments · R12 every
requirement works for an agent over MCP with the same authorization · R13 agents on work items · R14 an item links to what
lives elsewhere, and its type lays out its tabs."""
import asyncio

from graphcore.public.live_testing import scenario

from tracks.specs.dsl import PLAN, PULL_REQUEST, TracksDsl, from_now, refused


# --- R1 Projects and sharing -------------------------------------------------

@scenario('R1', 'A new project is its creator\'s alone, with horizons, an intake, types and boards to start on')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')

    billing = await ana.creates_a_project('Billing', description='Invoices and payments')

    assert 'Billing' in await ana.my_projects()
    assert (await ana.reads(billing))['description'] == 'Invoices and payments'
    assert await ana.horizons_of(billing) == ['Intake', 'Now', 'Next', 'Later']
    assert await ana.intake_of(billing) == 'Intake'
    assert list(await ana.types_of(billing)) == ['epic', 'feature', 'task', 'code', 'bug', 'research', 'design_doc']
    assert await ana.boards_of(billing) == ['All work', 'My reviews', 'Roadmap']
    assert not await ben.can_read(billing)


@scenario('R1', 'A project is renamed, described and given a prefix; a nameless one is refused')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    invoice = await ana.creates('task', 'Render invoices as PDF', billing)
    assert await ana.label_of(invoice) == 'BILL-1'

    renamed = await ana.renames(billing, name='Payments', description='Everything money', prefix='PAY')
    blank = await ana.renames(billing, name='   ')
    unnamed = await ana.tries('CreateProject', name='')
    lowercase = await ana.renames(billing, prefix='pay')

    shown = await ana.reads(billing)
    assert renamed['status'] == 'succeeded', renamed
    assert (shown['name'], shown['description']) == ('Payments', 'Everything money')
    assert await ana.label_of(invoice) == 'PAY-1'
    assert refused(blank) and refused(unnamed) and refused(lowercase)


@scenario('R1', 'A viewer reads the project and changes nothing; an editor does the work')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    invoice = await ana.creates('task', 'Render invoices as PDF', billing)

    await ana.shares(billing, with_=eve, as_='editor')
    await ana.shares(billing, with_=vic, as_='viewer')

    assert await vic.can_read(invoice)
    assert refused(await vic.sets(invoice, title='Mine now'))
    assert refused(await vic.places(invoice, in_='Now'))
    assert refused(await vic.marks_done(invoice))
    assert refused(await vic.tries_to_create('task', 'Sneak this in', billing))
    assert refused(await vic.arranges_horizons(billing, ['Now']))
    assert (await eve.sets(invoice, title='Render invoices as PDF/A'))['status'] == 'succeeded'
    assert (await eve.places(invoice, in_='Now'))['status'] == 'succeeded'
    await eve.creates('bug', 'Totals are rounded twice', billing)
    assert await ana.board(billing) == {
        'Intake': ['Totals are rounded twice'], 'Now': ['Render invoices as PDF/A'], 'Next': [], 'Later': []}


@scenario('R1', 'Only its owner shares a project or deletes it, and deleting it deletes everything in it')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')
    thread = await ana.comments_on(prorate, 'Should downgrades credit?')
    run = (await ana.latest_run(prorate))['entity_id']

    by_editor = await eve.deletes(billing)
    shared_on = await eve.tries_to_share(billing, with_=vic)
    assert refused(by_editor) and refused(shared_on)
    assert await ana.can_read(prorate) and not await vic.can_read(billing)

    await ana.deletes(billing)

    for gone in (billing, prorate, thread, run):
        assert not await ana.can_read(gone)


# --- R2 Horizons are the project's own and carry no behaviour ---------------------

@scenario('R2', 'A project renames, reorders and adds horizons, and its items stay where they were')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    other = await ana.creates_a_project('Growth')
    await ana.creates('task', 'Render invoices as PDF', billing, in_='Now')
    await ana.creates('task', 'Dunning emails', billing, in_='Later')

    arranged = await ana.arranges_horizons(billing, ['This week', 'This quarter', 'Someday', 'Next'],
                                           renaming={'This week': 'Now', 'Someday': 'Later'})

    assert arranged['status'] == 'succeeded', arranged
    assert await ana.board(billing) == {
        'This week': ['Render invoices as PDF'], 'This quarter': [], 'Someday': ['Dunning emails'], 'Next': []}
    assert await ana.horizons_of(other) == ['Intake', 'Now', 'Next', 'Later']
    await ana.creates('task', 'Annual plans', billing, in_='This quarter')
    assert (await ana.board(billing))['This quarter'] == ['Annual plans']


@scenario('R2', 'A horizon with items is removed only by saying where its items go')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    await ana.creates('task', 'Render invoices as PDF', billing, in_='Next')
    await ana.creates('task', 'Dunning emails', billing, in_='Later')

    empty_one = await ana.arranges_horizons(billing, ['Next', 'Later'])
    without_a_place = await ana.arranges_horizons(billing, ['Next'])
    into_itself = await ana.arranges_horizons(billing, ['Next'], move_items_to='Later')
    assert empty_one['status'] == 'succeeded', empty_one
    assert refused(without_a_place, 'conflict'), without_a_place
    assert refused(into_itself)
    assert await ana.horizons_of(billing) == ['Next', 'Later']

    moved = await ana.arranges_horizons(billing, ['Next'], move_items_to='Next')

    assert moved['status'] == 'succeeded', moved
    assert await ana.board(billing) == {'Next': ['Render invoices as PDF', 'Dunning emails']}


@scenario('R2', 'Two horizons cannot share a name, and a project keeps at least one')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    same_name = await ana.arranges_horizons(billing, ['Now', 'Next', 'Later', 'later'])
    none = await ana.arranges_horizons(billing, [])

    assert refused(same_name) and refused(none)
    assert await ana.horizons_of(billing) == ['Intake', 'Now', 'Next', 'Later']


@scenario('R2', 'A horizon does nothing to the items in it: each item starts, or not, by its own rule')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    typo = await ana.creates('task', 'Fix the footer typo', billing, in_='Now')
    by_hand = await ana.creates('code', 'Rework dunning', billing, in_='Now', starts_in=None)
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')
    await ana.arranges_horizons(billing, ['Next', 'Doing', 'Later'], renaming={'Doing': 'Now'})

    assert await ana.board(billing) == {
        'Next': [], 'Doing': ['Fix the footer typo', 'Rework dunning', 'Prorate upgrades'], 'Later': []}
    assert [await ana.progress_of(i) for i in (typo, by_hand, prorate)] == ['not started', 'not started', 'Plan']


@scenario('R2', 'Removing the horizon a type started its items in leaves that type to be started by hand')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    assert (await ana.type_called(billing, 'code'))['start_in'] == 'now'

    await ana.arranges_horizons(billing, ['Next', 'Later'])
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Next')

    assert (await ana.type_called(billing, 'code'))['start_in'] is None
    assert await ana.progress_of(prorate) == 'not started'


@scenario('R2', 'The intake is whichever horizon the project names, or none; it goes when its horizon does')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.shares(billing, with_=vic, as_='viewer')

    renamed = await eve.arranges_horizons(billing, ['Now', 'Next', 'Later', 'Triage'], renaming={'Triage': 'Intake'})
    assert renamed['status'] == 'succeeded' and renamed['ret_val']['intake'] == 'intake', renamed
    assert await ana.intake_of(billing) == 'Triage'

    by_viewer = await vic.arranges_horizons(billing, ['Now', 'Next', 'Later', 'Triage'], intake='Now')
    unknown = await eve.arranges_horizons(billing, ['Now', 'Next', 'Later', 'Triage'], intake='Someday')
    leaving = await eve.arranges_horizons(billing, ['Now', 'Next', 'Later'], intake='Triage')
    assert refused(by_viewer) and refused(unknown) and refused(leaving)
    assert await ana.intake_of(billing) == 'Triage'

    await eve.arranges_horizons(billing, ['Now', 'Next', 'Later', 'Triage'], intake='Next')
    assert await ana.intake_of(billing) == 'Next'
    await eve.arranges_horizons(billing, ['Now', 'Later', 'Triage'])
    assert await ana.intake_of(billing) is None
    assert await ana.horizons_of(billing) == ['Now', 'Later', 'Triage']


# --- R3 Placing work in a horizon and an order ---------------------------------------

@scenario('R3', 'A new item is numbered and lands last in the intake, or in the horizon it names')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    first = await ana.creates('task', 'Render invoices as PDF', billing)
    second = await ana.creates('bug', 'Totals are rounded twice', billing)
    urgent = await ana.creates('bug', 'Checkout is down', billing, in_='Now')

    assert await ana.board(billing) == {
        'Intake': ['Render invoices as PDF', 'Totals are rounded twice'], 'Now': ['Checkout is down'], 'Next': [], 'Later': []}
    assert [await ana.label_of(i) for i in (first, second, urgent)] == ['BILL-1', 'BILL-2', 'BILL-3']
    assert (await ana.reads(first))['owned_by'] == await ana.entity_id()


@scenario('R3', 'New items land in the intake and wait there until someone places them; with no intake they land last')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')

    typo = await eve.creates('bug', 'Footer typo', billing)
    prorate = await eve.creates('code', 'Prorate upgrades', billing)
    assert await ana.board(billing) == {'Intake': ['Footer typo', 'Prorate upgrades'], 'Now': [], 'Next': [], 'Later': []}
    assert await ana.progress_of(prorate) == 'not started'

    await ana.places(prorate, in_='Now')
    await ana.places(typo, in_='Later')
    assert await ana.board(billing) == {'Intake': [], 'Now': ['Prorate upgrades'], 'Next': [], 'Later': ['Footer typo']}
    assert await ana.progress_of(prorate) == 'Plan'

    await ana.arranges_horizons(billing, ['Intake', 'Now', 'Next', 'Later'], intake='Next')
    await eve.creates('task', 'Dunning emails', billing)
    await ana.arranges_horizons(billing, ['Intake', 'Now', 'Next', 'Later'], intake=None)
    await eve.creates('task', 'Annual plans', billing)

    assert await ana.board(billing) == {
        'Intake': [], 'Now': ['Prorate upgrades'], 'Next': ['Dunning emails'], 'Later': ['Footer typo', 'Annual plans']}


@scenario('R3', 'An item is moved between horizons and put just above or below another')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    a, b, c = [await ana.creates('task', title, billing) for title in ('Invoices', 'Refunds', 'Dunning')]

    await ana.places(c, before=a)
    assert (await ana.board(billing))['Intake'] == ['Dunning', 'Invoices', 'Refunds']
    await ana.places(a, in_='Now')
    await ana.places(c, in_='Now')
    await ana.places(b, in_='Now', after=a)

    assert await ana.board(billing) == {'Intake': [], 'Now': ['Invoices', 'Refunds', 'Dunning'], 'Next': [], 'Later': []}


@scenario('R3', 'An editor orders the board of a project shared with others, and everyone sees that order')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    a, b, c = [await ana.creates('task', title, billing) for title in ('Invoices', 'Refunds', 'Dunning')]
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.shares(billing, with_=vic, as_='viewer')

    moved = [await eve.places(c, in_='Now'), await eve.places(a, in_='Now'), await eve.places(b, before=a),
             await eve.places(b, in_='Now', before=c)]

    assert all(outcome['status'] == 'succeeded' for outcome in moved), moved
    for reader in (ana, eve, vic):
        assert await reader.board(billing) == {'Intake': [], 'Now': ['Refunds', 'Dunning', 'Invoices'], 'Next': [], 'Later': []}


@scenario('R3', 'A horizon the project does not have is refused, naming the ones it has')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    other = await ana.creates_a_project('Growth')
    invoice = await ana.creates('task', 'Render invoices as PDF', billing)
    elsewhere = await ana.creates('task', 'Landing page', other)

    nowhere = await ana.places(invoice, in_='Someday')
    created_nowhere = await ana.tries_to_create('task', 'Dunning emails', billing, in_='Someday')
    beside_a_stranger = await ana.places(invoice, before=elsewhere)

    assert refused(nowhere) and 'later' in str(nowhere), nowhere
    assert refused(created_nowhere) and refused(beside_a_stranger)
    assert await ana.board(billing) == {'Intake': ['Render invoices as PDF'], 'Now': [], 'Next': [], 'Later': []}


@scenario('R3', 'Items created at the same moment never share a number')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.entity_id(), await eve.entity_id()

    items = await asyncio.gather(*[who.creates('task', f'Item {n}', billing)
                                   for n, who in enumerate((ana, eve, ana, eve, ana, eve))])

    labels = sorted([await ana.label_of(item) for item in items])
    assert labels == [f'BILL-{n}' for n in range(1, 7)], labels
    assert await ana.label_of(await eve.creates('task', 'One more', billing)) == 'BILL-7'


@scenario('R3', 'Someone watching the board sees an item move as it is placed')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='viewer')
    prorate = await ana.creates('code', 'Prorate upgrades', billing)
    watching = await eve.connects()
    await watching.subscribe(prorate)

    await ana.places(prorate, in_='Now')

    await watching.sees(prorate, horizon='now', stage='plan')


# --- R4 Types with stages, configurable and never forced -------------------------------

CODE = ['Plan', 'Plan review', 'Build', 'Code review']


@scenario('R4', 'A project starts with the built-in types: stages for coding tasks, bugs, research and design docs; the rest are open, then done')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    assert await ana.types_of(billing) == {
        'epic': [], 'feature': [], 'task': [], 'code': CODE, 'bug': ['Fix', 'Review'],
        'research': ['Investigate', 'Review'], 'design_doc': ['Draft', 'Review']}
    task = await ana.creates('task', 'Agree invoice numbering', billing, in_='Now')
    nothing_to_start = await ana.starts(task)
    assert refused(nothing_to_start) and await ana.progress_of(task) == 'not started'

    await ana.marks_done(task)

    assert await ana.progress_of(task) == 'done'
    assert await ana.runs_of(task) == []


@scenario('R4', 'A project adds a type with its own stages, and an item of it goes through them')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    other = await ana.creates_a_project('Growth')
    await ana.shares(billing, with_=eve, as_='editor')

    added = await eve.adds_a_type(billing, 'spike', 'Spike', icon='flask', color='saffron', starts_in='Next', stages=[
        'Try it', {'name': 'Write up', 'doer': 'owner', 'hands_over': 'document'}])
    again = await eve.adds_a_type(billing, 'spike', 'Spike again')
    spike = await eve.creates('spike', 'Try the new payment gateway', billing, in_='Next')

    assert added['status'] == 'succeeded', added
    assert refused(again, 'conflict'), again
    assert await eve.progress_of(spike) == 'Try it'
    await eve.submits(spike)
    assert await eve.progress_of(spike) == 'Write up'
    assert refused(await eve.submits(spike))
    await eve.submits(spike, 'It works; fees are lower.')
    assert await eve.progress_of(spike) == 'done'
    assert 'spike' not in await ana.types_of(other)
    assert refused(await ana.tries_to_create('spike', 'Try another gateway', other))


@scenario('R4', 'A review comes after the work it reviews, and a stage hands over only what the project offers')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    review_first = await ana.adds_a_type(billing, 'odd', 'Odd', stages=[{'name': 'Check', 'kind': 'review'}, 'Do'])
    unknown = await ana.adds_a_type(billing, 'odd', 'Odd', stages=[{'name': 'Do', 'hands_over': 'video'}])
    fine = await ana.adds_a_type(billing, 'odd', 'Odd', stages=['Do', {'name': 'Check', 'kind': 'review', 'doer': 'agent'}])

    assert refused(review_first) and refused(unknown)
    assert fine['status'] == 'succeeded', fine
    [check] = [s for s in (await ana.type_called(billing, 'odd'))['stages'] if s['name'] == 'Check']
    assert (check['kind'], check['doer']) == ('review', 'owner')


@scenario('R4', 'Stages are renamed, reordered and added under the items in them, but not removed from under them')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')

    changed = await ana.sets_the_stages(billing, 'code', ['Design', 'Plan review', 'Build', 'Test', 'Code review'],
                                        renaming={'Design': 'Plan'})
    removed = await ana.sets_the_stages(billing, 'code', ['Spec', 'Plan review', 'Build', 'Test', 'Code review'])

    assert changed['status'] == 'succeeded', changed
    assert refused(removed, 'conflict'), removed
    assert (await ana.types_of(billing))['code'] == ['Design', 'Plan review', 'Build', 'Test', 'Code review']
    assert await ana.progress_of(prorate) == 'Design'
    await ana.submits(prorate, PLAN)
    await ana.approves(prorate)
    await ana.submits(prorate, PULL_REQUEST)
    assert await ana.progress_of(prorate) == 'Test'


@scenario('R4', 'A type that items have is not deleted; one nothing uses is')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    bug = await ana.creates('bug', 'Totals are rounded twice', billing)

    in_use = await ana.deletes_the_type(billing, 'bug')
    await ana.sets(bug, type='task')
    unused = await ana.deletes_the_type(billing, 'bug')

    assert refused(in_use, 'conflict'), in_use
    assert unused['status'] == 'succeeded', unused
    assert list(await ana.types_of(billing)) == ['epic', 'feature', 'task', 'code', 'research', 'design_doc']
    assert refused(await ana.tries_to_create('bug', 'Another bug', billing))


@scenario('R4', 'Anyone reads the type catalog, and no one changes it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')

    built_in = await ana.the_type_catalog()
    renamed = await ana.tries_to_change_the_catalog('bug', name='Defect')

    assert built_in == {
        'epic': [], 'feature': [], 'task': [], 'code': CODE, 'bug': ['Fix', 'Review'],
        'research': ['Investigate', 'Review'], 'design_doc': ['Draft', 'Review']}
    assert refused(renamed), renamed


@scenario('R4', 'A project without a built-in type adds it from the catalog, with what its stages hand over')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    for slug in ('research', 'design_doc', 'code', 'bug'):
        await ana.deletes_the_type(billing, slug)
    await ana.sets_artifacts(billing, [])

    added = await ana.adds_from_the_catalog(billing, 'research')
    question = await ana.creates('research', 'Which PDF library?', billing)
    await ana.starts(question)

    assert added['status'] == 'succeeded', added
    assert (await ana.types_of(billing))['research'] == ['Investigate', 'Review']
    assert await ana.artifacts_of(billing) == {'Document': 'document'}
    assert await ana.progress_of(question) == 'Investigate'


@scenario('R4', 'A copy from the catalog is the project\'s own: a second takes a free slug, and changing it changes nothing else')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    second = await ana.adds_from_the_catalog(billing, 'bug', name='Incident')
    await ana.changes_the_type(billing, 'bug', name='Defect')

    assert second['status'] == 'succeeded', second
    assert (await ana.type_called(billing, 'bug_2'))['name'] == 'Incident'
    assert (await ana.the_type_catalog())['bug'] == ['Fix', 'Review']
    assert (await ana.type_called(await ana.creates_a_project('Growth'), 'bug'))['name'] == 'Bug'


@scenario('R4', 'Stages are never forced: an item is started anywhere, finished from any stage, or never started at all')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    skipped = await ana.creates('code', 'Bump a dependency', billing)
    part_way = await ana.creates('code', 'Prorate upgrades', billing)
    retyped = await ana.creates('code', 'Rename a column', billing)

    await ana.marks_done(skipped)
    await ana.starts(part_way)
    await ana.marks_done(part_way)
    changed = await ana.sets(retyped, type='task')

    assert [await ana.progress_of(i) for i in (skipped, part_way)] == ['done', 'done']
    assert await ana.runs_of(skipped) == [] and await ana.runs_of(part_way) == [('Plan', 1, 'open')]
    assert changed['status'] == 'succeeded' and (await ana.reads(retyped))['type'] == 'task'
    assert (await ana.board(billing))['Intake'] == ['Bump a dependency', 'Prorate upgrades', 'Rename a column']


@scenario('R4', 'An item moves by hand to any stage of its type, back or forward, and that stage begins again')
async def _(t: TracksDsl):
    ana, vic = t.as_('Ana'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=vic, as_='viewer')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')
    await ana.submits(prorate, PLAN)
    await ana.approves(prorate)

    back = await ana.moves_to(prorate, 'Plan')
    assert back['status'] == 'succeeded', back
    assert await ana.progress_of(prorate) == 'Plan'
    forward = await ana.moves_to(prorate, 'Code review')
    already = await ana.moves_to(prorate, 'Code review')
    nowhere = await ana.moves_to(prorate, 'Deploy')
    by_viewer = await vic.moves_to(prorate, 'Build')

    assert forward['status'] == 'succeeded', forward
    assert refused(already, 'conflict') and refused(nowhere) and refused(by_viewer)
    assert await ana.progress_of(prorate) == 'Code review'
    assert await ana.runs_of(prorate) == [
        ('Plan', 1, 'submitted'), ('Plan review', 1, 'approved'), ('Build', 1, 'open'), ('Plan', 2, 'open'), ('Code review', 1, 'open')]
    await ana.marks_done(prorate)
    assert refused(await ana.moves_to(prorate, 'Plan'), 'conflict')


@scenario('R4', 'An item in a stage keeps its type')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')

    changed = await ana.sets(prorate, type='task')

    assert refused(changed, 'conflict'), changed
    assert (await ana.reads(prorate))['type'] == 'code'


# --- R5 An item starts by its own rule --------------------------------------------------
@scenario('R5', 'A code task starts when it is placed in Now, and not in any other horizon')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    prorate = await ana.creates('code', 'Prorate upgrades', billing)

    await ana.places(prorate, in_='Next')
    assert await ana.progress_of(prorate) == 'not started'
    placed = await ana.places(prorate, in_='Now')

    assert placed['ret_val']['started'] is True
    assert await ana.progress_of(prorate) == 'Plan'
    await ana.places(prorate, in_='Later')
    assert await ana.progress_of(prorate) == 'Plan'


@scenario('R5', 'Where an item starts is the item\'s own: another horizon, or only by hand')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    early = await ana.creates('code', 'Draft the dunning plan', billing, starts_in='Next')
    by_hand = await ana.creates('code', 'Rework invoices', billing, starts_in=None)

    for item in (early, by_hand):
        await ana.places(item, in_='Next')
    assert [await ana.progress_of(i) for i in (early, by_hand)] == ['Plan', 'not started']
    await ana.places(by_hand, in_='Now')
    assert await ana.progress_of(by_hand) == 'not started'

    await ana.sets(by_hand, starts_in='Now')

    assert await ana.progress_of(by_hand) == 'Plan'


@scenario('R5', 'An item that waits for others starts when the last of them is done')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    schema = await ana.creates('task', 'Agree the schema', billing)
    migration = await ana.creates('task', 'Migrate the data', billing)
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', waits_for=[schema, migration])
    elsewhere = await ana.creates('code', 'Refund flow', billing, in_='Next', waits_for=[schema])

    await ana.marks_done(schema)
    assert await ana.progress_of(prorate) == 'not started'
    await eve.marks_done(migration)

    assert await ana.progress_of(prorate) == 'Plan'
    assert await ana.progress_of(elsewhere) == 'not started'


@scenario('R5', 'An item held back until a moment starts by itself once the moment has passed')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    tomorrow = await ana.creates('code', 'Retry failed payments', billing, in_='Now', not_before=from_now(days=1))
    soon = await ana.creates('code', 'Send renewal notices', billing, in_='Now', not_before=from_now(seconds=2))
    elsewhere = await ana.creates('code', 'Archive old invoices', billing, in_='Next', not_before=from_now(seconds=2))
    assert await ana.progress_of(soon) == 'not started'
    await asyncio.sleep(2.5)

    await t.upkeep_runs()

    async def started():
        return await ana.progress_of(soon) == 'Plan'
    await t.eventually(started, message='the due item never started')
    assert [await ana.progress_of(i) for i in (tomorrow, elsewhere)] == ['not started', 'not started']


@scenario('R5', 'Anyone who can change an item starts it by hand, whatever its rule says')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.shares(billing, with_=vic, as_='viewer')
    schema = await ana.creates('task', 'Agree the schema', billing)
    prorate = await ana.creates('code', 'Prorate upgrades', billing, starts_in=None, waits_for=[schema],
                                not_before=from_now(days=3))

    by_viewer = await vic.starts(prorate)
    by_editor = await eve.starts(prorate)
    again = await eve.starts(prorate)

    assert refused(by_viewer)
    assert by_editor['status'] == 'succeeded', by_editor
    assert refused(again, 'conflict'), again
    assert await ana.progress_of(prorate) == 'Plan'
    assert (await ana.board(billing))['Intake'] == ['Agree the schema', 'Prorate upgrades']


# --- R6 Work stages hand over artifacts; review stages are the owner's ---------------

@scenario('R6', 'An agent\'s code task goes from a plan the owner reviews to a pull request the owner reviews')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())

    await bot.submits(prorate, PLAN)
    assert await ana.progress_of(prorate) == 'Plan review'
    assert (await ana.latest_run(prorate))['kind'] == 'review'
    await ana.approves(prorate)
    assert await ana.progress_of(prorate) == 'Build'
    await bot.submits(prorate, PULL_REQUEST)
    assert await ana.progress_of(prorate) == 'Code review'
    await ana.approves(prorate)

    assert await ana.progress_of(prorate) == 'done'
    assert await ana.runs_of(prorate) == [
        ('Plan', 1, 'submitted'), ('Plan review', 1, 'approved'), ('Build', 1, 'submitted'), ('Code review', 1, 'approved')]
    handed = [r for r in await ana.find('tracks.StageRun', parent_id=prorate) if r['submitted_at'] and r['kind'] == 'work']
    assert sorted(r['content'] for r in handed) == sorted([PLAN, PULL_REQUEST])


@scenario('R6', 'The flow is the same when the owner does the work: the review still comes, and the owner does it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    bug = await ana.creates('bug', 'Totals are rounded twice', billing, in_='Now')
    await ana.starts(bug)

    await ana.submits(bug, 'fixed on my branch; PR to follow')
    assert await ana.progress_of(bug) == 'Review'
    await ana.approves(bug)

    assert await ana.progress_of(bug) == 'done'
    assert await ana.runs_of(bug) == [('Fix', 1, 'submitted'), ('Review', 1, 'approved')]


@scenario('R6', 'A work stage is handed over with what it asks for, in any words; nothing more is checked')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())

    empty_handed = await bot.submits(prorate)
    blank = await bot.submits(prorate, '   ')
    assert refused(empty_handed) and refused(blank)
    assert await ana.progress_of(prorate) == 'Plan'
    await bot.submits(prorate, PLAN)
    in_review = await bot.submits(prorate, PLAN)
    await ana.approves(prorate)
    plain_words = await bot.submits(prorate, 'PR #42 on acme/app')

    assert refused(in_review, 'conflict'), in_review
    assert plain_words['status'] == 'succeeded', plain_words
    assert (await ana.latest_run(prorate))['stage_name'] == 'Code review'


@scenario('R6', 'Only the item\'s owner decides a review: not an editor, not the agent that did the work')
async def _(t: TracksDsl):
    ana, bot, eve = t.as_('Ana'), t.as_('Bot'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    for who in (bot, eve):
        await ana.shares(billing, with_=who, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    too_early = await ana.approves(prorate)
    await bot.submits(prorate, PLAN)

    by_agent = await bot.approves(prorate)
    by_editor = await eve.requests_changes(prorate, 'Not like this')

    assert refused(too_early, 'conflict'), too_early
    assert refused(by_agent, 'forbidden'), by_agent
    assert refused(by_editor, 'forbidden'), by_editor
    assert await ana.progress_of(prorate) == 'Plan review'
    assert (await ana.approves(prorate))['status'] == 'succeeded'


@scenario('R6', 'When an item changes hands, the new owner decides')
async def _(t: TracksDsl):
    ana, bot, eve = t.as_('Ana'), t.as_('Bot'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    for who in (bot, eve):
        await ana.shares(billing, with_=who, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    await bot.submits(prorate, PLAN)

    await ana.sets(prorate, owner=eve)

    assert refused(await ana.approves(prorate), 'forbidden')
    assert (await eve.approves(prorate))['status'] == 'succeeded'
    assert await ana.progress_of(prorate) == 'Build'


@scenario('R6', 'A project names its own artifacts; one a stage hands over is not removed')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    assert await ana.artifacts_of(billing) == {'Pull request': 'text', 'Document': 'document'}

    added = await ana.sets_artifacts(billing, [
        {'id': 'pull_request', 'name': 'Pull request', 'form': 'text'},
        {'id': 'document', 'name': 'Document', 'form': 'document'},
        {'name': 'Write-up', 'form': 'entity', 'entity_type': 'tracks.WorkItem'}])
    in_use = await ana.sets_artifacts(billing, [{'id': 'document', 'name': 'Document', 'form': 'document'}])
    await ana.adds_a_type(billing, 'study', 'Study', starts_in='Now', stages=[
        {'name': 'Write up', 'hands_over': 'write_up'}, {'name': 'Review', 'kind': 'review'}])
    study = await ana.creates('study', 'Annual plan offer', billing, in_='Now', agent=await bot.entity_id())
    notes = await ana.creates('task', 'Results notes', billing)

    assert added['status'] == 'succeeded', added
    assert refused(in_use, 'conflict'), in_use
    wrong = await bot.submits(study, 'gc://nowhere/1')
    assert refused(wrong)
    assert (await bot.submits(study, notes))['status'] == 'succeeded'
    assert await ana.progress_of(study) == 'Review'


# --- R7 Sent back and attempts ---------------------------------------------------------------

@scenario('R7', 'The owner asks for changes with a note, and the item goes back to the work stage as a new attempt')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    await bot.submits(prorate, PLAN)

    without_a_note = await ana.requests_changes(prorate)
    sent_back = await ana.requests_changes(prorate, 'Credit downgrades too.')

    assert refused(without_a_note)
    assert sent_back['status'] == 'succeeded', sent_back
    assert await ana.progress_of(prorate) == 'Plan'
    assert await ana.runs_of(prorate) == [('Plan', 1, 'submitted'), ('Plan review', 1, 'changes_requested'), ('Plan', 2, 'open')]
    assert (await ana.latest_run(prorate))['note'] == 'Credit downgrades too.'


@scenario('R7', 'Every attempt keeps what was handed over and what was said about it')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())

    await bot.submits(prorate, PLAN)
    first = await ana.latest_run(prorate)
    await ana.requests_changes(prorate, 'Credit downgrades too.')
    await bot.submits(prorate, PLAN + '\n2. Credit downgrades.')
    await ana.requests_changes(prorate, 'And annual plans.')
    await bot.submits(prorate, PLAN + '\n2. Credit downgrades.\n3. Annual plans.')
    await ana.approves(prorate)

    assert await ana.runs_of(prorate) == [
        ('Plan', 1, 'submitted'), ('Plan review', 1, 'changes_requested'), ('Plan', 2, 'submitted'),
        ('Plan review', 2, 'changes_requested'), ('Plan', 3, 'submitted'), ('Plan review', 3, 'approved'), ('Build', 1, 'open')]
    review = await ana.reads(first['entity_id'])
    assert (review['note'], review['decided_by']) == ('Credit downgrades too.', await ana.entity_id())
    [plan_one] = [r for r in await ana.find('tracks.StageRun', parent_id=prorate) if r['stage_name'] == 'Plan' and r['attempt'] == 1]
    assert (plan_one['content'], plan_one['submitted_by']) == (PLAN, await bot.entity_id())


@scenario('R7', 'A stage sent back is handed over again before it is reviewed again')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    await bot.submits(prorate, PLAN)
    await ana.requests_changes(prorate, 'Credit downgrades too.')

    decided_early = await ana.approves(prorate)
    empty_handed = await bot.submits(prorate)

    assert refused(decided_early, 'conflict'), decided_early
    assert refused(empty_handed)
    assert await ana.progress_of(prorate) == 'Plan'


# --- R8 Done, reopen and what was waiting --------------------------------------------------

@scenario('R8', 'An item marked done part-way reopens in the stage it was in')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    await bot.submits(prorate, PLAN)

    await ana.marks_done(prorate)
    assert await ana.progress_of(prorate) == 'done'
    assert refused(await ana.approves(prorate), 'conflict')
    await ana.reopens(prorate)

    assert await ana.progress_of(prorate) == 'Plan review'
    await ana.approves(prorate)
    assert await ana.progress_of(prorate) == 'Build'


async def _through(who, item) -> None:
    """Takes a code task its owner does through every stage."""
    await who.submits(item, PLAN)
    await who.approves(item)
    await who.submits(item, PULL_REQUEST)
    await who.approves(item)


@scenario('R8', 'An item that went through every stage reopens not started, and is started again by hand')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')
    await _through(ana, prorate)

    await ana.reopens(prorate)
    assert await ana.progress_of(prorate) == 'not started'
    await ana.starts(prorate)

    assert await ana.progress_of(prorate) == 'Plan'
    assert len(await ana.runs_of(prorate)) == 5


@scenario('R8', 'Finishing an item, by its last stage or by hand, starts what waited only for it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    schema = await ana.creates('code', 'Agree the schema', billing, in_='Now')
    typo = await ana.creates('task', 'Fix the footer typo', billing)
    after_schema = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', waits_for=[schema])
    after_typo = await ana.creates('code', 'Rework the footer', billing, in_='Now', waits_for=[typo])
    after_both = await ana.creates('code', 'Ship the release', billing, in_='Now', waits_for=[schema, typo])

    await _through(ana, schema)
    assert [await ana.progress_of(i) for i in (after_schema, after_typo, after_both)] == [
        'Plan', 'not started', 'not started']
    await ana.marks_done(typo)

    assert [await ana.progress_of(i) for i in (after_typo, after_both)] == ['Plan', 'Plan']


@scenario('R8', 'Reopening an item does not stop what its finishing started')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    schema = await ana.creates('task', 'Agree the schema', billing)
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', waits_for=[schema])
    await ana.marks_done(schema)

    await ana.reopens(schema)

    assert await ana.progress_of(schema) == 'not started'
    assert await ana.progress_of(prorate) == 'Plan'


# --- R9 Hierarchy and waits-for links ---------------------------------------------------------

@scenario('R9', 'Items go under items of any type, and every one of them is a card on the same board')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    checkout = await ana.creates('epic', 'Checkout', billing)
    payments = await ana.creates('feature', 'Card payments', billing, under=checkout)
    form = await ana.creates('task', 'Card form', billing, under=payments, in_='Now')
    odd = await ana.creates('epic', 'An epic under a task', billing, under=form)

    await ana.sets(odd, under=checkout)

    assert await ana.under(checkout) == ['Card payments', 'An epic under a task']
    assert await ana.under(payments) == ['Card form']
    assert await ana.board(billing) == {
        'Intake': ['Checkout', 'Card payments', 'An epic under a task'], 'Now': ['Card form'], 'Next': [], 'Later': []}


@scenario('R9', 'Deleting an item deletes the items under it and leaves the rest')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    checkout = await ana.creates('epic', 'Checkout', billing)
    payments = await ana.creates('feature', 'Card payments', billing, under=checkout)
    form = await ana.creates('task', 'Card form', billing, under=payments, in_='Now')
    beside = await ana.creates('task', 'Dunning emails', billing)

    await ana.deletes(payments)

    assert not await ana.can_read(payments) and not await ana.can_read(form)
    assert await ana.can_read(checkout) and await ana.can_read(beside)
    assert await ana.board(billing) == {'Intake': ['Checkout', 'Dunning emails'], 'Now': [], 'Next': [], 'Later': []}


@scenario('R9', 'An item goes under an item of its own project, and never under itself or what is inside it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    other = await ana.creates_a_project('Growth')
    checkout = await ana.creates('epic', 'Checkout', billing)
    payments = await ana.creates('feature', 'Card payments', billing, under=checkout)
    elsewhere = await ana.creates('epic', 'Landing pages', other)

    under_itself = await ana.sets(checkout, under=checkout)
    under_its_own = await ana.sets(checkout, under=payments)
    across = await ana.sets(payments, under=elsewhere)

    assert refused(under_itself) and refused(under_its_own) and refused(across)
    assert (await ana.reads(checkout))['parent_item'] is None
    assert await ana.under(checkout) == ['Card payments']


@scenario('R9', 'An item waits for items of its own project, and never for itself or for what waits for it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    other = await ana.creates_a_project('Growth')
    schema = await ana.creates('task', 'Agree the schema', billing)
    migration = await ana.creates('task', 'Migrate the data', billing, waits_for=[schema])
    release = await ana.creates('task', 'Ship the release', billing, waits_for=[migration])
    elsewhere = await ana.creates('task', 'Landing page', other)

    itself = await ana.sets(schema, waits_for=[schema])
    in_a_circle = await ana.sets(schema, waits_for=[release])
    across = await ana.sets(release, waits_for=[elsewhere])
    both = await ana.sets(release, waits_for=[schema, migration])

    assert refused(itself) and refused(in_a_circle) and refused(across)
    assert both['status'] == 'succeeded', both
    assert (await ana.reads(schema))['waits_for'] == []
    assert (await ana.reads(release))['waits_for'] == [schema, migration]


# --- R10 Boards, shared or personal ----------------------------------------------------------------------

@scenario('R10', 'A board is a named filter over the project\'s work: it is added, changed and deleted, and the items stay')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.shares(billing, with_=vic, as_='viewer')
    await ana.creates('bug', 'Totals are rounded twice', billing, labels=['urgent'])
    await ana.creates('bug', 'Footer typo', billing)
    await ana.creates('task', 'Dunning emails', billing, labels=['urgent'])

    added = await eve.creates_a_board(billing, 'Urgent bugs', types=['bug'], labels=['urgent'])
    by_viewer = await vic.creates_a_board(billing, 'Mine')
    unknown_part = await eve.creates_a_board(billing, 'By column', horizon='now')
    assert added['status'] == 'succeeded', added
    assert refused(by_viewer) and refused(unknown_part)
    assert await vic.shown_by(billing, 'Urgent bugs') == ['Totals are rounded twice']

    await eve.changes_the_board(billing, 'Urgent bugs', name='Urgent', filter={'labels': ['urgent']})
    assert await vic.shown_by(billing, 'Urgent') == ['Totals are rounded twice', 'Dunning emails']
    await eve.deletes((await eve.board_called(billing, 'Urgent'))['entity_id'])

    assert await ana.boards_of(billing) == ['All work', 'My reviews', 'Roadmap']
    assert len((await ana.board(billing))['Intake']) == 3


@scenario('R10', 'A personal board is seen only by whoever made it; a shared one by everyone on the project')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.shares(billing, with_=vic, as_='viewer')
    await ana.creates('bug', 'Totals are rounded twice', billing, owner=eve)
    await ana.creates('bug', 'Footer typo', billing)

    mine = await eve.creates_a_board(billing, 'My bugs', personal=True, types=['bug'], owners=['me'])
    ours = await eve.creates_a_board(billing, 'Bugs', types=['bug'])
    by_viewer = await vic.creates_a_board(billing, 'Just for me', personal=True)
    assert mine['status'] == 'succeeded' and ours['status'] == 'succeeded', (mine, ours)
    assert refused(by_viewer)

    assert await eve.boards_of(billing) == ['All work', 'My reviews', 'Roadmap', 'Bugs', 'My bugs']
    for other in (ana, vic):
        assert await other.boards_of(billing) == ['All work', 'My reviews', 'Roadmap', 'Bugs']
        assert not await other.can_read(mine['ret_val']['view_id'])
    assert await eve.shown_by(billing, 'My bugs') == ['Totals are rounded twice']
    assert await vic.shown_by(billing, 'Bugs') == ['Totals are rounded twice', 'Footer typo']

    taken = await ana.tries('UpdateBoardView', mine['ret_val']['view_id'], name='Ana was here')
    removed = await ana.deletes(mine['ret_val']['view_id'])
    kept = await eve.changes_the_board(billing, 'My bugs', name='Mine')
    assert refused(taken) and refused(removed) and kept['status'] == 'succeeded', (taken, removed, kept)
    assert await eve.sees_board(billing, 'Mine') and not await ana.sees_board(billing, 'Mine')


@scenario('R10', 'A personal board goes when its maker deletes it, and when the project is deleted')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    first = (await eve.creates_a_board(billing, 'For now', personal=True))['ret_val']['view_id']
    second = (await eve.creates_a_board(billing, 'For good', personal=True))['ret_val']['view_id']

    await eve.deletes(first)
    assert await eve.boards_of(billing) == ['All work', 'My reviews', 'Roadmap', 'For good']

    await ana.deletes(billing)

    assert not await eve.can_read(first) and not await eve.can_read(second)


@scenario('R10', 'The boards a project starts with split the roadmap from the work, and show each person their reviews')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    await ana.creates('epic', 'Checkout', billing)
    await ana.creates('task', 'Dunning emails', billing)
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    await ana.creates('code', 'Refund flow', billing, in_='Now', agent=await bot.entity_id())

    await bot.submits(prorate, PLAN)

    assert await ana.shown_by(billing, 'Roadmap') == ['Checkout']
    assert await ana.shown_by(billing, 'All work') == ['Dunning emails', 'Prorate upgrades', 'Refund flow']
    assert await ana.shown_by(billing, 'My reviews') == ['Prorate upgrades']
    assert await bot.shown_by(billing, 'My reviews') == []
    assert (await ana.board_called(billing, 'My reviews'))['show_count'] is True
    await ana.approves(prorate)
    assert await ana.shown_by(billing, 'My reviews') == []


@scenario('R10', 'A board scoped to an item shows what is under it, at any depth')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    checkout = await ana.creates('epic', 'Checkout', billing)
    payments = await ana.creates('feature', 'Card payments', billing, under=checkout)
    await ana.creates('task', 'Card form', billing, under=payments)
    await ana.creates('task', 'Dunning emails', billing)

    await ana.creates_a_board(billing, 'Checkout', scope=checkout, show_count=True)

    assert await ana.shown_by(billing, 'Checkout') == ['Card payments', 'Card form']


@scenario('R10', 'Deleting a type takes it out of the boards that showed it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    await ana.deletes_the_type(billing, 'bug')

    assert (await ana.board_called(billing, 'All work'))['filter'] == {'types': ['task', 'code', 'research', 'design_doc']}
    assert (await ana.board_called(billing, 'Roadmap'))['filter'] == {'types': ['epic', 'feature']}


# --- R11 Comments ---------------------------------------------------------------------------

@scenario('R11', 'People discuss a work item in threads, reply, and resolve them')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing)

    question = await eve.comments_on(prorate, 'Should downgrades credit?')
    answer = await ana.replies_to(question, 'Yes, to the next invoice.')
    await eve.replies_to(answer, 'Thanks.')
    await ana.comments_on(prorate, 'Annual plans are out of scope.')
    await ana.resolves(question)

    assert await eve.threads_of(prorate) == [
        ('Should downgrades credit?', True, ['Yes, to the next invoice.', 'Thanks.']),
        ('Annual plans are out of scope.', False, [])]
    assert (await eve.reads(question))['resolved_by'] == await ana.entity_id()
    await eve.reopens_thread(question)
    assert (await ana.threads_of(prorate))[0][1] is False


@scenario('R11', 'A viewer joins the discussion; only its author edits a comment; a stranger sees none of it')
async def _(t: TracksDsl):
    ana, vic, sam = t.as_('Ana'), t.as_('Vic'), t.as_('Sam')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=vic, as_='viewer')
    prorate = await ana.creates('code', 'Prorate upgrades', billing)

    thread = await vic.comments_on(prorate, 'Whta about refunds?')
    by_another = await ana.edits(thread, 'Rewritten by the owner')
    by_author = await vic.edits(thread, 'What about refunds?')
    blank = await vic.tries('AddComment', prorate, body='   ')
    by_stranger = await sam.tries('AddComment', prorate, body='Let me in')
    on_the_project = await ana.tries('AddComment', billing, body='A project is not discussed')

    assert refused(by_another) and by_author['status'] == 'succeeded'
    assert refused(blank) and refused(by_stranger) and refused(on_the_project)
    shown = await ana.reads(thread)
    assert (shown['body'], shown['edited']) == ('What about refunds?', True)
    assert not await sam.can_read(thread)


@scenario('R11', 'A comment stays through the work on its item, and goes when the item goes')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    prorate = await ana.creates('code', 'Prorate upgrades', billing)
    thread = await ana.comments_on(prorate, 'Should downgrades credit?')
    reply = await ana.replies_to(thread, 'Yes.')

    await ana.places(prorate, in_='Now')
    await ana.submits(prorate, PLAN)
    await ana.marks_done(prorate)
    assert await ana.threads_of(prorate) == [('Should downgrades credit?', False, ['Yes.'])]
    await ana.deletes(prorate)

    assert not await ana.can_read(thread) and not await ana.can_read(reply)


# --- R12 Every requirement works for an agent over MCP, with the same authorization ----------------

@scenario('R12', 'An agent sets up a project and takes a code task from its plan to done, as the web client would')
async def _(t: TracksDsl):
    ana, bot = t.as_('Ana'), t.as_('Bot')
    made = await ana.agent_calls('/tracks', 'create_project', name='Agent-run billing')
    [billing] = [p['entity_id'] for p in await ana.find('tracks.Project', name='Agent-run billing')]
    t.cleanup(lambda: ana.tries('DeleteEntity', billing))
    await ana.shares(billing, with_=bot, as_='editor')

    created = await bot.agent_calls(billing, 'create_work_item', title='Prorate upgrades', type='code', horizon='now',
                                    owned_by=await ana.entity_id(), agent=await bot.entity_id())
    [prorate] = [i['entity_id'] for i in await ana.find('tracks.WorkItem', parent_id=billing)]
    assert 'refused' not in made and 'refused' not in created, (made, created)
    assert await ana.progress_of(prorate) == 'Plan'
    submitted = await bot.agent_calls(prorate, 'submit_stage', content=PLAN)
    assert 'refused' not in submitted, submitted
    assert 'decide_stage' in await ana.agent_opens(prorate)
    await ana.agent_calls(prorate, 'decide_stage', decision='changes_requested', note='Credit downgrades too.')
    assert 'Credit downgrades too.' in await bot.agent_opens(prorate)
    await bot.agent_calls(prorate, 'submit_stage', content=PLAN + ' Credit downgrades.')
    await ana.agent_calls(prorate, 'decide_stage', decision='approved')
    await bot.agent_calls(prorate, 'submit_stage', content=PULL_REQUEST)
    await ana.agent_calls(prorate, 'move_to_stage', stage='build')
    await bot.agent_calls(prorate, 'submit_stage', content=PULL_REQUEST)
    await ana.agent_calls(prorate, 'decide_stage', decision='approved')
    await bot.agent_calls(prorate, 'comment', body='Merged and deployed.')

    assert await ana.progress_of(prorate) == 'done'
    assert await ana.runs_of(prorate) == [
        ('Plan', 1, 'submitted'), ('Plan review', 1, 'changes_requested'), ('Plan', 2, 'submitted'),
        ('Plan review', 2, 'approved'), ('Build', 1, 'submitted'), ('Code review', 1, 'open'),
        ('Build', 2, 'submitted'), ('Code review', 2, 'approved')]
    assert 'Agent-run billing' in await ana.agent_opens('/tracks')
    page = await ana.agent_opens(prorate)
    assert 'Prorate upgrades' in page and 'Merged and deployed.' in page
    assert 'Prorate upgrades' in await bot.agent_opens(billing)


@scenario('R12', 'An agent arranges the project: horizons, a type with stages, a board, and where items sit')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    schema = await ana.creates('task', 'Agree the schema', billing)

    horizons = await ana.agent_calls(billing, 'set_horizons', intake='next', horizons=[
        {'id': 'intake', 'name': 'Intake'}, {'id': 'now', 'name': 'Doing'}, {'id': 'next', 'name': 'Next'},
        {'id': 'later', 'name': 'Later'}, {'name': 'Someday'}])
    kind = await ana.agent_calls(billing, 'create_work_item_type', slug='spike', name='Spike', start_in='now',
                                 stages=[{'name': 'Try it'}])
    view = await ana.agent_calls(billing, 'create_board_view', name='Spikes', filter={'types': ['spike']})
    own = await ana.agent_calls(billing, 'create_board_view', name='Mine', personal=True, filter={'owners': ['me']})
    await ana.agent_calls(billing, 'create_work_item', title='Dunning emails', type='task')
    await ana.agent_calls(billing, 'create_work_item', title='Try the new gateway', type='spike', horizon='now',
                          waits_for=[schema])
    [spike] = [i['entity_id'] for i in await ana.find('tracks.WorkItem', parent_id=billing, type='spike')]
    await ana.agent_calls(schema, 'place_work_item', horizon='now', before=spike)
    await ana.agent_calls(schema, 'complete_work_item')

    assert not any('refused' in out for out in (horizons, kind, view, own)), (horizons, kind, view, own)
    assert await ana.board(billing) == {
        'Intake': [], 'Doing': ['Agree the schema', 'Try the new gateway'], 'Next': ['Dunning emails'], 'Later': [], 'Someday': []}
    assert await ana.intake_of(billing) == 'Next'
    assert await ana.boards_of(billing) == ['All work', 'My reviews', 'Roadmap', 'Spikes', 'Mine']
    assert await ana.progress_of(spike) == 'Try it'
    assert await ana.shown_by(billing, 'Spikes') == ['Try the new gateway']
    page = await ana.agent_opens(billing)
    assert 'Doing' in page and 'Someday' in page and 'Try the new gateway' in page
    assert 'yours only' in page and 'waiting to be placed' in page


@scenario('R12', 'What the web client is refused, an agent is refused: a viewer\'s agent changes nothing')
async def _(t: TracksDsl):
    ana, vic = t.as_('Ana'), t.as_('Vic')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=vic, as_='viewer')
    invoice = await ana.creates('task', 'Render invoices as PDF', billing)

    by_web = await vic.marks_done(invoice)
    by_agent = await vic.agent_calls(invoice, 'complete_work_item')
    placed = await vic.agent_calls(invoice, 'place_work_item', horizon='now')
    nowhere = await ana.agent_calls(invoice, 'place_work_item', horizon='someday')
    commented = await vic.agent_calls(invoice, 'comment', body='Looks right to me.')

    assert refused(by_web)
    assert 'refused' in by_agent and 'refused' in placed, (by_agent, placed)
    assert 'refused' in nowhere and 'later' in nowhere['refused'], nowhere
    assert 'refused' not in commented, commented
    assert await ana.progress_of(invoice) == 'not started'
    assert await ana.board(billing) == {'Intake': ['Render invoices as PDF'], 'Now': [], 'Next': [], 'Later': []}
    assert 'Render invoices as PDF' in await vic.agent_opens(billing)


@scenario('R12', 'An agent that is not the owner does not decide a review, and a stranger\'s agent opens nothing')
async def _(t: TracksDsl):
    ana, bot, sam = t.as_('Ana'), t.as_('Bot'), t.as_('Sam')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=bot, as_='editor')
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now', agent=await bot.entity_id())
    await bot.submits(prorate, PLAN)

    by_agent = await bot.agent_calls(prorate, 'decide_stage', decision='approved')
    by_stranger = await sam.mcp_tool('open', at=prorate)

    assert 'refused' in by_agent, by_agent
    assert by_stranger.get('isError'), by_stranger
    assert await ana.progress_of(prorate) == 'Plan review'
    assert 'refused' not in await ana.agent_calls(prorate, 'decide_stage', decision='approved')


@scenario('R12', 'A stale description from an agent is refused like one from the web')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    invoice = await ana.creates('task', 'Render invoices as PDF', billing, description='A4 only.')
    read = (await ana.reads(invoice))['version']
    await ana.sets(invoice, description='A4 and Letter.', base_version=read)

    stale = await ana.agent_calls(invoice, 'update_work_item', description='A4 and Legal.', base_version=read)
    unversioned = await ana.sets(invoice, description='A4 and Legal.')

    assert 'refused' in stale, stale
    assert refused(unversioned)
    assert (await ana.reads(invoice))['description'] == 'A4 and Letter.'


# --- R13: agents on work items ------------------------------------------------

@scenario('R13', "Moving your own item into its start horizon starts your default agent in a conversation inside it")
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='viewer')
    atlas = await ana.creates_an_agent('Atlas')
    await ana.sets_default_agent(atlas)
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Next')

    await ana.places(prorate, in_='Now')

    asked = await ana.asked_in(prorate)
    assert asked and 'Please work on BILL-1' in asked[0], asked
    assert await ana.conversations_in(prorate) == [(atlas, 'BILL-1 · Plan')]
    # Whoever reads the item reads its conversations, without reaching the agent.
    assert await eve.conversations_in(prorate) == [(atlas, 'BILL-1 · Plan')]
    assert not await eve.can_read(atlas)


@scenario('R13', "Someone else moving your item starts no agent, and only you can start one")
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='editor')
    await ana.sets_default_agent(await ana.creates_an_agent('Atlas'))
    await eve.sets_default_agent(await eve.creates_an_agent('Bolt'))
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Next')

    await eve.places(prorate, in_='Now')
    by_eve = await eve.starts_an_agent_on(prorate)

    assert await ana.progress_of(prorate) == 'Plan'
    assert refused(by_eve, 'forbidden'), by_eve
    assert await ana.conversations_in(prorate) == []
    assert refused(await ana.starts_an_agent_on(prorate)) is False
    assert len(await ana.conversations_in(prorate)) == 1


@scenario('R13', "An approval asks the agent for the next stage in the same conversation; switched off, nothing is sent")
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')
    await ana.sets_default_agent(await ana.creates_an_agent('Atlas'))
    prorate = await ana.creates('code', 'Prorate upgrades', billing, in_='Now')
    by_hand = await ana.creates('code', 'Retry failed payments', billing, in_='Next')
    await ana.sets(by_hand, continue_automatically=False)
    await ana.asked_in(prorate)

    await ana.submits(prorate, PLAN)
    await ana.approves(prorate)
    await ana.places(by_hand, in_='Now')

    for _ in range(40):
        asked = await ana.asked_in(prorate)
        if len(asked) > 1:
            break
        await asyncio.sleep(0.25)
    assert len(asked) == 2 and 'moved on to the stage Build' in asked[1], asked
    assert len(await ana.conversations_in(prorate)) == 1
    assert await ana.progress_of(by_hand) == 'Plan'
    assert await ana.conversations_in(by_hand) == []


# --- R14: links and layouts ---------------------------------------------------

@scenario('R14', "An item links to something that lives elsewhere; who cannot read it sees only that it is linked")
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    billing = await ana.creates_a_project('Billing')
    await ana.shares(billing, with_=eve, as_='viewer')
    specs = await ana.creates_a_project('Billing specs')              # Ana's alone; it stays where it is
    prorate = await ana.creates('task', 'Prorate upgrades', billing)

    await ana.links(prorate, 'design_doc', to=specs)

    assert await ana.links_of(prorate) == {'design_doc': specs}
    assert await eve.links_of(prorate) == {'design_doc': specs}
    assert not await eve.can_read(specs)
    assert 'you cannot read it' in await eve.agent_opens(prorate)
    assert refused(await eve.links(prorate, 'design_doc', to=billing))   # a viewer changes nothing
    assert refused(await ana.links(prorate, 'Not a key', to=specs))
    # An agent links and unlinks for Ana with the same tool.
    assert 'refused' not in await ana.agent_calls(prorate, 'set_link', key='spec', entity_id=billing)
    assert 'Billing' in await ana.agent_opens(prorate)
    await ana.links(prorate, 'design_doc')
    assert await ana.links_of(prorate) == {'spec': billing}


@scenario('R14', "A type lays out its items' tabs: one overview, each other tab once, a linked tab per key")
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    billing = await ana.creates_a_project('Billing')

    await ana.lays_out(billing, 'code', [('design_doc', 'Design doc', 'stacks.Document'), 'overview', 'agent'])

    assert await ana.tabs_of(billing, 'code') == ['design_doc', 'overview', 'agent']
    assert refused(await ana.lays_out(billing, 'code', ['agent']))                          # no overview
    assert refused(await ana.lays_out(billing, 'code', ['overview', ('spec', 'A', None), ('spec', 'B', None)]))
    assert await ana.tabs_of(billing, 'code') == ['design_doc', 'overview', 'agent']
    await ana.changes_the_type(billing, 'code', layout={})
    assert await ana.tabs_of(billing, 'code') == []

