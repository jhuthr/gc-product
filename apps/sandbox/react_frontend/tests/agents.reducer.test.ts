// What the Agents window makes of its socket's messages (windows/agents.ts): no React, no socket.
import { describe, expect, it } from 'vitest';

import {
  EMPTY, agentTitle, changeCount, closed, defaultAgent, diffLines, dismissed, endLine, fold, folderChoices, folders, hunks, installed,
  kindLabel, reconnected, say, secretLine, working, type AgentsState, type CodingAgent, type Session,
  ago, commandMatches, contextShare, currentPlan, elapsed, inputText, itemsOf, money, runLine, stepTitle, stillOffered, tokens, unfenced,
  withChosen, type Setting, type Step,
} from '../windows/agents';

const S = 'claude:7f3a';

const session = (fields: Partial<Session> = {}): Session => ({
  session: S, agent: 'claude', cwd: '/workspace/app', title: 'Fix the login redirect', state: 'idle', mode: 'auto', turns: 1,
  updated_at: 1000, ...fields,
});
const step = (number: number, fields: Record<string, unknown> = {}) => ({
  step: number, kind: 'execute', title: 'npm test', status: 'running', text: null, input: null, output: null, files: [], diffs: null,
  plan: null, cut: false, ...fields,
});
const turn = (number: number, fields: Record<string, unknown> = {}) => ({
  turn: number, via: 'window', message: `message ${number}`, started_at: 1000 + number, ended: 'end_turn', error: null, took: 4,
  steps: [], ...fields,
});
const history = (turns: unknown[], fields: Record<string, unknown> = {}) => ({
  type: 'history', session: S, mode: 'auto', state: 'idle', turns, more: 0, ask: null, ...fields,
});
const update = (event: Record<string, unknown>, id = S) => ({ type: 'update', session: id, event });
const all = (messages: unknown[], from: AgentsState = EMPTY) => messages.reduce<AgentsState>(fold, from);
const numbers = (state: AgentsState) => state.open[S].turns.map((each) => each.turn);

