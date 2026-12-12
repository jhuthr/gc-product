import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import * as kernel from '@graphcore/react-kernel';
import { useAuth } from '@graphcore/react-kernel';

import { BridgeError, SESSION_ENDED } from './bridge';

export interface Token {
  token: string;
  /** Seconds since the epoch. */
  expires_at: number;
}

/**
 * A token closer to expiry than this is renewed before a window is handed it:
 * the kernel's `SESSION_RENEW_BEFORE_SECONDS`, when the page renews its own.
 * A window asks a minute before its token expires, so by then it is due.
 */
export const FRESH_FOR_SECONDS = 90;
/** A window is answered within this: the kernel's `HOST_TOKEN_WAIT_MS`, under the 20 s a window waits. */
export const HOST_TOKEN_WAIT_MS = 15_000;

/**
 * The kernel's on-demand renewal, shared by every caller (from @graphcore/react
 * 0.9.1). Without it the page waits for its own scheduled renewal, which runs
 * late in a hidden tab.
 */
const refreshSession = (kernel as unknown as { refreshSession?: () => Promise<string> }).refreshSession;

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

const sessionEnded = () => new BridgeError(SESSION_ENDED, 'Your session ended. Sign in again in the workspace.');

function withinWait<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The workspace could not renew its session in time')), HOST_TOKEN_WAIT_MS);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

export interface Tokens {
  /**
   * A token for a window on `backendId`: this page's own for the home
   * deployment, a delegated one for a connection. `renewing` renews this
   * page's token first when it is about to expire; a handshake cannot wait.
   * Rejects with `SESSION_ENDED` when the session is over.
   */
  forWindow: (backendId: string, home: boolean, renewing?: boolean) => Promise<Token>;
}

const TokensContext = createContext<Tokens | null>(null);

/**
 * Hands windows their tokens. The home deployment's is the one this page
 * holds and renews; a window asking when it is due has it renewed then.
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
      if (renewing && current.current && !fresh(current.current)) {
        if (refreshSession) {
          try {
            return await withinWait(refreshSession());
          } catch (error) {
            if (error instanceof Error && error.name === 'SessionEndedError') throw sessionEnded();
            throw error;
          }
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, HOST_TOKEN_WAIT_MS);
          waiting.current.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      if (!current.current) throw sessionEnded();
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
