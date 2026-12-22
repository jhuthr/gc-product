import { createContext, useContext } from 'react';
import type { Node, ReactFlowInstance, Viewport } from '@xyflow/react';
import { StrategyRequests } from '@graphcore/react-kernel';

import { canonicalAddress, stateOf } from './addresses';
import { CanvasState } from './canvasState';
import { WorkspaceStrategies } from './generated/strategies';
import {
  center, findNeighbor, findSlotAround, findSlotNear, intersects, nearestTo, panToShow, visibleRect,
  type Direction, type Point, type Rect, type RectEntry,
} from './layout';
import type { WindowHistory } from './history';
import type { LiveWindows } from './live';
import type { Run } from './shared';

export type WindowNode = Node<{ windowId: string }, 'window'>;

export const ANIM_MS = 250;
// Unbounded in effect; a literal 0 or Infinity breaks React Flow's maths.
export const MIN_ZOOM = 0.005;
export const MAX_ZOOM = 50;
/** Space kept clear around a focused window. */
export const FOCUS_INSET = 16;
/** Leaving focus for navigate zooms out until the window takes about this share of the view. */
export const NAVIGATE_FILL = 0.2;
export const ZOOM_STEP = 1.6;
export const NEW_WINDOW = { width: 1280, height: 720 };

const REVEAL_MARGIN = 32;
const NODE_WAIT_MS = 5000;

