"""Tracks' executable specification: one scenario or more for every requirement in
docs/TRACKS_TDD.md (section 3), and the worked examples of its Appendix J."""
import asyncio

from graphcore.public.live_testing import scenario

from tracks.specs.dsl import PULL_REQUEST, TracksDsl, refused


# --- R1 Projects -----------------------------------------------------------

@scenario('R1', 'A new project is its creator\'s alone, with a board to start on')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')

    web = await ana.creates_a_project('Website', description='The public site')

    assert 'Website' in await ana.my_projects()
    assert (await ana.reads(web))['description'] == 'The public site'
    assert not await ben.can_read(web)


@scenario('R1', 'A project is renamed and described; a nameless one is refused')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')

    await ana.does('UpdateProject', web, name='Marketing site', description='Relaunch in spring')
    blank = await ana.tries('UpdateProject', web, name='   ')
    unnamed = await ana.tries('CreateProject', name='')

    shown = await ana.reads(web)
    assert (shown['name'], shown['description']) == ('Marketing site', 'Relaunch in spring')
    assert refused(blank) and refused(unnamed)


@scenario('R1', 'Deleting a project deletes everything in it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    epic = await ana.creates('epic', 'Checkout', inside=web)
    story = await ana.creates('story', 'Pay by card', inside=epic)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    thread = await ana.comments_on(story, 'Which cards?')

    await ana.deletes(web)

    for gone in (web, epic, story, spec, thread):
        assert not await ana.can_read(gone)


# --- R2 Work items ---------------------------------------------------------

@scenario('R2', 'Work items nest to any depth and no nesting is refused')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')

    epic = await ana.creates('epic', 'Checkout', inside=web)
    feature = await ana.creates('feature', 'Payments', inside=epic)
    story = await ana.creates('story', 'Pay by card', inside=feature)
    task = await ana.creates('task', 'Add the card form', inside=story)
    upside_down = await ana.creates('epic', 'An epic inside a task', inside=task)

    assert await ana.outline(web) == ['Checkout']
    assert await ana.outline(story) == ['Add the card form']
    assert (await ana.reads(upside_down))['parent_id'] == task
    assert (await ana.reads(task))['status'] == 'not_started'


@scenario('R2', 'A work item is edited field by field, reordered and deleted with what is under it')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')
    web = await ana.creates_a_project('Website')
    first = await ana.creates('story', 'Pay by card', inside=web)
    second = await ana.creates('story', 'Pay by invoice', inside=web)
    child = await ana.creates('task', 'Invoice template', inside=second)

    edited = await ana.sets(first, title='Pay by credit card', status='started',
                            assignee=await ben.entity_id())
    await ana.puts_first(second)

    assert edited['status'] == 'succeeded', edited
    shown = await ana.reads(first)
    assert (shown['title'], shown['status'], shown['type']) == ('Pay by credit card', 'started', 'story')
    assert shown['assignee'] == await ben.entity_id()
    assert await ana.outline(web) == ['Pay by invoice', 'Pay by credit card']

    await ana.deletes(second)
    assert await ana.outline(web) == ['Pay by credit card']
    assert not await ana.can_read(child)


@scenario('R2', 'A type or status the project does not have is refused, naming the ones it has')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)

    no_type = await ana.tries('CreateWorkItem', web, title='Odyssey', type='saga')
    no_status = await ana.sets(story, status='shipped')

    assert refused(no_type) and 'epic' in str(no_type), no_type
    assert refused(no_status) and 'not_started' in str(no_status), no_status
    assert (await ana.reads(story))['status'] == 'not_started'


@scenario('R2', 'A work item refers to other entities, and a person sees what refers to a thing')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    design = await ana.creates('story', 'Design the checkout', inside=web)
    build = await ana.creates('story', 'Build the checkout', inside=web, refs=[design])
    test = await ana.creates('task', 'Test the checkout', inside=web)

    await ana.sets(test, refs=[design, build])
    twice = await ana.sets(test, refs=[design, design])

    assert sorted(await ana.items_referring_to(design)) == ['Build the checkout', 'Test the checkout']
    assert await ana.items_referring_to(build) == ['Test the checkout']
    assert refused(twice)


