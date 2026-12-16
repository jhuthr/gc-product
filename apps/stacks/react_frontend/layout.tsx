/**
 * The reading layout: how wide the contents (left) and comments (right)
 * panels are and whether each is open. It is kept per person in this
 * browser's `localStorage`, under the signed-in principal's id, and applies
 * to every stack and document they open here.
 *
 * Why not `useViewState`: saved view state is per placement, so a width set
 * in one stack would not reach another, and a drag would write to the server
 * on every change, which the framework's guidance rules out. Its `device`
 * tier is localStorage keyed by principal and placement; this is the same
 * idea keyed by principal alone, so the layout follows the person across
 * documents, stacks and reloads.
 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { useAuth } from '@graphcore/react-kernel';

export type PanelName = 'contents' | 'comments';
export interface Panel { width: number; open: boolean }
export type Layout = Record<PanelName, Panel>;

export const DEFAULT_LAYOUT: Layout = { contents: { width: 320, open: true }, comments: { width: 320, open: true } };
export const LIMITS: Record<PanelName, { min: number; max: number }> = {
  contents: { min: 200, max: 560 },
  comments: { min: 240, max: 560 },
};
/** The document never gets narrower than this beside an open panel; the panel gives way first. */
export const MIN_READING = 400;
/** Below this much room for the document beside the contents, the contents hide on their own. */
export const ROOMY_READING = 520;

export const layoutKey = (principal: string) => `gc.stacks.layout.${principal}`;

const clampTo = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

function sane(stored: unknown): Layout {
  const out: Layout = { contents: { ...DEFAULT_LAYOUT.contents }, comments: { ...DEFAULT_LAYOUT.comments } };
  if (!stored || typeof stored !== 'object') return out;
  for (const name of ['contents', 'comments'] as PanelName[]) {
    const panel = (stored as Record<string, Partial<Panel> | undefined>)[name];
    if (!panel || typeof panel !== 'object') continue;
    if (typeof panel.width === 'number' && Number.isFinite(panel.width)) out[name].width = clampTo(Math.round(panel.width), LIMITS[name].min, LIMITS[name].max);
    if (typeof panel.open === 'boolean') out[name].open = panel.open;
  }
  return out;
}

/** The layout stored for `principal`, or the default. */
export function loadLayout(storage: Pick<Storage, 'getItem'> | null, principal: string | null): Layout {
  if (!storage || !principal) return sane(null);
  try {
    return sane(JSON.parse(storage.getItem(layoutKey(principal)) ?? 'null'));
  } catch {
    return sane(null);
  }
}

export function saveLayout(storage: Pick<Storage, 'setItem'> | null, principal: string | null, layout: Layout): void {
  if (!storage || !principal) return;
  try {
    storage.setItem(layoutKey(principal), JSON.stringify(layout));
  } catch {
    // Storage full or refused: the layout lasts for this page only.
  }
}

export type LayoutPatch = Partial<Record<PanelName, Partial<Panel>>>;

export function merge(layout: Layout, patch: LayoutPatch): Layout {
  return sane({ contents: { ...layout.contents, ...patch.contents }, comments: { ...layout.comments, ...patch.comments } });
}

// One live copy per principal, shared by both panels on the page and kept in step with other tabs.
const live = new Map<string, Layout>();
const listeners = new Set<() => void>();
const storage = (): Storage | null => (typeof localStorage === 'undefined' ? null : localStorage);
const ANONYMOUS = '';

function current(principal: string | null): Layout {
  const key = principal ?? ANONYMOUS;
  let found = live.get(key);
  if (!found) { found = loadLayout(storage(), principal); live.set(key, found); }
  return found;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const fromOtherTab = (event: StorageEvent) => {
    if (!event.key?.startsWith('gc.stacks.layout.')) return;
    live.delete(event.key.slice('gc.stacks.layout.'.length));
    listener();
  };
  window.addEventListener('storage', fromOtherTab);
  return () => { listeners.delete(listener); window.removeEventListener('storage', fromOtherTab); };
}

/** For tests: forget the live copies, as a reload does. */
export function resetLayoutCache() { live.clear(); }

/**
 * The signed-in person's layout and a setter. `persist: false` changes it on
 * the page alone (while a drag is under way); the default stores it too.
 */