export function rectOf(node: Pick<Node, 'position' | 'width' | 'height' | 'measured'>): Rect {
  return {
    x: node.position.x,
    y: node.position.y,
    width: node.width ?? node.measured?.width ?? NEW_WINDOW.width,
    height: node.height ?? node.measured?.height ?? NEW_WINDOW.height,
  };
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

interface Parts {
  workspaceId: string;
  flow: ReactFlowInstance<WindowNode>;
  state: CanvasState;
  live: LiveWindows;
  /** The windows moved between in this tab, for Back and Forward. */
  history: WindowHistory;
  container: () => HTMLElement | null;
  run: Run;
  /** This deployment's backend id, once known: an address that names no deployment is on it. */
  home: () => string | null;
}

/** A window as the canvas needs to know it apart from where it sits: what it shows, and how high it is. */
export interface PlacedWindow {
  id: string;
  address: string;
  z: number;
}

/**
 * Everything the canvas can be asked to do. Made once per canvas, so handing
 * it to a window never re-renders the window.
 */
export function createController({ workspaceId, flow, state, live, history, container, run, home }: Parts) {
  // The camera to return to when focus ends.
  let before: Viewport | null = null;
  // The window navigate was entered from, opened again by ⌃Space when no other is highlighted.
  let navigateReturn: string | null = null;
  // The zoom chosen with + / − in navigate, used the next time it is entered from focus.
  let navigateZoom: number | null = null;
  let animating: ReturnType<typeof setTimeout> | undefined;
  let placed: PlacedWindow[] = [];
  // Windows being opened, by address, so a second ask for one joins the first.
  const opening = new Map<string, Promise<string>>();

  let localFocus: string | null = null;
  let openingCount = 0;
  let serverFocusTarget: string | null = null;

  const entries = (): RectEntry[] => flow.getNodes().map((n) => ({ id: n.id, rect: rectOf(n) }));
  const rectFor = (id: string) => entries().find((e) => e.id === id)?.rect;
  const selectedIds = () => flow.getNodes().filter((n) => n.selected).map((n) => n.id);
  const selectedId = () => selectedIds()[0] ?? null;
  const size = () => ({ width: container()?.clientWidth ?? 0, height: container()?.clientHeight ?? 0 });

  /** Lets window sizes move with the camera for one animation; a resize by hand must not lag. */
  const animate = () => {
    const el = container();
    if (!el) return;
    el.classList.add('gc-anim');
    clearTimeout(animating);
    animating = setTimeout(() => el.classList.remove('gc-anim'), ANIM_MS + 80);
  };

  const blur = () => (document.activeElement as HTMLElement | null)?.blur?.();

  const viewCentre = (): Point => {
    const bounds = container()?.getBoundingClientRect();
    return bounds ? flow.screenToFlowPosition({ x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }) : { x: 0, y: 0 };
  };

  const whenNode = (id: string, then: () => void, waited = 0) => {
    if (flow.getNode(id)) then();
    else if (waited < NODE_WAIT_MS) setTimeout(() => whenNode(id, then, waited + 50), 50);
  };

  const select = (id: string | null) => {
    flow.setNodes((nodes) => nodes.map((n) => (!!n.selected === (n.id === id) ? n : { ...n, selected: n.id === id })));
  };

  /** Puts a window on top and makes it the workspace's focused one, unless it already is. */
  const lift = (id: string) => {
    const nodes = flow.getNodes();
    const top = Math.max(0, ...nodes.map((n) => n.zIndex ?? 0));
    const node = nodes.find((n) => n.id === id);
    if (node && ((node.zIndex ?? 0) < top || nodes.filter((n) => (n.zIndex ?? 0) === top).length > 1)) {
      localFocus = id;
      run(WorkspaceStrategies.focusWindow(id)).catch(() => {
        if (localFocus === id) localFocus = null;
      });
    }
  };

  /** The person moved to a window: it goes on top, and into this tab's history. */
  const raise = (id: string) => {
    history.add(id);
    lift(id);
  };

  const centreOn = (id: string) => {
    const rect = rectFor(id);
    if (rect) void flow.setCenter(center(rect).x, center(rect).y, { zoom: flow.getZoom(), duration: ANIM_MS });
  };

  /** Pans, never zooms, just far enough to show `rect`. */
  const reveal = (rect: Rect, origin?: Rect) => {
    const viewport = flow.getViewport();
    const view = size();
    if (!view.width || !view.height) return;
    const to = panToShow(visibleRect(viewport, view), rect, REVEAL_MARGIN / viewport.zoom, origin);
    if (to) void flow.setViewport({ x: -to.x * viewport.zoom, y: -to.y * viewport.zoom, zoom: viewport.zoom }, { duration: ANIM_MS });
  };

  const typeInto = (id: string, tries = 0) => {
    if (state.get().focusedId !== id) return;
    const frame = container()?.querySelector<HTMLIFrameElement>(`[data-window="${id}"] iframe`);
    if (frame) frame.focus();
    else if (tries < 20) setTimeout(() => typeInto(id, tries + 1), 150);
  };

  /** Focuses a window. Back and Forward pass `record: false`: going through the history adds nothing to it. */
  const enterFocus = (id: string, { record = true }: { record?: boolean } = {}) => {
    const rect = rectFor(id);
    if (!rect) return;
    if (!state.get().focusedId) before = flow.getViewport();
    navigateReturn = null;
    animate();
    state.set({ focusedId: id, navigating: false });
    select(id);
    if (record) history.add(id);
    lift(id);
    void flow.setViewport({ x: FOCUS_INSET - rect.x, y: FOCUS_INSET - rect.y, zoom: 1 }, { duration: ANIM_MS });
    setTimeout(() => typeInto(id), ANIM_MS + 30);
  };

  /** Leaves focus: back to the camera it was entered from, or zoomed out around the window for the arrow keys. */
  const exitFocus = (to: 'canvas' | 'navigate' = 'canvas') => {
    const id = state.get().focusedId;
    if (!id) return;
    blur();
    animate();
    state.set({ focusedId: null });
    const rect = rectFor(id);
    const view = size();
    if (!rect) return;
    if (to === 'navigate') {
      const fill = view.width ? Math.min((view.width * NAVIGATE_FILL) / rect.width, (view.height * NAVIGATE_FILL) / rect.height) : 0.6;
      void flow.setCenter(center(rect).x, center(rect).y, { zoom: navigateZoom ?? clamp(fill, MIN_ZOOM, 1), duration: ANIM_MS });
    } else if (before && intersects(visibleRect(before, view), rect)) {
      void flow.setViewport(before, { duration: ANIM_MS });
    } else {
      void flow.fitBounds(rect, { padding: 0.25, duration: ANIM_MS });
    }
  };

  const leaveNavigate = () => {
    navigateReturn = null;
    state.set({ navigating: false });
  };

  /** ⌃Space. From the canvas or a focused window: navigate. In navigate: open the highlighted window. */
  const toggleNavigate = () => {
    const mode = state.mode;
    if (mode === 'navigate') {
      const target = selectedId() ?? navigateReturn;
      leaveNavigate();
      if (target && flow.getNode(target)) enterFocus(target);
      return;
    }
    let target: string | null;
    if (mode === 'focus') {
      target = state.get().focusedId;
      exitFocus('navigate');
      navigateReturn = target;
    } else {
      navigateReturn = null;
      target = selectedId() ?? nearestTo(viewCentre(), entries());
      if (target) centreOn(target);
    }
    blur();
    if (target) select(target);
    state.set({ navigating: true });
  };

  const move = (dir: Direction) => {
    const all = entries();
    const from = all.find((e) => e.id === selectedId());
    const next = from ? findNeighbor(from.rect, all.filter((e) => e !== from), dir) : nearestTo(viewCentre(), all);
    if (!next) return;
    select(next);
    centreOn(next);
  };

  const zoomBy = (dir: 1 | -1, remember = false) => {
    const zoom = clamp(flow.getZoom() * (dir > 0 ? ZOOM_STEP : 1 / ZOOM_STEP), MIN_ZOOM, MAX_ZOOM);
    if (remember) navigateZoom = zoom;
    void flow.zoomTo(zoom, { duration: ANIM_MS });
  };

  /** The window already showing `address`, the highest when several do. */
  const windowAt = (address: string): string | null => {
    const at = canonicalAddress(address, home());
    const found = placed.filter((w) => canonicalAddress(w.address, home()) === at && flow.getNode(w.id));
    return found.sort((a, b) => b.z - a.z)[0]?.id ?? null;
  };

  /**
   * Shows `address` in a window. One that already shows it is focused, and no
   * second one is made. Otherwise a window opens where there is room: beside
   * the window it was opened from, else in the middle of the view; opened from
   * the focused window, it takes focus.
   */
  const open = async (address: string, title?: string, originId?: string): Promise<string> => {
    const existing = windowAt(address);
    if (existing) {
      // A query on the address is the page's own state (`?w=terminal`: which tab shows): the window is not
      // another one for it, but it follows. The frame is told through the window's recorded address.
      const asked = stateOf(address);
      const shown = placed.find((w) => w.id === existing);
      if (asked && shown && stateOf(shown.address) !== asked) {
        run(WorkspaceStrategies.navigateWindow(existing, { address })).catch(() => undefined);
      }
      enterFocus(existing);
      return existing;
    }
    const at = canonicalAddress(address, home());
    const underway = opening.get(at);
    if (underway) return underway;
    const made = openNew(address, title, originId).finally(() => opening.delete(at));
    opening.set(at, made);
    return made;
  };

  const openNew = async (address: string, title?: string, originId?: string): Promise<string> => {
    const all = entries();
    const origin = originId ? all.find((e) => e.id === originId)?.rect : undefined;
    const obstacles = [...all.map((e) => e.rect), ...state.get().ghosts.map((g) => g.rect)];
    const rect = origin ? findSlotNear(origin, NEW_WINDOW, obstacles) : findSlotAround(viewCentre(), NEW_WINDOW, obstacles);
    const key = `${Date.now()}:${Math.random()}`;
    const drop = () => state.set({ ghosts: state.get().ghosts.filter((g) => g.key !== key) });
    const follows = originId !== undefined && state.get().focusedId === originId;
    state.set({ ghosts: [...state.get().ghosts, { key, rect, label: title ?? '' }] });
    setTimeout(drop, NODE_WAIT_MS);
    if (!state.get().focusedId) reveal(rect, origin);
    openingCount++;
    try {
      const opened = await run<{ window_id: string }>(WorkspaceStrategies.openWindow(workspaceId, { address, ...rect }));
      localFocus = opened.window_id;
      whenNode(opened.window_id, () => {
        drop();
        if (follows && state.get().focusedId === originId) enterFocus(opened.window_id);
        else if (!state.get().focusedId) {
          select(opened.window_id);
          history.add(opened.window_id);
        }
      });
      return opened.window_id;
    } catch (error) {
      drop();
      throw error;
    } finally {
      openingCount--;
    }
  };

  const close = (id: string) => {
    history.forget(id);
    if (state.get().focusedId === id) exitFocus();
    run(StrategyRequests.deleteEntity(id)).catch(() => undefined);
  };

  /** Takes the selected windows off the canvas. What they showed is untouched. */
  const closeSelected = (): boolean => {
    const ids = selectedIds();
    ids.forEach(close);
    return ids.length > 0;
  };

  const moved = (id: string, to: Partial<Rect>) => {
    run(WorkspaceStrategies.moveWindow(id, to)).catch(() => undefined);
  };

  /**
   * Shows a window from the history. Focused, it takes the view; on the canvas
   * it goes on top and the camera pans, never zooms, until it shows: just far
   * enough when it is near, centred when it is far off. Navigate's highlight
   * follows it.
   */
  const goTo = (id: string) => {
    if (state.get().focusedId) return enterFocus(id, { record: false });
    const rect = rectFor(id);
    if (!rect) return;
    select(id);
    lift(id);
    const view = size();
    const visible = visibleRect(flow.getViewport(), view);
    if (state.mode === 'navigate' || !intersects(visible, rect)) centreOn(id);
    else reveal(rect);
  };

  const goBack = () => {
    const id = history.back();
    if (id) goTo(id);
  };

  const goForward = () => {
    const id = history.forward();
    if (id) goTo(id);
  };

  const focusedFromServer = (id: string) => {
    if (localFocus === id) {
      localFocus = null;
      return;
    }
    localFocus = null;
    if (openingCount > 0) return;
    serverFocusTarget = id;
    whenNode(id, () => {
      if (serverFocusTarget !== id) return;
      const rect = rectFor(id);
      if (!rect) return;
      if (state.get().focusedId) {
        if (state.get().focusedId !== id) enterFocus(id);
      } else {
        if (state.mode === 'navigate') leaveNavigate();
        select(id);
        const visible = visibleRect(flow.getViewport(), size());
        if (!intersects(visible, rect)) centreOn(id);
        else reveal(rect);
      }
    });
  };

  /**
   * The windows on the canvas changed: a focused window that is gone ends
   * focus. `open` is every window that may still be open, those not yet loaded
   * too, once the list has loaded: the history forgets the others.
   */
  const windowsChanged = (windows: PlacedWindow[], open?: string[]) => {
    placed = windows;
    // Back and Forward go only to windows the canvas shows. Said here, by the canvas that hears of them:
    // a controller React makes and drops (as StrictMode does) never answers for the history.
    history.setAlive((each) => placed.some((w) => w.id === each));
    if (open) {
      const top = [...windows].sort((a, b) => b.z - a.z)[0]?.id ?? null;
      history.windowsChanged(new Set(open), top);
    }
    const id = state.get().focusedId;
    if (!id || windows.some((w) => w.id === id)) return;
    state.set({ focusedId: null });
    if (before) void flow.setViewport(before, { duration: ANIM_MS });
  };

  return {
    workspaceId, state, live, history, goBack, goForward, entries, select, raise, enterFocus, exitFocus, leaveNavigate, toggleNavigate, move, zoomBy,
    open, close, closeSelected, moved, windowsChanged, focusedFromServer,
    toggleFocus: (id: string) => (state.get().focusedId === id ? exitFocus() : enterFocus(id)),
    openSelected: () => {
      const id = selectedId();
      if (!id) return;
      leaveNavigate();
      enterFocus(id);
    },
    resetZoom: () => void flow.zoomTo(1, { duration: ANIM_MS }),
    showAll: () => void flow.fitView({ padding: 0.2, maxZoom: 1, duration: ANIM_MS }),
  };
}

export type CanvasController = ReturnType<typeof createController>;

export const CanvasContext = createContext<CanvasController | null>(null);

export function useCanvas(): CanvasController {
  const canvas = useContext(CanvasContext);
  if (!canvas) throw new Error('useCanvas needs a Canvas above it');
  return canvas;
}
