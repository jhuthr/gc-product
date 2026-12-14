// What the views share: the clock, the theme, what the deployment offers, and a window's link.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { StrategyError, useAuth, useEntity, useStrategyRequest, type StrategyRequest } from '@graphcore/react-kernel';

import { SandboxStrategies } from './generated/strategies';
import { phaseOf, windowOrigin, type Options, type Phase, type SandboxEntity } from './model';
import {
  FrameLink, SocketLink, browserIO, openInNewTab, proxyPageOf, type FrameState, type Link, type LinkIO, type LinkState,
} from './windows/link';
import { ReadyCheck, type ReadyState } from './windows/readiness';

/**
 * Runs strategies for a component: the kernel's `useStrategy`, without its banner. `run` resolves to the
 * run's `ret_val`, or to null when it fails or is refused; `error` then holds why, for the view to say in
 * its own place and its own words.
 */
export function useStrategy() {
  const send = useStrategyRequest();
  const running = useRef(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const run = useCallback(async <R = Record<string, unknown>>(request: StrategyRequest): Promise<R | null> => {
    running.current += 1;
    setBusy(true);
    setError(null);
    try {
      return ((await send(request, { awaitResponse: true })) ?? {}) as R;
    } catch (failure) {
      setError(failure instanceof Error ? failure : new Error(String(failure)));
      return null;
    } finally {
      running.current -= 1;
      if (running.current === 0) setBusy(false);
    }
  }, [send]);
  const clearError = useCallback(() => setError(null), []);
  return { run, busy, error, clearError };
}

/** A refusal in words a person can act on. */
export function errorText(error: unknown): string {
  if (error instanceof StrategyError && error.code === 'forbidden') return 'You don’t have permission to do that here.';
  return (error as Error)?.message || 'Something went wrong.';
}

/** The kernel's own strategies, which have no generated builders. */
export const kernel = {
  remove: (entityId: string) => ({ strategy_name: 'DeleteEntity', target_entity_id: entityId, param_config: {} }),
};

/** The time, kept current enough for lines that count in minutes. */
export function useNow(every = 15_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const timer = window.setInterval(tick, every);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [every]);
  return now;
}

const themeNow = (): 'light' | 'dark' => {
  const set = document.documentElement.dataset.theme;
  if (set === 'dark' || set === 'light') return set;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

/** Light or dark, as the page is drawn now (docs/APP_STYLING.md, Light and dark). */
export function useTheme(): 'light' | 'dark' {
  const [theme, setTheme] = useState(themeNow);
  useEffect(() => {
    const read = () => setTheme(themeNow());
    const observer = new MutationObserver(read);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const system = window.matchMedia?.('(prefers-color-scheme: dark)');
    system?.addEventListener?.('change', read);
    return () => {
      observer.disconnect();
      system?.removeEventListener?.('change', read);
    };
  }, []);
  return theme;
}

/** Names the page, and so the window a workspace shows it in. */
export function useTitle(title: string | null): void {
  useEffect(() => {
    if (title !== null) document.title = title;
  }, [title]);
}

/** A sandbox by id: null when there is none. `forbidden` and `deleted` are flags on what comes back. */
export const useSandbox = (entityId: string | null | undefined): SandboxEntity | null =>
  useEntity(entityId, { suspend: true }) as SandboxEntity | null;

/**
 * What a sandbox can be made from here and the bounds of its settings, read from the deployment as it is now.
 * `refused` is true when the deployment would not say, because the viewer may not read it.
 */
export function useOptions(): { options: Options | null; problem: string | null; refused: boolean; reload: () => void } {
  const { run, error } = useStrategy();
  const [options, setOptions] = useState<Options | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    let current = true;
    setFailed(false);
    void runRef.current<Options>(SandboxStrategies.listOptions(null)).then((found) => {
      if (!current) return;
      if (found) setOptions(found);
      else setFailed(true);
    });
    return () => { current = false; };
  }, [attempt]);
  return {
    options,
    problem: failed ? errorText(error) : null,
    refused: failed && error instanceof StrategyError && error.code === 'forbidden',
    reload: () => setAttempt((count) => count + 1),
  };
}