# --- R3 Types are data -----------------------------------------------------

@scenario('R3', 'Every project has the built-in types, and nobody edits them from a project')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')

    assert await ana.offered(web, 'work item type') == ['epic', 'feature', 'story', 'task', 'bug']
    assert {'document', 'pr'} <= set(await ana.offered(web, 'artifact type'))
    epic = await ana.built_in('work item type', 'epic')
    assert refused(await ana.tries('UpdateWorkItemType', epic['entity_id'], name='Saga'))
    assert refused(await ana.tries('DeleteType', epic['entity_id']))
    assert (await ana.built_in('work item type', 'epic'))['name'] == epic['name']


@scenario('R3', 'An editor adds a custom work item type with a look, a level and fields, and uses it')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    web = await ana.creates_a_project('Website')
    other = await ana.creates_a_project('Mobile app')
    await ana.shares(web, with_=eve, as_='editor')

    spike = await eve.adds_a_work_item_type(
        web, 'spike', 'Spike', level=3, icon='flask', color='saffron',
        custom_fields=[{'name': 'timebox', 'label': 'Timebox'}])
    item = await eve.creates('spike', 'Try the new payment API', inside=web, fields={'timebox': '2 days'})

    assert (await ana.offered(web, 'work item type'))[-1] == 'spike'
    assert 'spike' not in await ana.offered(other, 'work item type')
    assert (await ana.reads(item))['fields'] == {'timebox': '2 days'}
    assert (await ana.reads(spike))['color'] == 'saffron'
    assert refused(await ana.tries('CreateWorkItem', other, title='Elsewhere', type='spike'))


@scenario('R3', 'A slug is used once, and a type in use is not deleted')
async def _(t: TracksDsl):
    ana, vic = t.as_('Ana'), t.as_('Vic')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=vic, as_='viewer')
    spike = await ana.adds_a_work_item_type(web, 'spike', 'Spike')
    runbook = await ana.adds_an_artifact_type(web, 'runbook', 'Runbook')
    item = await ana.creates('spike', 'Try the new payment API', inside=web)

    assert refused(await ana.tries('CreateWorkItemType', web, slug='spike', name='Another spike', level=3))
    assert refused(await ana.tries('CreateWorkItemType', web, slug='story', name='My story', level=3))
    assert refused(await vic.tries('CreateWorkItemType', web, slug='chore', name='Chore', level=3))
    assert refused(await ana.tries('DeleteType', spike))

    await ana.deletes(item)
    await ana.does('DeleteType', spike)
    await ana.does('DeleteType', runbook)
    assert 'spike' not in await ana.offered(web, 'work item type')
    assert 'runbook' not in await ana.offered(web, 'artifact type')


# --- R4 Boards and statuses ------------------------------------------------

@scenario('R4', 'A board shows chosen types in chosen columns, and a card changes column')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    epic = await ana.creates('epic', 'Checkout', inside=web)
    card = await ana.creates('story', 'Pay by card', inside=epic)
    await ana.creates('bug', 'Totals round wrongly', inside=web, status='started')
    board = await ana.creates_a_board(web, 'Delivery', types=['story', 'bug'],
                                      statuses=['not_started', 'started', 'completed'])

    before = await ana.board(board)
    await ana.sets(card, status='started')

    assert before == {'not_started': ['Pay by card'], 'started': ['Totals round wrongly'], 'completed': []}
    assert sorted((await ana.board(board))['started']) == ['Pay by card', 'Totals round wrongly']
    assert 'Checkout' not in str(before)


