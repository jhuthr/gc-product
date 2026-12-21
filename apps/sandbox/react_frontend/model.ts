// What the views say about a sandbox, worked out from its fields alone. Pure: nothing here reads a clock, a
// store or the network, so every rule has a test (tests/model.test.ts).
import type { Entity } from '@graphcore/react-kernel';

export const SANDBOX = 'sandbox.Sandbox';
export const RUN = 'sandbox.Run';
export const SECRET = 'sandbox.Secret';
export const ENVIRONMENT = 'sandbox.Environment';

export interface SandboxEntity extends Entity {
  name: string;
  /** The machine image it was made from, and its size: names the deployment's settings give. */
  image: string | null;
  size: string | null;
  provider: string | null;
  ports: number[];
  /** Minutes with no use before it stops by itself. */
  stop_after: number;
  /** The coding agents that run on their provider's API key in it, rather than on a plan: none until someone says. */
  api_key_agents?: string[];
  /** Days its saved state is kept while it is stopped. */
  keep_saved_for: number;
  desired_state: 'running' | 'stopped';
  started_at: string | null;
  last_active_at: string | null;
  observed_status: 'running' | 'stopped' | 'gone' | 'error' | null;
  saved_at: string | null;
  error: string | null;
  /** The environment it was created from, and the run of that environment's setup script, if it had one. */
  environment?: string | null;
  setup_run?: string | null;
  /** Where its terminal, browser, coding agents and editor are served, by window. */
  window_urls?: Record<string, string>;
  /** Its preview links, by port. */
  preview_urls?: Record<string, string>;
  /** Where an agent outside it reaches its browser: Playwright MCP, over Streamable HTTP. */
  mcp_url?: string;
}

export interface RunEntity extends Entity {
  command: string;
  cwd: string | null;
  hold: boolean;
  /** When the reconciler released its hold, after the deployment's maximum: it runs on without keeping the sandbox on. */
  hold_released_at?: string | null;
  /** The longest a hold keeps the sandbox on here, in seconds from the run's start. */
  hold_max_seconds?: number;
  sandbox_id: string | null;
  started_at: string | null;
  exit_code: number | null;
  ended_at: string | null;
}

export interface SecretEntity extends Entity {
  name: string;
  provider: string | null;
  hosts: string[];
}

/** What a sandbox is created from, saved. A setting that is null is left to the deployment's default. */
export interface EnvironmentEntity extends Entity {
  name: string;
  /** A shell script, run once in each sandbox created from it. */
  setup: string;
  image: string | null;
  size: string | null;
  ports: number[];
  stop_after: number | null;
  keep_saved_for: number | null;
}

// --- what a sandbox is doing -------------------------------------------------

export type Phase = 'running' | 'starting' | 'stopping' | 'stopped' | 'gone';

/** One word for a sandbox, from what it should be and what the provider last had (the agent view's `state_of`). */
export function phaseOf(sandbox: Pick<SandboxEntity, 'desired_state' | 'observed_status'>): Phase {
  if (sandbox.observed_status === 'gone') return 'gone';
  if (sandbox.desired_state === 'running') return sandbox.observed_status === 'running' ? 'running' : 'starting';
  return sandbox.observed_status === 'stopped' ? 'stopped' : 'stopping';
}

export const PHASE_LABEL: Record<Phase, string> = {
  running: 'Running', starting: 'Starting', stopping: 'Stopping', stopped: 'Stopped', gone: 'Gone',
};

/** A status color for each phase (docs/APP_STYLING.md, Status); none for a stopped sandbox, which is at rest. */
export const PHASE_TONE: Record<Phase, 'good' | 'warn' | 'bad' | 'none'> = {
  running: 'good', starting: 'warn', stopping: 'warn', stopped: 'none', gone: 'bad',
};

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const at = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
};

/** The last heartbeat or start the app recorded. */
export function lastUsedAt(sandbox: Pick<SandboxEntity, 'last_active_at' | 'started_at'>): number | null {
  const times = [at(sandbox.last_active_at), at(sandbox.started_at)].filter((t): t is number => t !== null);
  return times.length ? Math.max(...times) : null;
}