export function useLayout(): [Layout, (patch: LayoutPatch, options?: { persist?: boolean }) => void] {
  const { principalEntityId } = useAuth();
  const principal = principalEntityId ?? null;
  const layout = useSyncExternalStore(subscribe, () => current(principal), () => DEFAULT_LAYOUT);
  const set = useCallback((patch: LayoutPatch, { persist = true }: { persist?: boolean } = {}) => {
    const next = merge(current(principal), patch);
    live.set(principal ?? ANONYMOUS, next);
    if (persist) saveLayout(storage(), principal, next);
    listeners.forEach((listener) => listener());
  }, [principal]);
  return [layout, set];
}

/** A panel's width on screen: its stored width, held so the document keeps `MIN_READING` of `room`. */
export function shownWidth(name: PanelName, stored: number, room: number): number {
  return clampTo(stored, LIMITS[name].min, Math.min(LIMITS[name].max, room - MIN_READING));
}

/** An element's width, following it as it changes; 0 until it is measured. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    setWidth(element.getBoundingClientRect().width);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** ⌘⌥[ (Ctrl+Alt+[ elsewhere) toggles the contents, ⌘⌥] the comments. */
export function isPanelKey(event: KeyboardEvent, name: PanelName): boolean {
  return (event.metaKey || event.ctrlKey) && event.altKey && !event.shiftKey
    && event.code === (name === 'contents' ? 'BracketLeft' : 'BracketRight');
}

export const panelKeyLabel = (name: PanelName): string => {
  const mac = typeof navigator !== 'undefined' && /Mac|iP(hone|ad)/.test(navigator.platform);
  return `${mac ? '⌘⌥' : 'Ctrl+Alt+'}${name === 'contents' ? '[' : ']'}`;
};

/** Calls `toggle` on the panel's shortcut. */
export function usePanelKey(name: PanelName, toggle: () => void): void {
  const latest = useRef(toggle);
  latest.current = toggle;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPanelKey(event, name) || event.repeat) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [name]);
}

/**
 * The edge of a panel, dragged to resize it. `side` is the panel's side of the
 * page: a left panel grows as the edge moves right, a right panel as it moves
 * left. Arrow keys move it 16px when it has focus; a double click resets it.
 */
export function ResizeHandle({ side, label, width, min, max, onResize }: {
  side: 'left' | 'right'; label: string; width: number; min: number; max: number;
  onResize: (width: number, done: boolean) => void;
}) {
  const drag = useRef<{ x: number; width: number; last: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const widthFor = (x: number) => {
    const start = drag.current!;
    return clampTo(Math.round(start.width + (side === 'left' ? x - start.x : start.x - x)), min, max);
  };
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={label} tabIndex={0}
      aria-valuenow={Math.round(width)} aria-valuemin={min} aria-valuemax={max}
      title={`${label}: drag to resize, double-click to reset`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width, last: width };
        setDragging(true);
      }}
      onPointerMove={(e) => {
        if (!drag.current) return;
        const next = widthFor(e.clientX);
        if (next !== drag.current.last) { drag.current.last = next; onResize(next, false); }
      }}
      onPointerUp={(e) => {
        if (!drag.current) return;
        const next = widthFor(e.clientX);
        drag.current = null;
        setDragging(false);
        onResize(next, true);
      }}
      onPointerCancel={() => { if (drag.current) onResize(drag.current.last, true); drag.current = null; setDragging(false); }}
      onDoubleClick={() => onResize(320, true)}
      onKeyDown={(e) => {
        const step = e.key === 'ArrowLeft' ? -16 : e.key === 'ArrowRight' ? 16 : 0;
        if (!step) return;
        e.preventDefault();
        onResize(clampTo(width + (side === 'left' ? step : -step), min, max), true);
      }}
      className={`group/handle absolute inset-y-0 z-20 flex w-2.5 cursor-col-resize touch-none justify-center outline-none ${side === 'left' ? '-right-1.5' : '-left-1.5'}`}
    >
      <span className={`h-full w-0.5 transition-colors group-hover/handle:bg-accent/50 group-focus-visible/handle:bg-accent ${dragging ? 'bg-accent' : 'bg-transparent'}`} />
    </div>
  );
}

export const PanelIcon = ({ side }: { side: 'left' | 'right' }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" className="shrink-0">
    <rect x="2" y="2.5" width="12" height="11" rx="1.5" />
    <path d={side === 'left' ? 'M6 2.5v11' : 'M10 2.5v11'} />
  </svg>
);
