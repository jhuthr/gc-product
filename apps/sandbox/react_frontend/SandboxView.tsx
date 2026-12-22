// A sandbox's own page, as a desktop: a menu bar, windows over a backdrop, and a dock of its terminal, browser,
// coding agents, editor and settings. The settings are what it is doing, its preview links, where agents reach its
// browser, its runs and how it is set up. The window in front is in the page's address (`?w=terminal`), so a reload
// or a link keeps it.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  OpenLink, OwnChrome, SkeletonCard, UserMenu, defineView, entityPath, useEntities, useEntity, useEntityQuery, useHost, type ViewProps,
} from '@graphcore/react-kernel';

import { DeleteDialog, SHARING_A_SANDBOX, SettingsDialog, ShareDialog } from './dialogs';
import { SandboxStrategies } from './generated/strategies';
import { errorText, useCompact, useNow, useReadiness, useRunWatch, useSandbox, useStrategy, useOptions, useTitle } from './hooks';
import { AgentsPane } from './windows/AgentsView';
import { BrowserPane } from './windows/BrowserView';
import { EditorPane } from './windows/FrameViews';
import { NewTabLink } from './windows/Shell';
import { DAEMONS, type ReadyState } from './windows/readiness';
import { TerminalPane } from './windows/TerminalView';
import {
  PHASE_LABEL, PHASE_TONE, RUN, RUN_TONE, ago, deskView, duration, environmentName, expiresAt, expiresSoon, expiryLine, firstLine, holdLimit, holds,
  idleLine, keptUntil, nameOf, newestFirst, phaseOf, runLabel, runState, runTook, setupFailure, setupState, sizeLine, startFailed,
  startingLine, windowOrigin, windowPath, WINDOW_LABEL, type DeskView, type EnvironmentEntity, type Phase, type RunEntity, type SandboxEntity,
  type WindowKind,
} from './model';
import {
  AgentsIcon, AlertIcon, BackIcon, BrowserIcon, Button, CheckIcon, CopyButton, Dot, DotsIcon, EditorIcon, ExternalIcon, GearIcon, IconButton, LABEL, Menu,
  Notice, Pill, PlayIcon, PreviewIcon, Problem, SandboxIcon, ShareIcon, Spin, Stage, StopIcon, Switch, TerminalIcon, TextInput, TrashIcon, XIcon,
} from './ui';

/** How many runs are listed before the rest are asked for. */
const RUNS_SHOWN = 8;
/** Where an agent running in a sandbox finds its browser's MCP server: the machine's own port for it (PROTOCOL.md). */
const INSIDE_MCP_URL = 'http://localhost:8931/mcp';

const ALL = (
  <OpenLink to="/sandbox" className="inline-flex h-7.5 items-center rounded-control border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-2">
    All sandboxes
  </OpenLink>
);

function SandboxPage({ entityId }: ViewProps) {
  const sandbox = useSandbox(entityId);
  if (!sandbox || sandbox.deleted) {
    return <div className="sandbox-app h-full"><Stage title="This sandbox was deleted" action={ALL}>Its machine and its saved state went with it.</Stage></div>;
  }
  if (sandbox.forbidden) {
    return <div className="sandbox-app h-full"><Stage title="This sandbox isn’t shared with you" action={ALL}>Ask its owner to share it with you.</Stage></div>;
  }
  return <Desktop sandbox={sandbox} />;
}

/**
 * What the dock offers: the sandbox's four windows, and its settings, each a window on the desktop. An item's
 * name is the word the address has for it (`?w=coding-agents`).
 */
type DockItem = 'terminal' | 'browser' | 'coding-agents' | 'editor' | 'settings';
type DockWindow = Exclude<DockItem, 'settings'>;
const DOCK: { item: DockItem; label: string; icon: ReactNode; tile: string }[] = [
  { item: 'terminal', label: 'Terminal', icon: <TerminalIcon size={22} />, tile: 'bg-fg text-on-fg' },
  { item: 'browser', label: 'Browser', icon: <BrowserIcon size={22} />, tile: 'bg-surface text-fg' },
  { item: 'coding-agents', label: 'Agents', icon: <AgentsIcon size={22} />, tile: 'bg-surface text-fg' },
  { item: 'editor', label: 'Editor', icon: <EditorIcon size={22} />, tile: 'bg-surface text-fg' },
  { item: 'settings', label: 'Settings', icon: <GearIcon size={22} />, tile: 'bg-surface-2 text-fg' },
];
const isDockItem = (value: string | null): value is DockItem => DOCK.some((each) => each.item === value);
const labelOf = (item: DockItem) => DOCK.find((each) => each.item === item)!.label;
/** The window a dock item shows, as the rest of the app names it. */
const kindOf = (item: DockWindow): Exclude<WindowKind, 'preview'> => (item === 'coding-agents' ? 'agents' : item);
/** The address's word for a desktop with no window in front. */
const NONE = 'none';
/** How far each window sits from the one before it, so the ones behind show their title bars. */
const STEP_X = 28;
const STEP_Y = 22;
/** Room kept under the windows for the dock. */
const DOCK_ROOM = 92;
/**
 * Room a window that fills the screen leaves at the bottom, so the dock stays in sight over it and another
 * window is one click away: the dock's height (its 44px tiles, their dots and its padding), 8px off the
 * bottom, and a gap.
 */
const FILL_ROOM = 80;

