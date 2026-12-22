import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { entityIdFromPath, useCatalog, useEntity, useWebSocketConsumer, type Catalog, type CatalogEntry, type Entity } from '@graphcore/react-kernel';

export const WORKSPACE = 'workspace.Workspace';
export const WINDOW = 'workspace.Window';
/** The workspace assistant's name, as people say it. */
export const ASSISTANT_NAME = 'Kai';
/** How Kai's chat looks, in the panel and in Agents windows: the workspace already says what is open. */
export const ASSISTANT_CHAT = { parts: { context: false } } as const;

export type WorkspaceEntity = Entity & {
  name: string;
  apps: string[] | null;
  shortcuts: Array<{ address: string; label?: string }>;
  focused_window_id: string | null;
  /** Every window offers the agent mirror. Missing on a workspace stored before it existed. */
  agent_mirror?: boolean;
};

export type WindowEntity = Entity & {
  /** The deployment the window is on, and the path there. */
  backend_id: string;
  path: string;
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

export interface AppEntry {
  address: string;
  label: string;
  icon: string | null;
  /** The connection's handle; null on the home deployment. */
  handle: string | null;
  appId: string | null;
}

/** Every catalog entry, home first, each named with its connection's handle. */
export function catalogEntries(catalog: Catalog | null): AppEntry[] {
  if (!catalog) return [];
  const home = new Set(catalog.deployments.filter((d) => d.home).map((d) => d.backend_id));
  return catalog.entries
    .map((e) => entryOf(e, home))
    .sort((a, b) => Number(a.handle !== null) - Number(b.handle !== null));
}

const entryOf = (e: CatalogEntry, home: Set<string>): AppEntry =>
  ({ address: e.address, label: e.label, icon: e.icon, handle: home.has(e.backend_id) ? null : e.handle, appId: e.app_id });

/**
 * The id of the app a page belongs to, or null when gc cannot tell. An
 * entity's page belongs to the app that declares the entity's type
 * (`tracks.WorkItem` is Tracks'), given as `typeId` once it has loaded; any
 * other page to the app whose declared route is the longest prefix of its
 * path, whatever query or fragment the address has.
 */
export function appIdOf(address: string, typeId: string | null, routes: Array<{ route: string; app_id: string | null }>): string | null {
  // A window's address carries its page's query and fragment (`/sandbox?tab=shared`); a route is a path.
  const path = address.replace(/[?#].*$/, '');
  if (entityIdFromPath(path)) return typeId ? typeId.split('.')[0] : null;
  const route = routes
    .filter((e) => path === e.route || path.startsWith(`${e.route.replace(/\/$/, '')}/`))
    .sort((a, b) => b.route.length - a.route.length)[0];
  return route?.app_id ?? null;
}

/** The app a window shows, as its catalog entry; an entity's type is read only on the home deployment. */
export function useWindowApp(win: WindowEntity | null): AppEntry | null {
  const { catalog, home } = useShell();
  const entityId = win && home && win.backend_id === home ? entityIdFromPath(win.path.replace(/[?#].*$/, '')) : null;
  const typeId = useEntity(entityId)?.entity_type_id ?? null;
  return useMemo(() => {
    if (!win || !catalog) return null;
    const onBackend = catalog.entries.filter((e) => e.backend_id === win.backend_id);
    const appId = appIdOf(win.path, typeId, onBackend);
    const entry = appId ? onBackend.find((e) => e.app_id === appId) : undefined;
    return entry ? entryOf(entry, new Set(catalog.deployments.filter((d) => d.home).map((d) => d.backend_id))) : null;
  }, [win, catalog, typeId]);
}

/** The entries a workspace shows, in its order; null shows the home deployment's. An address with no entry is left out. */
export function shownApps(catalog: Catalog | null, workspace: WorkspaceEntity): AppEntry[] {
  const entries = catalogEntries(catalog);
  if (workspace.apps == null) return entries.filter((e) => e.handle === null);
  return workspace.apps.map((address) => entries.find((e) => e.address === address)).filter((e): e is AppEntry => !!e);
}

/** Each app's hue, by app id (docs/APP_STYLING.md, App hues). */
export const APP_HUES: Record<string, string> = {
  stacks: 'ember',
  diagrams: 'lagoon',
  sandbox: 'moss',
  tracks: 'cobalt',
};

/** Each hue's tile. Whole class names, so Tailwind finds them. */
const HUE_TILES: Record<string, string> = {
  ember: 'bg-app-ember text-on-app',
  moss: 'bg-app-moss text-on-app',
  lagoon: 'bg-app-lagoon text-on-app',
  cobalt: 'bg-app-cobalt text-on-app',
  none: 'bg-app-none text-on-app',
};

/** The hue an app wears, `none` when it has none. An app on a connection takes none: hues are this deployment's. */
export const hueOf = (entry: AppEntry | null) => (entry && !entry.handle ? APP_HUES[entry.appId ?? ''] : null) ?? 'none';

/** The hue's CSS color, for gc's chrome. */
export const hueColorOf = (entry: AppEntry | null) => `var(--color-app-${hueOf(entry)})`;

/** An app's hue as a tile's classes. */
export const hueTileOf = (entry: AppEntry) => HUE_TILES[hueOf(entry)];

export const labelOf = (entry: AppEntry) => (entry.handle ? `${entry.label} · ${entry.handle}` : entry.label);
