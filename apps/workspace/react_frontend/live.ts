import { useSyncExternalStore } from 'react';

/** Frames loaded at once in one workspace view; the rest wait as cards. */
export const MAX_LIVE_WINDOWS = 32;

/**
 * Which windows have their frame loaded: the most recently focused, which
 * are the highest on the canvas. Kept outside React so a change re-renders
 * only the windows whose state changed.
 */
export class LiveWindows {
  private live = new Set<string>();
  private readonly listeners = new Set<() => void>();

  constructor(readonly max = MAX_LIVE_WINDOWS) {}

  update(windows: Array<{ entity_id: string; z: number }>): void {
    const next = new Set(
      [...windows].sort((a, b) => b.z - a.z || (a.entity_id < b.entity_id ? -1 : 1)).slice(0, this.max).map((w) => w.entity_id),
    );
    if (next.size === this.live.size && [...next].every((id) => this.live.has(id))) return;
    this.live = next;
    this.listeners.forEach((listener) => listener());
  }

  has(id: string): boolean {
    return this.live.has(id);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export function useIsLive(store: LiveWindows, id: string): boolean {
  return useSyncExternalStore(store.subscribe, () => store.has(id));
}
