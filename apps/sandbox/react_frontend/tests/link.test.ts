import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BLOCKED_WITHIN, FrameLink, SETTLE, STEADY, SocketLink, TOKEN_WAIT, backoff, handOff, openInNewTab, proxyPageOf,
  readHandOff, type LinkIO,
} from '../windows/link';

const ORIGIN = 'https://terminal-abcdefgh0123.sbx.example';
const APP = 'https://p3000-abcdefgh0123.sbx.example';

class FakeSocket {
  static made: FakeSocket[] = [];
  readyState = 0;
  binaryType = '';
  sent: unknown[] = [];
  private listeners: Record<string, ((event: unknown) => void)[]> = {};

  constructor(readonly url: string, readonly protocols: string[]) {
    FakeSocket.made.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    (this.listeners[type] ??= []).push(listener);
  }

  send(data: unknown) { this.sent.push(data); }

  close(code = 1000) {
    if (this.readyState >= 2) return;
    this.readyState = 3;
    this.closedWith = code;
  }

  closedWith: number | null = null;

  /** The proxy accepted it. */
  accept() { this.readyState = 1; this.fire('open', {}); }
  /** The proxy, or the network, closed it. */
  shut(code: number) { this.readyState = 3; this.fire('close', { code }); }

  private fire(type: string, event: unknown) { (this.listeners[type] ?? []).forEach((listener) => listener(event)); }
}

interface World {
  io: LinkIO;
  /** What the proxy answers each hand-off with, in order; the last one repeats. */
  answers: ({ status: number; body?: unknown } | 'down')[];
  /** The hand-offs sent: whether each was a window carrying on. */
  renews: boolean[];
  tokens: (string | null)[];
  wanted: boolean;
  token: string | null;
  renewToken(next: string): void;
}