describe('the coding agents and the sessions', () => {
  it('knows nothing until the daemon has said', () => {
    expect([EMPTY.agents, EMPTY.sessions]).toEqual([null, null]);
  });

  it('keeps the agents as said, and offers only the ones the image has', () => {
    const state = fold(EMPTY, { type: 'agents', agents: [
      { name: 'claude', title: 'Claude Code', installed: true, signed_in: false, secrets: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'] },
      { name: 'codex', title: 'Codex', installed: false, signed_in: false, secrets: ['OPENAI_API_KEY'] },
    ] });

    expect(installed(state.agents).map((agent) => agent.name)).toEqual(['claude']);
    expect(agentTitle(state.agents, 'claude')).toBe('Claude Code');
    expect(agentTitle(state.agents, 'gemini')).toBe('gemini');
    expect(secretLine(state.agents![0])).toBe('Store a CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY secret to use it.');
    expect(secretLine(state.agents![1])).toBe('Store an OPENAI_API_KEY secret to use it.');
  });

  it('groups the sessions by folder, newest first in each, the folder of the newest first', () => {
    const grouped = folders([
      session({ session: 'claude:a', cwd: '/workspace/app', updated_at: 10 }),
      session({ session: 'codex:b', cwd: '/workspace/api', updated_at: 30 }),
      session({ session: 'claude:c', cwd: '/workspace/app', updated_at: 20 }),
      session({ session: 'claude:d', cwd: '/workspace/api', updated_at: 5 }),
    ]);

    expect(grouped.map((folder) => [folder.cwd, folder.sessions.map((each) => each.session)])).toEqual([
      ['/workspace/api', ['codex:b', 'claude:d']],
      ['/workspace/app', ['claude:c', 'claude:a']],
    ]);
  });

  it('replaces the sessions with each list, and takes a session’s state and mode from it where it is open', () => {
    let state = all([{ type: 'sessions', sessions: [session()] }, history([turn(1)])]);
    expect(state.open[S].state).toBe('idle');

    state = fold(state, { type: 'sessions', sessions: [session({ state: 'working', mode: 'ask' }), session({ session: 'codex:b' })] });

    expect(state.sessions!.map((each) => each.session)).toEqual([S, 'codex:b']);
    expect([state.open[S].state, state.open[S].mode]).toEqual(['working', 'ask']);
  });

  it('remembers which `new` a session came of', () => {
    expect(fold(EMPTY, { type: 'started', ref: 'r1', session: S }).started).toEqual({ ref: 'r1', session: S });
  });
});

describe('a session’s history', () => {
  it('is the page the daemon sends, in order, with how many turns are before it and the approval that waits', () => {
    const ask = { id: 'q1', turn: 22, step: 3, title: 'Run rm -rf build', options: [{ id: 'yes', name: 'Allow', kind: 'allow_once' }] };
    const state = fold(EMPTY, history([turn(22, { ended: null }), turn(21)], { more: 20, mode: 'ask', state: 'needs_input', ask }));

    expect(numbers(state)).toEqual([21, 22]);
    expect(state.open[S]).toMatchObject({ more: 20, mode: 'ask', state: 'needs_input', ask: { id: 'q1', options: [{ id: 'yes' }] } });
  });

  it('puts a page of earlier turns before the ones read, and takes how many are left from it', () => {
    const state = all([history([turn(21), turn(22)], { more: 20 }), history([turn(19), turn(20)], { more: 18 })]);

    expect(numbers(state)).toEqual([19, 20, 21, 22]);
    expect(state.open[S].more).toBe(18);
  });

  it('keeps what has happened since when the same turns are said again', () => {
    const state = all([
      history([turn(1), turn(2)], { more: 0 }),
      update({ kind: 'turn', turn: turn(3, { ended: null, took: null }) }),
      history([turn(2, { message: 'said again' })], { more: 1 }),
    ]);

    expect(numbers(state)).toEqual([1, 2, 3]);
    expect(state.open[S].turns[1].message).toBe('said again');
    expect(state.open[S].more).toBe(0);
  });

  it('replaces what was read before a reconnect with what the session says now', () => {
    let state = all([history([turn(1), turn(2, { ended: null })]), update({ kind: 'step', turn: 2, step: step(1) })]);
    state = reconnected(state);
    expect(state.open[S].stale).toBe(true);

    state = fold(state, history([turn(2), turn(3)], { more: 1 }));

    expect(numbers(state)).toEqual([2, 3]);
    expect(state.open[S]).toMatchObject({ more: 1, stale: false });
    expect(state.open[S].turns[0].steps).toEqual([]);
  });

  it('forgets a session the window stopped following', () => {
    const state = closed(fold(EMPTY, history([turn(1)])), S);

    expect(state.open).toEqual({});
    expect(fold(state, update({ kind: 'turn', turn: turn(2) }))).toBe(state);
  });
});

describe('a session as it happens', () => {
  const opened = () => fold(EMPTY, history([turn(1)]));

  it('adds a turn as it starts, and is working', () => {
    const state = fold(opened(), update({ kind: 'turn', turn: turn(2, { via: 'tools', ended: null, took: null }) }));

    expect(numbers(state)).toEqual([1, 2]);
    expect(state.open[S]).toMatchObject({ state: 'working', turns: [{}, { via: 'tools', ended: null }] });
    expect(working(state.open[S])).toBe(true);
  });

  it('adds a step, and replaces the step with that number when it changes', () => {
    let state = fold(opened(), update({ kind: 'turn', turn: turn(2, { ended: null }) }));
    state = all([
      update({ kind: 'step', turn: 2, step: step(2) }),
      update({ kind: 'step', turn: 2, step: step(1, { kind: 'said', title: 'Looking', status: 'ok', text: 'Looking' }) }),
      update({ kind: 'step', turn: 2, step: step(2, { status: 'failed', output: 'exit 1' }) }),
    ], state);

    expect(state.open[S].turns[1].steps.map((each) => [each.step, each.kind, each.status, each.output])).toEqual([
      [1, 'said', 'ok', null], [2, 'execute', 'failed', 'exit 1'],
    ]);
  });

  it('appends streamed text to the step it belongs to', () => {
    let state = fold(opened(), update({ kind: 'turn', turn: turn(2, { ended: null }) }));
    state = all([
      update({ kind: 'step', turn: 2, step: step(1, { kind: 'said', title: 'The', text: 'The ' }) }),
      update({ kind: 'text', turn: 2, step: 1, append: 'test ' }),
      update({ kind: 'text', turn: 2, step: 1, append: 'fails.' }),
      update({ kind: 'text', turn: 2, step: 9, append: 'lost' }),
    ], state);

    expect(state.open[S].turns[1].steps.map((each) => each.text)).toEqual(['The test fails.']);
  });

  it('ends a turn with how it ended, and is idle again, or failed after an error', () => {
    const going = fold(opened(), update({ kind: 'turn', turn: turn(2, { ended: null, took: null }) }));

    const done = fold(going, update({ kind: 'end', turn: 2, ended: 'cancelled', error: null, took: 12 }));
    expect(done.open[S]).toMatchObject({ state: 'idle', turns: [{}, { ended: 'cancelled', took: 12 }] });
    expect(working(done.open[S])).toBe(false);

    const failed = fold(going, update({ kind: 'end', turn: 2, ended: 'error', error: 'Authentication required', took: 1 }));
    expect(failed.open[S]).toMatchObject({ state: 'failed', turns: [{}, { ended: 'error', error: 'Authentication required' }] });
  });

  it('holds an approval until it is answered or withdrawn, or its turn ends', () => {
    const ask = { id: 'q1', turn: 2, step: 1, title: 'Edit src/auth.py', options: [{ id: 'a', name: 'Allow', kind: 'allow_once' }] };
    const going = fold(opened(), update({ kind: 'turn', turn: turn(2, { ended: null }) }));
    const asked = fold(going, update({ kind: 'ask', ask }));
    expect(asked.open[S]).toMatchObject({ state: 'needs_input', ask: { id: 'q1', title: 'Edit src/auth.py' } });
    expect(working(asked.open[S])).toBe(true);

    // Another approval's answer is not this one's.
    expect(fold(asked, update({ kind: 'asked', id: 'q0' })).open[S].ask).not.toBeNull();
    expect(fold(asked, update({ kind: 'asked', id: 'q1' })).open[S]).toMatchObject({ ask: null, state: 'working' });
    expect(fold(asked, update({ kind: 'end', turn: 2, ended: 'cancelled', error: null, took: 3 })).open[S].ask).toBeNull();
  });

  it('follows the mode', () => {
    expect(fold(opened(), update({ kind: 'mode', mode: 'ask' })).open[S].mode).toBe('ask');
  });

  it('leaves the state as it was for a session it does not follow, an event it does not know and a message that is none', () => {
    const state = opened();

    expect(fold(state, update({ kind: 'turn', turn: turn(2) }, 'codex:other'))).toBe(state);
    expect(fold(state, update({ kind: 'sparkle' }))).toBe(state);
    expect(fold(state, update({ kind: 'step', turn: 7, step: step(1) }))).toBe(state);
    expect(fold(state, { type: 'weather' })).toBe(state);
    expect(fold(state, 'hello')).toBe(state);
    expect(fold(state, null)).toBe(state);
  });

  it('keeps a step of a kind it has not heard of, under its own name', () => {
    let state = fold(opened(), update({ kind: 'turn', turn: turn(2, { ended: null }) }));
    state = fold(state, update({ kind: 'step', turn: 2, step: step(1, { kind: 'teleport' }) }));

    expect(state.open[S].turns[1].steps[0].kind).toBe('teleport');
    expect([kindLabel('teleport'), kindLabel('execute'), kindLabel('other')]).toEqual(['teleport', 'Run', 'Tool']);
  });
});

describe('what the daemon refuses', () => {
  it('is kept to be shown, until it is dismissed', () => {
    const state = fold(EMPTY, { type: 'error', re: 'send', message: 'A turn is in progress', code: 'conflict' });

    expect(state.error).toEqual({ re: 'send', message: 'A turn is in progress', code: 'conflict' });
    expect(dismissed(state).error).toBeNull();
    expect(dismissed(EMPTY)).toBe(EMPTY);
  });
});

describe('what the window sends', () => {
  it('is the contract’s messages', () => {
    expect(say.open(S)).toEqual({ type: 'open', session: S });
    expect(say.open(S, 21)).toEqual({ type: 'open', session: S, before: 21 });
    expect(say.close(S)).toEqual({ type: 'close', session: S });
    expect(say.new('r1', { agent: 'claude', cwd: '/workspace', message: 'hi', mode: 'ask' }))
      .toEqual({ type: 'new', ref: 'r1', agent: 'claude', cwd: '/workspace', message: 'hi', mode: 'ask' });
    expect(say.new('r1', { agent: 'claude', cwd: '/w', message: '', options: { model: 'haiku' }, images: [{ mime: 'image/png', data: 'AA==' }] }))
      .toEqual({ type: 'new', ref: 'r1', agent: 'claude', cwd: '/w', message: '', mode: 'auto', options: { model: 'haiku' }, images: [{ mime: 'image/png', data: 'AA==' }] });
    expect(say.send(S, 'go on')).toEqual({ type: 'send', session: S, message: 'go on' });
    expect(say.send(S, '', [{ mime: 'image/png', data: 'AA==' }])).toEqual({ type: 'send', session: S, message: '', images: [{ mime: 'image/png', data: 'AA==' }] });
    expect(say.set(S, 'model', 'sonnet')).toEqual({ type: 'set', session: S, option: 'model', value: 'sonnet' });
    expect(say.options('codex')).toEqual({ type: 'options', agent: 'codex' });
    expect(say.image(S, 2, 0)).toEqual({ type: 'image', session: S, turn: 2, index: 0 });
    expect(say.stop(S)).toEqual({ type: 'stop', session: S });
    expect(say.answer(S, 'q1', 'a')).toEqual({ type: 'answer', session: S, id: 'q1', option: 'a' });
    expect(say.mode(S, 'ask')).toEqual({ type: 'mode', session: S, mode: 'ask' });
  });
});

describe('how a turn ended', () => {
  it('says nothing of a turn that is going or ended as turns do, and a line for the rest', () => {
    expect(endLine({ ended: null, error: null })).toBeNull();
    expect(endLine({ ended: 'end_turn', error: null })).toBeNull();
    expect(endLine({ ended: 'cancelled', error: null })).toEqual({ tone: 'none', text: 'Stopped' });
    expect(endLine({ ended: 'error', error: 'Authentication required' })).toEqual({ tone: 'bad', text: 'Authentication required' });
    expect(endLine({ ended: 'error', error: null })?.tone).toBe('bad');
    expect(endLine({ ended: 'refusal', error: null })?.tone).toBe('none');
    expect(endLine({ ended: 'max_tokens', error: null })?.tone).toBe('none');
  });
});

describe('an edit', () => {
  const signs = (before: string | null, after: string) => diffLines(before, after).map((line) => `${line.sign}${line.text}`);

  it('is the lines taken out and put in, among the ones kept', () => {
    expect(signs('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([' a', '-b', '+B', ' c', '+d']);
    expect(changeCount(diffLines('a\nb\nc\n', 'a\nB\nc\nd\n'))).toEqual({ added: 2, removed: 1 });
  });

  it('is all added for a file that was not there', () => {
    expect(signs(null, 'one\ntwo')).toEqual(['+one', '+two']);
  });

  it('has nothing changed where both sides are the same', () => {
    expect(hunks(diffLines('a\nb', 'a\nb'))).toEqual([]);
  });

  it('shows each change with three lines around it, and counts what it leaves out', () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`);
    const after = before.map((line, index) => (index === 9 ? 'changed' : line));

    const parts = hunks(diffLines(before.join('\n'), after.join('\n')));

    expect(parts).toHaveLength(1);
    expect(parts[0].skipped).toBe(6);
    expect(parts[0].lines.map((line) => `${line.sign}${line.text}`)).toEqual([
      ' line 7', ' line 8', ' line 9', '-line 10', '+changed', ' line 11', ' line 12', ' line 13',
    ]);
  });

  it('shows a very large edit as the old then the new', () => {
    const before = Array.from({ length: 700 }, (_, index) => `old ${index}`).join('\n');
    const after = Array.from({ length: 700 }, (_, index) => `new ${index}`).join('\n');

    const lines = diffLines(before, after);

    expect(lines).toHaveLength(1400);
    expect([lines[0].sign, lines[699].sign, lines[700].sign]).toEqual(['-', '-', '+']);
  });
});

describe('a new session’s choices', () => {
  const agent = (name: string, signed_in: boolean): CodingAgent => ({ name, title: name, installed: true, signed_in, secrets: [] });

  it('keeps the workspace’s folders the daemon names, and nothing it does not say plainly', () => {
    expect(fold(EMPTY, { type: 'folders', root: '/workspace', folders: ['/workspace/a', 3, '', '/workspace/b'] }).workspace)
      .toEqual({ root: '/workspace', folders: ['/workspace/a', '/workspace/b'] });
    expect(fold(EMPTY, { type: 'folders', folders: ['/x'] })).toBe(EMPTY);
    expect(say.folders()).toEqual({ type: 'folders' });
  });

  it('offers the workspace, the folders in it, then other folders sessions worked in, newest first, each once', () => {
    const sessions = [
      session({ session: 'a', cwd: '/srv/old', updated_at: 1 }), session({ session: 'b', cwd: '/workspace/a', updated_at: 3 }),
      session({ session: 'c', cwd: '/home/new', updated_at: 2 }),
    ];

    expect(folderChoices({ root: '/workspace', folders: ['/workspace/a'] }, sessions))
      .toEqual(['/workspace', '/workspace/a', '/home/new', '/srv/old']);
    expect(folderChoices(null, null)).toEqual(['/workspace']);
  });

  it('starts with Claude Code, or the first that can sign in when it cannot, or Claude Code when none can', () => {
    expect(defaultAgent([agent('codex', true), agent('claude', true)])?.name).toBe('claude');
    expect(defaultAgent([agent('claude', false), agent('codex', true)])?.name).toBe('codex');
    expect(defaultAgent([agent('codex', false), agent('claude', false)])?.name).toBe('claude');
    expect(defaultAgent([])).toBeNull();
  });
});

describe('the settings by the message box', () => {
  const MODEL: Setting = {
    id: 'model', name: 'Model', description: null, category: 'model', type: 'select', value: 'default',
    choices: [{ value: 'default', name: 'Default', description: null, group: null }, { value: 'haiku', name: 'Haiku', description: null, group: null }],
  };
  const FAST: Setting = { ...MODEL, id: 'fast', name: 'Fast', category: 'speed', type: 'boolean', value: false, choices: [] };

  it('puts what was chosen in place, and keeps only what the coding agent still offers', () => {
    expect(withChosen([MODEL, FAST], { model: 'haiku', fast: true })?.map((each) => each.value)).toEqual(['haiku', true]);
    expect(withChosen([MODEL], { model: 'gone' })?.[0].value).toBe('default');
    expect(withChosen(null, { model: 'haiku' })).toBeNull();
    expect(stillOffered([MODEL, FAST], { model: 'haiku', fast: true, gone: 'x' })).toEqual({ model: 'haiku', fast: true });
    expect(stillOffered([MODEL], { model: 'retired' })).toEqual({});
  });
});

describe('slash commands', () => {
  const commands = [
    { name: 'review', description: 'Review a pull request', hint: null },
    { name: 'compact', description: 'Clear the conversation', hint: null },
    { name: 'pr-comments', description: 'Get comments', hint: null },
    { name: 'context', description: 'Show context usage', hint: null },
  ];
  const names = (draft: string) => commandMatches(commands, draft)?.map((each) => each.name) ?? null;

  it('offers the names that start with what is typed, then names with it inside, then descriptions from three letters on', () => {
    expect(names('/')).toEqual(['review', 'compact', 'pr-comments', 'context']);
    expect(names('/co')).toEqual(['compact', 'context', 'pr-comments']);
    expect(names('/pull')).toEqual(['review']);
    expect(names('/me')).toEqual(['pr-comments']);
  });

  it('offers nothing once the command has its arguments, or where the message is not a command', () => {
    expect(names('/review 12')).toBeNull();
    expect(names('review')).toBeNull();
    expect(commandMatches(null, '/')).toBeNull();
  });
});

describe('numbers as a person reads them', () => {
  it('says how full the context is, tokens, money, time taken and time since', () => {
    expect(contextShare({ used: 50_000, size: 200_000, cost: null })).toBe(0.25);
    expect(contextShare({ used: 1, size: 0, cost: null })).toBeNull();
    expect(contextShare(null)).toBeNull();
    expect([tokens(950), tokens(76_400), tokens(1_200_000), tokens(2_000_000)]).toEqual(['950', '76k', '1.2M', '2M']);
    expect(money({ amount: 0.4231, currency: 'USD' })).toMatch(/0\.42/);
    expect(money(null)).toBeNull();
    expect([elapsed(0.42), elapsed(8), elapsed(72), elapsed(120), elapsed(7500)]).toEqual(['0.4s', '8s', '1m 12s', '2m', '2h 5m']);
    expect([ago(1000, 1030), ago(1000, 1000 + 300), ago(1000, 1000 + 7200), ago(1000, 1000 + 2 * 86400), ago(0, 5)])
      .toEqual(['now', '5m', '2h', '2d', '']);
  });
});

describe('a turn as the window lays it out', () => {
  const step = (number: number, kind: string, fields: Partial<Step> = {}): Step => ({
    step: number, kind, title: kind, status: 'ok', note: null, text: null, input: null, output: null, files: [], diffs: null, plan: null,
    cut: false, at: null, took: null, ...fields,
  });

  it('folds tool calls one after another into a run, and leaves text, thoughts, plans and edits on their own', () => {
    const items = itemsOf([
      step(1, 'thought'), step(2, 'read'), step(3, 'read'), step(4, 'execute'), step(5, 'edit'), step(6, 'search'), step(7, 'said'),
    ]);
    expect(items.map((item) => (item.kind === 'tools' ? `tools:${item.steps.map((each) => each.step).join(',')}` : item.kind)))
      .toEqual(['thought', 'tools:2,3,4', 'edit', 'tools:6', 'said']);
  });

  it('says a run in a line, and a tool call’s title from the session’s folder', () => {
    expect(runLine([step(1, 'read'), step(2, 'read'), step(3, 'execute'), step(4, 'teleport')])).toBe('Read 2 files, ran 1 command, used 1 tool');
    expect(runLine([step(1, 'execute')])).toBe('Ran 1 command');
    expect(stepTitle(step(1, 'read', { title: 'Read /workspace/app/src/a.ts' }), '/workspace/app')).toBe('Read src/a.ts');
    expect(stepTitle(step(1, 'execute', { title: '`npm test`' }), '')).toBe('npm test');
  });

  it('pins the latest plan of a turn going, and none once it ended', () => {
    const plan = step(2, 'plan', { plan: [{ content: 'a', status: 'pending' }] });
    const turn = { turn: 1, ended: null, steps: [step(1, 'plan', { plan: [{ content: 'old', status: 'pending' }] }), plan] };
    expect(currentPlan({ turns: [turn] } as never)).toBe(plan);
    expect(currentPlan({ turns: [{ ...turn, ended: 'end_turn' }] } as never)).toBeNull();
  });

  it('reads a JSON input holding one text as that text, and output in one fence as what is inside it', () => {
    expect(inputText(JSON.stringify({ plan: '# Plan\n\n1. Do it' }))).toBe('# Plan\n\n1. Do it');
    expect(inputText(JSON.stringify({ command: 'ls' }))).toBeNull();
    expect(inputText(JSON.stringify({ a: 'one\ntwo', b: 'three\nfour' }))).toBeNull();
    expect(inputText('npm test')).toBeNull();
    expect(inputText('{not json')).toBeNull();
    expect(unfenced('```console\ntotal 8\nok\n```')).toBe('total 8\nok');
    expect(unfenced('plain output')).toBe('plain output');
    expect(unfenced('```a\none\n```\nmore\n```b\ntwo\n```')).toBe('```a\none\n```\nmore\n```b\ntwo\n```');
  });
});
