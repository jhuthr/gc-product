// Signing a sandbox's coding agents in from its Agents window: what each state shows, to the owner and to anyone else,
// and which agents may use an API key (windows/SignIn.tsx).
import { act, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import { fold, EMPTY, signInLink, signInName, type AgentAuth } from '../windows/agents';
import { SECRET } from '../model';
import { AgentsView } from '../windows/AgentsView';
import { SANDBOX_ID, button, dialog, kernel, press, proxy, reset, sandbox, secret, settle, show, type } from './kernel';

class Socket extends EventTarget {
  static last: Socket;
  readyState = 0;
  binaryType = 'blob';
  sent: Record<string, unknown>[] = [];
  constructor(readonly url: string) { super(); Socket.last = this; }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  said(kind: string) { return this.sent.filter((each) => each.type === kind); }
}

type Auth = Partial<Omit<AgentAuth, 'connecting'>> & { connecting?: Record<string, unknown> | null };
const auth = (fields: Auth) => ({
  using: null, account: null, expired: false, login: null, provider: '', key: '', key_allowed: false, connecting: null, ...fields,
});
const claude = (fields: Auth = {}) => ({
  name: 'claude', title: 'Claude Code', installed: true, signed_in: (fields.using ?? null) !== null,
  secrets: ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'], auth: auth({ provider: 'Claude', key: 'ANTHROPIC_API_KEY', ...fields }),
});
const codex = (fields: Auth = {}) => ({
  name: 'codex', title: 'Codex', installed: true, signed_in: (fields.using ?? null) !== null, secrets: ['OPENAI_API_KEY'],
  auth: auth({ login: 'device', provider: 'ChatGPT', key: 'OPENAI_API_KEY', ...fields }),
});
const antigravity = (fields: Auth = {}) => ({
  name: 'antigravity', title: 'Antigravity', installed: true, signed_in: (fields.using ?? null) !== null, secrets: ['GEMINI_API_KEY'],
  auth: auth({ login: 'paste', provider: 'Google', key: 'GEMINI_API_KEY', ...fields }),
});

const DEVICE = 'https://auth.openai.com/codex/device';
const GOOGLE = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x';

async function tell(message: unknown) {
  await act(async () => { Socket.last.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); });
  await settle();
}
const agents = (list: unknown[], owner = true) => tell({ type: 'agents', owner, agents: list });

/** The window on a running sandbox with no sessions, and these coding agents. */
async function open(list: unknown[], { owner = true, sessions = [] as unknown[] } = {}) {
  vi.stubGlobal('WebSocket', Socket);
  kernel.put(sandbox());
  proxy();
  await show(<AgentsView entityId={SANDBOX_ID} />);
  await settle();
  await act(async () => { Socket.last.readyState = 1; Socket.last.dispatchEvent(new Event('open')); });
  await agents(list, owner);
  await tell({ type: 'sessions', sessions });
}
const settings = () => dialog('Sign-in settings');
const rowOf = (title: string) => within(settings()).getByRole('listitem', { name: title });
const keySwitch = (title: string) => within(rowOf(title)).getByRole('switch') as HTMLButtonElement;

afterEach(reset);

