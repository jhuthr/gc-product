import { useSyncExternalStore } from 'react';

/**
 * The windows a person moved between in this tab, like a browser's history:
 * window ids oldest first, and the position of the current one. Plain data,
 * so it can be kept in the tab's session storage as it is.
 */
export interface History {
  entries: string[];
  /** The current entry; -1 while there is none. */
  index: number;
}

/** The most entries kept; adding one more drops the oldest. */
export const MAX_ENTRIES = 50;

export const EMPTY: History = { entries: [], index: -1 };

/** Whether a window may be gone to: it is still open. */
export type Alive = (id: string) => boolean;

const everyWindow: Alive = () => true;

export const currentOf = (h: History): string | null => h.entries[h.index] ?? null;

/**
 * The person moved to window `id`. The same window as the current one adds
 * nothing; after going back, the entries ahead are dropped, as a browser does.
 */
export function add(h: History, id: string): History {
  if (currentOf(h) === id) return h;
  const entries = [...h.entries.slice(0, h.index + 1), id].slice(-MAX_ENTRIES);
  return { entries, index: entries.length - 1 };
}

/** The position of the nearest entry in `step`'s direction that is alive and another window than the current one. */
function targetIndex(h: History, step: 1 | -1, alive: Alive): number | null {
  const current = currentOf(h);
  for (let i = h.index + step; i >= 0 && i < h.entries.length; i += step) {
    const id = h.entries[i];
    if (id !== current && alive(id)) return i;
  }
  return null;
}

export const backTarget = (h: History, alive: Alive = everyWindow): string | null => {
  const i = targetIndex(h, -1, alive);
  return i === null ? null : h.entries[i];
};

export const forwardTarget = (h: History, alive: Alive = everyWindow): string | null => {
  const i = targetIndex(h, 1, alive);
  return i === null ? null : h.entries[i];
};

export const canGoBack = (h: History, alive: Alive = everyWindow) => backTarget(h, alive) !== null;
export const canGoForward = (h: History, alive: Alive = everyWindow) => forwardTarget(h, alive) !== null;

/** Moves the position to the nearest earlier window still open, skipping closed ones; adds nothing. Null when there is none. */
export function back(h: History, alive: Alive = everyWindow): { history: History; id: string } | null {
  const i = targetIndex(h, -1, alive);
  return i === null ? null : { history: { ...h, index: i }, id: h.entries[i] };
}

/** Moves the position to the nearest later window still open, skipping closed ones; adds nothing. Null when there is none. */
export function forward(h: History, alive: Alive = everyWindow): { history: History; id: string } | null {
  const i = targetIndex(h, 1, alive);
  return i === null ? null : { history: { ...h, index: i }, id: h.entries[i] };
}

/**
 * Takes out the entries of windows that are gone, and merges neighbours
 * that became the same window. The position stays on the current entry, or
 * moves to the nearest earlier one when the current window is gone.
 */
export function prune(h: History, alive: Alive): History {
  const entries: string[] = [];
  let index = -1;
  h.entries.forEach((id, i) => {
    if (alive(id) && entries[entries.length - 1] !== id) entries.push(id);
    if (i === h.index) index = entries.length - 1;
  });
  if (entries.length > 0 && index < 0) index = 0;
  if (entries.length === h.entries.length && index === h.index) return h;
  return { entries, index };
}

/** A stored history as it was saved, or nothing usable. */
export function restore(value: unknown): History | null {
  if (!value || typeof value !== 'object') return null;
  const { entries, index } = value as Partial<History>;
  if (!Array.isArray(entries) || !entries.every((e) => typeof e === 'string') || typeof index !== 'number') return null;
  if (entries.length === 0) return EMPTY;
  const kept = entries.slice(-MAX_ENTRIES);
  const at = Math.min(Math.max(0, Math.floor(index) - (entries.length - kept.length)), kept.length - 1);
  return { entries: kept, index: at };
}

/**
 * One workspace's history in one tab, kept outside React so moving between
 * windows re-renders only what reads the part that changed: the Back and
 * Forward buttons, never the canvas or its windows.
 */
export class WindowHistory {
  private history: History;
  private alive: Alive = everyWindow;
  private readonly listeners = new Set<() => void>();

  constructor(initial: History = EMPTY) {
    this.history = initial;
  }

  get = (): History => this.history;

  /** Which windows Back and Forward may go to; the canvas answers from the windows it shows. */
  setAlive(alive: Alive): void {
    this.alive = alive;
  }

  backTarget = (): string | null => backTarget(this.history, this.alive);

  forwardTarget = (): string | null => forwardTarget(this.history, this.alive);

  private set(next: History): void {
    if (next === this.history) return;
    this.history = next;
    this.listeners.forEach((listener) => listener());
  }

  add(id: string): void {
    this.set(add(this.history, id));
  }

  /** The window to show for Back, with the position moved there; null when there is none. */
  back(): string | null {
    const moved = back(this.history, this.alive);
    if (moved) this.set(moved.history);
    return moved?.id ?? null;
  }

  forward(): string | null {
    const moved = forward(this.history, this.alive);
    if (moved) this.set(moved.history);
    return moved?.id ?? null;
  }

  /**
   * The open windows are now `open`: entries of others go. With no entry yet,
   * the history starts at `current`, the window current when the workspace loaded.
   */
  windowsChanged(open: Set<string>, current: string | null): void {
    let next = prune(this.history, (id) => open.has(id));
    if (next.entries.length === 0 && current) next = add(next, current);
    this.set(next);
    // Whether a target is alive may have changed with no entry changing.
    this.listeners.forEach((listener) => listener());
  }

  /** The window now current in the history, if any. */
  current = (): string | null => currentOf(this.history);

  /** A window was closed: its entries go now, before the canvas hears of it. */
  forget(id: string): void {
    this.set(prune(this.history, (each) => each !== id));
  }

  replace(next: History): void {
    this.set(next);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** The windows Back and Forward would go to now; each re-renders its reader only when it changes. */
export function useHistoryTargets(history: WindowHistory): { back: string | null; forward: string | null } {
  const back = useSyncExternalStore(history.subscribe, history.backTarget);
  const forward = useSyncExternalStore(history.subscribe, history.forwardTarget);
  return { back, forward };
}
