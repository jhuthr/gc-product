// What the view tests stand on: a fake of `@graphcore/react-kernel` and of `react-router-dom`, the entities a
// view reads, and what a person does on a page. A test file takes the fakes with
//
//   vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
//   vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);
//
// and puts the world back after each test with `afterEach(reset)`.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useState, useSyncExternalStore, type AnchorHTMLAttributes, type ReactElement, type ReactNode } from 'react';
import { vi } from 'vitest';

import type { EnvironmentEntity, RunEntity, SandboxEntity, Options, SecretEntity } from '../model';

// jsdom has no modal dialogs: an open one is in the accessibility tree, which is all a test asks of it.
if (typeof HTMLDialogElement !== 'undefined') {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute('open'); };
}

// --- who and where -------------------------------------------------------------

export const BACKEND = '0123456789';
const id = (local: string) => `gc://${BACKEND}/${local}`;

export const ME = id('me0000000001');
export const SOMEONE = id('them00000001');
export const DEPLOYMENT = id('dep000000001');
export const SANDBOX_ID = id('sbx000000001');
export const OTHER_SANDBOX_ID = id('sbx000000002');
export const RUN_ID = id('cmd000000001');
export const SECRET_ID = id('key000000001');
export const ENVIRONMENT_ID = id('env000000001');
export const TOKEN = 'token-1';

/** The last segment of an entity id, as a window's host carries it. */
export const localOf = (entityId: string): string => entityId.split('/').pop() ?? '';

// --- the fake kernel -----------------------------------------------------------

/** A strategy request as it goes over the wire: what was not given is left out. */
export interface Sent { strategy_name: string; target_entity_id: string | null; param_config: Record<string, unknown> }

class StrategyError extends Error {
  readonly code?: string;
  readonly details?: Record<string, unknown>;

  constructor(message: string, options: { code?: string | null; details?: Record<string, unknown> | null } = {}) {
    super(message);
    this.name = 'StrategyError';
    this.code = options.code ?? undefined;
    this.details = options.details ?? undefined;
  }
}

/** What a deployment with one image and two sizes offers (the backend's `ListOptions`). */
export const OPTIONS: Options = {
  images: [{ name: 'standard' }],
  sizes: [
    { name: 'standard', vcpu: 4, memory_gib: 4, disk_gib: 20 },
    { name: 'large', vcpu: 4, memory_gib: 8, disk_gib: 40 },
  ],
  default_image: 'standard',
  default_size: 'standard',
  providers: ['fake'],
  stop_after: { minimum: 10, maximum: 1440, default: 10 },
  keep_saved_for: { minimum: 1, maximum: 30, default: 14 },
  max_ports: 20,
};

const entities = new Map<string, any>();
const granted = new Set<string>();
const loading = new Set<string>();
const listeners = new Set<() => void>();
const answers = new Map<string, (request: Sent) => unknown>();
let version = 0;