/** When the idle rule stops it if nothing uses it before then. */
export function idleStopAt(sandbox: Pick<SandboxEntity, 'last_active_at' | 'started_at' | 'stop_after'>): number | null {
  const used = lastUsedAt(sandbox);
  return used === null ? null : used + sandbox.stop_after * MINUTE;
}

/**
 * What a running sandbox says about stopping by itself. Use is recorded about once a minute, so the time left
 * is whole minutes, rounded up, and never a countdown of seconds.
 */
export function idleLine(sandbox: SandboxEntity, now: number, held: boolean): string {
  if (held) return 'Stays on while a held run is going';
  const stopAt = idleStopAt(sandbox);
  if (stopAt === null) return `Stops after ${minutes(sandbox.stop_after)} without use`;
  const left = Math.ceil((stopAt - now) / MINUTE);
  if (left <= 0) return 'Stops soon unless it is used';
  return `Stops in ${minutes(left)} if unused`;
}

/** When a stopped sandbox's saved state is deleted. */
export function expiresAt(sandbox: Pick<SandboxEntity, 'saved_at' | 'keep_saved_for'>): number | null {
  const saved = at(sandbox.saved_at);
  return saved === null ? null : saved + sandbox.keep_saved_for * DAY;
}

/** A stopped sandbox whose saved state goes within this long is flagged wherever it is listed. */
export const EXPIRES_SOON = 3 * DAY;

export function expiresSoon(sandbox: SandboxEntity, now: number): boolean {
  const expires = expiresAt(sandbox);
  return phaseOf(sandbox) === 'stopped' && expires !== null && expires - now < EXPIRES_SOON;
}

export function expiryLine(sandbox: SandboxEntity, now: number): string | null {
  const expires = expiresAt(sandbox);
  if (expires === null) return null;
  const left = expires - now;
  if (left <= 0) return 'Its saved state is being deleted';
  if (left < DAY) return `Its saved state is deleted in ${duration(left)}. Start it to keep it.`;
  const days = Math.floor(left / DAY);
  if (left < EXPIRES_SOON) return `Its saved state is deleted in ${days} ${days === 1 ? 'day' : 'days'}. Start it to keep it.`;
  return keptUntil(expires);
}

/** Only the date its saved state is kept until: the line a page shows beside a warning that already says the rest. */
export function keptUntil(expires: number): string {
  return `Saved state kept until ${day(expires)}`;
}

/**
 * What a sandbox's page shows in place of its desktop:
 * - `stopped`: its settings, with how to start it (stopping and gone too)
 * - `starting`: a loading view while its machine is made or restored
 * - `connecting`: the same view while the provider says it is running and its terminal, browser and editor do
 *   not answer yet
 * - `failed`: why it did not start, with a way to try again
 * - `stalled`: it is running and its windows did not answer in time, with a way to try again
 * - `windows`: the desktop, its windows connected
 * `ready` is whether its windows answered since it was last seen not running (or it was already running when
 * the page opened); `stalled` whether the page gave up waiting for that; `failed` whether starting it failed.
 */
export type DeskView = 'stopped' | 'starting' | 'connecting' | 'failed' | 'stalled' | 'windows';

export function deskView(phase: Phase, { ready, stalled, failed }: { ready: boolean; stalled: boolean; failed: boolean }): DeskView {
  if (phase === 'stopped' || phase === 'stopping' || phase === 'gone') return 'stopped';
  if (phase === 'starting') return failed ? 'failed' : 'starting';
  if (ready) return 'windows';
  return stalled ? 'stalled' : 'connecting';
}

/** Whether starting a sandbox has failed: the start the viewer asked for was refused, or the app says what is in the way. */
export const startFailed = (sandbox: Pick<SandboxEntity, 'error' | 'observed_status'>, refused: boolean): boolean =>
  refused || !!sandbox.error || sandbox.observed_status === 'error';

