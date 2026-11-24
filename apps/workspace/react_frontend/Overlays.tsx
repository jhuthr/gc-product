import { useId, type ReactNode } from 'react';
import { ViewportPortal, useStore } from '@xyflow/react';
import { useEntity } from '@graphcore/react-kernel';

import { useCanvasState, type CanvasState, type Ghost } from './canvasState';
import { useCanvas } from './controller';
import { GRID, type Guide } from './layout';
import type { WindowEntity } from './shared';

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
  return <kbd className="rounded bg-gray-100 px-1.5 py-0.5 font-mono text-[10px] text-gray-700 ring-1 ring-gray-300">{children}</kbd>;
}

/** Says the keyboard has the canvas, which window is highlighted, and the keys that work. */
export function ModeIndicator({ state }: { state: CanvasState }) {
  const navigating = useCanvasState(state, (s) => s.navigating && !s.focusedId);
  const selectedId = useStore((s) => s.nodes.find((n) => n.selected)?.id ?? null);
  const win = useEntity(navigating ? selectedId : null) as WindowEntity | null;
  if (!navigating) return null;
  return (
    <div data-testid="mode-indicator" className="absolute left-1/2 top-3 z-30 flex -translate-x-1/2 items-center gap-3 rounded-xl bg-white/95 px-3 py-1.5 text-[11px] text-gray-500 shadow-2xl ring-1 ring-blue-500/60 backdrop-blur">
      <span className="font-semibold tracking-wider text-blue-600">NAVIGATE</span>
      {win && <span data-testid="mode-window" className="max-w-[160px] truncate text-gray-900">{win.title || win.address}</span>}
      <span><Key>←↑→↓</Key> move</span>
      <span><Key>+ −</Key> zoom</span>
      <span><Key>↵</Key> / <Key>⌃Space</Key> open</span>
      <span><Key>esc</Key> canvas</span>
    </div>
  );
}

/** The zoom as a number, steps either way, back to 100%, and every window in view at once. */
export function ZoomControl() {
  const canvas = useCanvas();
  const zoom = useStore((s) => s.transform[2]);
  const button = 'flex h-7 min-w-7 items-center justify-center px-1.5 text-gray-600 hover:bg-gray-100';
  return (
    <div data-testid="zoom-control" className="absolute bottom-4 right-4 z-10 flex items-center overflow-hidden rounded-lg border border-gray-200 bg-white/95 text-xs shadow">
      <button type="button" aria-label="Zoom out" onClick={() => canvas.zoomBy(-1)} className={button}>−</button>
      <button type="button" aria-label="Zoom to 100%" title="Zoom to 100%" data-testid="zoom-level" onClick={canvas.resetZoom} className={`${button} w-12 tabular-nums`}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" aria-label="Zoom in" onClick={() => canvas.zoomBy(1)} className={button}>+</button>
      <button type="button" aria-label="Show all windows" title="Show all windows" data-testid="show-all" onClick={canvas.showAll} className={`${button} border-l border-gray-200`}>
        <svg aria-hidden width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />
        </svg>
      </button>
    </div>
  );
}
