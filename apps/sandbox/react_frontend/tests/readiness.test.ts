import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { READY_WITHIN, ReadyCheck, readAnswer, readyBackoff, type ReadyIO } from '../windows/readiness';

const ORIGIN = 'https://terminal-abcdefgh0123.sbx.example';
const ALL = { terminal: true, browser: true, editor: true };

/** The proxy's answers to `/__gc/ready`, one per ask; the last is given again once they run out. */
function proxyAnswering(...answers: ({ status: number; body?: unknown } | 'down')[]) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    asked.push({ url: String(url), init: init ?? {} });
    const answer = answers.length > 1 ? answers.shift()! : answers[0];
    if (answer === 'down') throw new TypeError('Failed to fetch');
    return { status: answer.status, json: async () => answer.body ?? null } as Response;
  });
  return { fetch, asked };
}

let token: string | null;
const io = (fetch: ReadyIO['fetch']): ReadyIO => ({
  fetch, token: () => token,
  setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: (handle) => clearTimeout(handle as number), now: () => Date.now(),
});
const tick = async (ms = 0) => { await vi.advanceTimersByTimeAsync(ms); };

beforeEach(() => {
  vi.useFakeTimers();
  token = 'token-1';
});
afterEach(() => { vi.useRealTimers(); });

describe('what the proxy says', () => {
  it('is ready only when it says so plainly', () => {
    expect(readAnswer(200, { state: 'ready', daemons: ALL })).toEqual({ kind: 'ready', daemons: ALL });
    expect(readAnswer(200, { state: 'starting', daemons: { terminal: true, browser: false } }))
      .toEqual({ kind: 'not-yet', daemons: { terminal: true, browser: false } });
    expect(readAnswer(200, { state: 'stopped', daemons: {} })).toEqual({ kind: 'not-yet', daemons: {} });
    expect(readAnswer(502, null)).toEqual({ kind: 'not-yet', daemons: {} });
    expect(readAnswer(401, { code: 'unauthenticated' })).toEqual({ kind: 'not-yet', daemons: {} });
  });

  it('leaves a viewer it will not tell to the windows, which say why themselves', () => {
    expect(readAnswer(403, {})).toEqual({ kind: 'refused' });
    expect(readAnswer(404, {})).toEqual({ kind: 'refused' });
  });

  it('keeps only the daemons the page waits for, and only what it said of them', () => {
    expect(readAnswer(200, { state: 'starting', daemons: { terminal: 'yes', docker: true, editor: false } }))
      .toEqual({ kind: 'not-yet', daemons: { editor: false } });
  });
});

describe('waiting for a sandbox’s windows', () => {
  it('asks the proxy as the viewer, and is ready when its terminal, browser and editor answer', async () => {
    const proxy = proxyAnswering({ status: 200, body: { state: 'ready', daemons: ALL } });
    const check = new ReadyCheck(ORIGIN, io(proxy.fetch));

    check.start();
    await tick();

    expect(check.getState()).toEqual({ phase: 'ready', daemons: ALL });
    expect(proxy.asked).toHaveLength(1);
    expect(proxy.asked[0].url).toBe(`${ORIGIN}/__gc/ready`);
    expect(proxy.asked[0].init).toMatchObject({
      method: 'POST', headers: { Authorization: 'Bearer token-1' }, credentials: 'omit', cache: 'no-store',
    });
  });

  it('asks again a little later each time, and says which windows answer meanwhile', async () => {
    const proxy = proxyAnswering(
      { status: 200, body: { state: 'starting', daemons: {} } },
      { status: 200, body: { state: 'starting', daemons: { terminal: true, browser: false, editor: true } } },
      'down',
      { status: 200, body: { state: 'ready', daemons: ALL } },
    );
    const check = new ReadyCheck(ORIGIN, io(proxy.fetch));
    const seen: unknown[] = [];
    check.subscribe(() => seen.push(check.getState()));

    check.start();
    await tick();
    expect(proxy.asked).toHaveLength(1);
    await tick(readyBackoff(0));
    expect(proxy.asked).toHaveLength(2);
    expect(check.getState()).toEqual({ phase: 'checking', daemons: { terminal: true, browser: false, editor: true } });
    await tick(readyBackoff(1) - 1);
    expect(proxy.asked).toHaveLength(2);
    await tick(1);
    expect(proxy.asked).toHaveLength(3);
    await tick(readyBackoff(2));

    expect(check.getState().phase).toBe('ready');
    expect(seen.at(-1)).toEqual({ phase: 'ready', daemons: ALL });
  });

  it('never asks more often than its backoff allows, and at most every three seconds once it has waited a while', () => {
    expect([0, 1, 2, 3, 4, 5, 20].map(readyBackoff)).toEqual([250, 500, 1000, 2000, 3000, 3000, 3000]);
  });

  it('stalls when it does not answer in time, and starts over when asked to', async () => {
    const proxy = proxyAnswering({ status: 200, body: { state: 'starting', daemons: { terminal: true } } });
    const check = new ReadyCheck(ORIGIN, io(proxy.fetch));

    check.start();
    await tick(READY_WITHIN + 5_000);

    expect(check.getState()).toEqual({ phase: 'stalled', daemons: { terminal: true } });
    const asked = proxy.asked.length;
    // Bounded: about one ask every three seconds, after the first few.
    expect(asked).toBeLessThan(READY_WITHIN / 3_000 + 8);
    await tick(60_000);
    expect(proxy.asked).toHaveLength(asked);

    check.start();
    expect(check.getState().phase).toBe('checking');
    await tick();
    expect(proxy.asked).toHaveLength(asked + 1);
  });

  it('waits for a token without asking the proxy', async () => {
    token = null;
    const proxy = proxyAnswering({ status: 200, body: { state: 'ready', daemons: ALL } });
    const check = new ReadyCheck(ORIGIN, io(proxy.fetch));

    check.start();
    await tick(1_000);
    expect(proxy.asked).toHaveLength(0);
    expect(check.getState().phase).toBe('checking');

    token = 'token-2';
    await tick(readyBackoff(5));
    expect(check.getState().phase).toBe('ready');
  });

  it('shows the windows to a viewer the proxy will not tell, so they say why', async () => {
    const check = new ReadyCheck(ORIGIN, io(proxyAnswering({ status: 403, body: { code: 'forbidden' } }).fetch));

    check.start();
    await tick();

    expect(check.getState().phase).toBe('ready');
  });

  it('stops asking once it is gone from the page, and drops an answer that comes back after', async () => {
    let answer!: (response: Response) => void;
    const fetch = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));
    const check = new ReadyCheck(ORIGIN, io(fetch));
    const told = vi.fn();
    check.subscribe(told);

    check.start();
    check.dispose();
    answer({ status: 200, json: async () => ({ state: 'ready', daemons: ALL }) } as Response);
    await tick(10_000);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(told).not.toHaveBeenCalled();
    expect(check.getState().phase).toBe('checking');
  });
});