/** What a sandbox on its way up is doing. Only one with saved state has a way it was left. */
export const startingLine = (sandbox: Pick<SandboxEntity, 'saved_at'>): string =>
  sandbox.saved_at ? 'Starting as it was left' : 'Setting up its machine';

/** The one line under a sandbox's name in a list. */
export function summaryLine(sandbox: SandboxEntity, now: number, held = false): string {
  const phase = phaseOf(sandbox);
  if (phase === 'running') return idleLine(sandbox, now, held);
  if (phase === 'starting') return startingLine(sandbox);
  if (phase === 'stopping') return 'Saving its disk and processes';
  if (phase === 'gone') return 'Its saved state was deleted';
  return expiryLine(sandbox, now) ?? 'Stopped';
}

// --- runs --------------------------------------------------------------------

export type RunState = 'running' | 'paused' | 'succeeded' | 'failed' | 'lost';

/**
 * How a run stands. A stopped sandbox's processes are saved with it and carry on when it starts, so a run
 * that has not ended is paused while its sandbox is not on (`on` false).
 */
export function runState(run: Pick<RunEntity, 'ended_at' | 'exit_code'>, on = true): RunState {
  if (!run.ended_at) return on ? 'running' : 'paused';
  if (run.exit_code === null || run.exit_code === undefined) return 'lost';
  return run.exit_code === 0 ? 'succeeded' : 'failed';
}

export function runLabel(run: Pick<RunEntity, 'ended_at' | 'exit_code'>, on = true): string {
  const state = runState(run, on);
  if (state === 'running') return 'Running';
  if (state === 'paused') return 'Paused';
  if (state === 'lost') return 'Ended, no exit code';
  return `Exited ${run.exit_code}`;
}

export const RUN_TONE: Record<RunState, 'good' | 'warn' | 'bad' | 'info' | 'none'> = {
  running: 'info', paused: 'none', succeeded: 'good', failed: 'bad', lost: 'warn',
};

/** How long a run has taken: to its end, or to now while it runs. */
export function runTook(run: Pick<RunEntity, 'started_at' | 'ended_at'>, now: number): string | null {
  const started = at(run.started_at);
  if (started === null) return null;
  return duration(Math.max(0, (at(run.ended_at) ?? now) - started));
}

/** Newest first; runs with no start time last. */
export const newestFirst = <T extends Pick<RunEntity, 'started_at' | 'entity_id'>>(runs: T[]): T[] =>
  [...runs].sort((a, b) => (at(b.started_at) ?? 0) - (at(a.started_at) ?? 0) || b.entity_id.localeCompare(a.entity_id));

/** A command or a script in one line: its first line that says something, and a mark when there is more. */
export function firstLine(text: string | null | undefined): string {
  const whole = (text ?? '').trim();
  const line = whole.split('\n').map((each) => each.trim()).find((each) => each) ?? '';
  return line === whole ? line : `${line} …`;
}

/** Whether a command is a script of several lines, shown under its first line and not in it. */
export const isScript = (text: string | null | undefined): boolean => (text ?? '').trim().includes('\n');

// --- environments ------------------------------------------------------------

export const environmentName = (environment: Pick<EnvironmentEntity, 'name' | 'display_name'> | null | undefined): string =>
  environment?.name?.trim() || environment?.display_name || 'Untitled environment';

/** How long a setup script is: `No setup script`, `Setup script of 1 line`, `Setup script of 4 lines`. */
export function setupSize(setup: string | null | undefined): string {
  const lines = (setup ?? '').split('\n').filter((line) => line.trim()).length;
  if (lines === 0) return 'No setup script';
  return `Setup script of ${lines} ${lines === 1 ? 'line' : 'lines'}`;
}

/** What an environment gives a sandbox, in a line. */
export function environmentLine(environment: Pick<EnvironmentEntity, 'setup' | 'image' | 'size' | 'ports'>): string {
  const ports = environment.ports ?? [];
  return [
    setupSize(environment.setup),
    environment.image ? `${environment.image} image` : null,
    environment.size ? `${environment.size} size` : null,
    ports.length ? `${ports.length === 1 ? 'port' : 'ports'} ${ports.join(', ')}` : null,
  ].filter(Boolean).join(' · ');
}

