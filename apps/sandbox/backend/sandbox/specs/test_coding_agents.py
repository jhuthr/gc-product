"""Coding agents (docs/SANDBOX_CODING_AGENTS_TDD.md, C1–C10): an agent outside a sandbox hands work to the coding
agents in it, and people at the Agents window or a terminal share the same sessions."""
import json

from graphcore.public.live_testing import scenario

from sandbox.specs.dsl import SandboxDsl, coding_agents_place

CLAUDE_TOKEN = 'sk-ant-oat01-SPEC-NEVER-STORED'


async def a_sandbox_with_claude(s: SandboxDsl, name: str = 'Alice'):
    person = await s.creator(name)
    await person.stores_a_secret('CLAUDE_CODE_OAUTH_TOKEN', CLAUDE_TOKEN, ['api.anthropic.com'])
    return person, await person.creates_a_sandbox('Web app')


# C1 — One system.

@scenario('C1', 'A person continues a session an agent started, and the agent learns of it')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = await alice.agent_hands_a_task(sandbox, 'Fix the login redirect', cwd='/workspace/app')

    s.someone_in_the_agents_window_sends(sandbox, session, 'Use the existing redirect helper instead')
    s.the_coding_agent_answers(sandbox, session, 'Switched to the redirect helper.')
    waited = await alice.agent_waits_for(sandbox, session)
    first = await alice.agent_reads(sandbox, session, turn=1)

    assert (waited['turn'], waited['via'], waited['state']) == (2, 'window', 'idle')
    assert 'sent by a person in the Agents window' in waited['moved']
    assert 'Switched to the redirect helper.' in waited['reply']
    assert (first['via'], first['ended']) == ('tools', 'cancelled')


@scenario('C1', 'A session started with claude in the terminal is listed and continued by an agent')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = s.someone_starts_a_session_in_the_terminal(sandbox, 'Explain the build')
    s.the_coding_agent_answers(sandbox, session, 'It uses vite.')

    listed = await alice.agent_works_with_coding_agents(sandbox, 'list_sessions')
    sent = await alice.agent_works_with_coding_agents(sandbox, 'send', session=session, message='Now speed it up')

    assert session in listed['sessions'] and 'Explain the build' in listed['sessions']
    assert (sent['session'], sent['turn']) == (session, 2)
    assert [turn['via'] for turn in s.sessions_in(sandbox)[session]['turns']] == ['terminal', 'tools']


# C2 — A window for people.

@scenario('C2', "The Agents window has an address of its own and reaches the machine's agents daemon")
async def _(s: SandboxDsl):
    alice = await s.creator('Alice')
    sandbox = await alice.creates_a_sandbox()

    shown = await alice.sees_it(sandbox, observed_status='running')
    window = await alice.connects_to_the_agents_window(sandbox, '{"type":"open","session":"claude:1"}')

    assert shown['window_urls']['agents'].startswith(f"http://agents-{sandbox.rsplit('/', 1)[1]}.")
    assert (window['target'], window['machine']) == ('agents', s.machine_of(sandbox)['id'])
    assert window['echo'] == 'echo:{"type":"open","session":"claude:1"}'


@scenario('C2', "The machine knows the owner's Agents window from an editor's")
async def _(s: SandboxDsl):
    alice, bob = await s.creator('Alice'), s.as_('Bob')
    sandbox = await alice.creates_a_sandbox()
    await alice.shares(sandbox, bob, 'editor')

    hers = await alice.connects_to_the_agents_window(sandbox, 'hello')
    his = await bob.connects_to_the_agents_window(sandbox, 'hello', headers={'X-GC-Owner': '1'})

    assert (hers['owner'], his['owner']) == (True, False)


@scenario('C2', 'Opening the Agents window on a stopped sandbox starts it')
async def _(s: SandboxDsl):
    alice = await s.creator('Alice')
    sandbox = await alice.creates_a_sandbox()
    await alice.stops(sandbox)
    await alice.sees_it(sandbox, observed_status='stopped')

    opened = await alice.opens(sandbox, 'agents')

    assert opened['status'] == 200
    await alice.sees_it(sandbox, desired_state='running', observed_status='running')


# C3 — Handing work over.