@scenario('R4', 'A project has any number of boards, and a custom status becomes a column')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    card = await ana.creates('task', 'Translate the footer', inside=web)
    blocked = await ana.adds_a_status(web, 'in_qa', 'In QA')
    first = await ana.creates_a_board(web, 'Delivery', statuses=['not_started', 'in_qa', 'completed'])
    second = await ana.creates_a_board(web, 'Epics only', types=['epic'], statuses=['not_started'])

    await ana.sets(card, status='in_qa')

    assert (await ana.offered(web, 'status'))[-1] == 'in_qa'
    assert (await ana.board(first))['in_qa'] == ['Translate the footer']
    assert await ana.board(second) == {'not_started': []}
    assert refused(await ana.tries('CreateBoard', web, name='Broken', statuses=['nowhere']))
    assert refused(await ana.tries('DeleteStatus', blocked))
    await ana.does('UpdateBoard', first, name='Flow', statuses=['not_started', 'completed'])
    assert (await ana.reads(first))['name'] == 'Flow'


@scenario('R4', 'A status or a type a board still lists is not deleted until the board drops it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    qa = await ana.adds_a_status(web, 'in_qa', 'In QA')
    spike = await ana.adds_a_work_item_type(web, 'spike', 'Spike')
    flow = await ana.creates_a_board(web, 'Flow', types=['spike', 'task'], statuses=['not_started', 'in_qa', 'completed'])

    status_refused = await ana.tries('DeleteStatus', qa)
    type_refused = await ana.tries('DeleteType', spike)
    await ana.does('UpdateBoard', flow, types=['task'], statuses=['not_started', 'completed'])
    await ana.does('DeleteStatus', qa)
    await ana.does('DeleteType', spike)

    assert refused(status_refused, 'conflict'), status_refused
    assert 'The board "Flow" has it as a column' in str(status_refused), status_refused
    assert refused(type_refused, 'conflict'), type_refused
    assert 'The board "Flow" shows this type' in str(type_refused), type_refused
    assert 'in_qa' not in await ana.offered(web, 'status')
    assert 'spike' not in await ana.offered(web, 'work item type')


@scenario('R4', 'Someone else watching a board sees a card move')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')
    web = await ana.creates_a_project('Website')
    card = await ana.creates('story', 'Pay by card', inside=web)
    await ana.shares(web, with_=ben, as_='viewer')
    bens_tab = await ben.connects()
    await bens_tab.subscribe(card)

    await ana.sets(card, status='completed')

    await bens_tab.sees(card, status='completed')


# --- R5 Artifacts ----------------------------------------------------------

@scenario('R5', 'An artifact holds links to a work item\'s outputs and starts as a draft')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)
    notes = await ana.creates('task', 'Research notes', inside=web)

    pull = await ana.attaches(story, 'pr', [PULL_REQUEST, notes], title='Card form')
    named_by_link = await ana.attaches(story, 'document', [notes])

    shown = await ana.reads(pull)
    assert (shown['title'], shown['type'], shown['links']) == ('Card form', 'pr', [PULL_REQUEST, notes])
    assert (await ana.reads(named_by_link))['title'] == 'Research notes'
    assert await ana.status_of(pull) == 'draft'
    assert await ana.pipeline(web) == {'Card form': 'draft', 'Research notes': 'draft'}


@scenario('R5', 'An artifact needs a link, a known type and, for an outside link, a title')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)

    assert refused(await ana.tries('AttachArtifact', story, type='document', links=[]))
    assert refused(await ana.tries('AttachArtifact', story, type='document', links=['http://insecure.example.com']))
    assert refused(await ana.tries('AttachArtifact', story, type='document', links=[PULL_REQUEST]))
    assert refused(await ana.tries('AttachArtifact', story, type='memo', links=[PULL_REQUEST], title='Memo'))
    assert refused(await ana.tries('AttachArtifact', web, type='document', links=[PULL_REQUEST], title='Loose'))
    assert await ana.pipeline(web) == {}


@scenario('R5', 'A link to another deployment out of reach is kept, with a title given for it')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)
    elsewhere = 'gc://zzzzzzzzzz/abcdefghjkmn'

    untitled = await ana.tries('AttachArtifact', story, type='document', links=[elsewhere])
    titled = await ana.tries('AttachArtifact', story, type='document', links=[elsewhere], title='Partner spec')

    assert refused(untitled, 'invalid_request'), untitled
    assert titled['status'] == 'succeeded', titled
    assert (await ana.reads(titled['ret_val']['artifact_id']))['links'] == [elsewhere]