export type SetupState = 'running' | 'paused' | 'done' | 'failed';

/** How far a sandbox's setup has got, from its setup run; null when there is nothing to say. */
export function setupState(run: Pick<RunEntity, 'ended_at' | 'exit_code' | 'deleted' | 'forbidden'> | null | undefined, on = true): SetupState | null {
  if (!run || run.deleted || run.forbidden) return null;
  const state = runState(run, on);
  if (state === 'running' || state === 'paused') return state;
  return state === 'succeeded' ? 'done' : 'failed';
}

/** A failed setup in words: `Setup failed with exit code 128` or, with no exit code, `Setup did not finish`. */
export const setupFailure = (run: Pick<RunEntity, 'exit_code'>): string =>
  (run.exit_code === null || run.exit_code === undefined ? 'Setup did not finish' : `Setup failed with exit code ${run.exit_code}`);

/** Whether a held run is keeping the sandbox on: one going whose hold has not been released. */
export const holds = (runs: Pick<RunEntity, 'hold' | 'ended_at' | 'hold_released_at'>[]): boolean =>
  runs.some((run) => run.hold && !run.ended_at && !run.hold_released_at);

/** The longest a hold lasts, as the views say it: `30 min`. */
export function holdLimit(run: Pick<RunEntity, 'hold_max_seconds'>): string | null {
  const seconds = run.hold_max_seconds;
  if (!seconds) return null;
  return seconds >= 120 || seconds % 60 === 0 ? minutes(Math.floor(seconds / 60)) : `${seconds} s`;
}

/**
 * What a held run says about its hold: `Held run` while it keeps the sandbox on, and once the reconciler has released
 * it, after how long, and that the command goes on without keeping the sandbox on.
 */
export function holdLine(run: Pick<RunEntity, 'hold' | 'ended_at' | 'started_at' | 'hold_released_at' | 'hold_max_seconds'>): string | null {
  if (!run.hold) return null;
  const released = at(run.hold_released_at);
  if (released !== null) {
    const started = at(run.started_at);
    const after = started === null ? '' : ` after ${minutes(Math.floor((released - started) / MINUTE))}`;
    return run.ended_at
      ? `Held run: released${after}`
      : `Held run: released${after}; the command is still running but no longer keeps the sandbox on`;
  }
  if (run.ended_at) return 'Held run';
  const limit = holdLimit(run);
  return `Held run: the sandbox stays on until it ends${limit ? `, for ${limit} at most` : ''}`;
}

// --- time --------------------------------------------------------------------

const plural = (count: number, unit: string) => `${count} ${unit}`;

export function minutes(count: number): string {
  if (count < 60) return plural(count, 'min');
  const hours = count / 60;
  return Number.isInteger(hours) ? plural(hours, 'h') : `${Math.floor(hours)} h ${count % 60} min`;
}

/** A length of time in its two largest units: `45s`, `2m 14s`, `3h 5m`, `2d 4h`. */
export function duration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ${seconds % 60}s`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ${mins % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A date in the viewer's own time zone: `Dec 14`. */
export function day(ms: number): string {
  const date = new Date(ms);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** How long ago, in words a list can hold. */
export function ago(iso: string | null | undefined, now: number): string {
  const then = at(iso);
  if (then === null) return 'never';
  const passed = now - then;
  if (passed < MINUTE) return 'just now';
  if (passed < 60 * MINUTE) return `${Math.floor(passed / MINUTE)} min ago`;
  if (passed < DAY) return `${Math.floor(passed / (60 * MINUTE))} h ago`;
  if (passed < 2 * DAY) return 'yesterday';
  if (passed < 7 * DAY) return `${Math.floor(passed / DAY)} days ago`;
  return day(then);
}

// --- addresses ---------------------------------------------------------------

export type WindowKind = 'terminal' | 'browser' | 'agents' | 'editor' | 'preview';
export const WINDOW_LABEL: Record<WindowKind, string> = {
  terminal: 'Terminal', browser: 'Browser', agents: 'Agents', editor: 'Editor', preview: 'Preview',
};
/** The last part of a window's address in the app. The Agents window's says what it holds: coding agents. */
const WINDOW_SEGMENT: Record<WindowKind, string> = {
  terminal: 'terminal', browser: 'browser', agents: 'coding-agents', editor: 'editor', preview: 'preview',
};

const ID = '[0-9a-hjkmnp-tv-z]';
const ENTITY_ID = new RegExp(`^gc://(${ID}{10})/(${ID}{12})$`);
const HOST_LABEL = new RegExp(`^(?:(terminal|browser|agents|editor)|p(\\d{1,5}))-(${ID}{12})$`);

