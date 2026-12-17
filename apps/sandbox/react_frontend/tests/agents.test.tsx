// The Agents window: a sandbox's conversations with its coding agents, by folder, and one of them live
// (docs/SANDBOX_CODING_AGENTS_TDD.md, The Agents window; the socket's messages are in windows/agents.ts).
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import { AgentsPane, AgentsView } from '../windows/AgentsView';
import { SANDBOX_ID, button, kernel, later, press, proxy, reset, sandbox, settle, show, stopped, type } from './kernel';

class Socket extends EventTarget {
  static all: Socket[] = [];
  readyState = 0;
  binaryType = 'blob';
  sent: string[] = [];
  constructor(readonly url: string, readonly protocols: string[] = []) {
    super();
    Socket.all.push(this);
  }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  /** Everything the window has said on this socket, or only its messages of one type. */
  said(type?: string) {
    return this.sent.map((each) => JSON.parse(each))
      .filter((each) => (type ? each.type === type : each.type !== 'options' && each.type !== 'image'));
  }
}

const last = () => Socket.all[Socket.all.length - 1];

const S1 = 'claude:7f3a';
const S2 = 'codex:91bc';
const S3 = 'claude:22aa';

const CLAUDE = { name: 'claude', title: 'Claude Code', installed: true, signed_in: true, secrets: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'] };
const CODEX = { name: 'codex', title: 'Codex', installed: true, signed_in: true, secrets: ['OPENAI_API_KEY'] };

const aSession = (fields: Record<string, unknown> = {}) => ({
  session: S1, agent: 'claude', cwd: '/workspace/app', title: 'Fix the login redirect', state: 'idle', mode: 'auto', turns: 1,
  updated_at: 3000, ...fields,
});
const SESSIONS = [
  aSession(),
  aSession({ session: S2, agent: 'codex', cwd: '/workspace/api', title: 'Add a health check', updated_at: 2000 }),
  aSession({ session: S3, cwd: '/workspace/app', title: 'Write the changelog', updated_at: 1000 }),
];
const aStep = (number: number, fields: Record<string, unknown> = {}) => ({
  step: number, kind: 'execute', title: 'npm test', status: 'ok', text: null, input: null, output: null, files: [], diffs: null,
  plan: null, cut: false, ...fields,
});
const aTurn = (number: number, fields: Record<string, unknown> = {}) => ({
  turn: number, via: 'window', message: 'Fix the login redirect', started_at: 1_765_000_000 + number, ended: 'end_turn', error: null,
  took: 30, steps: [], ...fields,
});
const history = (turns: unknown[], fields: Record<string, unknown> = {}) => ({
  type: 'history', session: S1, mode: 'auto', state: 'idle', turns, more: 0, ask: null, ...fields,
});
const update = (event: Record<string, unknown>, session = S1) => ({ type: 'update', session, event });

/** The daemon says something. */
async function tell(message: unknown, socket = last()) {
  await act(async () => {
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  });
  await settle();
}

/** The socket opens, and the daemon says what it says on connecting. */
async function connect({ agents = [CLAUDE, CODEX], sessions = SESSIONS as unknown[] } = {}, socket = last()) {
  await act(async () => {
    socket.readyState = 1;
    socket.dispatchEvent(new Event('open'));
  });
  await tell({ type: 'agents', agents }, socket);
  await tell({ type: 'sessions', sessions }, socket);
}

/** The connection is lost: the proxy, or the network, closed it. */
async function drop(code = 1006, socket = last()) {
  await act(async () => {
    socket.readyState = 3;
    socket.dispatchEvent(Object.assign(new Event('close'), { code }));
  });
  await settle();
}

async function mount(view = <AgentsView entityId={SANDBOX_ID} />, entity = sandbox()) {
  Socket.all = [];
  vi.stubGlobal('WebSocket', Socket);
  kernel.put(entity);
  const fetched = proxy();
  await show(view);
  await settle();
  return fetched;
}

/** The window on a running sandbox, with its newest session open and read. */
async function open(turns: unknown[] = [aTurn(1)], fields: Record<string, unknown> = {}) {
  await mount();
  await connect();
  await tell(history(turns, fields));
}

const sidebar = () => screen.getByRole('navigation', { name: 'Sessions' });
const row = (title: string | RegExp) => within(sidebar()).getByRole('button', { name: title });
const box = () => screen.getByLabelText('Message') as HTMLTextAreaElement;
const turnOf = (number: number) => screen.getByRole('article', { name: `Turn ${number}` });
/** A button by the message box: the model, the mode… */
const picker = (name: RegExp) => screen.getByRole('button', { name });
const menuChoices = () => screen.getAllByRole('menuitemradio').map((each) => [each.textContent, each.getAttribute('aria-checked')]);
/** The time a row of the list ends with: left out, so a test says what does not change with the clock. */
const untimed = (element: HTMLElement) => (element.textContent ?? '').replace(/(now|\d+[mhd]|[A-Z][a-z]{2} \d{1,2})$/, '');
const enter = (field: HTMLElement, more: Record<string, unknown> = {}) => act(async () => { fireEvent.keyDown(field, { key: 'Enter', ...more }); });

afterEach(() => { reset(); window.localStorage.clear(); });

describe('connecting', () => {
  it('goes to the sandbox’s agents address with a ticket, as the terminal does', async () => {
    const fetched = await mount();

    expect(String(fetched.mock.calls[0][0])).toBe('https://agents-sbx000000001.sbx.example/__gc/session');
    expect(last().url).toBe('wss://agents-sbx000000001.sbx.example/');
    expect(last().protocols).toEqual(['gc', 'gc.ticket.T1']);
    expect(screen.getByRole('status').textContent).toBe('Connecting…');
  });

  it('says it is connecting until the daemon has said what there is', async () => {
    await mount();
    await act(async () => { last().readyState = 1; last().dispatchEvent(new Event('open')); });
    await settle();
    expect(screen.getByRole('status').textContent).toBe('Connecting…');

    await tell({ type: 'agents', agents: [CLAUDE] });
    expect(screen.getByRole('status').textContent).toBe('Connecting…');
    await tell({ type: 'sessions', sessions: [] });

    expect(screen.getByRole('heading', { name: 'What should Claude Code work on?' })).toBeTruthy();
  });

  it('names its page after the session shown', async () => {
    await open();

    expect(document.title).toBe('Fix the login redirect · scratch');
  });
});

describe('the sessions', () => {
  it('lists them by folder, the newest first, each with its coding agent, its title and how it stands', async () => {
    await mount();
    await connect({ sessions: [
      SESSIONS[2], aSession({ session: S2, agent: 'codex', cwd: '/workspace/api', title: 'Add a health check', updated_at: 2000, state: 'working' }),
      SESSIONS[0],
    ] });

    const groups = within(sidebar()).getAllByRole('region');
    expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['/workspace/app', '/workspace/api']);
    expect(within(groups[0]).getAllByRole('button').map(untimed)).toEqual([
      'Fix the login redirectIdleClaude Code', 'Write the changelogIdleClaude Code',
    ]);
    expect(within(groups[1]).getAllByRole('button').map(untimed)).toEqual(['Add a health checkWorkingCodex']);
    // A folder is named by its last part, the whole path on hover.
    expect(within(groups[0]).getByRole('heading').textContent).toBe('app');
    expect(within(groups[0]).getByRole('heading').getAttribute('title')).toBe('/workspace/app');
  });

  it('opens the newest session by itself, and follows another when it is chosen', async () => {
    await mount();
    await connect();
    expect(last().said()).toEqual([{ type: 'open', session: S1 }]);
    expect(row(/Fix the login redirect/).getAttribute('aria-current')).toBe('true');
    expect(screen.getAllByRole('status').map((each) => each.textContent)).toContain('Reading the session…');

    await press(row(/Add a health check/));

    expect(last().said().slice(1)).toEqual([{ type: 'close', session: S1 }, { type: 'open', session: S2 }]);
    expect(row(/Add a health check/).getAttribute('aria-current')).toBe('true');
    expect(row(/Fix the login redirect/).getAttribute('aria-current')).toBeNull();
  });

  it('shows a session started elsewhere as the daemon lists it, and how each stands as that changes', async () => {
    await open();
    expect(within(sidebar()).queryByRole('button', { name: /Open a PR/ })).toBeNull();

    await tell({ type: 'sessions', sessions: [
      aSession({ session: 'claude:new1', title: 'Open a PR', state: 'working', updated_at: 4000 }), ...SESSIONS,
    ] });

    expect(untimed(row(/Open a PR/))).toBe('Open a PRWorkingClaude Code');
    // The one a person is reading stays the one shown.
    expect(row(/Fix the login redirect/).getAttribute('aria-current')).toBe('true');
    expect(last().said('open')).toHaveLength(1);
  });

  it('is ready for the first session when there are none yet: the message box, with the focus in it', async () => {
    await mount();
    await connect({ sessions: [] });

    expect(screen.getByRole('region', { name: 'New session' })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByLabelText('Message'));
    expect(screen.getByText('No sessions yet.')).toBeTruthy();
  });

  it('says so where the image has no coding agent, and offers no new session', async () => {
    await mount();
    await connect({ agents: [{ ...CLAUDE, installed: false }], sessions: [] });

    expect(screen.getByRole('heading', { name: 'No coding agent is installed' })).toBeTruthy();
    expect((screen.getByRole('button', { name: 'New session' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('a conversation', () => {
  it('shows each turn’s message, and who sent it when it was not typed in a window', async () => {
    await open([
      aTurn(1, { via: 'tools', message: 'Fix the login redirect' }),
      aTurn(2, { via: 'window', message: 'use the existing helper' }),
      aTurn(3, { via: 'terminal', message: 'now the tests' }),
    ]);

    expect(within(turnOf(1)).getByText('Fix the login redirect')).toBeTruthy();
    expect(within(turnOf(1)).getByText('from an agent’s tools')).toBeTruthy();
    expect(within(turnOf(2)).queryByText(/^from /)).toBeNull();
    expect(within(turnOf(3)).getByText('from the terminal')).toBeTruthy();
  });

  it('shows what the coding agent said as Markdown, and never as HTML', async () => {
    await open([aTurn(1, { steps: [aStep(1, {
      kind: 'said', title: 'Done',
      text: '## Done\n\nThe **redirect** uses `next`. See [the docs](https://example.com/a) and [this](javascript:alert(1)).\n\n- one\n- two\n\n<img src=x onerror=alert(1)><script>alert(2)</script>\n\n![chart](https://example.com/c.png)',
    })] })]);

    const turn = turnOf(1);
    expect(within(turn).getByRole('heading', { name: 'Done' })).toBeTruthy();
    expect(within(turn).getByText('redirect').tagName).toBe('STRONG');
    expect(within(turn).getByText('next').tagName).toBe('CODE');
    expect(within(turn).getAllByRole('listitem').map((each) => each.textContent)).toEqual(['one', 'two']);
    const link = within(turn).getByRole('link', { name: 'the docs' });
    expect([link.getAttribute('href'), link.getAttribute('target'), link.getAttribute('rel')]).toEqual(['https://example.com/a', '_blank', 'noreferrer noopener']);
    // A link that would run something goes nowhere; a tag is not a tag; a picture is not fetched.
    expect(within(turn).getByText('this').getAttribute('href') ?? '').not.toMatch(/javascript/i);
    expect(turn.querySelector('img, script')).toBeNull();
    expect(within(turn).getByRole('link', { name: 'chart' }).getAttribute('href')).toBe('https://example.com/c.png');
  });

  it('shows tool calls one after another as one line, which opens to each, and each to what went in and came out', async () => {
    await open([aTurn(1, { steps: [
      aStep(1, { kind: 'execute', title: 'npm test', status: 'failed', note: 'exit 1', input: 'npm test', output: '1 failing\nexit 1', cut: true, took: 2.5 }),
      aStep(2, { kind: 'read', title: 'Read /workspace/app/src/auth.py', status: 'ok' }),
      aStep(3, { kind: 'teleport', title: 'somewhere', status: 'running' }),
    ] })], { });

    const run = within(turnOf(1)).getByRole('button');
    expect(run.textContent).toBe('Ran 1 command, read 1 file, used 1 tool1 failedRunning');
    expect(run.getAttribute('aria-expanded')).toBe('false');

    await press(run);

    const rows = within(turnOf(1)).getAllByRole('button').slice(1);
    // A path in the session's folder is said from there; a failed command says how it failed.
    expect(rows.map((each) => each.textContent)).toEqual(['Ran npm testexit 13s', 'Read src/auth.pyDone', 'somewhereRunning']);
    expect(screen.queryByText('Output')).toBeNull();

    await press(rows[0]);

    expect(rows[0].getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText('Command').parentElement!.nextElementSibling!.textContent).toBe('$ npm test');
    expect(screen.getByText('Output').parentElement!.nextElementSibling!.textContent).toBe('1 failing\nexit 1');
    expect(screen.getByText(/Only the start of this is shown/)).toBeTruthy();

    await press(rows[0]);
    expect(screen.queryByText('Output')).toBeNull();
  });

  it('shows one tool call on its own, with how long it took', async () => {
    await open([aTurn(1, { steps: [aStep(1, { kind: 'execute', title: '`git status`', status: 'ok', took: 0.4 })] })]);

    expect(within(turnOf(1)).getByRole('button').textContent).toBe('Ran git status0.4sDone');
  });

  it('shows a thought folded, with how long it thought', async () => {
    await open([aTurn(1, { steps: [aStep(1, { kind: 'thought', title: 'Hmm', text: 'The redirect drops next.', took: 8 })] })]);

    const thought = within(turnOf(1)).getByRole('button', { name: /Thought for 8s/ });
    expect(screen.queryByText('The redirect drops next.')).toBeNull();
    await press(thought);
    expect(screen.getByText('The redirect drops next.')).toBeTruthy();
  });

  it('shows an edit as its file and the lines it took out and put in', async () => {
    await open([aTurn(1, { steps: [aStep(1, {
      kind: 'edit', title: 'src/auth.py', files: ['src/auth.py'],
      diffs: [{ path: 'src/auth.py', old: 'def go():\n    return home\n', new: 'def go():\n    return next_url\n' }],
    })] })]);

    const edit = within(turnOf(1)).getByRole('button', { name: /src\/auth\.py/ });
    expect(edit.textContent).toBe('Edited src/auth.py+1 −1Done');
    await press(edit);

    const changes = screen.getByRole('group', { name: 'Changes to src/auth.py' });
    expect([...changes.querySelectorAll('[data-sign]')].map((line) => `${line.getAttribute('data-sign')}${line.lastElementChild!.textContent}`))
      .toEqual([' def go():', '-    return home', '+    return next_url']);
    expect(changes.previousElementSibling!.textContent).toBe('src/auth.py+1 −1');
  });

  it('shows the plan, with how far each part of it is', async () => {
    await open([aTurn(1, { steps: [aStep(1, { kind: 'plan', title: 'Plan', plan: [
      { content: 'Read the handler', status: 'completed' }, { content: 'Fix the redirect', status: 'in_progress' },
      { content: 'Run the tests', status: 'pending' },
    ] })] })]);

    const plan = within(turnOf(1)).getByRole('region', { name: 'Plan' });
    await press(within(plan).getByRole('button', { name: 'Plan · 1 of 3 done' }));
    expect(within(plan).getAllByRole('listitem').map((each) => each.textContent))
      .toEqual(['Read the handler(done)', 'Fix the redirect(in progress)', 'Run the tests(to do)']);
  });

  it('keeps the plan of a turn going above the message box', async () => {
    await open([aTurn(1, { ended: null, took: null, steps: [aStep(1, { kind: 'plan', title: 'Plan', plan: [
      { content: 'Read the handler', status: 'completed' }, { content: 'Fix the redirect', status: 'in_progress' },
    ] })] })], { state: 'working' });

    const dock = screen.getByRole('region', { name: 'Current plan' });
    expect(within(dock).getAllByRole('listitem').map((each) => each.textContent)).toEqual(['Read the handler(done)', 'Fix the redirect(in progress)']);
  });

  it('says how a turn that was stopped or failed ended, and nothing of one that ended as turns do', async () => {
    await open([
      aTurn(1), aTurn(2, { ended: 'cancelled', took: 12 }), aTurn(3, { ended: 'error', error: 'Authentication required', took: 1 }),
    ], { state: 'failed' });

    expect(within(turnOf(1)).queryByText(/Stopped|ended/)).toBeNull();
    expect(within(turnOf(2)).getByText('Stopped after 12s')).toBeTruthy();
    expect(within(turnOf(3)).getByText('Authentication required')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Conversation' })).getAllByRole('status')[0].textContent).toBe('Failed');
  });

  it('reads earlier turns when asked, from before the first one shown', async () => {
    await open([aTurn(21), aTurn(22)], { more: 20 });

    await press(button('Show earlier turns (20)'));
    expect(last().said('open').pop()).toEqual({ type: 'open', session: S1, before: 21 });

    await tell(history([aTurn(19, { message: 'an earlier one' }), aTurn(20)], { more: 18 }));

    expect(screen.getAllByRole('article').map((each) => each.getAttribute('aria-label'))).toEqual(['Turn 19', 'Turn 20', 'Turn 21', 'Turn 22']);
    expect(button('Show earlier turns (18)')).toBeTruthy();
  });

  it('says why a session cannot be read', async () => {
    await mount();
    await connect();

    await tell({ type: 'error', re: 'open', message: 'There is no session claude:7f3a', code: 'not_found' });

    expect(screen.getByRole('heading', { name: 'This session can’t be read' })).toBeTruthy();
    expect(screen.getByText('There is no session claude:7f3a')).toBeTruthy();
  });
});

describe('a turn as it happens', () => {
  it('shows a turn as it starts, its steps as they start and change, its text as it comes, and its end', async () => {
    await open();

    await tell(update({ kind: 'turn', turn: aTurn(2, { via: 'tools', message: 'open a PR', ended: null, took: null }) }));
    expect(within(turnOf(2)).getByText('open a PR')).toBeTruthy();
    expect(within(turnOf(2)).getByRole('status').textContent).toMatch(/^Working/);
    expect(row(/Fix the login redirect/)).toBeTruthy();

    await tell(update({ kind: 'step', turn: 2, step: aStep(1, { title: 'git push', status: 'running' }) }));
    expect(within(turnOf(2)).getByRole('button').textContent).toBe('Running git pushRunning');

    await tell(update({ kind: 'step', turn: 2, step: aStep(1, { title: 'git push', status: 'ok', output: 'pushed' }) }));
    expect(within(turnOf(2)).getAllByRole('button').map((each) => each.textContent)).toEqual(['Ran git pushDone']);

    await tell(update({ kind: 'step', turn: 2, step: aStep(2, { kind: 'said', title: 'The PR', status: 'running', text: 'The PR ' }) }));
    await tell(update({ kind: 'text', turn: 2, step: 2, append: 'is **open**.' }));
    expect(within(turnOf(2)).getByText('open').tagName).toBe('STRONG');
    expect(within(turnOf(2)).getByText(/The PR is/)).toBeTruthy();

    await tell(update({ kind: 'end', turn: 2, ended: 'end_turn', error: null, took: 40 }));
    expect(within(turnOf(2)).queryByText(/^Working/)).toBeNull();
    expect(box().disabled).toBe(false);
    // Over, the reply can be copied, and says how long the agent worked.
    expect(within(turnOf(2)).getByRole('button', { name: 'Copy reply' })).toBeTruthy();
    expect(within(turnOf(2)).getByText('Worked for 40s')).toBeTruthy();
  });

  it('takes the coding agent’s name for the session when it gives one', async () => {
    await open();

    await tell(update({ kind: 'title', title: 'Redirect after sign-in' }));

    expect(within(screen.getByRole('region', { name: 'Conversation' })).getByRole('heading', { name: 'Redirect after sign-in' })).toBeTruthy();
    expect(row(/Redirect after sign-in/)).toBeTruthy();
  });

  it('shows nothing of a session it does not follow', async () => {
    await open();

    await tell(update({ kind: 'turn', turn: aTurn(9, { message: 'elsewhere' }) }, S2));

    expect(screen.queryByText('elsewhere')).toBeNull();
  });
});

describe('the message box and Stop', () => {
  it('sends a message with Enter, and a new line with Shift+Enter', async () => {
    await open();
    type(box(), 'use the existing helper');

    await enter(box(), { shiftKey: true });
    expect(last().said('send')).toEqual([]);

    await enter(box());

    expect(last().said('send')).toEqual([{ type: 'send', session: S1, message: 'use the existing helper' }]);
    expect(box().value).toBe('');
  });

  it('sends with the Send button, and nothing for a message that says nothing', async () => {
    await open();
    expect((button('Send') as HTMLButtonElement).disabled).toBe(true);
    type(box(), '   ');
    await enter(box());
    expect(last().said('send')).toEqual([]);

    type(box(), 'go on');
    await press(button('Send'));

    expect(last().said('send')).toEqual([{ type: 'send', session: S1, message: 'go on' }]);
  });

  it('can be written in while a turn works, sends nothing until it ends, and offers Stop in place of Send', async () => {
    await open();
    type(box(), 'go on');
    await press(button('Send'));
    // Sent, and the turn not yet said: a second message would only be refused.
    expect((button('Send') as HTMLButtonElement).disabled).toBe(true);

    await tell(update({ kind: 'turn', turn: aTurn(2, { message: 'go on', ended: null, took: null }) }));

    expect(box().disabled).toBe(false);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    type(box(), 'and then the docs');
    await enter(box());
    expect(last().said('send')).toHaveLength(1);
    await press(button('Stop'));
    expect(last().said('stop')).toEqual([{ type: 'stop', session: S1 }]);

    await tell(update({ kind: 'end', turn: 2, ended: 'cancelled', error: null, took: 3 }));

    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(within(turnOf(2)).getByText('Stopped after 3s')).toBeTruthy();
    expect(box().value).toBe('and then the docs');
    await enter(box());
    expect(last().said('send').pop()).toEqual({ type: 'send', session: S1, message: 'and then the docs' });
  });

  it('offers Stop on a session that someone else has working, as every window on it shows the same', async () => {
    await open([aTurn(1), aTurn(2, { via: 'tools', ended: null, took: null })], { state: 'working' });

    expect(button('Stop')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
  });

  it('shows what the daemon refuses in place, gives the message back, and lets it be dismissed', async () => {
    await open();
    type(box(), 'go on');
    await press(button('Send'));

    await tell({ type: 'error', re: 'send', message: 'A turn is in progress on this session.', code: 'conflict' });

    expect(screen.getByRole('alert').textContent).toBe('A turn is in progress on this session.');
    expect(box().disabled).toBe(false);
    expect(box().value).toBe('go on');

    await press(button('Dismiss'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows a refusal of anything else it asked too, such as a stop with nothing to stop', async () => {
    await open();

    await tell({ type: 'error', re: 'stop', message: 'No turn is in progress.', code: 'conflict' });

    expect(screen.getByRole('alert').textContent).toBe('No turn is in progress.');
  });

  it('shows a refused page of earlier turns beside the turns already read', async () => {
    await open([aTurn(21)], { more: 20 });

    await tell({ type: 'error', re: 'open', message: 'The journal could not be read.', code: 'error' });

    expect(turnOf(21)).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toBe('The journal could not be read.');
  });

  it('shows a refusal when no session is shown', async () => {
    await mount();
    await connect({ sessions: [] });

    await tell({ type: 'error', re: 'set', message: 'There is no session claude:gone.', code: 'not_found' });

    expect(screen.getByRole('alert').textContent).toBe('There is no session claude:gone.');
    await press(button('Dismiss'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the settings by the message box', () => {
  const MODEL = {
    id: 'model', name: 'Model', description: 'AI model to use', category: 'model', type: 'select', value: 'default',
    choices: [
      { value: 'default', name: 'Default (recommended)', description: 'Opus', group: null },
      { value: 'sonnet', name: 'Sonnet 5.5', description: 'Efficient for routine tasks', group: null },
    ],
  };
  const EFFORT = {
    id: 'effort', name: 'Effort', description: null, category: 'thought_level', type: 'select', value: 'default',
    choices: [{ value: 'default', name: 'Default', description: null, group: null }, { value: 'high', name: 'High', description: null, group: null }],
  };
  const FAST = {
    id: 'fast', name: 'Fast mode', description: 'Faster responses', category: 'speed', type: 'select', value: 'off',
    choices: [{ value: 'off', name: 'Off', description: null, group: null }, { value: 'on', name: 'On', description: null, group: null }],
  };
  const MODE = {
    id: 'mode', name: 'Mode', description: null, category: 'mode', type: 'select', value: 'bypassPermissions',
    choices: [
      { value: 'default', name: 'Manual', description: 'Always ask before making changes', group: null },
      { value: 'plan', name: 'Plan', description: 'Create a plan before making changes', group: null },
      { value: 'bypassPermissions', name: 'Bypass permissions', description: 'Accepts all permissions', group: null },
    ],
  };
  const SETTINGS = { options: [MODEL, EFFORT, FAST, MODE], commands: null, usage: null };

  it('shows the session’s model and mode, and asks the daemon to change them', async () => {
    await open([aTurn(1)], { settings: SETTINGS });

    expect(picker(/^Model:/).textContent).toBe('Opus');
    expect(picker(/^Mode:/).textContent).toBe('Bypass permissions');
    await press(picker(/^Model:/));
    expect(menuChoices()).toEqual([
      ['Default (recommended)Opus', 'true'], ['Sonnet 5.5Efficient for routine tasks', 'false'], ['Default', 'true'], ['High', 'false'],
    ]);
    expect(screen.getByRole('menuitemcheckbox', { name: /Fast mode/ }).getAttribute('aria-checked')).toBe('false');
    await press(screen.getByRole('menuitemradio', { name: /Sonnet/ }));
    expect(last().said('set')).toEqual([{ type: 'set', session: S1, option: 'model', value: 'sonnet' }]);
    // What the session has is the daemon's word.
    expect(picker(/^Model:/).textContent).toBe('Opus');

    await tell(update({ kind: 'options', options: [{ ...MODEL, value: 'sonnet' }, { ...EFFORT, value: 'high' }, { ...FAST, value: 'on' }, MODE] }));
    expect(picker(/^Model:/).textContent).toBe('Sonnet 5.5 · High · Fast');

    await press(picker(/^Mode:/));
    await press(screen.getByRole('menuitemradio', { name: /Plan/ }));
    expect(last().said('set').pop()).toEqual({ type: 'set', session: S1, option: 'mode', value: 'plan' });
  });

  it('asks the daemon for whether a session asks first, where the coding agent names no modes', async () => {
    await open();
    expect(picker(/^Mode:/).textContent).toBe('Runs on its own');

    await press(picker(/^Mode:/));
    await press(screen.getByRole('menuitemradio', { name: /Asks first/ }));
    expect(last().said('mode')).toEqual([{ type: 'mode', session: S1, mode: 'ask' }]);
    expect(picker(/^Mode:/).textContent).toBe('Runs on its own');

    await tell(update({ kind: 'mode', mode: 'ask' }));
    expect(picker(/^Mode:/).textContent).toBe('Asks first');
  });

  it('shows how full the context is, with its tokens and cost', async () => {
    await open([aTurn(1)], { settings: { ...SETTINGS, usage: { used: 76_000, size: 200_000, cost: { amount: 0.42, currency: 'USD' } } } });

    const meter = screen.getByRole('img', { name: /tokens of context used/ });
    expect(meter.textContent).toBe('38%');
    expect(meter.getAttribute('aria-label')).toBe('76k of 200k tokens of context used · $0.42 so far');

    await tell(update({ kind: 'usage', usage: { used: 190_000, size: 200_000, cost: null } }));
    expect(screen.getByRole('img', { name: /tokens of context used/ }).textContent).toBe('95%');
  });

  it('offers the slash commands that fit what is typed, and puts the one chosen in the box', async () => {
    await open([aTurn(1)], { settings: { ...SETTINGS, commands: [
      { name: 'compact', description: 'Clear the conversation but keep a summary', hint: null },
      { name: 'review', description: 'Review a pull request', hint: 'pr number' },
    ] } });

    type(box(), '/');
    const list = screen.getByRole('listbox', { name: 'Slash commands' });
    expect(within(list).getAllByRole('option').map((each) => each.textContent))
      .toEqual(['/compactClear the conversation but keep a summary', '/reviewpr numberReview a pull request']);

    type(box(), '/re');
    expect(within(screen.getByRole('listbox')).getAllByRole('option').map((each) => each.textContent)).toEqual(['/reviewpr numberReview a pull request']);
    await enter(box());
    expect(box().value).toBe('/review ');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(last().said('send')).toEqual([]);

    type(box(), '/compact');
    await act(async () => { fireEvent.keyDown(box(), { key: 'Escape' }); });
    expect(screen.queryByRole('listbox')).toBeNull();
    await enter(box());
    expect(last().said('send')).toEqual([{ type: 'send', session: S1, message: '/compact' }]);
  });
});

describe('an approval', () => {
  const ASK = {
    id: 'q1', turn: 2, step: 1, title: 'Run `rm -rf build`',
    options: [
      { id: 'once', name: 'Allow once', kind: 'allow_once' }, { id: 'always', name: 'Always allow', kind: 'allow_always' },
      { id: 'no', name: 'Reject', kind: 'reject_once' },
    ],
  };
  const card = () => screen.getByRole('region', { name: 'Approval needed' });

  it('is a card with what the coding agent wants to do and the answers it offers, and sends the one chosen', async () => {
    await open([aTurn(1), aTurn(2, { ended: null, took: null })], { mode: 'ask', state: 'working' });

    await tell(update({ kind: 'ask', ask: ASK }));

    expect(within(card()).getByText('Run `rm -rf build`')).toBeTruthy();
    expect(within(card()).getAllByRole('button').map((each) => each.textContent)).toEqual(['Allow once', 'Always allow', 'Reject']);
    expect(within(screen.getByRole('region', { name: 'Conversation' })).getAllByRole('status')[0].textContent).toBe('Needs you');
    expect(within(turnOf(2)).getByRole('status').textContent).toBe('Waiting for your approval');

    await press(button('Always allow', card()));
    expect(last().said('answer')).toEqual([{ type: 'answer', session: S1, id: 'q1', option: 'always' }]);

    // It goes when the daemon says it was answered: here, or in another window.
    await tell(update({ kind: 'asked', id: 'q1' }));
    expect(screen.queryByRole('region', { name: 'Approval needed' })).toBeNull();
  });

  it('is shown when the session is opened while it waits', async () => {
    await open([aTurn(2, { ended: null, took: null })], { mode: 'ask', state: 'needs_input', ask: ASK });

    expect(within(card()).getAllByRole('button')).toHaveLength(3);
  });
});

describe('a new session', () => {
  const form = () => screen.getByRole('region', { name: 'New session' });
  const message = () => within(form()).getByLabelText('Message') as HTMLTextAreaElement;
  const startButton = () => button('Start session', form()) as HTMLButtonElement;
  const picker = (name: RegExp) => within(form()).getByRole('button', { name });
  const choices = () => screen.getAllByRole('menuitemradio').map((each) => [each.textContent, each.getAttribute('aria-checked')]);
  const pick = async (from: RegExp, choice: string | RegExp) => {
    await press(picker(from));
    await press(screen.getByRole('menuitemradio', { name: choice }));
  };
  const FOLDERS = { type: 'folders', root: '/workspace', folders: ['/workspace/api', '/workspace/web'], more: 0 };

  it('is a message box that starts with Claude Code, in /workspace, running on its own', async () => {
    await open();
    await press(button('New session'));

    expect(screen.getByRole('heading', { name: 'What should Claude Code work on?' })).toBeTruthy();
    expect(document.activeElement).toBe(message());
    expect(picker(/^Coding agent/).textContent).toBe('Claude Code');
    expect(picker(/^Folder/).getAttribute('aria-label')).toBe('Folder: /workspace');
    expect(picker(/^Folder/).textContent).toBe('workspace');
    expect(picker(/^Mode:/).textContent).toBe('Runs on its own');
    expect(startButton().disabled).toBe(true);
    // What a new session of the agent would have is asked of the daemon.
    expect(last().said('options')).toEqual([{ type: 'options', agent: 'claude' }]);
  });

  it('starts with the settings the coding agent names, and what was chosen of them last time', async () => {
    await open();
    await press(button('New session'));
    await tell({ type: 'options', agent: 'claude', images: true, commands: null, options: [
      { id: 'model', name: 'Model', description: null, category: 'model', type: 'select', value: 'default', choices: [
        { value: 'default', name: 'Default (recommended)', description: 'Opus', group: null },
        { value: 'haiku', name: 'Haiku 5.5', description: null, group: null },
      ] },
      { id: 'mode', name: 'Mode', description: null, category: 'mode', type: 'select', value: 'bypassPermissions', choices: [
        { value: 'plan', name: 'Plan', description: null, group: null },
        { value: 'bypassPermissions', name: 'Bypass permissions', description: null, group: null },
      ] },
    ] });

    expect(picker(/^Model:/).textContent).toBe('Opus');
    expect(picker(/^Mode:/).textContent).toBe('Bypass permissions');
    await pick(/^Model:/, /Haiku/);
    await pick(/^Mode:/, 'Plan');
    expect(picker(/^Model:/).textContent).toBe('Haiku 5.5');
    type(message(), 'Plan the migration');
    await enter(message());

    expect(last().said('new')).toMatchObject([{ agent: 'claude', message: 'Plan the migration', options: { model: 'haiku', mode: 'plan' } }]);
    expect(JSON.parse(window.localStorage.getItem('gc.sandbox.agents.settings')!)).toEqual({ claude: { model: 'haiku', mode: 'plan' } });
  });

  it('sends images chosen with the message, when the coding agent takes them', async () => {
    await open();
    await press(button('New session'));
    expect(within(form()).queryByRole('button', { name: 'Add images' })).toBeNull();
    await tell({ type: 'options', agent: 'claude', images: true, commands: null, options: null });

    const input = form().querySelector('input[type=file]') as HTMLInputElement;
    const file = new File([new Uint8Array([137, 80, 78, 71])], 'shot.png', { type: 'image/png' });
    await act(async () => {
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      fireEvent.change(input);
    });
    await settle();
    await vi.waitFor(() => expect(within(form()).getByRole('img', { name: 'shot.png' })).toBeTruthy());
    expect(startButton().disabled).toBe(false);
    await press(startButton());

    expect(last().said('new')).toMatchObject([{ message: '', images: [{ mime: 'image/png', data: 'iVBORw==' }] }]);
  });

  it('starts with Enter, with what the pickers say, and opens the session once it has started', async () => {
    await open();
    await press(button('New session'));
    type(message(), 'Fix the build');

    await enter(message());

    const [asked] = last().said('new');
    expect(asked).toEqual({ type: 'new', ref: asked.ref, agent: 'claude', cwd: '/workspace', message: 'Fix the build', mode: 'auto' });
    expect(startButton().disabled).toBe(true);
    await tell({ type: 'started', ref: asked.ref, session: 'claude:new1' });
    await tell({ type: 'sessions', sessions: [
      aSession({ session: 'claude:new1', cwd: '/workspace', title: 'Fix the build', state: 'working', updated_at: 5000 }), ...SESSIONS,
    ] });

    expect(last().said().slice(-2)).toEqual([{ type: 'close', session: S1 }, { type: 'open', session: 'claude:new1' }]);
    expect(screen.queryByRole('region', { name: 'New session' })).toBeNull();
    expect(row(/Fix the build.*Working/).getAttribute('aria-current')).toBe('true');
  });

  it('switches to Codex, another folder and asking first from the buttons by the box', async () => {
    await open();
    await tell(FOLDERS);
    await press(button('New session'));

    await press(picker(/^Coding agent/));
    expect(choices()).toEqual([['Claude Code', 'true'], ['Codex', 'false']]);
    await press(screen.getByRole('menuitemradio', { name: 'Codex' }));
    await press(picker(/^Folder/));
    expect(last().said('folders')).toHaveLength(1);
    // The workspace, the folders in it, then the other folders sessions worked in, newest first.
    expect(choices().map(([path]) => path)).toEqual(['/workspace', '/workspace/api', '/workspace/web', '/workspace/app']);
    await press(screen.getByRole('menuitemradio', { name: '/workspace/api' }));
    await pick(/^Mode:/, /Asks first/);
    type(message(), 'Add a health check');
    await press(startButton());

    expect(screen.getByRole('heading', { name: 'What should Codex work on?' })).toBeTruthy();
    expect(last().said('new')).toMatchObject([{ agent: 'codex', cwd: '/workspace/api', message: 'Add a health check', mode: 'ask' }]);
  });

  it('takes a folder typed in place of one listed, relative to the workspace or whole', async () => {
    await open();
    await press(button('New session'));

    await press(picker(/^Folder/));
    await press(screen.getByRole('menuitem', { name: 'Another folder…' }));
    const field = within(form()).getByLabelText('Folder') as HTMLInputElement;
    expect(field.value).toBe('/workspace/');
    type(field, 'scratch/tool');
    await enter(field);
    expect(picker(/^Folder/).getAttribute('aria-label')).toBe('Folder: /workspace/scratch/tool');
    expect(picker(/^Folder/).textContent).toBe('scratch/tool');

    await press(picker(/^Folder/));
    await press(screen.getByRole('menuitem', { name: 'Another folder…' }));
    type(within(form()).getByLabelText('Folder'), '/srv/app/');
    await enter(within(form()).getByLabelText('Folder'));
    type(message(), 'Go');
    await enter(message());

    expect(last().said('new')).toMatchObject([{ cwd: '/srv/app' }]);
  });

  it('starts with the coding agent that can sign in when Claude Code cannot, and says what one that cannot needs', async () => {
    await mount();
    await connect({ agents: [{ ...CLAUDE, signed_in: false }, CODEX], sessions: [] });

    expect(picker(/^Coding agent/).textContent).toBe('Codex');
    await press(picker(/^Coding agent/));
    expect(screen.getByRole('menuitemradio', { name: /Claude Code/ }).textContent).toBe('Claude CodeNot signed in');
    await press(screen.getByRole('menuitemradio', { name: /Claude Code/ }));
    type(message(), 'Fix the build');

    expect(within(form()).getByText(/isn’t signed in/).textContent)
      .toBe('Claude Code isn’t signed in in this sandbox. Store a CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY secret to use it.');
    expect(startButton().disabled).toBe(true);
  });

  it('says why the daemon would not start it, and keeps the message to try again', async () => {
    await open();
    await press(button('New session'));
    type(message(), 'Fix the build');
    await press(startButton());

    await tell({ type: 'error', re: 'new', message: 'Claude Code needs a CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY secret.', code: 'no_secret' });

    expect(within(form()).getByRole('alert').textContent).toBe('Claude Code needs a CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY secret.');
    expect(startButton().disabled).toBe(false);
    expect(message().value).toBe('Fix the build');
  });

  it('does not open a session someone else started meanwhile', async () => {
    await open();
    await press(button('New session'));

    await tell({ type: 'started', ref: 'another-window', session: 'codex:else' });

    expect(form()).toBeTruthy();
    expect(last().said('open')).toHaveLength(1);
  });

  it('keeps what is being typed when a session appears while there were none', async () => {
    await mount();
    await connect({ sessions: [] });
    type(message(), 'Half a thought');

    await tell({ type: 'sessions', sessions: SESSIONS });

    expect(message().value).toBe('Half a thought');
  });

  it('goes back to a session chosen in the list', async () => {
    await open();
    await press(button('New session'));

    await press(row(/Fix the login redirect/));

    expect(turnOf(1)).toBeTruthy();
  });
});

describe('the window’s states', () => {
  it('starts a stopped sandbox only when a person asks, as the other windows do', async () => {
    const fetched = await mount(<AgentsView entityId={SANDBOX_ID} />, stopped());

    expect(screen.getByRole('heading', { name: 'The sandbox is stopped' })).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();

    await press(button('Start'));

    expect(JSON.parse(String(fetched.mock.calls[0][1]!.body))).toEqual({});
    expect(within(screen.getByRole('status')).getByRole('heading').textContent).toBe('Starting the sandbox…');
  });

  it('says the sandbox is starting while it is', async () => {
    await mount(<AgentsView entityId={SANDBOX_ID} />, sandbox({ observed_status: 'stopped' }));

    expect(within(screen.getByRole('status')).getByRole('heading').textContent).toBe('Starting the sandbox…');
  });

  it('says coding agents are not in the image when the machine has no agents daemon', async () => {
    vi.useFakeTimers();
    await mount();

    // The machine's router refuses the handshake: the browser says only that the socket closed.
    await drop(1006);
    await later(500);
    await drop(1006);

    expect(screen.getByRole('heading', { name: 'Coding agents are not in this sandbox’s image' })).toBeTruthy();
    expect(button('Open a terminal')).toBeTruthy();
  });

  it('says there is no sandbox, or none shared with the viewer', async () => {
    await show(<AgentsView entityId={SANDBOX_ID} />);
    expect(screen.getByRole('heading', { name: 'This sandbox was deleted' })).toBeTruthy();
  });

  it('says where the deployment serves no Agents window', async () => {
    await mount(<AgentsView entityId={SANDBOX_ID} />, sandbox({ window_urls: { terminal: 'https://terminal-sbx000000001.sbx.example' } }));

    expect(screen.getByRole('heading', { name: 'Windows aren’t set up here' })).toBeTruthy();
    expect(Socket.all).toEqual([]);
  });

  it('leaves the sandbox’s name to the desktop’s window when it is shown there', async () => {
    await mount(<AgentsPane sandbox={sandbox()} embedded />);
    await connect();
    await tell(history([aTurn(1)]));

    expect(screen.queryByRole('link', { name: /scratch/ })).toBeNull();
    expect(turnOf(1)).toBeTruthy();
  });
});

describe('a connection that drops', () => {
  it('keeps what was there in sight, comes back by itself, and opens the session shown again', async () => {
    vi.useFakeTimers();
    await open([aTurn(1), aTurn(2, { message: 'go on', ended: null, took: null })], { state: 'working' });
    await tell(update({ kind: 'step', turn: 2, step: aStep(1, { title: 'npm test', status: 'running' }) }));
    const first = last();

    await drop();

    expect(screen.getByText('Reconnecting…')).toBeTruthy();
    expect(turnOf(2)).toBeTruthy();
    expect(box().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();

    await later(500);
    expect(last()).not.toBe(first);
    await connect();

    expect(last().said()).toEqual([{ type: 'open', session: S1 }]);

    // What it says now replaces what was read before: the turn ended while the window was away.
    await tell(history([aTurn(1), aTurn(2, { message: 'go on', steps: [aStep(1, { title: 'npm test', status: 'ok' })] }), aTurn(3, { message: 'and then' })]));

    expect(screen.queryByText('Reconnecting…')).toBeNull();
    expect(screen.getAllByRole('article').map((each) => each.getAttribute('aria-label'))).toEqual(['Turn 1', 'Turn 2', 'Turn 3']);
    expect(within(turnOf(2)).getByRole('button').textContent).toBe('Ran npm testDone');
    expect(box().disabled).toBe(false);
  });

  it('hears nothing more from the socket it lost', async () => {
    vi.useFakeTimers();
    await open();
    const first = last();
    await drop();
    await later(500);
    await connect();
    await tell(history([aTurn(1)]));

    await tell(update({ kind: 'turn', turn: aTurn(2, { message: 'from the old socket' }) }), first);

    expect(screen.queryByText('from the old socket')).toBeNull();
  });
});

describe('typing is use of the sandbox', () => {
  // A person typing in a box: a keydown, the new value, a keyup, a character every `every` ms.
  const typeSlowly = async (field: () => HTMLTextAreaElement, text: string, every: number) => {
    for (const ch of text) {
      fireEvent.keyDown(field(), { key: ch });
      fireEvent.change(field(), { target: { value: field().value + ch } });
      fireEvent.keyUp(field(), { key: ch });
      await later(every);
    }
  };
  const activity = () => last().said('activity');
  const shown = (state: DocumentVisibilityState) =>
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  afterEach(() => { delete (document as unknown as Record<string, unknown>).visibilityState; });

  it('tells the machine while a person types in a session’s box, at most every 30 s, longer than the sandbox stays on unused', async () => {
    vi.useFakeTimers();
    shown('visible');
    await open();

    // Eleven minutes, a character a second: the sandbox here stops after ten unused.
    await typeSlowly(box, 'x'.repeat(660), 1000);

    expect(box().value).toHaveLength(660);
    // At 0 s, 30 s, … 630 s: never two within 30 s, never a minute without one.
    expect(activity()).toEqual(Array(22).fill({ type: 'activity' }));
    expect(last().said('send')).toEqual([]);
  });

  it('tells the machine while a person types in the box of a new session', async () => {
    vi.useFakeTimers();
    shown('visible');
    await mount();
    await connect({ sessions: [] });

    await typeSlowly(() => screen.getByLabelText('Message') as HTMLTextAreaElement, 'x'.repeat(61), 1000);

    expect(activity()).toHaveLength(3);
  });

  it('says nothing without input, however long the window is open', async () => {
    vi.useFakeTimers();
    shown('visible');
    await open();

    await later(60 * 60_000);

    expect(activity()).toEqual([]);
  });

  it('says nothing from a window out of sight, and goes on once it is in sight again', async () => {
    vi.useFakeTimers();
    await open();
    shown('hidden');

    await typeSlowly(box, 'x'.repeat(120), 1000);
    expect(activity()).toEqual([]);

    shown('visible');
    await typeSlowly(box, 'x', 1000);
    expect(activity()).toHaveLength(1);
  });

  it('keeps a session’s draft through a reload, or the window going with a stop, and lets it go once sent', async () => {
    await open();
    type(box(), 'half a long message');
    cleanup();

    await open();
    expect(box().value).toBe('half a long message');

    await enter(box());
    expect(last().said('send')).toEqual([{ type: 'send', session: S1, message: 'half a long message' }]);
    cleanup();

    await open();
    expect(box().value).toBe('');
  });

  it('keeps a draft per sandbox and session', async () => {
    await open();
    type(box(), 'for this session');
    cleanup();

    const other = 'gc://abcdefghij/other0000001';
    await mount(<AgentsView entityId={other} />, sandbox({ entity_id: other }));
    await connect();
    await tell(history([aTurn(1)]));
    expect(box().value).toBe('');
  });

  it('keeps the draft when Send cannot go, the link having dropped', async () => {
    await open();
    type(box(), 'written while the link was up');
    await drop();

    await enter(box());
    cleanup();

    await open();
    expect(box().value).toBe('written while the link was up');
  });

  it('keeps a new session’s message through a reload until the session has started', async () => {
    await mount();
    await connect({ sessions: [] });
    type(screen.getByLabelText('Message'), 'Fix the flaky test');
    cleanup();

    await mount();
    await connect({ sessions: [] });
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('Fix the flaky test');

    await enter(screen.getByLabelText('Message'));
    const asked = last().said('new')[0] as { ref: string };
    await tell({ type: 'started', ref: asked.ref, session: S1 });
    cleanup();

    await mount();
    await connect({ sessions: [] });
    expect((screen.getByLabelText('Message') as HTMLTextAreaElement).value).toBe('');
  });
});
