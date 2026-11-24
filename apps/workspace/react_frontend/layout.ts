/** Canvas geometry with no React in it: free slots for new windows, snapping, and neighbours for the arrow keys. */

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface RectEntry {
  id: string;
  rect: Rect;
}

export const GRID = 24;
export const GAP = 24;
export const SNAP_THRESHOLD_PX = 8;
export const MIN_WIDTH = 280;
export const MIN_HEIGHT = 180;

const MAX_ROW_STEPS = 200;

export function snapToGrid(v: number, grid: number = GRID): number {
  return Math.round(v / grid) * grid;
}

/** True when `a`, grown by `gap` on every side, overlaps `b`. Touching edges do not count. */
export function intersects(a: Rect, b: Rect, gap = 0): boolean {
  return (
    a.x - gap < b.x + b.width &&
    a.x + a.width + gap > b.x &&
    a.y - gap < b.y + b.height &&
    a.y + a.height + gap > b.y
  );
}

export function isFree(rect: Rect, obstacles: Rect[], gap = GAP): boolean {
  return obstacles.every((o) => !intersects(rect, o, gap));
}

export function center(r: Rect): Point {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export function contains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function union(a: Rect, b: Rect): Rect {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** A slot for a window opened from `source`: right of it, below, left, above, then further right along its row. */
export function findSlotNear(source: Rect, size: Size, obstacles: Rect[]): Rect {
  const { width, height } = size;
  // Rounded away from the source, so snapping never pulls a candidate into the gap.
  const up = (v: number) => Math.ceil(v / GRID) * GRID;
  const down = (v: number) => Math.floor(v / GRID) * GRID;
  const alignedY = snapToGrid(source.y);
  const alignedX = snapToGrid(source.x);
  const candidates: Rect[] = [
    { x: up(source.x + source.width + GAP), y: alignedY, width, height },
    { x: alignedX, y: up(source.y + source.height + GAP), width, height },
    { x: down(source.x - GAP - width), y: alignedY, width, height },
    { x: alignedX, y: down(source.y - GAP - height), width, height },
  ];
  const free = candidates.find((c) => isFree(c, obstacles));
  if (free) return free;

  let probe = candidates[0];
  for (let i = 0; i < MAX_ROW_STEPS; i += 1) {
    const blockers = obstacles.filter((o) => intersects(probe, o, GAP));
    if (blockers.length === 0) return probe;
    probe = { ...probe, x: up(Math.max(...blockers.map((b) => b.x + b.width)) + GAP) };
  }
  return probe;
}

/**
 * A slot for a window opened from the dock: centred on `point`, else the free
 * slot nearest to that. The nearest free slot keeps the centred one's x or y,
 * or sits one gap from some window's edge, so those are the only places tried.
 */
export function findSlotAround(point: Point, size: Size, obstacles: Rect[]): Rect {
  const origin = { x: snapToGrid(point.x - size.width / 2), y: snapToGrid(point.y - size.height / 2), ...size };
  if (isFree(origin, obstacles)) return origin;

  const up = (v: number) => Math.ceil(v / GRID) * GRID;
  const down = (v: number) => Math.floor(v / GRID) * GRID;
  const xs = new Set([origin.x]);
  const ys = new Set([origin.y]);
  obstacles.forEach((o) => {
    xs.add(up(o.x + o.width + GAP)).add(down(o.x - GAP - size.width));
    ys.add(up(o.y + o.height + GAP)).add(down(o.y - GAP - size.height));
  });

  let best = origin;
  let bestDist = Infinity;
  xs.forEach((x) => ys.forEach((y) => {
    const d = Math.hypot(x - origin.x, y - origin.y);
    if (d < bestDist && isFree({ ...origin, x, y }, obstacles)) {
      best = { ...origin, x, y };
      bestDist = d;
    }
  }));
  return best;
}

export interface Guide {
  axis: 'x' | 'y';
  /** Where the line sits on its axis: x for a vertical line, y for a horizontal one. */
  pos: number;
  from: number;
  to: number;
}

interface AxisMatch {
  value: number;
  dist: number;
  line: number;
  target: Rect;
}

function bestAxisMatch(
  start: number, size: number, others: Rect[], tStart: (r: Rect) => number, tSize: (r: Rect) => number, threshold: number,
): AxisMatch | null {
  let best: AxisMatch | null = null;
  const consider = (value: number, line: number, target: Rect) => {
    const dist = Math.abs(value - start);
    if (dist <= threshold && (!best || dist < best.dist)) best = { value, dist, line, target };
  };
  for (const o of others) {
    const s = tStart(o);
    const e = s + tSize(o);
    consider(s, s, o);
    consider(e - size, e, o);
    consider(s + tSize(o) / 2 - size / 2, s + tSize(o) / 2, o);
    consider(e + GAP, e + GAP, o);
    consider(s - GAP - size, s - GAP, o);
  }
  return best;
}

/** Where a dragged window lands: on a neighbour's edge, centre or standard gap when one is near, else on the grid. */
export function computeSnap(moving: Rect, others: Rect[], zoom: number): { x: number; y: number; guides: Guide[] } {
  const threshold = SNAP_THRESHOLD_PX / (zoom || 1);
  const mx = bestAxisMatch(moving.x, moving.width, others, (r) => r.x, (r) => r.width, threshold);
  const my = bestAxisMatch(moving.y, moving.height, others, (r) => r.y, (r) => r.height, threshold);
  const x = mx ? mx.value : snapToGrid(moving.x);
  const y = my ? my.value : snapToGrid(moving.y);

  const guides: Guide[] = [];
  if (mx) guides.push({ axis: 'x', pos: mx.line, from: Math.min(y, mx.target.y), to: Math.max(y + moving.height, mx.target.y + mx.target.height) });
  if (my) guides.push({ axis: 'y', pos: my.line, from: Math.min(x, my.target.x), to: Math.max(x + moving.width, my.target.x + my.target.width) });
  return { x, y, guides };
}

/** Which edges a resize handle moves: -1 the left or top one, 1 the right or bottom one, 0 neither. */
export interface ResizeDirection {
  x: -1 | 0 | 1;
  y: -1 | 0 | 1;
}

/** `start` with the handle's edges moved by (dx, dy). A moved edge lands on the grid, and the window keeps its minimum size. */
export function resizeRect(start: Rect, dir: ResizeDirection, dx: number, dy: number, snap = true): Rect {
  const land = (v: number) => (snap ? snapToGrid(v) : v);
  let left = start.x;
  let right = start.x + start.width;
  let top = start.y;
  let bottom = start.y + start.height;
  if (dir.x > 0) right = Math.max(land(right + dx), left + MIN_WIDTH);
  if (dir.x < 0) left = Math.min(land(left + dx), right - MIN_WIDTH);
  if (dir.y > 0) bottom = Math.max(land(bottom + dy), top + MIN_HEIGHT);
  if (dir.y < 0) top = Math.min(land(top + dy), bottom - MIN_HEIGHT);
  return { x: left, y: top, width: right - left, height: bottom - top };
}

export type Direction = 'left' | 'right' | 'up' | 'down';

// Distance off the axis counts double, so a window on the same row or column wins.
const OFF_AXIS_WEIGHT = 2;

/** The window an arrow key moves to from `from`, or null at the edge. */
export function findNeighbor(from: Rect, candidates: RectEntry[], dir: Direction): string | null {
  const c = center(from);
  let bestId: string | null = null;
  let bestScore = Infinity;
  for (const { id, rect } of candidates) {
    const o = center(rect);
    const dx = o.x - c.x;
    const dy = o.y - c.y;
    const [primary, off] = dir === 'right' ? [dx, Math.abs(dy)]
      : dir === 'left' ? [-dx, Math.abs(dy)]
        : dir === 'down' ? [dy, Math.abs(dx)]
          : [-dy, Math.abs(dx)];
    if (primary <= 0) continue;
    const score = primary + OFF_AXIS_WEIGHT * off;
    if (score < bestScore || (score === bestScore && bestId !== null && id < bestId)) {
      bestScore = score;
      bestId = id;
    }
  }
  return bestId;
}

export function nearestTo(point: Point, candidates: RectEntry[]): string | null {
  let bestId: string | null = null;
  let bestDist = Infinity;
  for (const { id, rect } of candidates) {
    const o = center(rect);
    const d = Math.hypot(o.x - point.x, o.y - point.y);
    if (d < bestDist || (d === bestDist && bestId !== null && id < bestId)) {
      bestDist = d;
      bestId = id;
    }
  }
  return bestId;
}

/** The part of the canvas a container of `size` shows at `viewport`. */
export function visibleRect(viewport: { x: number; y: number; zoom: number }, size: Size): Rect {
  return { x: (0 - viewport.x) / viewport.zoom, y: (0 - viewport.y) / viewport.zoom, width: size.width / viewport.zoom, height: size.height / viewport.zoom };
}

/** The least pan that shows `target` with a `margin`, and `origin` too when both fit; null when nothing has to move. */
export function panToShow(visible: Rect, target: Rect, margin: number, origin?: Rect): Point | null {
  const inner = { x: visible.x + margin, y: visible.y + margin, width: visible.width - 2 * margin, height: visible.height - 2 * margin };
  const both = origin ? union(origin, target) : target;
  const want = both.width <= inner.width && both.height <= inner.height ? both : target;
  if (contains(inner, want)) return null;
  let { x, y } = visible;
  if (want.x < inner.x) x = want.x - margin;
  else if (want.x + want.width > inner.x + inner.width) x = want.x + want.width + margin - visible.width;
  if (want.y < inner.y) y = want.y - margin;
  else if (want.y + want.height > inner.y + inner.height) y = want.y + want.height + margin - visible.height;
  return { x, y };
}