/** `<backend>/<local>` of an entity id, as a route's `{entity}` takes it. */
export function routeIdOf(entityId: string): string | null {
  const match = ENTITY_ID.exec(entityId);
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * A window's address in the app. A sandbox has one terminal, one browser, one Agents window and one editor; a
 * preview names its port in the query, so one route serves them all.
 */
export function windowPath(sandboxId: string, kind: WindowKind, options: { port?: number; url?: string } = {}): string {
  const base = `/sandbox/${routeIdOf(sandboxId) ?? ''}/${WINDOW_SEGMENT[kind]}`;
  if (kind === 'preview') return options.port ? `${base}?port=${options.port}` : base;
  // Where the browser opens if it has not started yet.
  return kind === 'browser' && options.url ? `${base}?url=${encodeURIComponent(options.url)}` : base;
}

/** The origin a window is served from on the preview proxy; null where the deployment serves none. */
export function windowOrigin(sandbox: SandboxEntity, kind: WindowKind, port?: number): string | null {
  const url = kind === 'preview' ? sandbox.preview_urls?.[String(port)] : sandbox.window_urls?.[kind];
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export interface Place { kind: WindowKind; port?: number; localId: string }

/** What a proxy host's first label names (`terminal-<id>`, `agents-<id>`, `p3000-<id>`); null for anything else. */
export function placeOfLabel(label: string): Place | null {
  const match = HOST_LABEL.exec(label);
  if (!match) return null;
  if (match[1]) return { kind: match[1] as WindowKind, localId: match[3] };
  const port = Number(match[2]);
  return port >= 1 && port <= 65535 ? { kind: 'preview', port, localId: match[3] } : null;
}

/** A path on a window's own host, for `next`: never an address, so a link cannot send a person elsewhere. */
export function safeNext(value: string | null | undefined): string {
  const path = value || '/';
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return '/';
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f]/.test(path) ? '/' : path;
}

export interface BrowserTab { id: string; url: string; title: string }
export interface BrowserTabs { tabs: BrowserTab[]; active: string | null }

/** A browser's `tabs` message, as this app keeps it; null for one that is not. */
export function tabsOf(message: { tabs?: unknown; active?: unknown }): BrowserTabs | null {
  if (!Array.isArray(message.tabs)) return null;
  const tabs = message.tabs
    .filter((tab): tab is Record<string, unknown> => !!tab && typeof tab === 'object' && typeof tab.id === 'string')
    .map((tab) => ({ id: tab.id as string, url: String(tab.url ?? ''), title: String(tab.title ?? '') }));
  const active = typeof message.active === 'string' && tabs.some((tab) => tab.id === message.active) ? message.active : tabs[0]?.id ?? null;
  return { tabs, active };
}

/** What a tab says on it: its page's title, else its address, else that it is new. */
export function tabLabel(tab: BrowserTab): string {
  if (tab.title.trim()) return tab.title.trim();
  if (tab.url && !tab.url.startsWith('about:')) return tab.url.replace(/^https?:\/\//, '');
  return 'New tab';
}

/** The shells a terminal lists: what the sandbox said, and the one shown even before it says so. */
export function shellsShown(ids: string[], shown: string): string[] {
  const all = ids.includes(shown) ? ids : [...ids, shown];
  const number = (id: string) => (/^\d+$/.test(id) ? Number(id) : Infinity);
  return [...all].sort((a, b) => number(a) - number(b) || a.localeCompare(b));
}

/** The name of a terminal's next shell: one more than the highest numbered. */
export function nextShell(ids: string[]): string {
  const numbers = ids.filter((id) => /^\d+$/.test(id)).map(Number);
  return String((numbers.length ? Math.max(...numbers) : 0) + 1);
}

/**
 * What a person typed in a browser window's address bar, as an address: a bare host gets `http://`.
 * `localhost:5173` is a host and a port, not a scheme, so a scheme needs its `//` unless it never has one.
 */
export function typedAddress(text: string): string {
  const typed = text.trim();
  if (!typed) return 'about:blank';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) || /^(about|data|blob|view-source):/i.test(typed) ? typed : `http://${typed}`;
}

/** What a person typed in a preview's address bar, as a path on the preview's own host. */
export function typedPath(text: string): string {
  const typed = text.trim();
  if (!typed) return '/';
  try {
    // A whole address pasted in keeps its path: where it points is never followed.
    if (/^https?:\/\//i.test(typed)) {
      const url = new URL(typed);
      return safeNext(`${url.pathname}${url.search}${url.hash}`);
    }
  } catch {
    return '/';
  }
  return safeNext(typed.startsWith('/') ? typed : `/${typed}`);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** A log as text: the color and cursor codes a terminal would act on are left out, and `\r\n` is one line end. */
export function plainLog(log: string): string {
  return log.replace(ANSI, '').replace(/\r\n/g, '\n').replace(/[^\n]*\r(?!\n)/g, '');
}

// --- what a person types -----------------------------------------------------

/** Ports the machine uses itself (the backend's `RESERVED_PORTS`); the backend refuses them, and says so. */
export const RESERVED_PORTS = [22, 2280, 2281, 7780, 7781, 7782, 7783, 7784, 9222, 22220];

/** Ports typed as `3000, 5173 8080`: each once, ascending, or why not. */
export function parsePorts(text: string, max = 20): { ports: number[]; error: string | null } {
  const words = text.split(/[\s,]+/).filter(Boolean);
  const ports: number[] = [];
  for (const word of words) {
    const port = Number(word);
    if (!/^\d+$/.test(word) || port < 1 || port > 65535) return { ports: [], error: `${word} is not a port. Use numbers from 1 to 65535.` };
    if (RESERVED_PORTS.includes(port)) return { ports: [], error: `Port ${port} is used by the sandbox itself.` };
    if (!ports.includes(port)) ports.push(port);
  }
  if (ports.length > max) return { ports: [], error: `A sandbox has ${max} preview ports at most.` };
  return { ports: ports.sort((a, b) => a - b), error: null };
}

const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const RESERVED_NAMES = [
  'PATH', 'HOME', 'USER', 'SHELL', 'PWD', 'TERM', 'LANG', 'IFS', 'IS_SANDBOX', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS',
  'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
];
const RESERVED_PREFIXES = ['gcs_', 'GC_', 'LD_', 'DAYTONA_'];
// The Daytona keys the app reads itself, so a sandbox can run it against real Daytona (as the backend allows).
const ALLOWED_NAMES = ['DAYTONA_API_KEY', 'DAYTONA_TEST_API_KEY'];

/** Why a secret cannot have this name; null when it can. */
export function secretNameProblem(name: string): string | null {
  if (!name) return 'Name it as the environment variable your tools read, such as GH_TOKEN.';
  if (!SECRET_NAME.test(name)) return 'Use letters, digits and underscores, starting with a letter or an underscore.';
  if (ALLOWED_NAMES.includes(name)) return null;
  if (RESERVED_NAMES.includes(name) || RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix))) {
    return `${name} is a name the sandbox itself uses.`;
  }
  return null;
}

