import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useCatalog, useWebSocketConsumer, type Catalog, type Entity } from '@graphcore/react-kernel';

export const WORKSPACE = 'workspace.Workspace';
export const WINDOW = 'workspace.Window';

export type WorkspaceEntity = Entity & {
  name: string;
  apps: string[] | null;
  shortcuts: Array<{ address: string; label?: string }>;
  focused_window_id: string | null;
};

export type WindowEntity = Entity & {
  address: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  z: number;
};

type StrategyPayload = { strategy_name: string; target_entity_id: string | null; param_config: Record<string, unknown> };
export type Run = <T = Record<string, unknown>>(payload: StrategyPayload) => Promise<T>;

/** Runs a strategy and answers its return value; a refusal rejects. */
export function useRun(): Run {
  const { sendStrategyRequest } = useWebSocketConsumer();
  return useCallback(
    async <T,>(payload: StrategyPayload) => ((await sendStrategyRequest(payload, { awaitResponse: true })) ?? {}) as T,
    [sendStrategyRequest],
  );
}

interface Shell {
  catalog: Catalog | null;
  /** The home deployment's backend id, once the catalog has loaded. */
  home: string | null;
  run: Run;
}

const ShellContext = createContext<Shell | null>(null);

/** What every window of the page shares: one catalog read, one strategy runner. */
export function ShellProvider({ children }: { children: ReactNode }) {
  const catalog = useCatalog();
  const run = useRun();
  const home = catalog?.deployments.find((d) => d.home)?.backend_id ?? null;
  const shell = useMemo(() => ({ catalog, home, run }), [catalog, home, run]);
  return <ShellContext.Provider value={shell}>{children}</ShellContext.Provider>;
}

export function useShell(): Shell {
  const shell = useContext(ShellContext);
  if (!shell) throw new Error('useShell needs a ShellProvider');
  return shell;
}

/** A failure to show, cleared after a few seconds. */
export function useFlash(): [string | null, (message: string) => void] {
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    if (!message) return undefined;
    const timer = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [message]);
  return [message, setMessage];
}

export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