describe('a coding agent nobody signed in', () => {
  it('is connected with a button that asks the machine to begin', async () => {
    await open([codex()]);

    expect(screen.getByText('Codex isn’t connected in this sandbox.')).toBeTruthy();
    await press(button('Connect ChatGPT'));

    expect(Socket.last.said('connect')).toEqual([{ type: 'connect', agent: 'codex' }]);
  });

  it('asks someone who is not the owner to ask them, and gives them no button and no settings', async () => {
    await open([codex(), claude()], { owner: false });

    await press(screen.getByRole('button', { name: /^Coding agent/ }));
    expect(screen.queryByRole('menuitem', { name: 'Sign-in settings' })).toBeNull();
    await press(screen.getByRole('menuitemradio', { name: /Codex/ }));

    expect(screen.getByText('Ask the sandbox’s owner to connect Codex.')).toBeTruthy();
    for (const name of ['Connect ChatGPT', 'Use an API key instead', 'Sign-in settings']) expect(screen.queryByRole('button', { name })).toBeNull();
  });

  it('cannot be given a message to start on', async () => {
    await open([codex()]);
    type(screen.getByLabelText('Message'), 'Fix the build');

    expect((button('Start session') as HTMLButtonElement).disabled).toBe(true);
    await agents([codex({ using: 'plan', account: 'ChatGPT Plus' })]);
    expect((button('Start session') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a login on its way', () => {
  it('shows ChatGPT’s one-time code and its page, and can be given up', async () => {
    await open([codex({ connecting: { state: 'waiting', link: DEVICE, code: 'ABCD-12345', error: null, until: 0 } })]);

    expect(screen.getByLabelText('One-time code').textContent).toBe('ABCD-12345');
    const link = screen.getByRole('link', { name: 'Open sign-in page' }) as HTMLAnchorElement;
    expect([link.href, link.target, link.rel]).toEqual([DEVICE, '_blank', 'noopener noreferrer']);
    expect(screen.getByText('Waiting for you to finish…')).toBeTruthy();
    expect(screen.getByText(/device code login in ChatGPT’s security settings/)).toBeTruthy();
    await press(button('Cancel'));

    expect(Socket.last.said('connect_cancel')).toEqual([{ type: 'connect_cancel', agent: 'codex' }]);
  });

  it('opens Google’s page and sends back the code it gives', async () => {
    await open([antigravity({ connecting: { state: 'code', link: GOOGLE, code: null, error: null, until: 0 } })]);

    expect((screen.getByRole('link', { name: 'Open Google sign-in' }) as HTMLAnchorElement).href).toBe(GOOGLE);
    expect((button('Connect') as HTMLButtonElement).disabled).toBe(true);
    type(screen.getByLabelText('Code from the sign-in page'), '  4/0Abc  ');
    await press(button('Connect'));

    expect(Socket.last.said('connect_code')).toEqual([{ type: 'connect_code', agent: 'antigravity', code: '4/0Abc' }]);
    await agents([antigravity({ connecting: { state: 'checking', link: null, code: null, error: null, until: 0 } })]);
    expect(screen.getByText('Checking the code…')).toBeTruthy();
  });

  it('says why it failed, and tries again', async () => {
    await open([antigravity({ connecting: { state: 'failed', link: null, code: null, error: 'Google did not accept that code', until: 0 } })]);

    expect(screen.getByRole('alert').textContent).toBe('Google did not accept that code');
    await press(button('Try again'));

    expect(Socket.last.said('connect')).toEqual([{ type: 'connect', agent: 'antigravity' }]);
  });

  it('never opens a page that is not the provider’s own, whatever the machine names', async () => {
    await open([codex({ connecting: { state: 'waiting', link: 'https://auth.openai.com.evil.example/codex/device', code: 'ABCD-12345', error: null, until: 0 } })]);

    expect(screen.queryByRole('link', { name: /Open/ })).toBeNull();
    expect(screen.getByText('This sign-in page can’t be opened from here.')).toBeTruthy();
    for (const bad of ['http://auth.openai.com/x', 'https://me@auth.openai.com/', 'https://auth.openai.com:8443/', 'javascript:alert(1)', '//auth.openai.com', null, 3]) {
      expect(signInLink(bad)).toBeNull();
    }
    expect(signInLink(GOOGLE)).toBe(GOOGLE);
  });
});

describe('a session of an agent whose sign-in stopped working', () => {
  const S = 'codex:91bc';
  const session = { session: S, agent: 'codex', cwd: '/workspace', title: 'Add a health check', state: 'failed', mode: 'auto', turns: 1, updated_at: 1 };
  const history = {
    type: 'history', session: S, mode: 'auto', state: 'failed', more: 0, ask: null,
    turns: [{ turn: 1, via: 'window', message: 'Go', started_at: 1, ended: 'error', error: 'You’ve hit your usage limit.', took: 2, steps: [] }],
  };

  it('offers to connect again when the provider no longer accepts it', async () => {
    await open([codex({ using: 'plan', account: 'ChatGPT Plus', expired: true })], { sessions: [session] });
    await tell(history);

    expect(screen.getByText('Codex’s ChatGPT sign-in is no longer accepted.')).toBeTruthy();
    await press(button('Connect again'));

    expect(Socket.last.said('connect')).toHaveLength(1);
  });

  it('says the plan’s limit as it is and offers the key, which it never takes up by itself', async () => {
    await open([codex({ using: 'plan', account: 'ChatGPT Plus' })], { sessions: [session] });
    await tell(history);

    expect(screen.getByText(/You’ve hit your usage limit/)).toBeTruthy();
    expect(kernel.sentOf('UpdateSandbox')).toEqual([]);
    await press(button('Use an API key instead'));

    expect(within(rowOf('Codex')).getByLabelText('OpenAI API key')).toBeTruthy();
  });
});

describe('the sign-in settings', () => {
  it('open from the agent menu, and say how each agent is signed in', async () => {
    await open([claude({ using: 'plan' }), codex({ using: 'plan', account: 'ChatGPT Plus' }), antigravity()]);

    await press(screen.getByRole('button', { name: /^Coding agent/ }));
    expect(screen.getByRole('menuitemradio', { name: /Codex/ }).textContent).toBe('CodexChatGPT Plus');
    expect(screen.getByRole('menuitemradio', { name: /Antigravity/ }).textContent).toBe('AntigravityNot connected');
    await press(screen.getByRole('menuitem', { name: 'Sign-in settings' }));

    expect(within(rowOf('Claude Code')).getByText('Using your Claude plan')).toBeTruthy();
    expect(within(rowOf('Codex')).getByText('Connected to ChatGPT Plus')).toBeTruthy();
    expect(within(settings()).getAllByRole('switch').map((each) => each.getAttribute('aria-checked'))).toEqual(['false', 'false', 'false']);
    await press(within(rowOf('Codex')).getByRole('button', { name: 'Disconnect' }));
    expect(Socket.last.said('disconnect')).toEqual([{ type: 'disconnect', agent: 'codex' }]);
  });

  it('let one agent use a stored key in this sandbox, and stop it, without touching the others', async () => {
    kernel.put(secret({ name: 'OPENAI_API_KEY' }));
    await open([claude({ using: 'plan' }), codex(), antigravity()]);
    await act(async () => { kernel.put(sandbox({ api_key_agents: ['antigravity'] })); });
    await press(button('Sign-in settings'));

    expect(within(rowOf('Codex')).getByText('Let Codex use my OpenAI API key')).toBeTruthy();
    await press(keySwitch('Codex'));
    expect(kernel.sentOf('UpdateSandbox')).toEqual([
      { strategy_name: 'UpdateSandbox', target_entity_id: SANDBOX_ID, param_config: { api_key_agents: ['antigravity', 'codex'] } }]);

    await act(async () => { kernel.put(sandbox({ api_key_agents: ['antigravity', 'codex'] })); });
    await agents([claude({ using: 'plan' }), codex({ using: 'api_key', key_allowed: true }), antigravity()]);
    expect([keySwitch('Codex'), keySwitch('Claude Code')].map((each) => each.getAttribute('aria-checked'))).toEqual(['true', 'false']);
    expect(within(rowOf('Codex')).getByText('Using your OpenAI API key')).toBeTruthy();
    await press(keySwitch('Codex'));
    expect(kernel.sentOf('UpdateSandbox')[1].param_config).toEqual({ api_key_agents: ['antigravity'] });
    expect(kernel.sent.filter((each) => /Secret/.test(each.strategy_name))).toEqual([]);
  });

  it('ask for the key when none is stored, and store it for that agent alone', async () => {
    await open([antigravity()]);
    await press(button('Sign-in settings'));
    await press(keySwitch('Antigravity'));

    expect(kernel.sent.filter((each) => /Secret/.test(each.strategy_name))).toEqual([]);
    type(within(rowOf('Antigravity')).getByLabelText('Gemini API key'), ' made-up ');
    await press(within(rowOf('Antigravity')).getByRole('button', { name: 'Save and use it' }));

    expect(kernel.sentOf('SetSecret')[0].param_config).toEqual({
      name: 'GEMINI_API_KEY', value: 'made-up', hosts: ['generativelanguage.googleapis.com'], provider: 'fake',
    });
    expect(kernel.sentOf('UpdateSandbox').map((each) => each.param_config)).toEqual([{ api_key_agents: ['antigravity'] }]);
    expect(within(rowOf('Antigravity')).queryByLabelText('Gemini API key')).toBeNull();
  });

  it('ask for the key they were opened for once it is known that none is stored', async () => {
    kernel.load(SECRET, true);
    await open([codex()]);
    await press(button('Use an API key instead'));
    expect(within(rowOf('Codex')).queryByLabelText('OpenAI API key')).toBeNull();

    await act(async () => { kernel.load(SECRET, false); });
    expect(within(rowOf('Codex')).getByLabelText('OpenAI API key')).toBeTruthy();
    await press(within(rowOf('Codex')).getByRole('button', { name: 'Cancel' }));
    expect(within(rowOf('Codex')).queryByLabelText('OpenAI API key')).toBeNull();
  });

  it.each(['the message box', 'the settings'])('send Claude Code’s setup-token to the person’s secrets, from %s', async (from) => {
    await open([claude()]);
    if (from === 'the settings') {
      await press(button('Sign-in settings'));
      const row = within(rowOf('Claude Code'));
      expect(row.getByText('claude setup-token')).toBeTruthy();
      expect(row.queryByRole('textbox')).toBeNull();
      expect(settings().querySelector('input[type=password]')).toBeNull();
      await press(row.getByRole('button', { name: 'Add the secret' }));
    } else {
      await press(button('Add the secret'));
    }

    const adding = within(dialog('Add a secret'));
    expect((adding.getByLabelText('Name') as HTMLInputElement).value).toBe('CLAUDE_CODE_OAUTH_TOKEN');
    type(adding.getByLabelText('Value'), 'made-up');
    await press(adding.getByRole('button', { name: 'Save secret' }));

    expect(kernel.sentOf('SetSecret')[0].param_config).toEqual({
      name: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'made-up', hosts: ['api.anthropic.com'], provider: 'fake',
    });
    expect(screen.queryByRole('dialog', { name: 'Add a secret' })).toBeNull();
    expect(!!screen.queryByRole('dialog', { name: 'Sign-in settings' })).toBe(from === 'the settings');
  });

  it('say when the running sandbox could not take the change', async () => {
    kernel.put(secret({ name: 'OPENAI_API_KEY' }));
    kernel.answer('UpdateSandbox', { reached: false });
    await open([codex()]);
    await press(button('Sign-in settings'));
    await press(keySwitch('Codex'));

    expect(within(rowOf('Codex')).getByText(/The sandbox hasn’t taken this yet\. Stop and start it/)).toBeTruthy();
  });

  it('say what the machine refused', async () => {
    await open([codex({ using: 'plan' })]);
    await press(button('Sign-in settings'));
    await tell({ type: 'error', re: 'disconnect', code: 'conflict', message: 'Codex is working: wait for its turn to end', agent: 'codex' });

    expect(within(settings()).getByRole('alert').textContent).toBe('Codex is working: wait for its turn to end');
  });

  it('leave a key of another provider’s sandboxes alone', async () => {
    kernel.put(secret({ name: 'OPENAI_API_KEY', provider: 'other' }));
    await open([codex()]);
    await press(button('Sign-in settings'));
    await press(keySwitch('Codex'));

    expect(within(rowOf('Codex')).getByLabelText('OpenAI API key')).toBeTruthy();
    expect(kernel.sentOf('UpdateSandbox')).toEqual([]);
  });
});

describe('what the machine says of a sign-in', () => {
  it('is read plainly, and an image that says nothing of it is as before', () => {
    const [read, old] = fold(EMPTY, { type: 'agents', owner: true, agents: [codex({ using: 'api_key' }), { name: 'claude', title: 'Claude Code', installed: true, signed_in: false, secrets: [] }] }).agents!;

    expect([signInName(read), signInName(old), old.auth]).toEqual(['API key', 'Not signed in', null]);
    expect(fold(EMPTY, { type: 'agents', agents: [] }).owner).toBe(false);
  });
});