# --- R6 Review -------------------------------------------------------------

@scenario('R6', 'Requested changes return an artifact to draft; the next round is approved; both are kept')
async def _(t: TracksDsl):
    ana, rob = t.as_('Ana'), t.as_('Rob')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=rob, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')

    first = await ana.requests_review(spec, of=rob)
    in_review = await ana.status_of(spec)
    without_a_note = await rob.requests_changes(first)
    await rob.requests_changes(first, note='Cover refunds')
    back_to_draft = await ana.status_of(spec)
    second = await ana.requests_review(spec, of=rob)
    await rob.approves(second, note='Good')

    assert (in_review, back_to_draft) == ('in_review', 'draft')
    assert refused(without_a_note)
    assert second != first
    assert await ana.status_of(spec) == 'approved'
    assert await ana.rounds_of(spec) == [('changes_requested', 'Cover refunds'), ('approved', 'Good')]


@scenario('R6', 'One review is open at a time: asking again changes who is asked')
async def _(t: TracksDsl):
    ana, rob, sue = t.as_('Ana'), t.as_('Rob'), t.as_('Sue')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=rob, as_='editor')
    await ana.shares(web, with_=sue, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')

    first = await ana.requests_review(spec, of=rob)
    again = await ana.requests_review(spec, of=sue)

    assert again == first
    assert (await ana.reads(first))['reviewer'] == await sue.entity_id()
    assert await ana.rounds_of(spec) == [('open', '')]


@scenario('R6', 'A viewer asked to review decides that review, and no other')
async def _(t: TracksDsl):
    ana, vic = t.as_('Ana'), t.as_('Vic')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=vic, as_='viewer')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    design = await ana.attaches(story, 'pr', [PULL_REQUEST], title='Card payments scope')
    mine = await ana.attaches(story, 'pr', [PULL_REQUEST], title='Card payments PR')
    asked = await ana.requests_review(spec, of=vic)
    await ana.requests_review(design, of=vic)
    not_asked = await ana.requests_review(mine)

    as_an_editor = await vic.approves(asked)
    elsewhere = await vic.approves_as_reviewer(not_asked)
    decided = await vic.approves_as_reviewer(asked, note='Looks right')
    called = await vic.agent_calls(design, 'decide_review', decision='approved')

    assert refused(as_an_editor), as_an_editor
    assert refused(elsewhere, 'forbidden'), elsewhere
    assert decided['status'] == 'succeeded', decided
    assert 'refused' not in called, called
    assert (await ana.status_of(spec), await ana.status_of(design), await ana.status_of(mine)) == (
        'approved', 'approved', 'in_review')
    assert (await ana.reads(asked))['decided_by'] == await vic.entity_id()


@scenario('R6', 'Review gates nothing: work moves on whatever a review says')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    await ana.requests_review(spec)

    done = await ana.sets(story, status='completed')

    assert done['status'] == 'succeeded', done
    assert await ana.status_of(spec) == 'in_review'


# --- R7 Review inbox -------------------------------------------------------

@scenario('R7', 'The inbox lists what waits on me, what I wait on and what was decided, across projects')
async def _(t: TracksDsl):
    ana, rob = t.as_('Ana'), t.as_('Rob')
    web, app = await ana.creates_a_project('Website'), await ana.creates_a_project('Mobile app')
    for project in (web, app):
        await ana.shares(project, with_=rob, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web)
    screen = await ana.creates('story', 'Sign-in screen', inside=app)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    design = await ana.attaches(screen, 'pr', [PULL_REQUEST], title='Sign-in design')
    mock = await ana.attaches(screen, 'pr', [PULL_REQUEST], title='Onboarding mock')
    await ana.requests_review(spec, of=rob)
    await ana.requests_review(design, of=rob)
    decided = await ana.requests_review(mock, of=rob)

    await rob.approves(decided)

    robs, anas = await rob.inbox(), await ana.inbox()
    assert sorted(robs['needs_my_review']) == ['Card payments spec', 'Sign-in design']
    assert sorted(anas['waiting_on_others']) == ['Card payments spec', 'Sign-in design']
    assert anas['needs_my_review'] == [] and robs['waiting_on_others'] == []
    assert robs['recently_decided'] == ['Onboarding mock'] == anas['recently_decided']