@scenario('C3', 'An agent hands a task to Claude Code, gets its answer, and reads one failed step')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)

    session = await alice.agent_hands_a_task(sandbox, 'Fix the login redirect', cwd='/workspace/app')
    s.the_coding_agent_does(sandbox, session, 'read', 'src/auth.py', files=['src/auth.py'])
    failed = s.the_coding_agent_does(sandbox, session, 'execute', 'npm test', status='failed', note='exit 1',
                                     input='npm test', output='FAIL src/auth.test.js\n  token read too early')
    s.the_coding_agent_does(sandbox, session, 'edit', 'src/auth.py', files=['src/auth.py'])
    s.the_coding_agent_answers(sandbox, session, 'Fixed: the token was read before the redirect.')
    answer = await alice.agent_waits_for(sandbox, session)
    steps = await alice.agent_reads(sandbox, session, turn=1, steps=True)
    step = await alice.agent_reads(sandbox, session, turn=1, step=failed)
    continued = await alice.agent_works_with_coding_agents(sandbox, 'send', session=session, message='open a PR')

    assert (answer['state'], answer['ended']) == ('idle', 'end_turn')
    assert answer['did'] == '4 steps · 1 command (1 failed) · changed src/auth.py'
    assert 'the token was read before the redirect' in answer['reply']
    assert 'FAIL src/auth.test.js' not in json.dumps(answer)
    assert f'{failed} · execute · npm test · exit 1' in steps['steps']
    assert 'FAIL src/auth.test.js' in step['lines']
    assert (continued['turn'], continued['state']) == (2, 'working')
    assert s.sessions_in(sandbox)[session]['mode'] == 'auto'


@scenario('C3', 'An agent stops a turn and the session carries on with its next message')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = await alice.agent_hands_a_task(sandbox, 'Refactor everything')

    busy = await alice.agent_is_refused_coding_agents(sandbox, 'send', session=session, message='And the tests')
    stopped = await alice.agent_works_with_coding_agents(sandbox, 'interrupt', session=session)
    sent = await alice.agent_works_with_coding_agents(sandbox, 'send', session=session, message='Only src/auth.py')

    assert '`wait` for it, or `interrupt` it first' in busy
    assert (stopped['ended'], stopped['stopped']) == ('cancelled', True)
    assert sent['turn'] == 2


# C4 — Only what is asked for.

@scenario('C4', 'A long reply and a long step are read on by exactly the calls their cuts name')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = await alice.agent_hands_a_task(sandbox, 'Write the report')
    s.the_coding_agent_does(sandbox, session, 'execute', 'npm test', input='npm test',
                            output='\n'.join(f'ok {n}' for n in range(450)))
    s.the_coding_agent_answers(sandbox, session, 'Findings follow.\n' + '\n'.join(f'Line {n}: fine' for n in range(1, 400)))

    answer = await alice.agent_waits_for(sandbox, session)
    turn = await alice.agent_reads(sandbox, session, turn=1)
    rest = await alice.agent_reads(sandbox, session, turn=1, offset=200)
    step = await alice.agent_reads(sandbox, session, turn=1, step=1)

    assert answer['reply_cut'].endswith(f'read_session(session="{session}", turn=1) reads the whole of it')
    assert turn['reads_on'] == (f'200 more lines of the reply: read_session(session="{session}", turn=1, '
                                'offset=200) reads on')
    assert 'Line 299: fine' in rest['reply'] and 'reads_on' not in rest
    assert step['reads_on'] == f'252 more lines: read_session(session="{session}", turn=1, step=1, offset=200) reads on'
    for page in (await alice.agent_opens(sandbox), await alice.agent_opens(coding_agents_place(sandbox))):
        assert session not in page and 'Findings follow' not in page


# C5 — Stays on.

@scenario('C5', 'A sandbox stays on while a coding agent works')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = await alice.agent_hands_a_task(sandbox, 'Migrate the database layer')

    for _ in range(4):
        s.time_passes(minutes=10)
        await s.the_reconciler_passes()
    assert (await alice.sandbox(sandbox))['desired_state'] == 'running'
    s.the_coding_agent_answers(sandbox, session, 'Migrated.')
    s.time_passes(minutes=10)
    await s.the_reconciler_passes()

    await alice.sees_it(sandbox, desired_state='stopped', observed_status='stopped')


@scenario('C5', 'A session waiting on a person does not keep the sandbox on')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = await alice.agent_hands_a_task(sandbox, 'Install the dependencies')
    s.the_coding_agent_asks_a_person(sandbox, session)

    s.time_passes(minutes=10)
    await s.the_reconciler_passes()

    await alice.sees_it(sandbox, desired_state='stopped', observed_status='stopped')


# C6 — Secrets.

@scenario('C6', 'A session is refused when its owner has stored no secret for the coding agent')
async def _(s: SandboxDsl):
    carol = await s.creator('Carol')
    sandbox = await carol.creates_a_sandbox()

    refusal = await carol.agent_is_refused_coding_agents(sandbox, 'start_session', prompt='Fix the tests')
    await carol.stores_a_secret('CLAUDE_CODE_OAUTH_TOKEN', CLAUDE_TOKEN, ['api.anthropic.com'])
    session = await carol.agent_hands_a_task(sandbox, 'Fix the tests')

    assert "store their plan's CLAUDE_CODE_OAUTH_TOKEN secret" in refusal
    assert '`set_secret`' in refusal
    assert list(s.sessions_in(sandbox)) == [session]
    assert CLAUDE_TOKEN not in json.dumps(s.machine_of(sandbox))


# C7 — Approvals.

