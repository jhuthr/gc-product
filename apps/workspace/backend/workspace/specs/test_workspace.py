from graphcore.public.live_testing import scenario

from workspace.specs.dsl import WorkspaceDsl, address_of


@scenario('R1', 'A workspace is its owner’s alone')
async def _(w: WorkspaceDsl):
    ana, ben = w.as_('Ana'), w.as_('Ben')
    studio = await ana.creates_a_workspace('Studio')

    assert await ana.can_read(studio)
    assert not await ben.can_read(studio)
    assert (await ben.tries_to_open_a_window(studio, await ben.own_page()))['status'] != 'succeeded'


@scenario('R3', 'A window stays where it was moved')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    window = await ana.opens_a_window(studio, await ana.own_page())

    await ana.moves(window, x=300, y=200, width=800, height=500)

    [shown] = await ana.windows_of(studio)
    assert (shown['x'], shown['y'], shown['width'], shown['height']) == (300, 200, 800, 500)


@scenario('R3', 'Another tab sees a window move')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    window = await ana.opens_a_window(studio, await ana.own_page())
    other_tab = await ana.connects()
    await other_tab.subscribe(window)

    await ana.moves(window, x=640, y=80)

    await other_tab.sees(window, x=640, y=80)


@scenario('R3', 'A new window opens beside the focused one, on top')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    first = await ana.opens_a_window(studio, await ana.own_page(), x=0, y=0, width=600, height=400)

    second = await ana.opens_a_window(studio, await ana.own_page())

    windows = {window['entity_id']: window for window in await ana.windows_of(studio)}
    assert windows[second]['x'] > windows[first]['x'] + 600 - 1
    assert windows[second]['z'] > windows[first]['z']


@scenario('R3', 'A closed window is gone')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    window = await ana.opens_a_window(studio, await ana.own_page())

    await ana.closes(window)

    assert await ana.windows_of(studio) == []


@scenario('R3', 'A window never shows the workspace itself')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    window = await ana.opens_a_window(studio, await ana.own_page())

    for address in ('/', '/workspaces', address_of(studio), address_of(window)):
        assert (await ana.tries_to_send(window, address))['status'] != 'succeeded', address
        assert (await ana.tries_to_open_a_window(studio, address))['status'] != 'succeeded', address


@scenario('R3', 'A window keeps the deployment it is on and the path there')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    me = await ana.entity_id()
    own = me.removeprefix('gc://').split('/')[0]

    for address in (me, address_of(me), f'/c/{own}/{me}', f'/c/{own}{address_of(me)}'):
        await ana.opens_a_window(studio, address)
    await ana.opens_a_window(studio, f'/c/{own}/agents/')

    shown = [(window['backend_id'], window['path']) for window in await ana.windows_of(studio)]
    assert sorted(shown) == sorted([(own, address_of(me))] * 4 + [(own, '/agents')]), shown


@scenario('R6', 'An agent reads the canvas and opens a window on it')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    me = await ana.entity_id()
    await ana.opens_a_window(studio, await ana.own_page())

    seen = await ana.agent_opens(address_of(studio))
    assert 'Workspace: Studio' in seen
    assert f' · {me} · window ' in seen

    opened = await ana.agent_calls(address_of(studio), 'open_window', address='/agents')

    assert opened['result']['address'].endswith('/agents')
    assert len(await ana.windows_of(studio)) == 2
    assert '- Agents · ' in await ana.agent_opens(address_of(studio))


@scenario('R6', 'A window is named after what it shows, and an agent reads the same name')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    window = await ana.opens_a_window(studio, '/agents')
    assert '- Agents · ' in await ana.agent_opens(address_of(studio))

    await ana.agent_calls(address_of(window), 'navigate', address='/agents?tab=all')
    seen = await ana.agent_opens(address_of(studio))
    assert '- /agents?tab=all · ' in seen
    assert 'GraphCore dev shell' not in seen


@scenario('R6', 'An agent’s home lists the person’s workspaces')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    await ana.creates_a_workspace('Studio')

    home = await ana.agent_opens('/')

    assert '## My workspaces' in home
    assert 'Studio' in home


@scenario('R6', 'Everyone may talk to the workspace assistant')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')

    agents = await ana.find('agents.Agent', key='workspace.assistant')

    assert [a['name'] for a in agents] == ['Kai']


@scenario('R11', 'The agent mirror is off until the person or an agent turns it on')
async def _(w: WorkspaceDsl):
    ana = w.as_('Ana')
    studio = await ana.creates_a_workspace('Studio')
    assert (await ana.get(studio))['agent_mirror'] is False

    await ana.sets_the_agent_mirror(studio, True)
    assert (await ana.get(studio))['agent_mirror'] is True
    assert 'Agent mirror: on' in await ana.agent_opens(address_of(studio))

    await ana.agent_calls(address_of(studio), 'update', agent_mirror=False)
    assert (await ana.get(studio))['agent_mirror'] is False