@scenario('R7', 'An agent reads its inbox and decides from it')
async def _(t: TracksDsl):
    ana, rob = t.as_('Ana'), t.as_('Rob')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=rob, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [story], title='Card payments spec')
    await ana.requests_review(spec, of=rob)

    inbox = await rob.agent_opens('/tracks/inbox')
    page = await rob.agent_opens(spec)
    called = await rob.agent_calls(spec, 'decide_review', decision='approved', note='Ship it')

    assert 'Card payments spec' in inbox.split('Waiting on others')[0]
    assert 'Pay by card' in page
    assert 'refused' not in called, called
    assert await ana.status_of(spec) == 'approved'
    assert 'Card payments spec' not in (await rob.agent_opens('/tracks/inbox')).split('Waiting on others')[0]


# --- R8 Pipeline -----------------------------------------------------------

@scenario('R8', 'The pipeline shows a project\'s artifacts with their review status')
async def _(t: TracksDsl):
    ana, rob = t.as_('Ana'), t.as_('Rob')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=rob, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web)
    task = await ana.creates('task', 'Add the card form', inside=story)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Spec')
    design = await ana.attaches(story, 'pr', [PULL_REQUEST], title='Design')
    await ana.attaches(task, 'pr', [PULL_REQUEST], title='Pull request')

    await rob.approves(await ana.requests_review(spec, of=rob))
    await ana.requests_review(design, of=rob)

    assert await ana.pipeline(web) == {'Spec': 'approved', 'Design': 'in_review', 'Pull request': 'draft'}


# --- R9 Moving -------------------------------------------------------------

@scenario('R9', 'A work item moves to another project with everything under it, and has that project\'s access')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')
    web, app = await ana.creates_a_project('Website'), await ana.creates_a_project('Mobile app')
    await ana.shares(app, with_=ben, as_='viewer')
    epic = await ana.creates('epic', 'Checkout', inside=web)
    story = await ana.creates('story', 'Pay by card', inside=epic)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    assert not await ben.can_read(story)

    moved = await ana.moves(epic, into=app)

    assert moved['status'] == 'succeeded', moved
    assert await ana.outline(app) == ['Checkout'] and await ana.outline(web) == []
    assert await ben.can_read(story) and await ben.can_read(spec)
    assert await ana.pipeline(app) == {'Card payments spec': 'draft'}


@scenario('R9', 'A work item never moves under itself, and only into a project its mover can add to')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')
    web = await ana.creates_a_project('Website')
    bens = await ben.creates_a_project('Ben\'s project')
    await ana.shares(web, with_=ben, as_='viewer')
    epic = await ana.creates('epic', 'Checkout', inside=web)
    story = await ana.creates('story', 'Pay by card', inside=epic)

    assert refused(await ana.moves(epic, into=story))
    assert refused(await ana.moves(epic, into=epic))
    assert refused(await ana.moves(epic, into=bens))
    assert refused(await ben.moves(story, into=bens))
    assert (await ana.reads(epic))['parent_id'] == web
    assert (await ana.moves(story, into=web))['status'] == 'succeeded'
    assert await ana.outline(web) == ['Checkout', 'Pay by card']


# --- R10 Sharing -----------------------------------------------------------

@scenario('R10', 'A grant on a project reaches everything in it; a viewer reads and does not change')
async def _(t: TracksDsl):
    ana, vic, eve = t.as_('Ana'), t.as_('Vic'), t.as_('Eve')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')

    await ana.shares(web, with_=vic, as_='viewer')
    await ana.shares(web, with_=eve, as_='editor')

    assert await vic.can_read(story) and await vic.can_read(spec)
    assert refused(await vic.sets(story, status='completed'))
    assert refused(await vic.tries('CreateWorkItem', web, title='Sneaky', type='task'))
    assert refused(await vic.tries('DeleteEntity', story))
    assert (await eve.sets(story, status='completed'))['status'] == 'succeeded'
    assert refused(await eve.tries_to_share(web, with_=vic, as_='admin'))
    assert refused(await eve.tries('DeleteEntity', web))
    assert await ana.can_read(web)