/** Why a secret's value, without the spaces and line breaks around it, cannot be stored; null when it can. A token
 * has none inside, and one copied from a terminal that wrapped it does; the backend refuses it too. */
export function secretValueProblem(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return 'Paste the token.';
  // Whitespace (\s covers line breaks and no-break spaces) or a control character.
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return 'This has a space or a line break in it, which a token never has. If your terminal wrapped it onto two lines, join them.';
  }
  return null;
}

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

/** Hosts typed as `api.github.com, github.com`: lowercased, each once, or why not. */
export function parseHosts(text: string): { hosts: string[]; error: string | null } {
  const hosts = [...new Set(text.split(/[\s,]+/).filter(Boolean).map((host) => host.toLowerCase()))];
  if (!hosts.length) return { hosts, error: 'Name each host the secret is sent to, such as api.github.com.' };
  const wrong = hosts.find((host) => !HOST.test(host));
  if (wrong) return { hosts: [], error: `${wrong} is not a host name. Leave out https:// and any path.` };
  if (hosts.length > 20) return { hosts: [], error: 'A secret is sent to 20 hosts at most.' };
  return { hosts, error: null };
}

export interface SecretPreset { id: string; label: string; name: string; hosts: string[]; help: string }

/** The credentials most sandboxes need, so nobody has to know a variable's name or an API's host. */
export const SECRET_PRESETS: SecretPreset[] = [
  {
    id: 'claude', label: 'Claude subscription', name: 'CLAUDE_CODE_OAUTH_TOKEN', hosts: ['api.anthropic.com'],
    help: 'Run `claude setup-token` on your own computer and paste what it prints. Claude Code in your sandboxes then uses your subscription.',
  },
  {
    id: 'github', label: 'GitHub', name: 'GH_TOKEN', hosts: ['api.github.com', 'github.com'],
    help: 'A fine-grained personal access token, limited to the repositories your sandboxes work on.',
  },
  {
    id: 'anthropic', label: 'Anthropic API key', name: 'ANTHROPIC_API_KEY', hosts: ['api.anthropic.com'],
    help: 'An API key from the Anthropic Console, billed to its workspace.',
  },
  {
    id: 'openai', label: 'OpenAI API key', name: 'OPENAI_API_KEY', hosts: ['api.openai.com'],
    help: 'An API key from the OpenAI platform, for Codex and other tools.',
  },
  {
    id: 'gemini', label: 'Gemini API key', name: 'GEMINI_API_KEY', hosts: ['generativelanguage.googleapis.com'],
    help: 'An API key from Google AI Studio, for Antigravity and other tools.',
  },
];

