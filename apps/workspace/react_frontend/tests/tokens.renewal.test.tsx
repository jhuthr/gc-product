import { render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let token: string | null = null;
  return {
    get token() { return token; },
    set(next: string | null) { token = next; listeners.forEach((l) => l()); },
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
  };
});
// A plain function, not a spy: a spy watching the promise it returns reports its rejection as unhandled.
const renewal = vi.hoisted(() => ({ calls: 0, next: (): Promise<string> => Promise.reject(new Error('unset')) }));

vi.mock('@graphcore/react-kernel', () => ({
  useAuth: () => ({ token: useSyncExternalStore(auth.subscribe, () => auth.token) }),
  refreshSession: () => { renewal.calls += 1; return renewal.next(); },
}));

import { SESSION_ENDED } from '../bridge';
import { FRESH_FOR_SECONDS, HOST_TOKEN_WAIT_MS, TokenSource, useTokens, expiryOf, type Tokens } from '../tokens';

const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;
const expiringIn = (seconds: number, id: string) => jwt({ exp: Math.floor(Date.now() / 1000) + seconds, jti: id });

/** The window asks a minute before its token expires, and waits this long for an answer (the kernel's values). */
const WINDOW_RENEW_BEFORE_SECONDS = 60;
const WINDOW_WAITS_MS = 20_000;

function tokenSource(): Tokens {
  let tokens: Tokens | null = null;
  const Grab = () => { tokens = useTokens(); return null; };
  render(<TokenSource><Grab /></TokenSource>);
  return tokens!;
}

class SessionEndedError extends Error {
  constructor() { super('Your session ended. Sign in again.'); this.name = 'SessionEndedError'; }
}

describe('a window asking when the page’s token is due', () => {
  beforeEach(() => { renewal.calls = 0; });
  afterEach(() => { auth.set(null); vi.useRealTimers(); });

  it('has the page renew at once instead of waiting for its scheduled renewal', async () => {
    auth.set(expiringIn(WINDOW_RENEW_BEFORE_SECONDS, 'old'));
    const renewed = expiringIn(300, 'new');
    renewal.next = async () => renewed;
    const tokens = tokenSource();

    await expect(tokens.forWindow('home000001', true)).resolves.toEqual({ token: renewed, expires_at: expiryOf(renewed) });
    expect(renewal.calls).toBe(1);
  });

  it('is handed a fresh token without a renewal', async () => {
    const current = expiringIn(300, 'fresh');
    auth.set(current);
    const tokens = tokenSource();

    await expect(tokens.forWindow('home000001', true)).resolves.toEqual({ token: current, expires_at: expiryOf(current) });
    expect(renewal.calls).toBe(0);
  });

  it('asks a connection for a token with the renewed one', async () => {
    auth.set(expiringIn(30, 'old'));
    const renewed = expiringIn(300, 'new');
    renewal.next = async () => renewed;
    const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token: 'delegated', expires_at: 1 }) });
    vi.stubGlobal('fetch', fetch);
    try {
      const tokens = tokenSource();
      await expect(tokens.forWindow('conn000001', false)).resolves.toEqual({ token: 'delegated', expires_at: 1 });
      expect(fetch.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${renewed}`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is told the session ended when the issuer refuses the renewal', async () => {
    auth.set(expiringIn(30, 'old'));
    renewal.next = async () => { throw new SessionEndedError(); };
    const tokens = tokenSource();

    await expect(tokens.forWindow('home000001', true)).rejects.toMatchObject({ code: SESSION_ENDED });
  });

  it('is told the session ended when the page is signed out', async () => {
    const tokens = tokenSource();
    await expect(tokens.forWindow('home000001', true)).rejects.toMatchObject({ code: SESSION_ENDED });
  });

  it('gets a plain failure, to ask again, when the issuer cannot be reached', async () => {
    auth.set(expiringIn(30, 'old'));
    renewal.next = async () => { throw new TypeError('Failed to fetch'); };
    const tokens = tokenSource();

    const failure = await tokens.forWindow('home000001', true).catch((error) => error);
    expect(failure).toBeInstanceOf(TypeError);
    expect(failure.code).toBeUndefined();
  });

  it('is answered within the host’s wait even when the renewal hangs', async () => {
    auth.set(expiringIn(30, 'old'));
    renewal.next = () => new Promise(() => {});
    const tokens = tokenSource();
    vi.useFakeTimers();

    const asked = tokens.forWindow('home000001', true).catch((error) => error);
    await vi.advanceTimersByTimeAsync(HOST_TOKEN_WAIT_MS);
    expect(await asked).toMatchObject({ message: expect.stringMatching(/in time/) });
  });
});

describe('the host’s thresholds', () => {
  it('answer a window before it gives up waiting', () => {
    expect(HOST_TOKEN_WAIT_MS).toBeLessThan(WINDOW_WAITS_MS);
  });

  it('count a token as due by the time a window asks for a new one', () => {
    expect(FRESH_FOR_SECONDS).toBeGreaterThan(WINDOW_RENEW_BEFORE_SECONDS);
  });
});