function world(): World {
  const listeners = new Set<() => void>();
  const w: World = {
    answers: [{ status: 200, body: { ticket: 'T1', expires_in: 30, session_seconds: 3600 } }],
    renews: [], tokens: [], wanted: true, token: 'token-1',
    renewToken(next) { w.token = next; listeners.forEach((listener) => listener()); },
    io: {
      fetch: vi.fn(async (_url: unknown, init?: RequestInit) => {
        w.renews.push(JSON.parse(String(init?.body)).renew === true);
        w.tokens.push((init?.headers as Record<string, string>).Authorization);
        const answer = w.answers.length > 1 ? w.answers.shift()! : w.answers[0];
        if (answer === 'down') throw new TypeError('Failed to fetch');
        return { status: answer.status, json: async () => answer.body ?? {} } as Response;
      }) as unknown as typeof fetch,
      token: () => w.token,
      onToken: (listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      wanted: () => w.wanted,
      setTimeout: (run, ms) => setTimeout(run, ms),
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      now: () => Date.now(),
    },
  };
  return w;
}

const ticket = (name: string) => ({ status: 200, body: { ticket: name, expires_in: 30, session_seconds: 3600 } });
const refusal = (status: number, code: string, error: string) => ({ status, body: { code, error } });
const settle = () => vi.advanceTimersByTimeAsync(0);
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const last = () => FakeSocket.made[FakeSocket.made.length - 1];

beforeEach(() => { vi.useFakeTimers(); FakeSocket.made = []; });
afterEach(() => { vi.useRealTimers(); });

function terminal(w: World, kind: 'terminal' | 'browser' | 'agents' = 'terminal') {
  const sockets: unknown[] = [];
  const link = new SocketLink(ORIGIN, w.io, {
    kind, query: () => 's=1', onSocket: (socket) => sockets.push(socket), WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  return { link, sockets, phase: () => link.getState().phase };
}

describe('the hand-off', () => {
  it('hands the proxy the viewer’s token, and nothing else of the page’s', async () => {
    const w = world();

    const outcome = await handOff(w.io, ORIGIN, false);

    expect(outcome).toEqual({ kind: 'ticket', ticket: 'T1', sessionSeconds: 3600 });
    const [url, init] = (w.io.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe(`${ORIGIN}/__gc/session`);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', body: '{}' });
    expect(init.headers.Authorization).toBe('Bearer token-1');
  });

  it('says so when the window is only carrying on', async () => {
    const w = world();

    await handOff(w.io, ORIGIN, true);

    expect(w.renews).toEqual([true]);
  });

  it('asks nothing without a token', async () => {
    const w = world();
    w.token = null;

    expect(await handOff(w.io, ORIGIN, false)).toEqual({ kind: 'signin' });
    expect(w.io.fetch).not.toHaveBeenCalled();
  });

  it.each([
    [401, { code: 'unauthenticated' }, { kind: 'signin' }],
    [403, { code: 'forbidden', error: 'Opening its terminal needs permission to change it.' }, { kind: 'refused', message: 'Opening its terminal needs permission to change it.' }],
    [404, { code: 'not_found', error: 'There is no sandbox here that you can open.' }, { kind: 'refused', message: 'There is no sandbox here that you can open.' }],
    [404, null, { kind: 'refused', message: 'You can’t open this window.' }],
    [409, { code: 'stopped', error: 'The sandbox is stopped.' }, { kind: 'stopped', message: 'The sandbox is stopped.' }],
    [502, { code: 'transient' }, { kind: 'retry' }],
    [503, null, { kind: 'retry' }],
    [200, { nothing: true }, { kind: 'retry' }],
  ])('reads %i %j', (status, body, outcome) => {
    expect(readHandOff(status, body)).toEqual(outcome);
  });

  it('tries again when the proxy cannot be reached', async () => {
    const w = world();
    w.answers = ['down'];

    expect(await handOff(w.io, ORIGIN, false)).toEqual({ kind: 'retry' });
  });

  it('waits half a second, then twice as long each time, ten seconds at most', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(backoff)).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
  });
});

describe('a window opened in a new tab', () => {
  function newTab() {
    const tab = { opener: {} as unknown, location: { replace: vi.fn() } };
    const opened: string[] = [];
    const open = (url: string) => { opened.push(url); return tab as unknown as Window; };
    return { tab, opened, open, wentTo: () => tab.location.replace.mock.calls.map(([url]) => url) };
  }

  it('is opened at once and sent on signed in, so the person is not asked to sign in again there', async () => {
    const w = world();
    const t = newTab();

    const going = openInNewTab(w.io, `${APP}/docs?q=1#top`, t.open);

    expect(t.opened).toEqual(['about:blank']);
    expect(t.tab.opener).toBeNull();
    await going;
    expect(w.tokens).toEqual(['Bearer token-1']);
    expect(t.wentTo()).toEqual([`${APP}/__gc/enter?ticket=T1&next=${encodeURIComponent('/docs?q=1#top')}`]);
  });

  it.each([
    ['signed out here', () => { const w = world(); w.token = null; return w; }],
    ['refused', () => { const w = world(); w.answers = [refusal(403, 'forbidden', 'No.')]; return w; }],
    ['stopped', () => { const w = world(); w.answers = [refusal(409, 'stopped', 'Stopped.')]; return w; }],
    ['unreachable', () => { const w = world(); w.answers = ['down']; return w; }],
  ])('follows the plain link when %s, which says why or starts the sandbox', async (_case, made) => {
    const t = newTab();

    await openInNewTab(made().io, `${APP}/`, t.open);

    expect(t.wentTo()).toEqual([`${APP}/`]);
  });

  it('does nothing more when the browser does not open the tab', async () => {
    const w = world();

    await openInNewTab(w.io, `${APP}/`, () => null);

    expect(w.io.fetch).not.toHaveBeenCalled();
  });
});

describe('a terminal or browser window', () => {
  it('opens as a person’s act and carries its ticket in the socket', async () => {
    const w = world();
    const { link, sockets, phase } = terminal(w);

    link.open();
    expect(phase()).toBe('opening');
    await settle();

    expect(w.renews).toEqual([false]);
    expect(last().url).toBe('wss://terminal-abcdefgh0123.sbx.example/?s=1');
    expect(last().protocols).toEqual(['gc', 'gc.ticket.T1']);
    expect([last().binaryType, sockets.length, phase()]).toEqual(['arraybuffer', 1, 'opening']);

    last().accept();
    expect([phase(), link.connected]).toEqual(['live', true]);
  });

  it('comes back by itself after a drop, without starting anything', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();
    last().accept();
    w.answers = [ticket('T2')];

    last().shut(1006);
    expect(phase()).toBe('reconnecting');
    await after(499);
    expect(w.renews).toEqual([false]);
    await after(1);

    expect(w.renews).toEqual([false, true]);
    expect(last().protocols).toEqual(['gc', 'gc.ticket.T2']);
    last().accept();
    expect(phase()).toBe('live');
  });

  it('waits longer each time the proxy does not answer', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    w.answers = ['down'];

    link.open();
    await settle();
    await after(500);
    await after(1000);
    await after(2000);

    expect([w.renews.length, phase(), FakeSocket.made.length]).toEqual([4, 'opening', 0]);
    // What it retries is still the person's opening: it may start the sandbox.
    expect(w.renews).toEqual([false, false, false, false]);
  });

  it('starts its waits over once a connection has held', async () => {
    const w = world();
    const { link } = terminal(w);
    link.open();
    await settle();
    last().accept();
    last().shut(1006);
    await after(500);
    last().accept();
    last().shut(1006);          // dropped again at once: the second wait is longer
    await after(999);
    expect(w.renews.length).toBe(2);
    await after(1);
    expect(w.renews.length).toBe(3);

    last().accept();
    await after(STEADY);
    last().shut(1006);
    await after(500);

    expect(w.renews.length).toBe(4);
  });

  it('is stopped when the sandbox is, and tries nothing until a person starts it', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();
    last().accept();
    w.wanted = false;

    last().shut(4409);
    await after(60_000);

    expect([phase(), w.renews]).toEqual(['stopped', [false]]);

    link.open();
    await settle();
    expect([phase(), w.renews]).toEqual(['opening', [false, false]]);
  });

  it('keeps coming back while a sandbox that should be running has no machine yet', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();

    last().shut(4409);
    expect(phase()).toBe('opening');
    await after(500);

    expect(w.renews).toEqual([false, true]);
  });

  it('lets go when the sandbox is stopped under it, and comes back when anyone starts it', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();
    last().accept();
    const first = last();

    w.wanted = false;
    link.wantedChanged();

    expect([phase(), first.closedWith, link.connected]).toEqual(['stopped', 1000, false]);
    await after(60_000);
    expect(w.renews).toEqual([false]);

    w.wanted = true;
    link.wantedChanged();
    await settle();

    expect([phase(), w.renews]).toEqual(['reconnecting', [false, true]]);
  });

  it('does not take a sandbox being opened for one that was stopped', async () => {
    const w = world();
    w.wanted = false;       // stopped, until this window's own hand-off starts it
    const { link, phase } = terminal(w);

    link.open();
    link.wantedChanged();
    await settle();

    expect([phase(), FakeSocket.made.length]).toEqual(['opening', 1]);
  });

  it('connects when it appears on a sandbox that should be running', async () => {
    const w = world();
    const { link, phase } = terminal(w);

    link.attach();
    await settle();

    expect(w.renews).toEqual([false]);
    last().accept();
    expect(phase()).toBe('live');
  });

  it('starts nothing when it appears on a stopped sandbox: a page that loads again is not a person', async () => {
    const w = world();
    w.wanted = false;
    const { link, phase } = terminal(w);

    link.attach();
    await after(60_000);

    expect(phase()).toBe('stopped');
    expect(w.renews).toEqual([]);
    expect(FakeSocket.made).toHaveLength(0);

    // Pressing Start in the window is a person's act.
    link.open();
    await settle();
    expect(w.renews).toEqual([false]);
  });

  it('comes back, starting nothing, when a sandbox it appeared on stopped is started elsewhere', async () => {
    const w = world();
    w.wanted = false;
    const { link, phase } = terminal(w);
    link.attach();

    w.wanted = true;
    link.wantedChanged();
    await settle();

    expect(w.renews).toEqual([true]);
    last().accept();
    expect(phase()).toBe('live');
  });

  it('is gone when the sandbox is, for good', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();

    last().shut(4410);
    await after(60_000);

    expect([phase(), w.renews.length]).toEqual(['gone', 1]);
  });

  it('asks for another ticket at once when one was refused, then slower', async () => {
    const w = world();
    const { link } = terminal(w);
    link.open();
    await settle();

    last().shut(4401);
    await settle();
    last().shut(4401);
    await settle();
    expect(w.renews.length).toBe(3);

    last().shut(4401);
    await settle();
    expect(w.renews.length).toBe(3);
    await after(500);
    expect(w.renews.length).toBe(4);
  });

  it('reconnects at once after falling too far behind', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();
    last().accept();
    await after(STEADY);

    last().shut(1013);
    await settle();

    expect([phase(), w.renews, FakeSocket.made.length]).toEqual(['reconnecting', [false, true], 2]);
  });

  it('ends with its shell, and a browser window opens a new page instead', async () => {
    const shell = world();
    const t = terminal(shell);
    t.link.open();
    await settle();
    last().accept();
    last().shut(1000);
    await after(60_000);
    expect([t.phase(), shell.renews.length]).toEqual(['ended', 1]);

    const page = world();
    const b = terminal(page, 'browser');
    b.link.open();
    await settle();
    last().accept();
    await after(STEADY);
    last().shut(1000);
    await settle();
    expect([b.phase(), page.renews]).toEqual(['reconnecting', [false, true]]);
  });

  it('shows why a viewer is refused, and does not ask again', async () => {
    const w = world();
    w.answers = [refusal(403, 'forbidden', 'You can see this sandbox, but opening its terminal needs permission to change it.')];
    const { link } = terminal(w);

    link.open();
    await after(60_000);

    expect(link.getState()).toEqual({ phase: 'refused', message: 'You can see this sandbox, but opening its terminal needs permission to change it.' });
    expect(w.renews.length).toBe(1);
  });

  it('shows why a sandbox could not be started', async () => {
    const w = world();
    w.answers = [refusal(409, 'conflict', 'Its saved state is gone.')];
    const { link } = terminal(w);

    link.open();
    await settle();

    expect(link.getState()).toEqual({ phase: 'stopped', message: 'Its saved state is gone.' });
  });

  it('waits for the page’s token to be renewed when the proxy refuses it', async () => {
    const w = world();
    w.answers = [refusal(401, 'unauthenticated', 'Sign in again'), ticket('T2')];
    const { link, phase } = terminal(w);

    link.open();
    await settle();
    expect([phase(), w.renews.length]).toEqual(['opening', 1]);

    w.renewToken('token-2');
    await settle();

    expect(w.tokens).toEqual(['Bearer token-1', 'Bearer token-2']);
    expect(last().protocols).toEqual(['gc', 'gc.ticket.T2']);
  });

  it('asks the person to sign in when no new token comes, or the new one is refused too', async () => {
    const w = world();
    w.answers = [refusal(401, 'unauthenticated', 'Sign in again')];
    const quiet = terminal(w);
    quiet.link.open();
    await after(TOKEN_WAIT - 1);
    expect(quiet.phase()).toBe('opening');
    await after(1);
    expect(quiet.phase()).toBe('signin');

    const again = terminal(w);
    again.link.open();
    await settle();
    w.renewToken('token-3');
    await settle();
    expect(again.phase()).toBe('signin');
  });

  it('drops an answer that comes back after it was closed or opened again', async () => {
    const w = world();
    const { link } = terminal(w);

    link.open();
    link.open();
    await settle();
    expect(FakeSocket.made.length).toBe(1);

    link.open();
    link.dispose();
    await settle();
    expect(FakeSocket.made.length).toBe(1);
    expect(last().closedWith).toBe(1000);
  });

  it('sends only while it is connected', async () => {
    const w = world();
    const { link } = terminal(w);
    link.open();
    await settle();

    link.send('early');
    last().accept();
    link.send('now');

    expect(last().sent).toEqual(['now']);
  });
});