const changed = () => {
  version += 1;
  listeners.forEach((listener) => listener());
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** The world a view is shown in, for a test to set up and to read back. */
export const kernel = {
  /** Every strategy request sent, in order. */
  sent: [] as Sent[],
  host: { hosted: false, open: vi.fn(async (_address: string): Promise<void> => undefined) },
  auth: { token: TOKEN as string | null, principalEntityId: ME, login: vi.fn(async (): Promise<void> => undefined) },
  /** Whether the viewer is an administrator of the deployment. */
  admin: false,
  deploymentId: DEPLOYMENT as string | null,

  /** Adds entities, or replaces the ones with the same ids, as a save from the server would. */
  put(...given: { entity_id: string }[]) {
    given.forEach((entity) => entities.set(entity.entity_id, entity));
    changed();
  },

  /** Whether lists of this type are still on their first load: they answer nothing until they are not. */
  load(typeId: string, still: boolean) {
    if (still) loading.add(typeId); else loading.delete(typeId);
    changed();
  },

  /** Marks entities as shared with the viewer by someone else. */
  share(...ids: string[]) {
    ids.forEach((each) => granted.add(each));
    changed();
  },

  /** The requests sent for one strategy. */
  sentOf(name: string): Sent[] {
    return kernel.sent.filter((request) => request.strategy_name === name);
  },

  /** What a strategy answers from now on: its `ret_val`, or what a function makes of the request. */
  answer(name: string, value: unknown) {
    answers.set(name, typeof value === 'function' ? value as (request: Sent) => unknown : () => value);
  },

  /** A strategy is refused from now on, with the kernel's code and words. */
  refuse(name: string, code: string, message: string) {
    answers.set(name, () => new StrategyError(message, { code }));
  },

  /** A strategy's answer is kept back until the test gives it, so what a view shows meanwhile can be seen. */
  hold(name: string) {
    let give!: (outcome: unknown) => void;
    const outcome = new Promise<unknown>((resolve) => { give = resolve; });
    answers.set(name, () => outcome);
    return {
      answer: async (value: unknown = {}) => { give(value); await settle(); },
      refuse: async (code: string, message: string) => { give(new StrategyError(message, { code })); await settle(); },
    };
  },
};

export const router = {
  navigate: vi.fn(),
  /** The page's query string, as `useSearchParams` reads it: `?port=3000`. */
  search: '',
};

const send = async (request: Sent, options?: { awaitResponse?: boolean }): Promise<unknown> => {
  const wire = JSON.parse(JSON.stringify(request)) as Partial<Sent>;
  const sent: Sent = {
    strategy_name: String(wire.strategy_name), target_entity_id: wire.target_entity_id ?? null, param_config: wire.param_config ?? {},
  };
  kernel.sent.push(sent);
  // Without `awaitResponse` the kernel's `send` does not wait for the run, and has nothing to give back.
  if (!options?.awaitResponse) return undefined;
  const outcome = await answers.get(sent.strategy_name)?.(sent);
  if (outcome instanceof Error) throw outcome;
  return outcome ?? {};
};

interface Query { typeIds: string[]; parentId?: string | null; where?: unknown; grantedToMe?: boolean }

/** The one predicate the app uses. Another one is a change to the views that this fake has to learn. */
function holds(where: unknown, entity: Record<string, unknown>): boolean {
  const equal = (where as { equal?: { field: string; value: unknown } }).equal;
  if (!equal) throw new Error(`The fake kernel does not know the predicate ${JSON.stringify(where)}`);
  return entity[equal.field] === equal.value;
}

const matching = (query: Query): string[] => [...entities.values()]
  .filter((entity) => !entity.deleted && !entity.forbidden)
  .filter((entity) => query.typeIds.includes(entity.entity_type_id))
  .filter((entity) => query.parentId == null || entity.parent_id === query.parentId)
  .filter((entity) => !query.where || holds(query.where, entity))
  .filter((entity) => !query.grantedToMe || granted.has(entity.entity_id))
  .map((entity) => entity.entity_id);

function useEntity(entityId: string | null | undefined) {
  return useSyncExternalStore(subscribe, () => (entityId ? entities.get(entityId) ?? null : null));
}

function useEntities(ids: string[]) {
  const now = useSyncExternalStore(subscribe, () => version);
  const key = ids.join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ids.map((each) => entities.get(each)).filter(Boolean), [now, key]);
}

function useEntityQuery(query: Query) {
  const waits = useSyncExternalStore(subscribe, () => query.typeIds.some((each) => loading.has(each)));
  const key = useSyncExternalStore(subscribe, () => (waits ? '' : matching(query).join('\n')));
  const ids = useMemo(() => (key ? key.split('\n') : []), [key]);
  return { ids, hasMore: false, loading: waits, refreshing: false, loadMore: () => undefined, refresh: () => undefined };
}