@scenario('C7', 'An agent waiting on a session a person switched to ask first is told a person must answer')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    session = await alice.agent_hands_a_task(sandbox, 'Install the dependencies')
    s.the_coding_agent_asks_a_person(sandbox, session)

    waiting = await alice.agent_waits_for(sandbox, session)
    s.someone_approves_in_the_agents_window(sandbox, session)
    s.the_coding_agent_answers(sandbox, session, 'Installed.')
    answer = await alice.agent_waits_for(sandbox, session)

    assert (waiting['state'], waiting['mode']) == ('needs_input', 'ask')
    assert 'A person must approve a step in the Agents window' in waiting['needs_input']
    assert (answer['state'], answer['turn']) == ('idle', 1)


# C8 — Access.

@scenario('C8', "A viewer cannot list a sandbox's sessions or open its Agents window")
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    vera = s.as_('Vera')
    await alice.shares(sandbox, with_=vera, role='viewer')
    session = await alice.agent_hands_a_task(sandbox, 'Fix the tests')

    listed = await vera.tries_to_list_sessions(sandbox)
    agent = await vera.agent_is_refused_coding_agents(sandbox, 'read_session', session=session)
    window = await vera.opens(sandbox, 'agents')
    page = await vera.agent_opens(sandbox)

    assert listed['status'] != 'succeeded'
    assert agent
    assert (window['status'], window['code']) == (403, 'forbidden')
    assert session not in page and 'Fix the tests' not in page


@scenario('C8', "An editor uses a sandbox's coding agents as its owner does")
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    ed = s.as_('Ed')
    await alice.shares(sandbox, with_=ed, role='editor')
    session = await alice.agent_hands_a_task(sandbox, 'Fix the tests')

    listed = await ed.lists_sessions(sandbox)
    window = await ed.opens(sandbox, 'agents')

    assert session in listed['sessions']
    assert window['status'] == 200


# C9 — Any harness.

@scenario('C9', 'Codex works through the same tools as Claude Code')
async def _(s: SandboxDsl):
    alice = await s.creator('Alice')
    await alice.stores_a_secret('OPENAI_API_KEY', 'sk-spec-never-stored', ['api.openai.com'])
    sandbox = await alice.creates_a_sandbox()
    await alice.lets_agents_use_api_keys(sandbox, ['codex'])

    listed = await alice.agent_works_with_coding_agents(sandbox, 'list_sessions')
    session = await alice.agent_hands_a_task(sandbox, 'Add a README', agent='codex')
    s.the_coding_agent_answers(sandbox, session, 'Added README.md.')
    answer = await alice.agent_waits_for(sandbox, session)

    assert {a['name']: a['signed_in'] for a in listed['agents']} == {
        'claude': False, 'codex': True, 'antigravity': False}
    assert session.startswith('codex:')
    assert (answer['agent'], answer['state']) == ('codex', 'idle')


@scenario('C9', 'A coding agent runs on an API key only in a sandbox set to let it')
async def _(s: SandboxDsl):
    alice = await s.creator('Alice')
    sandbox, other = await alice.creates_a_sandbox(), await alice.creates_a_sandbox()
    await alice.stores_a_secret('OPENAI_API_KEY', 'sk-spec-never-stored', ['api.openai.com'])

    refusal = await alice.agent_is_refused_coding_agents(sandbox, 'start_session', prompt='Add a README', agent='codex')
    allowed = await alice.lets_agents_use_api_keys(sandbox, ['codex'])
    session = await alice.agent_hands_a_task(sandbox, 'Add a README', agent='codex')
    s.the_coding_agent_answers(sandbox, session, 'Added README.md.')
    await alice.agent_waits_for(sandbox, session)
    elsewhere = await alice.agent_is_refused_coding_agents(other, 'start_session', prompt='Add a README', agent='codex')
    await alice.lets_agents_use_api_keys(sandbox, [])
    after = await alice.agent_is_refused_coding_agents(sandbox, 'send', session=session, message='And a licence')

    assert all('connect ChatGPT' in said for said in (refusal, elsewhere, after))
    assert allowed['ret_val']['reached'] is True


# C10 — Clients.

@scenario('C10', 'The web client and an agent use the same sessions through the same strategies')
async def _(s: SandboxDsl):
    alice, sandbox = await a_sandbox_with_claude(s)
    vera = s.as_('Vera')
    await alice.shares(sandbox, with_=vera, role='viewer')

    started = await alice.starts_a_session(sandbox, 'Fix the login redirect')
    s.the_coding_agent_answers(sandbox, started['session'], 'Fixed.')
    answer = await alice.agent_waits_for(sandbox, started['session'])
    by_api = await vera.tries_to_start_a_session(sandbox, 'Delete everything')
    by_agent = await vera.agent_is_refused_coding_agents(sandbox, 'start_session', prompt='Delete everything')

    assert (started['state'], started['turn']) == ('working', 1)
    assert (answer['reply'], answer['via']) == ('```\nFixed.\n```', 'tools')
    assert by_api['status'] != 'succeeded' and by_agent
    assert list(s.sessions_in(sandbox)) == [started['session']]