/** How far each edge of a window is from where it first opened, in pixels: what moving and resizing it change. */
type Edges = { top: number; left: number; right: number; bottom: number };
const STILL: Edges = { top: 0, left: 0, right: 0, bottom: 0 };
/** The smallest a window is made by its edges. */
const MIN_W = 288;
const MIN_H = 192;
/** How much of a window is kept on the desktop: enough of its title bar to take hold of it again. */
const KEEP = 80;
/** What a press on a window's frame takes hold of: its title bar moves it, an edge or a corner sizes it. */
type Hold = 'move' | 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';
const HANDLES: { hold: Exclude<Hold, 'move'>; className: string }[] = [
  { hold: 'n', className: '-top-1 inset-x-3 h-2 cursor-ns-resize' },
  { hold: 's', className: '-bottom-1 inset-x-3 h-2 cursor-ns-resize' },
  { hold: 'w', className: '-left-1 inset-y-3 w-2 cursor-ew-resize' },
  { hold: 'e', className: '-right-1 inset-y-3 w-2 cursor-ew-resize' },
  { hold: 'nw', className: '-top-1 -left-1 size-3.5 cursor-nwse-resize' },
  { hold: 'ne', className: '-top-1 -right-1 size-3.5 cursor-nesw-resize' },
  { hold: 'sw', className: '-bottom-1 -left-1 size-3.5 cursor-nesw-resize' },
  { hold: 'se', className: '-bottom-1 -right-1 size-3.5 cursor-nwse-resize' },
];

type Area = { width: number; height: number };

/**
 * A window's insets, fitted into a desktop of `area`: at least as big as a window can be (or the whole desktop,
 * when that is smaller), and with its start on the desktop. What was set is kept, so a desktop that grows again
 * gets the window back as it was.
 */
export function fitted(insets: Edges, area: Area | null): Edges {
  if (!area || !area.width || !area.height) return insets;
  const span = (start: number, end: number, size: number, least: number, grip: number): [number, number] => {
    const min = Math.min(least, size);
    let from = start;
    let to = size - end;
    if (to - from < min) to = from + min;
    // Shifted back onto the desktop, keeping its size, when the desktop has shrunk out from under it.
    const room = size - Math.min(grip, size);
    if (from > room) { to -= from - room; from = room; }
    if (to > size && to - from <= size && from > 0) { const over = Math.min(to - size, from); from -= over; to -= over; }
    return [from, size - to];
  };
  const [left, right] = span(insets.left, insets.right, area.width, MIN_W, KEEP);
  const [top, bottom] = span(Math.max(insets.top, 0), insets.bottom, area.height, MIN_H, 32);
  return { top, left, right, bottom };
}

/** Where a window's edges are when it first opens, as its CSS insets within the desktop. */
function homeOf(item: DockItem): Edges {
  const slot = DOCK.findIndex((each) => each.item === item);
  const back = DOCK.length - 1 - slot;
  return { top: 12 + slot * STEP_Y, left: 16 + slot * STEP_X, right: 16 + back * STEP_X, bottom: DOCK_ROOM + back * STEP_Y };
}

/**
 * A window's frame, given as a rectangle within a desktop of `area`, after the pointer has moved by `dx`, `dy`
 * holding `hold`: never smaller than a window can be, its title bar under the menu bar, and enough of it on the
 * desktop to take hold of again.
 */
export function heldFrame(from: { left: number; top: number; right: number; bottom: number }, area: { width: number; height: number },
  hold: Hold, dx: number, dy: number) {
  let { left, top, right, bottom } = from;
  if (hold === 'move') {
    // Kept under the menu bar and on the desktop, by its title bar.
    const x = Math.min(Math.max(dx, KEEP - right), area.width - KEEP - left);
    const y = Math.min(Math.max(dy, -top), area.height - 32 - top);
    return { left: left + x, top: top + y, right: right + x, bottom: bottom + y };
  }
  if (hold.includes('w')) left = Math.min(left + dx, right - MIN_W);
  if (hold.includes('e')) right = Math.max(right + dx, left + MIN_W, KEEP);
  if (hold.includes('n')) top = Math.min(Math.max(top + dy, 0), bottom - MIN_H, area.height - 32);
  if (hold.includes('s')) bottom = Math.max(bottom + dy, top + MIN_H);
  if (hold.includes('w')) left = Math.min(left, area.width - KEEP);
  return { left, top, right, bottom };
}

/**
 * The page, as a desktop: a menu bar naming the sandbox, its windows over a backdrop, and a dock that opens
 * them. A window stays as it was while it is behind another or minimized, so going back to it is instant;
 * closing it ends its connection. The window in front is in the address. A stopped sandbox shows only its
 * settings, filling the desktop, so how to start it is plain. One on its way up shows how far it has got, and
 * its windows come back, where they were, only once its machine's terminal, browser and editor answer: none
 * of them is on the page, or connects, before then.
 */
