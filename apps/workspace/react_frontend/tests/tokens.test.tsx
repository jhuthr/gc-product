import { act, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let token: string | null = null;
  return {
    get token() { return token; },
    set(next: string | null) { token = next; listeners.forEach((l) => l()); },
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
  };
});

// A kernel without on-demand renewal (before @graphcore/react 0.9.1): the page waits for its own.
vi.mock('@graphcore/react-kernel', () => ({
  useAuth: () => ({ token: useSyncExternalStore(auth.subscribe, () => auth.token) }),
  refreshSession: undefined,
}));

import { expiryOf, TokenSource, useTokens, type Tokens } from '../tokens';

const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;
const expiringIn = (seconds: number, id: string) => jwt({ exp: Math.floor(Date.now() / 1000) + seconds, jti: id });

describe('a token’s expiry', () => {
  it('is read from the token', () => {
    expect(expiryOf(jwt({ exp: 1700000300 }))).toBe(1700000300);
  });

  it('is zero for something that is not a token', () => {
    expect(expiryOf('opaque')).toBe(0);
    expect(expiryOf(jwt({ sub: 'x' }))).toBe(0);
  });
});

describe('a home window asking near expiry', () => {
  afterEach(() => auth.set(null));

  function tokenSource(): Tokens {
    let tokens: Tokens | null = null;
    const Grab = () => { tokens = useTokens(); return null; };
    render(<TokenSource><Grab /></TokenSource>);
    return tokens!;
  }

  it('is handed the page’s renewed token, however short its life', async () => {
    auth.set(expiringIn(30, 'old'));
    const tokens = tokenSource();

    const asked = tokens.forWindow('home000001', true);
    const renewed = expiringIn(60, 'new');
    await act(async () => auth.set(renewed));

    await expect(asked).resolves.toEqual({ token: renewed, expires_at: expiryOf(renewed) });
  });

  it('is handed a fresh token at once', async () => {
    const fresh = expiringIn(300, 'fresh');
    auth.set(fresh);
    const tokens = tokenSource();

    await expect(tokens.forWindow('home000001', true)).resolves.toEqual({ token: fresh, expires_at: expiryOf(fresh) });
  });
});
