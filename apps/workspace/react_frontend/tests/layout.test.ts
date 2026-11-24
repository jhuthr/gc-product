import { describe, expect, it } from 'vitest';

import {
  GAP, GRID, MIN_HEIGHT, MIN_WIDTH, computeSnap, findNeighbor, findSlotAround, findSlotNear, intersects, nearestTo,
  panToShow, resizeRect, visibleRect, type Rect, type RectEntry,
} from '../layout';

const SIZE = { width: 432, height: 312 };
const rect = (x: number, y: number, width = SIZE.width, height = SIZE.height): Rect => ({ x, y, width, height });

function expectFree(r: Rect, obstacles: Rect[]) {
  expect(Math.abs(r.x % GRID)).toBe(0);
  expect(Math.abs(r.y % GRID)).toBe(0);
  obstacles.forEach((o) => expect(intersects(r, o, GAP)).toBe(false));
}

describe('a window opened from another', () => {
  const source = rect(0, 0);

  it('goes right of it, top-aligned', () => {
    const r = findSlotNear(source, SIZE, [source]);
    expect(r.y).toBe(0);
    expect(r.x).toBeGreaterThanOrEqual(source.width + GAP);
    expect(r.x).toBeLessThan(source.width + GAP + GRID);
  });

  it('goes below, then left, then above, as each side fills', () => {
    const obstacles = [source];
    const placed: Rect[] = [];
    for (let i = 0; i < 4; i += 1) {
      const r = findSlotNear(source, SIZE, obstacles);
      placed.push(r);
      obstacles.push(r);
    }
    const [right, below, left, above] = placed;
    expect(right.x).toBeGreaterThan(0);
    expect(below).toMatchObject({ x: 0 });
    expect(below.y).toBeGreaterThan(0);
    expect(left).toMatchObject({ y: 0 });
    expect(left.x).toBeLessThan(0);
    expect(above).toMatchObject({ x: 0 });
    expect(above.y).toBeLessThan(0);
    placed.forEach((r) => expectFree(r, obstacles.filter((o) => o !== r)));
  });

  it('continues along the row when every side is taken', () => {
    const obstacles = [source];
    for (let i = 0; i < 4; i += 1) obstacles.push(findSlotNear(source, SIZE, obstacles));
    const r = findSlotNear(source, SIZE, obstacles);
    expect(r.y).toBe(0);
    expect(r.x).toBeGreaterThan(obstacles[1].x + obstacles[1].width);
    expectFree(r, obstacles);
  });

  it('never lands in the gap of a window that is off the grid', () => {
    const odd = rect(5, 7, 421, 319);
    expectFree(findSlotNear(odd, SIZE, [odd]), [odd]);
  });
});

describe('a window opened from the dock', () => {
  it('is centred on the point when nothing is there', () => {
    const r = findSlotAround({ x: 1000, y: 500 }, SIZE, []);
    expect(Math.abs(r.x + r.width / 2 - 1000)).toBeLessThanOrEqual(GRID / 2);
    expect(Math.abs(r.y + r.height / 2 - 500)).toBeLessThanOrEqual(GRID / 2);
  });

  it('takes the nearest free slot when the centre is taken', () => {
    const blocker = rect(784, 344);
    expectFree(findSlotAround({ x: 1000, y: 500 }, SIZE, [blocker]), [blocker]);
  });

  it('finds a free slot on a crowded canvas, however far it is', () => {
    const obstacles: Rect[] = [];
    for (let i = -5; i <= 5; i += 1) for (let j = -5; j <= 5; j += 1) obstacles.push(rect(i * 480, j * 360));
    expectFree(findSlotAround({ x: 0, y: 0 }, SIZE, obstacles), obstacles);
  });

  it('finds the nearest one between large windows a little apart', () => {
    const big = { width: 1280, height: 720 };
    const obstacles = [{ x: -408, y: -9936, ...big }, { x: -408, y: -9168, ...big }];
    const r = findSlotAround({ x: 240, y: -9226 }, big, obstacles);
    expectFree(r, obstacles);
    // Above the upper window is nearer than below the lower one, or beside either.
    expect(r).toMatchObject({ x: -408, y: -9936 - GAP - 720 });
  });
});

