import { useId, type ReactNode } from 'react';
import { ViewportPortal, useStore } from '@xyflow/react';
import { useEntity } from '@graphcore/react-kernel';

import { useCanvasState, type CanvasState, type Ghost } from './canvasState';
import { useCanvas } from './controller';
import { FitIcon, MinusIcon, PlusIcon } from './icons';
import { GRID, type Guide } from './layout';
import type { WindowEntity } from './shared';
import { useWindowTitle } from './titles';

const LEVEL = 4;
const MIN_SPACING = 12;

/** The coarse dot spacing for a zoom, and how visible the finer level a quarter as far apart is. */
export function dotLevels(zoom: number) {
  const k = Math.ceil(Math.log((MIN_SPACING * LEVEL) / (GRID * zoom)) / Math.log(LEVEL));
  const coarse = GRID * LEVEL ** k;
  const fineOpacity = Math.min(1, Math.max(0, Math.log(((coarse / LEVEL) * zoom) / MIN_SPACING) / Math.log(LEVEL)));
  return { coarse, fine: coarse / LEVEL, fineOpacity };
}

function Dots({ id, spacing, x, y, radius }: { id: string; spacing: number; x: number; y: number; radius: number }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width={spacing} height={spacing} x={(x % spacing) - spacing / 2} y={(y % spacing) - spacing / 2}>
      <circle cx={spacing / 2} cy={spacing / 2} r={radius} className="gc-dot" />
    </pattern>
  );
}

/**
 * The snap grid as dots that keep their size on screen at any zoom: the
 * spacing steps by four, so the canvas is never a dense mesh zoomed out or
 * empty zoomed in.
 */
export function CanvasBackground() {
  const [x, y, zoom] = useStore((s) => s.transform);
  const id = useId().replace(/:/g, '');
  const { coarse, fine, fineOpacity } = dotLevels(zoom);
  return (
    <svg className="react-flow__background absolute inset-0 h-full w-full" data-testid="canvas-background" aria-hidden>
      <defs>
        <Dots id={`${id}-coarse`} spacing={coarse * zoom} x={x} y={y} radius={1.1} />
        <Dots id={`${id}-fine`} spacing={fine * zoom} x={x} y={y} radius={0.9} />
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id}-fine)`} opacity={fineOpacity} />
      <rect width="100%" height="100%" fill={`url(#${id}-coarse)`} />
    </svg>
  );
}

/** The lines a dragged window is snapped to, and the outlines of windows about to open. */
export function CanvasMarks({ state }: { state: CanvasState }) {
  const guides = useCanvasState(state, (s) => s.guides);
  const ghosts = useCanvasState(state, (s) => s.ghosts);
  return guides.length === 0 && ghosts.length === 0 ? null : <Marks guides={guides} ghosts={ghosts} />;
}

function Marks({ guides, ghosts }: { guides: Guide[]; ghosts: Ghost[] }) {
  // One pixel on screen, whatever the zoom.
  const line = 1 / useStore((s) => s.transform[2]);
  return (
    <ViewportPortal>
      {guides.map((g, i) => (
        <div key={i} data-testid="snap-guide" className="gc-guide" style={{
          transform: g.axis === 'x' ? `translate(${g.pos}px, ${g.from}px)` : `translate(${g.from}px, ${g.pos}px)`,
          width: g.axis === 'x' ? line : g.to - g.from,
          height: g.axis === 'x' ? g.to - g.from : line,
        }} />
      ))}
      {ghosts.map((g) => (
        <div key={g.key} data-testid="window-ghost" className="gc-ghost" style={{ transform: `translate(${g.rect.x}px, ${g.rect.y}px)`, width: g.rect.width, height: g.rect.height }}>
          Opening {g.label}…
        </div>
      ))}
    </ViewportPortal>
  );
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="rounded-[4px] border border-fg/10 bg-fg/6 px-1.5 py-0.5 font-mono text-[10px] text-fg">{children}</kbd>;
}

/** Says the keyboard has the canvas, which window is highlighted, and the keys that work. */
export function ModeIndicator({ state }: { state: CanvasState }) {
  const navigating = useCanvasState(state, (s) => s.navigating && !s.focusedId);
  const selectedId = useStore((s) => s.nodes.find((n) => n.selected)?.id ?? null);
  const win = useEntity(navigating ? selectedId : null) as WindowEntity | null;
  const name = useWindowTitle(win);
  if (!navigating) return null;
  return (
    <div data-testid="mode-indicator" className="gc-float absolute left-1/2 top-3 z-30 flex h-9 -translate-x-1/2 items-center gap-3 rounded-[8px] px-3 text-[11px] text-muted">
      <span className="font-semibold tracking-wider text-fg">NAVIGATE</span>
      {win && <span data-testid="mode-window" className="max-w-[160px] truncate text-fg">{name}</span>}
      <span aria-hidden className="h-4 w-px bg-fg/10" />
      <span><Key>←↑→↓</Key> move</span>
      <span><Key>+ −</Key> zoom</span>
      <span><Key>[ ]</Key> back / forward</span>
      <span><Key>↵</Key> / <Key>⌃Space</Key> open</span>
      <span><Key>esc</Key> canvas</span>
    </div>
  );
}

/** The zoom as a number, steps either way, back to 100%, and every window in view at once. */
export function ZoomControl() {
  const canvas = useCanvas();
  const zoom = useStore((s) => s.transform[2]);
  const button = 'flex h-7 min-w-7 items-center justify-center rounded-control text-muted hover:bg-fg/6 hover:text-fg';
  return (
    <div data-testid="zoom-control" className="gc-float absolute bottom-4 left-3 z-10 flex h-9 items-center rounded-[8px] p-1 text-xs">
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={() => canvas.zoomBy(-1)} className={button}><MinusIcon size={14} /></button>
      <button type="button" aria-label="Zoom to 100%" title="Zoom to 100%" data-testid="zoom-level" onClick={canvas.resetZoom} className={`${button} w-11 font-medium tabular-nums`}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={() => canvas.zoomBy(1)} className={button}><PlusIcon size={14} /></button>
      <span aria-hidden className="mx-1 h-4 w-px bg-fg/10" />
      <button type="button" aria-label="Show all windows" title="Show all windows" data-testid="show-all" onClick={canvas.showAll} className={button}><FitIcon size={14} /></button>
    </div>
  );
}