@scenario('R10', 'Nothing inside a project is shared on its own')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    board = await ana.creates_a_board(web, 'Delivery')

    for inside in (story, spec, board):
        assert refused(await ana.tries_to_share(inside, with_=ben))
    assert not await ben.can_read(story)


# --- R11 Nothing lost silently ---------------------------------------------

@scenario('R11', 'A description saved against an old version is refused and the newer text stays')
async def _(t: TracksDsl):
    ana, eve = t.as_('Ana'), t.as_('Eve')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=eve, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web, description='Visa only.')
    read = (await ana.reads(story))['version']

    first = await ana.sets(story, description='Visa and Mastercard.', base_version=read)
    stale = await eve.sets(story, description='Visa and Amex.', base_version=read)
    no_version = await eve.sets(story, description='Anything.')
    other_field = await eve.sets(story, status='started')

    assert first['status'] == 'succeeded', first
    assert refused(stale) and refused(no_version)
    assert other_field['status'] == 'succeeded', other_field
    assert (await ana.reads(story))['description'] == 'Visa and Mastercard.'


@scenario('R11', 'Of two decisions made together on one review, exactly one applies')
async def _(t: TracksDsl):
    ana, rob, sue = t.as_('Ana'), t.as_('Rob'), t.as_('Sue')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=rob, as_='editor')
    await ana.shares(web, with_=sue, as_='editor')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')
    review = await ana.requests_review(spec, of=rob)

    approve, change = await asyncio.gather(rob.approves(review), sue.requests_changes(review, note='Cover refunds'))

    applied = [o for o in (approve, change) if o['status'] == 'succeeded']
    assert len(applied) == 1, (approve, change)
    assert len(await ana.rounds_of(spec)) == 1
    assert (await ana.reads(review))['decision'] == applied[0]['ret_val']['decision']
    assert refused(await rob.approves(review))


# --- R12 Comments ----------------------------------------------------------

@scenario('R12', 'Anyone who reads a work item comments, replies, and resolves or reopens a thread')
async def _(t: TracksDsl):
    ana, vic = t.as_('Ana'), t.as_('Vic')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=vic, as_='viewer')
    story = await ana.creates('story', 'Pay by card', inside=web)

    thread = await vic.comments_on(story, 'Which cards do we take?')
    reply = await ana.replies_to(thread, 'Visa and Mastercard.')
    await vic.replies_to(reply, 'Thanks.')
    resolved = await vic.resolves(thread)

    assert resolved['status'] == 'succeeded', resolved
    assert await ana.activity_of(story) == [('Which cards do we take?', True, ['Visa and Mastercard.', 'Thanks.'])]
    assert refused(await ana.resolves(reply))
    await ana.reopens(thread)
    assert (await vic.reads(thread))['resolved'] is False
    assert refused(await vic.tries('AddComment', story, body='   '))


@scenario('R12', 'Artifacts take comments too, and a stranger comments on nothing')
async def _(t: TracksDsl):
    ana, ben = t.as_('Ana'), t.as_('Ben')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web)
    spec = await ana.attaches(story, 'document', [PULL_REQUEST], title='Card payments spec')

    await ana.comments_on(spec, 'Section 2 needs numbers.')

    assert await ana.activity_of(spec) == [('Section 2 needs numbers.', False, [])]
    assert refused(await ben.tries('AddComment', spec, body='Hello?'))
    assert refused(await ana.tries('AddComment', web, body='On a project'))