function useViewState<S extends Record<string, unknown>>(defaults: S) {
  const [state, setState] = useState(defaults);
  const update = async (patch: Partial<S>) => {
    setState((now) => ({ ...now, ...patch }));
    return undefined;
  };
  return [state, update] as const;
}

/** A link that opens through the host, as the kernel's does: a click never leaves the page. */
function OpenLink({ to, onClick, ...rest }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) {
  return (
    <a href={to} {...rest}
      onClick={(event) => {
        onClick?.(event);
        event.preventDefault();
        void kernel.host.open(to);
      }} />
  );
}

/** What `@graphcore/react-kernel` is to the sandbox's views. A view that imports more fails by name. */
export const kernelModule: Record<string, unknown> = {
  StrategyError,
  useEntity,
  useEntities,
  useEntityQuery,
  preloadEntityQuery: () => undefined,
  useStrategyRequest: () => send,
  useWebSocketConsumer: () => ({ sendStrategyRequest: send, isConnected: true }),
  useHost: () => kernel.host,
  useAuth: () => kernel.auth,
  useViewState,
  useDeploymentEntityId: () => kernel.deploymentId,
  useIsDeploymentAdmin: () => kernel.admin,
  defineView: (_name: string, Component: unknown) => Component,
  OpenLink,
  // A host that sends no presentation draws the chrome, as the kernel's does.
  useHostContext: () => ({ hosted: kernel.host.hosted, chrome: kernel.host.hosted ? 'host' : 'own', home: null }),
  OwnChrome: ({ children }: { children?: ReactNode }) => (kernel.host.hosted ? null : <>{children}</>),
  UserMenu: () => null,
  SkeletonList: () => null,
  SkeletonCard: () => null,
  AccessPanel: ({ entityId }: { entityId: string }) => <div data-testid="access-panel" data-entity-id={entityId} />,
  entityPath: (entityId: string) => `/e/${entityId.replace(/^gc:\/\//, '')}`,
  webPath: (path: string) => path,
  equal: (field: string, value: unknown) => ({ equal: { field, value } }),
};

const searchListeners = new Set<() => void>();
const onSearch = (listener: () => void) => {
  searchListeners.add(listener);
  return () => { searchListeners.delete(listener); };
};

/** The query string a view sets, as the address bar would keep it. */
function setSearch(next: Record<string, string> | URLSearchParams) {
  const query = new URLSearchParams(next).toString();
  router.search = query ? `?${query}` : '';
  searchListeners.forEach((listener) => listener());
}

function useSearchParams() {
  const search = useSyncExternalStore(onSearch, () => router.search);
  const params = useMemo(() => new URLSearchParams(search), [search]);
  return [params, setSearch] as const;
}

/** What `react-router-dom` is to them: where they navigate is recorded, and the query string is the test's. */
export const routerModule: Record<string, unknown> = {
  useNavigate: () => router.navigate,
  useSearchParams,
};

/** Puts the world back as a test finds it: nothing on the page, no entities, every strategy answering. */
export function reset() {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  entities.clear();
  granted.clear();
  loading.clear();
  answers.clear();
  listeners.clear();
  version += 1;
  kernel.sent.length = 0;
  kernel.host.hosted = false;
  kernel.host.open.mockClear();
  kernel.auth.token = TOKEN;
  kernel.auth.login.mockClear();
  kernel.admin = false;
  kernel.deploymentId = DEPLOYMENT;
  router.navigate.mockReset();
  router.search = '';
  kernel.answer('ListOptions', OPTIONS);
}

kernel.answer('ListOptions', OPTIONS);