/** How often a page in sight asks whether a run has ended: often while it is new, as a test run is, then less. */
const WATCH_NEW = 4_000;
const WATCH_OLD = 15_000;
const NEW_RUN = 2 * 60_000;

/**
 * While the page is in sight, asks the machine whether these runs have ended (`Observe`), so a run that ends shows
 * it at once and not at the reconciler's next pass. Someone who may not read a run's output may not ask either:
 * after one refusal the page waits for the pass.
 */
export function useRunWatch(runs: { entity_id: string; started_at?: string | null }[], on: boolean): void {
  const send = useStrategyRequest();
  const key = runs.map((run) => run.entity_id).join(',');
  const newest = Math.max(0, ...runs.map((run) => (run.started_at ? Date.parse(run.started_at) : 0)));
  useEffect(() => {
    if (!on || !key) return undefined;
    let current = true;
    let timer: number | undefined;
    const every = () => (Date.now() - newest < NEW_RUN ? WATCH_NEW : WATCH_OLD);
    const look = async () => {
      let refused = false;
      if (document.visibilityState !== 'hidden') {
        await Promise.all(key.split(',').map(async (id) => {
          try {
            await send(SandboxStrategies.observe(id), { awaitResponse: true });
          } catch (failure) {
            refused ||= failure instanceof StrategyError && failure.code === 'forbidden';
          }
        }));
      }
      if (current && !refused) timer = window.setTimeout(() => void look(), every());
    };
    timer = window.setTimeout(() => void look(), every());
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [key, on, newest, send]);
}

/** While a pointer is held down in this page, frames let it pass, so a drag that crosses one is not lost to it. */
export function useFramePointerGuard(): 'none' | undefined {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = () => setHeld(true);
    const up = () => setHeld(false);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('blur', up);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('blur', up);
    };
  }, []);
  return held ? 'none' : undefined;
}

// --- a window's link -----------------------------------------------------------

type PageIO = Pick<LinkIO, 'token' | 'onToken' | 'wanted'>;

/** What a link reads of the page: the viewer's token as it is renewed, and what the sandbox's entity wants. */
function usePageIO(wanted: boolean): PageIO {
  const { token } = useAuth();
  const tokenRef = useRef(token);
  const wantedRef = useRef(wanted);
  const listeners = useRef(new Set<() => void>());
  tokenRef.current = token;
  wantedRef.current = wanted;
  useEffect(() => {
    listeners.current.forEach((listener) => listener());
  }, [token]);
  return useMemo<PageIO>(() => ({
    token: () => tokenRef.current || null,
    onToken: (listener) => {
      listeners.current.add(listener);
      return () => { listeners.current.delete(listener); };
    },
    wanted: () => wantedRef.current,
  }), []);
}

/** Opens one of a sandbox's addresses in a new tab, signed in there as the viewer is here (`openInNewTab`). */
export function useOpenInNewTab(): (address: string) => void {
  const { token } = useAuth();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  return useCallback((address: string) => {
    void openInNewTab({ fetch: (...args) => fetch(...args), token: () => tokenRef.current || null }, address);
  }, []);
}

const OPENING: LinkState = { phase: 'opening' };
const NO_FRAME: FrameState = { phase: 'opening', src: null, serial: 0, renewSrc: null };
const never = () => () => undefined;

/** Whether a window of this sandbox can be linked at all: it exists, it is not gone, and it has an address. */
const linkable = (sandbox: SandboxEntity | null, origin: string | null): origin is string =>
  !!sandbox && !sandbox.forbidden && !sandbox.deleted && phaseOf(sandbox) !== 'gone' && !!origin;

function useWanted(link: Link | null, wanted: boolean): void {
  useEffect(() => {
    link?.wantedChanged();
  }, [link, wanted]);
}

/**
 * A terminal's, a browser window's or the Agents window's link, for as long as the view is on the page. `session` names which
 * terminal or browser window; `onSocket` is given each new socket before it opens.
 */