function Desktop({ sandbox }: { sandbox: SandboxEntity }) {
  const [search, setSearch] = useSearchParams();
  const power = usePower(sandbox);
  const { phase } = power;
  const on = phase === 'running' || phase === 'starting';
  const readiness = useReadiness(sandbox, phase);
  const view = deskView(phase, { ready: readiness.ready, stalled: readiness.phase === 'stalled', failed: !power.busy && startFailed(sandbox, !!power.error) });
  const parked = view !== 'windows';
  // Its settings, looked at while it starts; they go back to showing how far it has got once it is up or stopped.
  const [peek, setPeek] = useState(false);
  if (peek && (view === 'windows' || view === 'stopped')) setPeek(false);
  const asked = search.get('w');
  const front: DockItem | null = asked === NONE ? null : isDockItem(asked) ? asked : on ? 'terminal' : 'settings';
  // The open windows, back to front; a minimized one is still open.
  const [stack, setStack] = useState<DockItem[]>(front ? [front] : []);
  const [minimized, setMinimized] = useState<DockItem[]>([]);
  const [zoomed, setZoomed] = useState<DockItem[]>([]);
  const [edges, setEdges] = useState<Partial<Record<DockItem, Edges>>>({});
  useEffect(() => {
    if (!front) return;
    setStack((was) => [...was.filter((each) => each !== front), front]);
    setMinimized((was) => was.filter((each) => each !== front));
  }, [front]);
  useTitle(nameOf(sandbox));
  // The desktop's size: a window is fitted into it, so one never vanishes when the page gets smaller.
  const desk = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Area | null>(null);
  useEffect(() => {
    const element = desk.current;
    if (!element) return;
    const measure = () => {
      const { width, height } = element.getBoundingClientRect();
      setArea((was) => (was && was.width === width && was.height === height ? was : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [parked]);

  // A window chosen from the dock takes the keyboard once it is shown, as an app brought to the front does:
  // Tab goes on inside it, and not through the windows ahead of it on the page.
  const entering = useRef<DockItem | null>(null);
  useEffect(() => {
    const item = entering.current;
    if (!item || item !== front || minimized.includes(item)) return;
    const window = desk.current?.querySelector<HTMLElement>(`section[data-window="${item}"]`);
    if (!window || window.hidden) return;
    entering.current = null;
    window.focus({ preventScroll: true });
  }, [front, stack, minimized]);
  const choose = (next: DockItem | null) => {
    const query = new URLSearchParams(search);
    query.set('w', next ?? NONE);
    setSearch(query, { replace: true } as never);
  };
  /** The window that comes to the front when this one goes away. */
  const after = (leaving: DockItem) => [...stack].reverse().find((each) => each !== leaving && !minimized.includes(each)) ?? null;
  const close = (item: DockItem) => {
    setStack((was) => was.filter((each) => each !== item));
    setMinimized((was) => was.filter((each) => each !== item));
    setZoomed((was) => was.filter((each) => each !== item));
    setEdges((was) => ({ ...was, [item]: undefined }));
    if (item === front) choose(after(item));
  };
  const minimize = (item: DockItem) => {
    setMinimized((was) => [...was, item]);
    if (item === front) choose(after(item));
  };
  const zoom = (item: DockItem) => setZoomed((was) => (was.includes(item) ? was.filter((each) => each !== item) : [...was, item]));
  const shown = stack.filter((each) => !minimized.includes(each));
  // On a phone every window fills the desktop and the dock is a bar under it: no window to move, size or minimize.
  const compact = useCompact();
  const dock = !parked && (
    <Dock front={front} open={stack} compact={compact}
      onChoose={(item) => { entering.current = item; choose(item); }} />
  );

  return (
    // `isolate`: the desktop's layers (z-40) stack among themselves, under the shell's own controls such as the
    // agent mirror's "Agent view" button.
    <div className="sandbox-app sandbox-desktop relative isolate flex h-full flex-col overflow-hidden text-fg">
      <MenuBar sandbox={sandbox} phase={phase} front={view === 'stopped' ? 'settings' : parked ? null : front} />
      {/* Ahead of the windows for the keyboard, as it is how a window is reached; it sits at the bottom. */}
      {!compact && dock}
      <main ref={desk} aria-label="Desktop" className="relative min-h-0 flex-1">
        {view === 'stopped' && (
          <div className="absolute inset-0 z-40 bg-surface">
            <Page sandbox={sandbox} power={power} />
          </div>
        )}
        {parked && view !== 'stopped' && (
          <div className="absolute inset-0 z-40 flex flex-col bg-surface">
            {peek ? (
              <>
                <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line bg-surface-2 px-4 text-sm">
                  <span className="text-accent"><Spin /></span>
                  <span className="min-w-0 flex-1 truncate text-muted">Its windows open once it is running.</span>
                  <Button kind="ghost" onClick={() => setPeek(false)}>Show progress</Button>
                </div>
                <div className="min-h-0 flex-1"><Page sandbox={sandbox} power={power} /></div>
              </>
            ) : <Starting sandbox={sandbox} view={view} power={power} readiness={readiness} onSettings={() => setPeek(true)} />}
          </div>
        )}
        {!parked && shown.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-1/3 flex flex-col items-center gap-1 text-center">
            <span className="text-2xl font-bold tracking-tight text-fg/70">{nameOf(sandbox)}</span>
            <span className="text-sm text-muted">Open something from the dock.</span>
          </div>
        )}
        {/* Until it is running and answering, none of its windows is on the page: where each was is kept. */}
        {!parked && stack.map((each) => (
          <Window key={each} sandbox={sandbox} item={each} front={each === front} hidden={minimized.includes(each) || (compact && each !== front)}
            zoomed={compact || zoomed.includes(each)} compact={compact} layer={shown.indexOf(each) + 1} area={area}
            edges={edges[each] ?? STILL} onPlace={(to) => setEdges((was) => ({ ...was, [each]: to }))}
            onFocus={() => { if (each !== front) choose(each); }}
            onClose={() => close(each)} onMinimize={() => minimize(each)} onZoom={() => zoom(each)}>
            {each === 'settings'
              ? <Page sandbox={sandbox} power={power} />
              : <WindowArea sandbox={sandbox} kind={kindOf(each)} />}
          </Window>
        ))}
      </main>
      {compact && dock}
    </div>
  );
}

/** Across the top: the way back, the sandbox and how it is, the window in front, the time and the viewer; under a host, not the time. */
function MenuBar({ sandbox, phase, front }: { sandbox: SandboxEntity; phase: Phase; front: DockItem | null }) {
  const now = useNow(15_000);
  return (
    <header aria-label="Menu bar" className="sandbox-float relative z-40 shrink-0 px-safe pt-safe text-[13px]">
      <div className="flex h-8 items-center gap-1 px-1.5 touch:h-11">
      <OpenLink to="/sandbox" aria-label="All sandboxes" title="All sandboxes"
        className="inline-flex size-6.5 touch:size-tap shrink-0 items-center justify-center rounded-control text-muted outline-none hover:bg-fg/8 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent">
        <BackIcon />
      </OpenLink>
      <h1 className="flex min-w-0 items-center gap-1.5 px-1.5 text-[13px] font-semibold">
        <span aria-hidden className="text-accent"><SandboxIcon size={14} /></span>
        <span className="truncate">{nameOf(sandbox)}</span>
      </h1>
      {front && <span className="hidden shrink-0 px-1.5 font-medium text-muted sm:inline">{labelOf(front)}</span>}
      <span className="ml-auto flex shrink-0 items-center gap-1.5 px-1.5 text-xs text-muted">
        <Dot tone={PHASE_TONE[phase]} working={phase === 'starting' || phase === 'stopping'} />
        {PHASE_LABEL[phase]}
      </span>
      <OwnChrome>
        <time dateTime={new Date(now).toISOString()} className="hidden shrink-0 px-1.5 font-mono text-[11px] tabular-nums text-muted sm:inline">
          {new Date(now).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
        </time>
      </OwnChrome>
      {/* The account is on the sandboxes' list; on a phone the sandbox's name keeps the room. */}
      <span className="hidden sm:contents"><UserMenu /></span>
      </div>
    </header>
  );
}

/**
 * One window on the desktop: a title bar to move it by, with close, minimize and fill-the-screen at its
 * start, over its content, and edges and corners to size it by. Windows open one step apart, so the ones
 * behind show their title bars; a click on one that is behind brings it to the front.
 */
function Window({ sandbox, item, front, hidden, zoomed, compact = false, layer, area, edges, onPlace, onFocus, onClose, onMinimize, onZoom, children }: {
  sandbox: SandboxEntity; item: DockItem; front: boolean; hidden: boolean; zoomed: boolean; compact?: boolean; layer: number; area: Area | null; edges: Edges;
  onPlace: (to: Edges) => void; onFocus: () => void; onClose: () => void; onMinimize: () => void; onZoom: () => void;
  children: ReactNode;
}) {
  const { open } = useHost();
  const label = labelOf(item);
  const home = homeOf(item);
  // Filling the screen stops above the dock, which stays in sight; on a phone the dock is a bar under the desktop.
  const place: React.CSSProperties = zoomed ? { top: 0, left: 0, right: 0, bottom: compact ? 0 : FILL_ROOM } : fitted({
    top: home.top + edges.top, left: home.left + edges.left, right: home.right + edges.right, bottom: home.bottom + edges.bottom,
  }, area);
  // What the pointer took hold of, where it was then, and the frame and desktop it started from.
  const held = useRef<{ hold: Hold; x: number; y: number; frame: { left: number; top: number; right: number; bottom: number }; area: { width: number; height: number } } | null>(null);
  const take = (hold: Hold) => (event: React.PointerEvent<HTMLElement>) => {
    if (zoomed || event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    const self = (event.currentTarget as HTMLElement).closest('section')!;
    const box = self.getBoundingClientRect();
    const desk = self.parentElement!.getBoundingClientRect();
    held.current = {
      hold, x: event.clientX, y: event.clientY,
      frame: { left: box.left - desk.left, top: box.top - desk.top, right: box.right - desk.left, bottom: box.bottom - desk.top },
      area: { width: desk.width, height: desk.height },
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    event.preventDefault();
  };
  const follow = (event: React.PointerEvent<HTMLElement>) => {
    const was = held.current;
    if (!was) return;
    const to = heldFrame(was.frame, was.area, was.hold, event.clientX - was.x, event.clientY - was.y);
    onPlace({
      top: to.top - home.top, left: to.left - home.left,
      right: was.area.width - to.right - home.right, bottom: was.area.height - to.bottom - home.bottom,
    });
  };
  const letGo = () => { held.current = null; };
  const grip = (hold: Hold) => ({ onPointerDown: take(hold), onPointerMove: follow, onPointerUp: letGo, onPointerCancel: letGo });
  const light = 'flex size-3 items-center justify-center rounded-full text-fg/0 outline-none transition-colors group-hover/lights:text-fg/70 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent';
  const tone = front ? 'bg-fg/25 hover:bg-fg/40' : 'bg-fg/12 hover:bg-fg/30';
  return (
    <section aria-label={label} data-window={item} data-front={front ? '' : undefined} hidden={hidden} tabIndex={-1}
      style={{ ...place, zIndex: front ? 30 : layer }}
      onPointerDownCapture={(event) => { if (!(event.target as HTMLElement).closest('[data-lights]')) onFocus(); }}
      className={`sandbox-window absolute bg-surface outline-none ${zoomed ? '' : 'rounded-window'}`}>
      <div className={`flex h-full flex-col overflow-hidden ${zoomed ? '' : 'rounded-window'}`}>
      {compact ? (
        <div className="flex h-11 shrink-0 select-none items-center gap-1 border-b border-line bg-surface-2 pl-3 pr-1">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{label}</span>
          {item !== 'settings' && (
            <IconButton label="Open in a new window" onClick={() => void open(windowPath(sandbox.entity_id, kindOf(item)))}><ExternalIcon /></IconButton>
          )}
          <IconButton label={`Close ${label}`} onClick={onClose}><XIcon /></IconButton>
        </div>
      ) : (
      <div className={`flex h-8 shrink-0 cursor-default select-none items-center gap-2 border-b border-line px-3 ${front ? 'bg-surface-2' : 'bg-surface'}`}
        onDoubleClick={(event) => { if (!(event.target as HTMLElement).closest('button')) onZoom(); }}
        {...grip('move')}>
        <div data-lights className="group/lights flex items-center gap-1.5">
          <button type="button" aria-label={`Close ${label}`} title="Close" onClick={onClose} className={`${light} ${tone}`}>
            <svg viewBox="0 0 8 8" width="6" height="6" aria-hidden><path d="m1.5 1.5 5 5m0-5-5 5" stroke="currentColor" strokeWidth="1.4" /></svg>
          </button>
          <button type="button" aria-label={`Minimize ${label}`} title="Minimize" onClick={onMinimize} className={`${light} ${tone}`}>
            <svg viewBox="0 0 8 8" width="6" height="6" aria-hidden><path d="M1.2 4h5.6" stroke="currentColor" strokeWidth="1.4" /></svg>
          </button>
          <button type="button" aria-label={zoomed ? `Restore ${label}` : `Fill the screen with ${label}`} aria-pressed={zoomed}
            title={zoomed ? 'Restore' : 'Fill the screen'} onClick={onZoom} className={`${light} ${tone}`}>
            <svg viewBox="0 0 8 8" width="6" height="6" aria-hidden><path d="M1.5 4.5v2h2M6.5 3.5v-2h-2" stroke="currentColor" strokeWidth="1.4" fill="none" /></svg>
          </button>
        </div>
        <span className={`min-w-0 flex-1 truncate text-center text-xs ${front ? 'font-semibold text-fg' : 'font-medium text-muted'}`}>
          {label} <span className="font-normal text-muted">— {nameOf(sandbox)}</span>
        </span>
        {item === 'settings' ? <span className="w-11" /> : (
          <button type="button" aria-label="Open in a new window" title="Open in a new window"
            onClick={() => void open(windowPath(sandbox.entity_id, kindOf(item)))}
            className="-mr-1.5 ml-4 inline-flex size-6 items-center justify-center rounded-control text-muted outline-none hover:bg-fg/8 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
            <ExternalIcon />
          </button>
        )}
      </div>
      )}
      <div className="relative min-h-0 flex-1">
        {children}
        {/* A frame takes the pointer for itself: over a window behind, this catches the click that brings it forward. */}
        {!front && <div aria-hidden className="absolute inset-0 z-20" />}
      </div>
      </div>
      {!zoomed && HANDLES.map(({ hold, className }) => (
        <div key={hold} aria-hidden data-resize={hold} className={`absolute z-30 touch-none ${className}`} {...grip(hold)} />
      ))}
    </section>
  );
}

/** At the bottom: a tile for each window, a dot under the open ones. Always in sight: a window that fills the screen stops above it. */
function Dock({ front, open, compact = false, onChoose }: {
  front: DockItem | null; open: DockItem[]; compact?: boolean; onChoose: (item: DockItem) => void;
}) {
  if (compact) {
    // On a phone: a bar of tabs along the bottom, each named, the one in front marked.
    return (
      <nav aria-label="Dock" className="sandbox-float relative z-40 flex shrink-0 justify-around px-safe pb-safe pt-1">
        {DOCK.map((each) => (
          <button key={each.item} type="button" aria-label={each.label} aria-current={each.item === front ? 'true' : undefined}
            onClick={() => onChoose(each.item)}
            className={`flex min-h-tap min-w-0 flex-1 flex-col items-center gap-0.5 rounded-[10px] px-1 pb-1 pt-1 text-[11px] font-medium outline-none focus-visible:outline-2 focus-visible:outline-accent ${each.item === front ? 'text-fg' : 'text-muted'}`}>
            <span className={`sandbox-tile flex size-8 items-center justify-center rounded-[8px] [&_svg]:size-4.5 ${each.tile} ${each.item === front ? 'ring-2 ring-accent' : ''}`}>{each.icon}</span>
            <span className="max-w-full truncate">{each.label}</span>
          </button>
        ))}
      </nav>
    );
  }
  return (
    <div className="sandbox-dock pointer-events-none absolute inset-x-0 bottom-0 z-40 h-2">
      <nav aria-label="Dock" className="sandbox-float pointer-events-auto absolute inset-x-0 bottom-2 mx-auto flex w-fit items-end gap-1.5 rounded-[14px] px-2 pb-1.5 pt-2">
        {DOCK.map((each) => {
          const isOpen = open.includes(each.item);
          return (
            <button key={each.item} type="button" aria-label={each.label} aria-current={each.item === front ? 'true' : undefined}
              onClick={() => onChoose(each.item)}
              className="group/dock relative flex flex-col items-center gap-1 rounded-[10px] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              <span aria-hidden className="pointer-events-none absolute -top-9 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-control bg-fg px-2 py-1 text-xs font-medium text-on-fg opacity-0 transition-opacity group-hover/dock:opacity-100">
                {each.label}
              </span>
              <span className={`sandbox-tile flex size-11 items-center justify-center rounded-[10px] transition-transform duration-150 group-hover/dock:-translate-y-1.5 group-hover/dock:scale-110 group-active/dock:scale-100 motion-reduce:transition-none motion-reduce:group-hover/dock:translate-y-0 motion-reduce:group-hover/dock:scale-100 ${each.tile}`}>
                {each.icon}
              </span>
              <span aria-hidden className={`size-1 rounded-full ${isOpen ? (each.item === front ? 'bg-accent' : 'bg-fg/50') : 'bg-transparent'}`} />
            </button>
          );
        })}
      </nav>
    </div>
  );
}

/** What each step of starting says, and the daemon each window waits for. */
const DAEMON_LABEL: Record<(typeof DAEMONS)[number], string> = { terminal: 'Terminal', browser: 'Browser', editor: 'Editor' };

/**
 * In place of the desktop while the sandbox is on its way up: what it is doing, step by step, and how long it
 * has taken; or why it did not get there, with a way to try again. Its menu bar stays, so the way back does.
 */
function Starting({ sandbox, view, power, readiness, onSettings }: {
  sandbox: SandboxEntity; view: Exclude<DeskView, 'stopped' | 'windows'>; power: Power; readiness: ReadyState & { retry: () => void };
  onSettings: () => void;
}) {
  const now = useNow(1_000);
  const started = sandbox.started_at ? Date.parse(sandbox.started_at) : NaN;
  const took = Number.isNaN(started) ? null : duration(Math.max(0, now - started));
  const machine = sandbox.saved_at ? 'Restoring its saved state' : 'Setting up its machine';
  const failed = view === 'failed' || view === 'stalled';
  const why = view === 'failed'
    ? (power.error ? errorText(power.error) : sandbox.error) || 'Its machine could not be started.'
    : 'Its machine is running, but its terminal, browser and editor did not answer.';
  const steps: { label: string; state: 'done' | 'now' | 'next' | 'failed'; detail?: ReactNode }[] = [
    {
      label: machine,
      state: view === 'starting' ? 'now' : view === 'failed' ? 'failed' : 'done',
      detail: sandbox.saved_at && view === 'starting' ? 'Its files and its processes, as it was left' : undefined,
    },
    {
      label: 'Connecting to its terminal, browser and editor',
      state: view === 'connecting' ? 'now' : view === 'stalled' ? 'failed' : 'next',
      detail: (view === 'connecting' || view === 'stalled') && Object.keys(readiness.daemons).length > 0 ? (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {DAEMONS.map((each) => (
            <span key={each} className="inline-flex items-center gap-1">
              {readiness.daemons[each] ? <span className="text-good"><CheckIcon /></span> : <Spin size={12} />}
              {DAEMON_LABEL[each]}
            </span>
          ))}
        </span>
      ) : undefined,
    },
  ];
  return (
    <div className="flex h-full items-center justify-center overflow-y-auto p-6">
      <section aria-label={failed ? 'The sandbox did not start' : 'Starting'} aria-busy={!failed}
        className="flex w-full max-w-md flex-col gap-4 rounded-window border border-line bg-surface p-5 shadow-xs">
        <div className="flex items-start gap-3">
          <span className={`flex size-10 shrink-0 items-center justify-center rounded-window ${failed ? 'bg-bad/13 text-bad' : 'bg-accent text-on-accent'}`}>
            {failed ? <AlertIcon /> : <SandboxIcon size={20} />}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <h2 className="truncate text-base font-semibold tracking-tight">
              {failed ? `${nameOf(sandbox)} didn’t start` : `Starting ${nameOf(sandbox)}…`}
            </h2>
            <p role="status" className="text-sm text-muted">
              {failed ? 'Its windows open once it is running.' : view === 'starting' ? `${machine}…` : 'Connecting to its windows…'}
              {!failed && took && <span className="font-mono text-[11px] tabular-nums"> · {took}</span>}
            </p>
          </div>
        </div>
        <ol aria-label="Steps" className="flex flex-col gap-2.5">
          {steps.map((step) => (
            <li key={step.label} data-step={step.state} className="flex items-start gap-2.5 text-sm">
              <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                {step.state === 'done' && <span className="text-good"><CheckIcon /></span>}
                {step.state === 'now' && <span className="text-accent"><Spin /></span>}
                {step.state === 'next' && <span className="size-1.5 rounded-full bg-fg/25" />}
                {step.state === 'failed' && <span className="text-bad"><AlertIcon /></span>}
              </span>
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className={step.state === 'next' ? 'text-muted' : 'font-medium'}>{step.label}</span>
                {step.detail && <span className="text-xs text-muted">{step.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
        {failed && <Problem>{why}</Problem>}
        <div className="flex flex-wrap justify-end gap-1.5">
          <Button kind="ghost" className="mr-auto" onClick={onSettings}><GearIcon />Settings</Button>
          {/* The start may still be under way from this page: stopping it is always allowed. */}
          <Button onClick={() => void power.stop()}><StopIcon />{failed ? 'Stop it' : 'Cancel'}</Button>
          {failed && (
            <Button kind="primary" busy={power.busy} disabled={power.busy}
              onClick={() => { if (view === 'stalled') readiness.retry(); else void power.start(); }}>
              Try again
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}

/** One of the sandbox's windows inside its page, or why it cannot be shown now. */
function WindowArea({ sandbox, kind }: { sandbox: SandboxEntity; kind: Exclude<WindowKind, 'preview'> }) {
  const origin = windowOrigin(sandbox, kind);
  if (!origin) {
    return (
      <Stage title="Windows aren’t set up here">
        This deployment has no address to serve a sandbox’s windows from. An administrator sets its preview domain.
      </Stage>
    );
  }
  // Mounted only once the sandbox answers; it stays mounted while it is out of sight, and says for itself when
  // the connection drops.
  if (kind === 'terminal') return <TerminalPane sandbox={sandbox} embedded />;
  if (kind === 'browser') return <BrowserPane sandbox={sandbox} embedded />;
  if (kind === 'agents') return <AgentsPane sandbox={sandbox} embedded />;
  return <EditorPane sandbox={sandbox} origin={origin} embedded />;
}

/**
 * Starting and stopping, shown at once: the page says Starting from the click, settles when the sandbox's
 * entity says the same, and goes back to what it was when the request is refused.
 */
function usePower(sandbox: SandboxEntity) {
  const { run, busy, error, clearError } = useStrategy();
  const [pending, setPending] = useState<SandboxEntity['desired_state'] | null>(null);
  useEffect(() => {
    if (pending && sandbox.desired_state === pending) setPending(null);
  }, [pending, sandbox.desired_state]);
  // A refusal is about the start or stop it answered: once the sandbox has settled either way, it is past.
  const settled = phaseOf(sandbox);
  useEffect(() => {
    if (settled === 'running' || settled === 'stopped') clearError();
  }, [settled, clearError]);
  const set = async (to: SandboxEntity['desired_state']): Promise<boolean> => {
    setPending(to);
    const done = await run(to === 'running' ? SandboxStrategies.start(sandbox.entity_id) : SandboxStrategies.stop(sandbox.entity_id, {}));
    if (!done) setPending(null);
    return !!done;
  };
  return {
    phase: phaseOf(pending ? { ...sandbox, desired_state: pending } : sandbox),
    start: () => set('running'), stop: () => set('stopped'), busy, error,
  };
}
type Power = ReturnType<typeof usePower>;

function Page({ sandbox, power }: { sandbox: SandboxEntity; power: Power }) {
  const offer = useOptions();
  const navigate = useNavigate();
  const { open } = useHost();
  const [dialog, setDialog] = useState<'settings' | 'share' | 'delete' | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const runs = newestFirst(useEntities(useEntityQuery({ typeIds: [RUN], parentId: sandbox.entity_id, all: true, suspend: true }).ids) as RunEntity[]);
  const { phase } = power;
  // A running command's time is counted by the second; nothing else on the page needs more than the minute.
  const now = useNow(phase === 'running' && runs.some((run) => !run.ended_at) ? 1_000 : 15_000);
  const name = nameOf(sandbox);
  const gone = phase === 'gone';
  const on = phase === 'running' || phase === 'starting';
  const size = offer.options?.sizes.find((each) => each.name === sandbox.size);
  // The environment it was created from, when the viewer can still read it, and the run of its setup script.
  const from = useEntity(sandbox.environment ?? null) as EnvironmentEntity | null;
  const environment = from && !from.deleted && !from.forbidden ? from : null;
  const setupRun = runs.find((each) => each.entity_id === sandbox.setup_run) ?? null;
  const setup = setupState(setupRun, phase === 'running');
  const seeOutput = setupRun && (
    <OpenLink to={entityPath(setupRun.entity_id)} className="inline-flex h-7.5 items-center rounded-control border border-line bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-2">
      See its output
    </OpenLink>
  );

  /** Opening a preview is using the sandbox, so a stopped one is started first. */
  const openPreview = async (port: number) => {
    setOpening(`preview${port}`);
    const ready = on || await power.start();
    setOpening(null);
    if (ready) await open(windowPath(sandbox.entity_id, 'preview', { port }));
  };

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-center gap-3">
          <span className="flex size-10 shrink-0 items-center justify-center rounded-window bg-accent text-on-accent"><SandboxIcon size={20} /></span>
          {/* Wide enough to read: on a narrow page the buttons go under it and do not squeeze it. */}
          <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-0.5">
            <div className="flex min-w-0 items-center gap-2.5">
              {/* The menu bar holds the page's h1, the sandbox's name; its settings are a part of the page. */}
              <h2 className="truncate text-xl font-bold tracking-tight">{name}</h2>
              <span role="status"><Pill tone={PHASE_TONE[phase]} working={phase === 'starting' || phase === 'stopping'}>{PHASE_LABEL[phase]}</Pill></span>
            </div>
            {/* On a phone the line wraps: its first part says when the sandbox stops or loses its state. */}
            <p className="text-sm text-muted sm:truncate">
              {statusLine(sandbox, phase, now, holds(runs))}
              {sandbox.size && <> · {sandbox.size}{size ? ` (${sizeLine(size)})` : ''}</>}
              {environment && <> · from {environmentName(environment)}</>}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {!gone && (on
              ? <Button onClick={() => void power.stop()} disabled={power.busy}><StopIcon />Stop</Button>
              : <Button kind="primary" onClick={() => void power.start()} disabled={power.busy}><PlayIcon />Start</Button>)}
            <Button onClick={() => setDialog('share')}><ShareIcon />Share</Button>
            <Menu label="More" icon={<DotsIcon />} items={[
              { label: 'Settings', icon: <GearIcon />, disabled: gone, onSelect: () => setDialog('settings') },
              { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
            ]} />
          </div>
        </header>

        <Problem>{power.error && errorText(power.error)}</Problem>
        {gone && (
          <Notice tone="bad" action={<Button kind="danger" onClick={() => setDialog('delete')}>Delete</Button>}>
            <p className="font-medium">Its saved state is gone</p>
            <p className="text-muted">It stayed stopped longer than its saved state is kept, or its machine was deleted at the provider. Nothing of it can be started. Delete it and create another.</p>
          </Notice>
        )}
        {!gone && sandbox.error && (
          <Notice tone="bad">
            <p className="font-medium">Something is in the way</p>
            <p className="text-muted">{sandbox.error}. This is tried again every 30 seconds.</p>
          </Notice>
        )}
        {expiresSoon(sandbox, now) && (
          <Notice tone="warn" action={<Button onClick={() => void power.start()}>Start</Button>}>
            {expiryLine(sandbox, now)}
          </Notice>
        )}
        {!gone && setupRun && (setup === 'running' || setup === 'paused') && (
          <Notice tone="info" action={seeOutput}>
            <p className="font-medium">{setup === 'running' ? 'Setting up' : 'Setup is paused'}</p>
            <p className="text-muted">
              {setup === 'running'
                ? 'Its environment’s setup script is still running. The sandbox is ready to work in when it ends.'
                : 'Its environment’s setup script stopped with the sandbox, and carries on when the sandbox starts.'}
            </p>
          </Notice>
        )}
        {!gone && setupRun && setup === 'failed' && (
          <Notice tone="bad" action={seeOutput}>
            <p className="font-medium">{setupFailure(setupRun)}</p>
            <p className="text-muted">Its environment’s setup script did not finish, so the sandbox may be missing what the script sets up. Its output says why.</p>
          </Notice>
        )}

        <Section title="Previews" hint="An app listening on one of these ports gets a link. Anyone you share the sandbox with can open it."
          action={!gone && <Button kind="ghost" onClick={() => setDialog('settings')}>Edit ports</Button>}>
          {(sandbox.ports ?? []).length === 0 ? (
            <p className="text-sm text-muted">No preview ports yet. Add the ports your apps listen on, such as 3000.</p>
          ) : (
            <ul className="-mx-1 flex flex-col">
              {(sandbox.ports ?? []).map((port) => {
                const url = sandbox.preview_urls?.[String(port)];
                return (
                  <li key={port} className="flex h-8.5 items-center gap-1 rounded-control px-1 hover:bg-surface-2">
                    <button type="button" disabled={gone || !url} onClick={() => void openPreview(port)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left outline-none focus-visible:underline disabled:opacity-50">
                      <span className="text-muted">{opening === `preview${port}` ? <Spin /> : <PreviewIcon />}</span>
                      <span className="w-14 shrink-0 font-mono text-sm font-medium">:{port}</span>
                      <span className="truncate font-mono text-xs text-muted">{url ?? 'No address on this deployment'}</span>
                    </button>
                    {url && <CopyButton text={url} label={`Copy the link to port ${port}`} />}
                    {url && (
                      <NewTabLink href={url} label={`Open port ${port} in a new tab`}
                        className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                        <ExternalIcon />
                      </NewTabLink>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>

        {!gone && sandbox.mcp_url && (
          <Section title="Agents" hint="An agent connects here to use the sandbox’s browser: from outside signed in as someone who may change the sandbox, from inside as it is. Open the Browser window to watch it, and to take control.">
            {([
              ['Browser, over MCP', sandbox.mcp_url, 'Copy the address agents use'],
              // The same server, for an agent started in the sandbox itself: no sign-in, and no way in from outside.
              ['From inside the sandbox', INSIDE_MCP_URL, 'Copy the address agents inside the sandbox use'],
            ] as const).map(([label, url, copy]) => (
              <div key={label} className="-mx-1 flex h-8.5 items-center gap-2 rounded-control px-1 hover:bg-surface-2">
                <span className="text-muted"><BrowserIcon /></span>
                <span className="shrink-0 text-sm font-medium">{label}</span>
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted">{url}</span>
                <CopyButton text={url} label={copy} />
              </div>
            ))}
          </Section>
        )}

        <Runs sandbox={sandbox} runs={runs} phase={phase} now={now} />
      </div>

      {dialog === 'settings' && <SettingsDialog sandbox={sandbox} offer={offer} onClose={() => setDialog(null)} />}
      {dialog === 'share' && <ShareDialog entityId={sandbox.entity_id} name={name} onClose={() => setDialog(null)}>{SHARING_A_SANDBOX}</ShareDialog>}
      {dialog === 'delete' && (
        <DeleteDialog entityId={sandbox.entity_id} title={`Delete “${name}”?`} onClose={() => setDialog(null)} onDeleted={() => navigate('/sandbox')}>
          This deletes the sandbox with its machine, its saved disk
          {runs.length ? ` and the record of its ${runs.length} ${runs.length === 1 ? 'run' : 'runs'}` : ''}. Anything in it that
          isn’t pushed or copied elsewhere is lost. It can’t be undone.
        </DeleteDialog>
      )}
    </div>
  );
}

/** The line under the name: when it stops by itself, or how long its saved state is kept. */
function statusLine(sandbox: SandboxEntity, phase: Phase, now: number, held: boolean): string {
  if (phase === 'running') return idleLine(sandbox, now, held);
  if (phase === 'starting') return startingLine(sandbox);
  if (phase === 'stopping') return 'Saving its disk and processes';
  if (phase === 'gone') return 'Its saved state was deleted';
  // About to be deleted, the warning below the header says so: this line does not say it twice.
  const expires = expiresAt(sandbox);
  if (expires !== null && expiresSoon(sandbox, now) && expires > now) return keptUntil(expires);
  return expiryLine(sandbox, now) ?? 'Stopped';
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3 rounded-window border border-line bg-surface p-4 shadow-xs">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className={`${LABEL} text-muted`}>{title}</h3>
          {hint && <p className="text-xs text-muted">{hint}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A fresh id for each command sent, so a request that is retried on the way starts the command once. */
const requestId = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

function Runs({ sandbox, runs, phase, now }: { sandbox: SandboxEntity; runs: RunEntity[]; phase: Phase; now: number }) {
  const { run, busy, error, clearError } = useStrategy();
  const [command, setCommand] = useState('');
  const [hold, setHold] = useState(false);
  const [all, setAll] = useState(false);
  const usable = phase === 'running';
  const shown = all ? runs : runs.slice(0, RUNS_SHOWN);
  // The deployment's maximum, as every run of it carries it.
  const holdMax = runs.length ? holdLimit(runs[0]) : null;
  useRunWatch(shown.filter((each) => !each.ended_at), usable);

  const start = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = command.trim();
    if (!text || !usable || busy) return;
    const started = await run(SandboxStrategies.runCommand(sandbox.entity_id, { command: text, hold, wait: false, request_id: requestId() }));
    if (started) setCommand('');
  };

  return (
    <Section title="Runs" hint="A command that carries on in the sandbox with no window open. Its output is kept in the sandbox.">
      <form onSubmit={start} className="flex flex-col gap-2">
        <div className="flex gap-2">
          <label htmlFor="sandbox-command" className="sr-only">Command</label>
          <div className="flex h-7.5 min-w-0 flex-1 items-center rounded-control border border-line bg-surface focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
            <span aria-hidden className="pl-2.5 font-mono text-sm text-muted">$</span>
            <input id="sandbox-command" value={command} disabled={!usable} spellCheck={false} autoComplete="off" autoCapitalize="off"
              onChange={(event) => { setCommand(event.target.value); if (error) clearError(); }}
              placeholder={usable ? 'npm test' : 'Start the sandbox to run a command'}
              className="h-full min-w-0 flex-1 bg-transparent px-2 font-mono text-sm text-fg outline-none placeholder:font-sans placeholder:text-muted disabled:cursor-not-allowed" />
          </div>
          <Button type="submit" busy={busy} disabled={!usable || !command.trim()}>Run</Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Switch checked={hold} onChange={setHold} disabled={!usable} label="Held run" />
          <span className="text-xs text-muted">
            Keeps the sandbox on until the command ends{holdMax ? `, for ${holdMax} at most` : ''}. For a job that must finish, not for a server.
          </span>
        </div>
        <Problem>{error && errorText(error)}</Problem>
      </form>
      {runs.length === 0 ? (
        <p className="text-sm text-muted">No runs yet.</p>
      ) : (
        <ul className="-mx-1 flex flex-col">
          {shown.map((each) => {
            const state = runState(each, usable);
            return (
              <li key={each.entity_id}>
                <OpenLink to={entityPath(each.entity_id)}
                  className="flex h-8.5 items-center gap-2.5 rounded-control px-1 outline-none hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  <Pill tone={RUN_TONE[state]} working={state === 'running'}>{runLabel(each, usable)}</Pill>
                  <span className="min-w-0 flex-1 truncate font-mono text-sm">{firstLine(each.command)}</span>
                  {each.entity_id === sandbox.setup_run
                    ? <span className="hidden shrink-0 text-xs text-muted sm:inline">Setup</span>
                    : each.hold && <span className="hidden shrink-0 text-xs text-muted sm:inline">{each.hold_released_at ? 'Held run, released' : 'Held run'}</span>}
                  <span className="shrink-0 text-xs tabular-nums text-muted">{state === 'running' ? runTook(each, now) : ago(each.started_at, now)}</span>
                </OpenLink>
              </li>
            );
          })}
        </ul>
      )}
      {runs.length > RUNS_SHOWN && (
        <div><Button kind="ghost" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${runs.length}`}</Button></div>
      )}
    </Section>
  );
}

export const SandboxView = defineView('sandbox.sandbox', SandboxPage, {
  label: 'Sandbox',
  for: { default: ['sandbox.Sandbox'] },
  fallback: <div className="mx-auto flex max-w-4xl flex-col gap-4 p-8"><SkeletonCard lines={2} /><SkeletonCard lines={3} /></div>,
});