describe('the Agents window on a machine with no agents daemon', () => {
  it('says the image has none once the machine has refused its handshake twice, and goes on asking without starting anything', async () => {
    const w = world();
    const { link, phase } = terminal(w, 'agents');
    link.open();
    await settle();

    // The machine's router answers the handshake with 502: a browser gives that no code of the proxy's.
    last().shut(1006);
    expect(phase()).toBe('opening');
    await after(500);
    last().shut(1006);
    expect(phase()).toBe('missing');

    // A daemon that was only late to come up is found on a later try.
    await after(10_000);
    expect(w.renews).toEqual([false, true, true]);
    last().accept();
    expect([phase(), link.connected]).toEqual(['live', true]);
  });

  it('says so at once when the proxy closes the socket to say it', async () => {
    const w = world();
    const { link, phase } = terminal(w, 'agents');
    link.open();
    await settle();

    last().shut(4404);

    expect(phase()).toBe('missing');
  });

  it('takes a drop of a connection that had opened for a drop, however often', async () => {
    const w = world();
    const { link, phase } = terminal(w, 'agents');
    link.open();
    await settle();
    for (let round = 0; round < 3; round += 1) {
      last().accept();
      last().shut(1006);
      expect(phase()).toBe('reconnecting');
      await after(10_000);
    }
  });

  it('takes a machine that does not answer, or a sandbox with none, for what it is', async () => {
    const w = world();
    const { link, phase } = terminal(w, 'agents');
    link.open();
    await settle();
    last().shut(4502);
    await after(500);
    last().shut(4502);
    await after(1000);
    last().shut(4409);

    expect(phase()).toBe('opening');
  });

  it('lets go when the sandbox is stopped under it', async () => {
    const w = world();
    const { link, phase } = terminal(w, 'agents');
    link.open();
    await settle();
    last().shut(4404);
    w.wanted = false;

    link.wantedChanged();
    await after(60_000);

    expect([phase(), w.renews]).toEqual(['stopped', [false]]);
  });

  it('leaves a terminal whose handshake is refused to come back as it always has', async () => {
    const w = world();
    const { link, phase } = terminal(w);
    link.open();
    await settle();
    last().shut(1006);
    await after(500);
    last().shut(1006);

    expect(phase()).toBe('opening');
  });
});