@scenario('R12', 'Authors edit and delete their own comments; editors delete any; viewers only their own')
async def _(t: TracksDsl):
    ana, eve, vic = t.as_('Ana'), t.as_('Eve'), t.as_('Vic')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=eve, as_='editor')
    await ana.shares(web, with_=vic, as_='viewer')
    story = await ana.creates('story', 'Pay by card', inside=web)
    by_vic = await vic.comments_on(story, 'Typo in the titel')
    by_eve = await eve.comments_on(story, 'Estimate?')
    other = await vic.comments_on(story, 'Never mind')

    edited = await vic.edits(by_vic, 'Typo in the title')

    assert edited['status'] == 'succeeded', edited
    shown = await ana.reads(by_vic)
    assert (shown['body'], shown['edited']) == ('Typo in the title', True)
    assert refused(await eve.edits(by_vic, 'Rewritten by someone else'))
    assert refused(await vic.tries('DeleteEntity', by_eve))
    await vic.deletes(other)
    await eve.deletes(by_vic)
    assert [body for body, _, _ in await ana.activity_of(story)] == ['Estimate?']


# --- R13 Clients -----------------------------------------------------------

@scenario('R13', 'An agent plans work, attaches an artifact and asks for review, as the web client would')
async def _(t: TracksDsl):
    ana, rob = t.as_('Ana'), t.as_('Rob')
    await ana.agent_calls('/tracks', 'create_project', name='Agent-run launch')
    [web] = [p['entity_id'] for p in await ana.find('tracks.Project', name='Agent-run launch')]
    t.cleanup(lambda: ana.tries('DeleteEntity', web))
    await ana.shares(web, with_=rob, as_='editor')

    made = await ana.agent_calls(web, 'create_work_item', title='Write the launch post', type='story')
    [story] = [i['entity_id'] for i in await ana.find('tracks.WorkItem', parent_id=web)]
    await ana.agent_calls(story, 'update_work_item', status='started')
    attached = await ana.agent_calls(story, 'attach_artifact', type='document', links=[PULL_REQUEST], title='Launch post draft')
    assert 'refused' not in attached, attached
    [draft] = [a['entity_id'] for a in await ana.find('tracks.Artifact', parent_id=story)]
    await ana.agent_calls(draft, 'request_review', reviewer=await rob.entity_id())
    await ana.agent_calls(story, 'comment', body='Draft is up for review.')

    assert 'refused' not in made, made
    assert 'Agent-run launch' in await ana.agent_opens('/tracks')
    page = await ana.agent_opens(story)
    assert 'Write the launch post' in page and 'Launch post draft' in page and 'Draft is up for review.' in page
    assert (await rob.reads(story))['status'] == 'started'
    assert (await rob.inbox())['needs_my_review'] == ['Launch post draft']
    assert await rob.pipeline(web) == {'Launch post draft': 'in_review'}


@scenario('R13', 'What the web client is refused, an agent is refused: a viewer\'s agent changes nothing')
async def _(t: TracksDsl):
    ana, vic = t.as_('Ana'), t.as_('Vic')
    web = await ana.creates_a_project('Website')
    await ana.shares(web, with_=vic, as_='viewer')
    story = await ana.creates('story', 'Pay by card', inside=web)

    by_web = await vic.sets(story, status='completed')
    by_agent = await vic.agent_calls(story, 'update_work_item', status='completed')
    unknown = await ana.agent_calls(story, 'update_work_item', status='shipped')

    assert refused(by_web)
    assert 'refused' in by_agent, by_agent
    assert 'refused' in unknown and 'not_started' in unknown['refused'], unknown
    assert (await ana.reads(story))['status'] == 'not_started'
    assert 'Pay by card' in await vic.agent_opens(web)


@scenario('R13', 'A stale description from an agent is refused like one from the web')
async def _(t: TracksDsl):
    ana = t.as_('Ana')
    web = await ana.creates_a_project('Website')
    story = await ana.creates('story', 'Pay by card', inside=web, description='Visa only.')
    read = (await ana.reads(story))['version']
    await ana.sets(story, description='Visa and Mastercard.', base_version=read)

    stale = await ana.agent_calls(story, 'update_work_item', description='Visa and Amex.', base_version=read)

    assert 'refused' in stale, stale
    assert (await ana.reads(story))['description'] == 'Visa and Mastercard.'