export function useSocketLink(sandbox: SandboxEntity | null, kind: 'terminal' | 'browser' | 'agents', session: string, options: {
  query: () => string; onSocket: (socket: WebSocket) => void;
}): { link: SocketLink | null; state: LinkState; origin: string | null } {
  const origin = sandbox ? windowOrigin(sandbox, kind) : null;
  const usable = linkable(sandbox, origin);
  const wanted = sandbox?.desired_state === 'running';
  const io = usePageIO(wanted);
  const latest = useRef(options);
  latest.current = options;
  const [link, setLink] = useState<SocketLink | null>(null);
  useEffect(() => {
    if (!usable || !origin) {
      setLink(null);
      return undefined;
    }
    const made = new SocketLink(origin, browserIO(io), {
      kind, query: () => latest.current.query(), onSocket: (socket) => latest.current.onSocket(socket),
    });
    setLink(made);
    made.attach();
    return () => made.dispose();
  }, [usable, origin, kind, session, io]);
  useWanted(link, wanted);
  const state = useSyncExternalStore(link ? link.subscribe : never, link ? link.getState : () => OPENING);
  return { link, state, origin };
}

/**
 * An editor's or a preview's link. The frame in `frameRef` shows `frame.src`; a page of the proxy's own
 * that loads in it says what it is, and the link takes it from there.
 */
export function useFrameLink(
  sandbox: SandboxEntity | null, origin: string | null, path: string, frameRef: RefObject<HTMLIFrameElement | null>,
): { link: FrameLink | null; frame: FrameState } {
  const usable = linkable(sandbox, origin);
  const wanted = sandbox?.desired_state === 'running';
  const io = usePageIO(wanted);
  const first = useRef(path);
  const [link, setLink] = useState<FrameLink | null>(null);
  useEffect(() => {
    if (!usable || !origin) {
      setLink(null);
      return undefined;
    }
    const made = new FrameLink(origin, browserIO(io), first.current);
    const told = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (frame && event.source !== frame) return;
      const page = proxyPageOf(event, origin);
      if (page) made.told(page);
    };
    window.addEventListener('message', told);
    setLink(made);
    made.attach();
    return () => {
      window.removeEventListener('message', told);
      made.dispose();
    };
  }, [usable, origin, io, frameRef]);
  useWanted(link, wanted);
  const frame = useSyncExternalStore(link ? link.subscribe : never, link ? link.getFrame : () => NO_FRAME);
  return { link, frame };
}

const CHECKING: ReadyState = { phase: 'checking', daemons: {} };

/**
 * Whether a sandbox's windows can be shown (`ReadyCheck`). A sandbox already running when the page opens is
 * taken as ready, so reopening one shows its windows at once and they connect as they always have. One whose
 * machine was seen not running is ready again only once the machine says its terminal, browser and editor
 * answer. A stop that was refused, or undone before the machine went, leaves it ready: nothing went away. A
 * deployment that serves no windows has nothing to wait for.
 */
export function useReadiness(sandbox: SandboxEntity, phase: Phase): ReadyState & { ready: boolean; retry: () => void } {
  const origin = windowOrigin(sandbox, 'terminal');
  const io = usePageIO(true);
  const [ready, setReady] = useState(() => phase === 'running');
  const [tries, setTries] = useState(0);
  if (ready && sandbox.observed_status !== 'running') setReady(false);
  const waiting = phase === 'running' && !ready && !!origin;
  const [check, setCheck] = useState<ReadyCheck | null>(null);
  useEffect(() => {
    if (!waiting || !origin) {
      setCheck(null);
      return undefined;
    }
    const made = new ReadyCheck(origin, browserIO(io));
    const off = made.subscribe(() => { if (made.getState().phase === 'ready') setReady(true); });
    setCheck(made);
    made.start();
    return () => { off(); made.dispose(); };
  }, [waiting, origin, io, tries]);
  const state = useSyncExternalStore(check ? check.subscribe : never, check ? check.getState : () => CHECKING);
  return { ...state, ready: ready || (!origin && phase === 'running'), retry: () => setTries((was) => was + 1) };
}

/**
 * A phone, a narrow window, or a touch screen narrower than a laptop's (a tablet held upright): the sandbox's
 * page shows one window at a time, filling the screen, with the dock as a bar along the bottom instead of
 * windows to move and size. The same rule as gc's workspace uses for its one-window mode.
 */
export function useCompact(query = '(max-width: 767px), (max-width: 1023px) and (pointer: coarse)'): boolean {
  const [compact, setCompact] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const change = () => setCompact(media.matches);
    change();
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [query]);
  return compact;
}
