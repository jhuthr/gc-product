import { useSyncExternalStore } from 'react';

import type { Guide, Rect } from './layout';

/** canvas: the mouse moves windows. navigate: the keyboard moves between them. focus: one window fills the view and takes all input. */
export type Mode = 'canvas' | 'navigate' | 'focus';

export interface Ghost {
  key: string;
  rect: Rect;
  label: string;
}

export interface CanvasSnapshot {
  focusedId: string | null;
  navigating: boolean;
  guides: Guide[];
  ghosts: Ghost[];
}

const NO_GUIDES: Guide[] = [];

/**
 * What the canvas is doing, apart from where its windows sit. Kept outside
 * React so a change re-renders only what reads the part that changed.
 */
export class CanvasState {
  private snapshot: CanvasSnapshot = { focusedId: null, navigating: false, guides: NO_GUIDES, ghosts: [] };
  private readonly listeners = new Set<() => void>();

  get = (): CanvasSnapshot => this.snapshot;

  get mode(): Mode {
    return modeOf(this.snapshot);
  }

  set(patch: Partial<CanvasSnapshot>): void {
    const next = { ...this.snapshot, ...patch };
    if (next.guides.length === 0) next.guides = NO_GUIDES;
    if ((Object.keys(next) as Array<keyof CanvasSnapshot>).every((key) => next[key] === this.snapshot[key])) return;
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

export const modeOf = (s: CanvasSnapshot): Mode => (s.focusedId ? 'focus' : s.navigating ? 'navigate' : 'canvas');

/** One part of the canvas's state. `select` answers a primitive or a value the state itself holds. */
export function useCanvasState<T>(state: CanvasState, select: (snapshot: CanvasSnapshot) => T): T {
  return useSyncExternalStore(state.subscribe, () => select(state.get()));
}