// --- entities ------------------------------------------------------------------

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A running sandbox of the viewer's own, with its windows and one preview port served. */
export function sandbox(fields: Partial<SandboxEntity> = {}): SandboxEntity {
  const entity_id = fields.entity_id ?? SANDBOX_ID;
  const ports = fields.ports ?? [3000];
  const host = (label: string) => `https://${label}-${localOf(entity_id)}.sbx.example`;
  return {
    entity_id, entity_type_id: 'sandbox.Sandbox', owner: ME, name: 'scratch', image: 'standard', size: 'standard', provider: 'fake',
    ports, stop_after: 30, keep_saved_for: 14, desired_state: 'running', started_at: ago(30), last_active_at: ago(1),
    observed_status: 'running', saved_at: null, error: null,
    window_urls: { terminal: host('terminal'), browser: host('browser'), agents: host('agents'), editor: host('editor') },
    preview_urls: Object.fromEntries(ports.map((port) => [String(port), `${host(`p${port}`)}/`])),
    ...fields,
  };
}

/** A sandbox at rest: stopped an hour ago, its saved state kept for two weeks. */
export const stopped = (fields: Partial<SandboxEntity> = {}): SandboxEntity =>
  sandbox({ desired_state: 'stopped', observed_status: 'stopped', saved_at: ago(60), ...fields });

/** A command started five minutes ago in the sandbox, still going. */
export function run(fields: Partial<RunEntity> = {}): RunEntity {
  return {
    entity_id: RUN_ID, entity_type_id: 'sandbox.Run', owner: ME, parent_id: SANDBOX_ID, sandbox_id: SANDBOX_ID,
    command: 'npm test', cwd: null, hold: false, started_at: ago(5), exit_code: null, ended_at: null,
    ...fields,
  };
}

/** A command that ended well a minute ago. */
export const ended = (fields: Partial<RunEntity> = {}): RunEntity => run({ exit_code: 0, ended_at: ago(1), ...fields });

export function secret(fields: Partial<SecretEntity> = {}): SecretEntity {
  return {
    entity_id: SECRET_ID, entity_type_id: 'sandbox.Secret', owner: ME, name: 'GH_TOKEN', provider: 'fake',
    hosts: ['api.github.com', 'github.com'],
    ...fields,
  };
}

/** An environment of the viewer's own: a script that clones an app, and one preview port. */
export function environment(fields: Partial<EnvironmentEntity> = {}): EnvironmentEntity {
  return {
    entity_id: ENVIRONMENT_ID, entity_type_id: 'sandbox.Environment', owner: ME, name: 'acme-app',
    setup: 'set -e\ngit clone https://github.com/acme/app.git\ncd app && npm install\n', image: null, size: null, ports: [3000],
    stop_after: null, keep_saved_for: null,
    ...fields,
  };
}

// --- what a person does --------------------------------------------------------

/** Lets everything already under way finish: answers arrive, effects run, the page settles. */
export async function settle() {
  await act(async () => {
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    else await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Lets this much time pass, under `vi.useFakeTimers()`, with everything that is due in it. */
export async function later(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

/** Shows a view and waits for what it reads as it appears. */
export async function show(view: ReactElement) {
  const shown = render(view);
  await settle();
  return shown;
}

/** Presses a button, a tab or a switch, and waits for what that sets off. */
export async function press(element: HTMLElement) {
  fireEvent.click(element);
  await settle();
}

/** Replaces what a field holds, as typing over it does. */
export function type(field: HTMLElement, text: string) {
  fireEvent.change(field, { target: { value: text } });
}

export const button = (name: string | RegExp, inside: HTMLElement = document.body) => within(inside).getByRole('button', { name });

/** The open dialog with this title. */
export const dialog = (name: string | RegExp) => screen.getByRole('dialog', { name });

/** Opens the menu behind a button and picks one of its items. */
export async function choose(menu: string | RegExp, item: string) {
  await press(screen.getByRole('button', { name: menu }));
  await press(screen.getByRole('menuitem', { name: item }));
}

/** The proxy that answers a window's hand-off, in place of `fetch`. */
export function proxy(status = 200, body: unknown = { ticket: 'T1', expires_in: 30, session_seconds: 3600 }) {
  const fetched = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => ({ status, json: async () => body }) as Response);
  vi.stubGlobal('fetch', fetched);
  return fetched;
}