export interface Bounds { minimum: number; maximum: number; default: number }

export interface Size { name: string; vcpu: number; memory_gib: number; disk_gib: number }

/** What `ListOptions` returns: the images and sizes a sandbox can be made with here, and the bounds of its settings. */
export interface Options {
  images: { name: string }[];
  sizes: Size[];
  default_image: string | null;
  default_size: string | null;
  providers: string[];
  stop_after: Bounds;
  keep_saved_for: Bounds;
  max_ports: number;
}

/** A size in a line: `4 vCPU · 8 GB memory · 40 GB disk`. */
export const sizeLine = (size: Pick<Size, 'vcpu' | 'memory_gib' | 'disk_gib'>): string =>
  `${size.vcpu} vCPU · ${size.memory_gib} GB memory · ${size.disk_gib} GB disk`;

/** Why a number of minutes or days is not allowed; null when it is. */
export function boundsProblem(value: number, bounds: Bounds, unit: 'minutes' | 'days'): string | null {
  if (!Number.isInteger(value)) return `Use a whole number of ${unit}.`;
  if (value < bounds.minimum) return `${bounds.minimum} ${unit} at least.`;
  if (value > bounds.maximum) return `${bounds.maximum} ${unit} at most here.`;
  return null;
}

export const nameOf = (sandbox: Pick<SandboxEntity, 'name' | 'display_name'> | null | undefined): string =>
  sandbox?.name?.trim() || sandbox?.display_name || 'Untitled sandbox';