describe('a dragged window', () => {
  const target = { x: 480, y: 480, width: 400, height: 300 };

  it('snaps to a near neighbour’s edge and shows a guide there', () => {
    const r = computeSnap({ x: 485, y: 900, width: 200, height: 100 }, [target], 1);
    expect(r.x).toBe(480);
    expect(r.guides).toEqual([expect.objectContaining({ axis: 'x', pos: 480 })]);
  });

  it('falls back to the grid outside the threshold, with no guide', () => {
    const r = computeSnap({ x: 493, y: 1000, width: 200, height: 100 }, [{ ...target, x: 483 }], 1);
    expect(r.x).toBe(504);
    expect(r.guides).toHaveLength(0);
  });

  it('sits one gap from a neighbour', () => {
    expect(computeSnap({ x: 880 + GAP + 3, y: 2000, width: 200, height: 100 }, [target], 1).x).toBe(880 + GAP);
  });

  it('reaches twice as far at half zoom', () => {
    const moving = { x: 483 + 14, y: 2000, width: 200, height: 100 };
    const off = { ...target, x: 483 };
    expect(computeSnap(moving, [off], 1).guides).toHaveLength(0);
    expect(computeSnap(moving, [off], 0.5).x).toBe(483);
  });

  it('snaps each axis on its own', () => {
    const r = computeSnap({ x: 483, y: 477, width: 400, height: 300 }, [{ ...target, x: 1200 }, { ...target, y: 1200 }], 1);
    expect(r).toMatchObject({ x: 480, y: 480 });
    expect(r.guides).toHaveLength(2);
  });
});

describe('a resized window', () => {
  const start = rect(48, 48, 480, 360);

  it('lands the moved edges on the grid and keeps the others', () => {
    expect(resizeRect(start, { x: 1, y: 1 }, 100, 50)).toEqual(rect(48, 48, 576, 408));
    expect(resizeRect(start, { x: -1, y: 0 }, -100, 999)).toEqual(rect(-48, 48, 576, 360));
  });

  it('keeps the far edge of a window that is off the grid', () => {
    const r = resizeRect(rect(5, 7, 421, 319), { x: -1, y: -1 }, -20, -20);
    expect(r.x + r.width).toBe(426);
    expect(r.y + r.height).toBe(326);
    expect(Math.abs(r.x % GRID)).toBe(0);
  });

  it('never goes under the minimum size', () => {
    expect(resizeRect(start, { x: 1, y: 1 }, -2000, -2000)).toEqual(rect(48, 48, MIN_WIDTH, MIN_HEIGHT));
    const fromLeft = resizeRect(start, { x: -1, y: -1 }, 2000, 2000);
    expect(fromLeft).toMatchObject({ width: MIN_WIDTH, height: MIN_HEIGHT });
    expect(fromLeft.x + fromLeft.width).toBe(528);
  });

  it('follows the pointer exactly with snapping off', () => {
    expect(resizeRect(start, { x: 1, y: 0 }, 101, 0, false).width).toBe(581);
  });
});

describe('the arrow keys', () => {
  const at = (id: string, x: number, y: number): RectEntry => ({ id, rect: { x, y, width: 100, height: 100 } });
  const row = [at('a', 0, 0), at('b', 200, 0), at('c', 400, 0)];

  it('move to the next window in that direction, and stop at the edge', () => {
    expect(findNeighbor(row[1].rect, [row[0], row[2]], 'right')).toBe('c');
    expect(findNeighbor(row[2].rect, [row[0], row[1]], 'right')).toBeNull();
  });

  it('prefer a window on the same row to a nearer diagonal one', () => {
    expect(findNeighbor(row[0].rect, [at('diag', 150, 150), at('row', 300, 0)], 'right')).toBe('row');
  });

  it('move up and down a grid of windows', () => {
    const grid = [at('tl', 0, 0), at('bl', 0, 200), at('tr', 200, 0), at('br', 200, 200)];
    const others = (id: string) => grid.filter((e) => e.id !== id);
    expect(findNeighbor(grid[0].rect, others('tl'), 'down')).toBe('bl');
    expect(findNeighbor(grid[3].rect, others('br'), 'up')).toBe('tr');
    expect(findNeighbor(grid[3].rect, others('br'), 'left')).toBe('bl');
  });

  it('start from the window nearest a point', () => {
    expect(nearestTo({ x: 390, y: 40 }, [at('a', 0, 0), at('c', 400, 0)])).toBe('c');
    expect(nearestTo({ x: 0, y: 0 }, [])).toBeNull();
  });
});

describe('showing a new window', () => {
  const visible = visibleRect({ x: 0, y: 0, zoom: 1 }, { width: 1000, height: 800 });

  it('moves nothing when it is already in view', () => {
    expect(panToShow(visible, rect(100, 100), 32)).toBeNull();
  });

  it('pans just far enough, keeping the window it came from in view when both fit', () => {
    const origin = rect(100, 100, 300, 300);
    expect(panToShow(visible, rect(900, 100, 300, 300), 32, origin)).toEqual({ x: 232, y: 0 });
  });

  it('shows the new window alone when both do not fit', () => {
    expect(panToShow(visible, rect(2000, 100, 300, 300), 32, rect(0, 100, 300, 300))).toEqual({ x: 1332, y: 0 });
  });

  it('sees more of the canvas zoomed out', () => {
    expect(visibleRect({ x: -100, y: 50, zoom: 0.5 }, { width: 1000, height: 800 })).toEqual({ x: 200, y: -100, width: 2000, height: 1600 });
  });
});
