import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { useAuth } from '@graphcore/react-kernel';

export interface Token {
  token: string;
  /** Seconds since the epoch. */
  expires_at: number;
}

/** A framed app asks again a minute before expiry; a token closer than this is waited on. */
const FRESH_FOR_SECONDS = 90;
const WAIT_FOR_RENEWAL_MS = 20_000;

const API_URL = import.meta.env.VITE_API_URL ?? window.location.origin;

export function expiryOf(token: string): number {
  try {
    const payload = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const exp = JSON.parse(atob(payload)).exp;
    return typeof exp === 'number' ? exp : 0;
  } catch {
    return 0;
  }
}

const fresh = (token: string | null) => !!token && expiryOf(token) - Date.now() / 1000 > FRESH_FOR_SECONDS;

export interface Tokens {
  /**
   * A token for a window on `backendId`: this page's own for the home
   * deployment, a delegated one for a connection. `renewing` waits for this
   * page's renewal when its token is about to expire; a handshake cannot wait.
   */
  forWindow: (backendId: string, home: boolean, renewing?: boolean) => Promise<Token>;
}

const TokensContext = createContext<Tokens | null>(null);

/**
 * Hands windows their tokens. The home deployment's is the one this page
 * holds and renews; a window asking just before renewal waits for the new one.
 */
export function TokenSource({ children }: { children: ReactNode }) {
  const { token } = useAuth();
  const current = useRef<string | null>(token);
  const waiting = useRef<Array<() => void>>([]);

  // Any new token is the renewal a window waits on, however short its life.
  useEffect(() => {
    if (token === current.current) return;
    current.current = token;
    waiting.current.splice(0).forEach((wake) => wake());
  }, [token]);

  const tokens = useMemo<Tokens>(() => {
    const own = async (renewing: boolean): Promise<string> => {
      if (renewing && !fresh(current.current)) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, WAIT_FOR_RENEWAL_MS);
          waiting.current.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      if (!current.current) throw new Error('Not signed in');
      return current.current;
    };
    return {
      forWindow: async (backendId, home, renewing = true) => {
        const mine = await own(renewing);
        if (home) return { token: mine, expires_at: expiryOf(mine) };
        const response = await fetch(`${API_URL}/graphcore/api/connections/${encodeURIComponent(backendId)}/token/`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${mine}` },
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error || `The connection refused a token (${response.status})`);
        return body as Token;
      },
    };
  }, []);

  return <TokensContext.Provider value={tokens}>{children}</TokensContext.Provider>;
}

export function useTokens(): Tokens {
  const tokens = useContext(TokensContext);
  if (!tokens) throw new Error('useTokens needs a TokenSource');
  return tokens;
}