describe('an editor or preview window', () => {
  const frame = (w: World, path = '/') => {
    const link = new FrameLink(APP, w.io, path);
    return { link, phase: () => link.getFrame().phase, src: () => link.getFrame().src, serial: () => link.getFrame().serial };
  };
  const entered = (name: string, next: string) => `${APP}/__gc/enter?ticket=${name}&next=${encodeURIComponent(next)}`;

  it('goes in with its ticket and is live once the sandbox’s own page has loaded', async () => {
    const w = world();
    const { link, phase, src } = frame(w, '/?folder=/workspace');

    link.open();
    await settle();
    expect([phase(), src()]).toEqual(['opening', entered('T1', '/?folder=/workspace')]);

    link.loaded();
    await after(SETTLE);
    expect(phase()).toBe('live');
  });

  it('waits while nothing listens on the port, and shows the app when it answers', async () => {
    const w = world();
    const { link, phase } = frame(w);
    link.open();
    await settle();

    link.told('not_listening');
    link.loaded();              // the proxy's own page, loading as it speaks
    await after(SETTLE);
    expect(phase()).toBe('waiting');

    await after(2000);
    link.loaded();              // the page tried again, and this time it is the app
    await after(SETTLE);
    expect(phase()).toBe('live');
  });

  it('takes a page for the proxy’s own when it says so just after loading', async () => {
    const w = world();
    const { link, phase } = frame(w);
    link.open();
    await settle();

    link.loaded();
    await after(SETTLE - 1);
    link.told('not_listening');
    await after(SETTLE);

    expect(phase()).toBe('waiting');
  });

  it('says it is reconnecting while the machine does not answer', async () => {
    const w = world();
    const { link, phase } = frame(w);
    link.open();
    await settle();
    link.loaded();
    await after(SETTLE);

    link.told('unreachable');
    expect(phase()).toBe('reconnecting');
    await after(3000);
    link.loaded();
    await after(SETTLE);
    expect(phase()).toBe('live');
  });

  it('is stopped when the proxy’s page says so, until a person starts it', async () => {
    const w = world();
    const { link, phase, serial } = frame(w);
    link.open();
    await settle();
    w.wanted = false;

    link.told('stopped');
    await after(60_000);
    expect([phase(), w.renews, serial()]).toEqual(['stopped', [false], 1]);

    w.answers = [ticket('T2')];
    link.open();
    await settle();
    expect([phase(), w.renews, serial(), link.getFrame().src]).toEqual(['opening', [false, false], 2, entered('T2', '/')]);
  });

  it('is gone when the proxy’s page says so', async () => {
    const w = world();
    const { link, phase } = frame(w);
    link.open();
    await settle();

    link.told('gone');

    expect(phase()).toBe('gone');
  });

  it('goes in again, where it was, when its session has ended', async () => {
    const w = world();
    const { link, phase, serial, src } = frame(w);
    link.open();
    await settle();
    link.loaded();
    await after(SETTLE);
    link.go('/docs');
    await after(BLOCKED_WITHIN);
    w.answers = [ticket('T2')];

    link.told('expired');
    await settle();

    expect([phase(), w.renews, serial(), src()]).toEqual(['reconnecting', [false, true], 3, entered('T2', '/docs')]);
  });

  it('says the browser keeps no cookie when it is turned away twice just after going in', async () => {
    const w = world();
    const { link, phase } = frame(w);
    link.open();
    await settle();

    link.told('expired');
    await settle();
    expect(phase()).toBe('opening');
    link.told('expired');
    await after(60_000);

    expect([phase(), w.renews.length]).toEqual(['blocked', 2]);
  });

  it('renews its session in a frame nobody sees, and leaves the page alone', async () => {
    const w = world();
    const { link, phase, serial } = frame(w);
    link.open();
    await settle();
    link.loaded();
    await after(SETTLE);
    w.answers = [ticket('T2'), ticket('T3')];

    await after(3600 * 750);

    expect([w.renews, phase(), serial()]).toEqual([[false, true], 'live', 1]);
    expect(link.getFrame().renewSrc).toBe(entered('T2', '/__gc/ok'));

    await after(3600 * 750);
    expect(link.getFrame().renewSrc).toBe(entered('T3', '/__gc/ok'));
  });

  it('never renews its way into starting a stopped sandbox', async () => {
    const w = world();
    const { link, phase } = frame(w);
    link.open();
    await settle();
    link.loaded();
    await after(SETTLE);
    w.answers = [refusal(409, 'stopped', 'The sandbox is stopped. Start it to carry on where it was left.')];

    await after(3600 * 750);

    expect([phase(), w.renews]).toEqual(['stopped', [false, true]]);
    expect(link.getFrame().renewSrc).toBeNull();
  });

  it('loses the window when access was taken away', async () => {
    const w = world();
    const { link } = frame(w);
    link.open();
    await settle();
    link.loaded();
    await after(SETTLE);
    w.answers = [refusal(404, 'not_found', 'There is no sandbox here that you can open.')];

    await after(3600 * 750);

    expect(link.getFrame()).toMatchObject({ phase: 'refused', message: 'There is no sandbox here that you can open.' });
  });

  it('renews nothing for a window that is not live', async () => {
    const w = world();
    const { link } = frame(w);
    link.open();
    await settle();
    link.told('not_listening');

    await after(3600 * 750);

    expect(w.renews).toEqual([false]);
  });

  it('lets go when the sandbox is stopped under it, and loads its page again when anyone starts it', async () => {
    const w = world();
    const { link, phase, serial } = frame(w);
    link.open();
    await settle();
    link.loaded();
    await after(SETTLE);

    w.wanted = false;
    link.wantedChanged();
    expect(phase()).toBe('stopped');

    w.wanted = true;
    w.answers = [ticket('T2')];
    link.wantedChanged();
    await settle();

    expect([phase(), w.renews, serial(), link.getFrame().src]).toEqual(['reconnecting', [false, true], 2, entered('T2', '/')]);
  });

  it('loads nothing when it appears on a stopped sandbox', async () => {
    const w = world();
    w.wanted = false;
    const link = new FrameLink(APP, w.io, '/');

    link.attach();
    await after(60_000);

    expect(link.getFrame()).toMatchObject({ phase: 'stopped', src: null });
    expect(w.renews).toEqual([]);
  });

  it('shows another path of the same host', async () => {
    const w = world();
    const { link, serial, src } = frame(w);
    link.open();
    await settle();

    link.go('/settings?tab=2');

    expect([serial(), src()]).toEqual([2, `${APP}/settings?tab=2`]);
  });

  it('hears only its own window’s proxy pages', () => {
    const says = (origin: string, data: unknown) => proxyPageOf({ origin, data }, APP);

    expect(says(APP, { source: 'gc-sandbox', state: 'stopped' })).toBe('stopped');
    expect(says('https://evil.example', { source: 'gc-sandbox', state: 'stopped' })).toBeNull();
    expect(says(APP, { source: 'gc-sandbox', state: 'reboot' })).toBeNull();
    expect(says(APP, { source: 'someone-else', state: 'stopped' })).toBeNull();
    expect(says(APP, 'stopped')).toBeNull();
    expect(says(APP, null)).toBeNull();
  });
});
