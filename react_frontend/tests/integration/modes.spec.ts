import { expect, test, type Page } from '@playwright/test';
import {
  canvas, dragWindow, focusWindow, frameOf, leaveFocus, nodeOf, openWorkspace, placeOf, resetWorkspaces, runStrategy,
  shownWorkspace, windowIds, windowOf, windows,
} from './workspace';

const GRID = 24;
const dockAgents = (page: Page) => page.locator('[data-testid="open-app"]', { hasText: 'Agents' });
const zoomLevel = async (page: Page) => parseInt((await page.getByTestId('zoom-level').textContent()) ?? '', 10);

/** Put an Agents window at a place of its own, and answer its id. */
async function openAt(page: Page, x: number, y: number, width = 480, height = 360): Promise<string> {
  const before = await windowIds(page);
  const opened = await runStrategy(page, 'OpenWindow', await shownWorkspace(page), { address: '/agents', x, y, width, height });
  expect(opened.status).toBe('succeeded');
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

/** Every window in view, and the canvas's scale once the camera has settled. */
async function showAll(page: Page, id: string): Promise<number> {
  await page.getByTestId('show-all').click();
  await page.waitForTimeout(500);
  return (await nodeOf(page, id).boundingBox())!.width / (await placeOf(page, id)).width;
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('a window’s app takes input only when the window is focused, and then it fills the view', async ({ page }) => {
  const first = await openAt(page, 0, 0);
  const second = await openAt(page, 528, 0);
  await showAll(page, first);
  const before = (await nodeOf(page, first).boundingBox())!;

  // On the canvas the app is out of reach under the window's own layer; a double-click focuses the window.
  await expect(windowOf(page, first).getByTestId('window-content')).toHaveAttribute('inert', '');
  await windowOf(page, first).getByTestId('window-shield').dblclick();
  await expect(canvas(page)).toHaveAttribute('data-mode', 'focus');

  const view = (await canvas(page).boundingBox())!;
  await expect.poll(async () => (await nodeOf(page, first).boundingBox())!.width).toBeCloseTo(view.width - 32, 0);
  await expect.poll(async () => (await nodeOf(page, first).boundingBox())!.height).toBeCloseTo(view.height - 32, 0);
  await expect(nodeOf(page, second)).toHaveCSS('opacity', '0');
  await expect(page.getByRole('navigation', { name: 'Dock' })).toBeHidden();
  // The other window is still there, with its frame loaded.
  await expect(windowOf(page, second).locator('iframe')).toHaveCount(1);

  // Now the app takes the pointer and the keyboard.
  await frameOf(page, first).getByRole('button', { name: 'New agent' }).first().click();
  await expect.poll(() => page.frames().find((f) => f !== page.mainFrame() && f.parentFrame() === page.mainFrame())!.evaluate(() => document.hasFocus())).toBe(true);

  // Leaving focus puts the window and the camera back where they were.
  await leaveFocus(page);
  await expect.poll(async () => (await nodeOf(page, first).boundingBox())!.width).toBeCloseTo(before.width, 0);
  await expect.poll(async () => (await nodeOf(page, first).boundingBox())!.x).toBeCloseTo(before.x, 0);
  await expect(nodeOf(page, second)).toHaveCSS('opacity', '1');
  await expect(page.getByRole('navigation', { name: 'Dock' })).toBeVisible();
});

test('⌃Space moves between windows with the keyboard', async ({ page }) => {
  const left = await openAt(page, 0, 0);
  const right = await openAt(page, 528, 0);
  await showAll(page, left);
  await windowOf(page, left).getByTestId('window-title').click();
  await expect(nodeOf(page, left)).toHaveClass(/selected/);

  await page.keyboard.press('Control+Space');
  await expect(canvas(page)).toHaveAttribute('data-mode', 'navigate');
  await expect(page.getByTestId('mode-indicator')).toBeVisible();
  await expect(nodeOf(page, left)).toHaveClass(/selected/);

  await page.keyboard.press('ArrowRight');
  await expect(nodeOf(page, right)).toHaveClass(/selected/);
  await expect(nodeOf(page, left)).not.toHaveClass(/selected/);
  // Nothing lies further right, so the highlight stays.
  await page.keyboard.press('ArrowRight');
  await expect(nodeOf(page, right)).toHaveClass(/selected/);

  const zoom = await zoomLevel(page);
  await page.keyboard.press('-');
  await expect.poll(() => zoomLevel(page)).toBeLessThan(zoom);

  await page.keyboard.press('Enter');
  await expect(windowOf(page, right)).toHaveAttribute('data-focused', '');

  // Typed inside the focused window's app, ⌃Space zooms out around the window, the arrows work at once, and a second ⌃Space goes back in.
  await frameOf(page, right).getByRole('heading', { name: 'Agents' }).first().click();
  await page.keyboard.press('Control+Space');
  await expect(canvas(page)).toHaveAttribute('data-mode', 'navigate');
  await expect(nodeOf(page, right)).toHaveClass(/selected/);
  await page.keyboard.press('ArrowLeft');
  await expect(nodeOf(page, left)).toHaveClass(/selected/);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Control+Space');
  await expect(windowOf(page, right)).toHaveAttribute('data-focused', '');

  await windowOf(page, right).getByTestId('window-title').click();
  await page.keyboard.press('Control+Space');
  await page.keyboard.press('Escape');
  await expect(canvas(page)).toHaveAttribute('data-mode', 'canvas');
  await expect(page.getByTestId('mode-indicator')).toHaveCount(0);
});

test('a dragged window snaps beside its neighbour, and ⌥ lets it go anywhere', async ({ page }) => {
  // The neighbour is off the grid, so landing one gap from it is the neighbour's doing, not the grid's.
  const anchor = await openAt(page, 5, 7);
  const moved = await openAt(page, 600, 500);
  const scale = await showAll(page, anchor);

  // Dropped a few pixels off: one gap right of the neighbour, tops level, with a guide while it moves.
  const target = { x: 5 + 480 + 24 + 5, y: 7 + 4 };
  await dragWindow(page, moved, (target.x - 600) * scale, (target.y - 500) * scale, async () => {
    await expect(page.getByTestId('snap-guide').first()).toBeAttached();
  });
  await expect(page.getByTestId('snap-guide')).toHaveCount(0);
  expect(await placeOf(page, moved)).toMatchObject({ x: 5 + 480 + 24, y: 7 });

  // Away from any neighbour it lands on the grid.
  await dragWindow(page, moved, 300 * scale, 250 * scale);
  const onGrid = await placeOf(page, moved);
  expect(Math.abs(onGrid.x % GRID)).toBe(0);
  expect(Math.abs(onGrid.y % GRID)).toBe(0);

  await page.keyboard.down('Alt');
  await dragWindow(page, moved, 7 * scale, 5 * scale);
  await page.keyboard.up('Alt');
  const free = await placeOf(page, moved);
  // Within a pixel: the drag is in screen pixels at the canvas's scale.
  expect(Math.abs(free.x - (onGrid.x + 7))).toBeLessThan(1);
  expect(Math.abs(free.y - (onGrid.y + 5))).toBeLessThan(1);
});

test('a resized window keeps its edges on the grid, and its new size after a reload', async ({ page }) => {
  const id = await openAt(page, 48, 48);
  const scale = await showAll(page, id);
  const handle = (await windowOf(page, id).getByTestId('resize-bottom-right').boundingBox())!;

  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 100 * scale, handle.y + 55 * scale, { steps: 8 });
  await page.mouse.up();

  const resized = await placeOf(page, id);
  expect(resized).toMatchObject({ x: 48, y: 48 });
  expect(resized.width).toBeGreaterThan(480);
  expect((resized.x + resized.width) % GRID).toBe(0);
  expect((resized.y + resized.height) % GRID).toBe(0);

  await page.waitForTimeout(1000);
  await page.reload();
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
  await expect.poll(() => placeOf(page, id)).toEqual(resized);
});

test('new windows open where there is room, and one opened by an app opens beside it', async ({ page }) => {
  for (let i = 0; i < 3; i += 1) {
    await dockAgents(page).click();
    await expect(windows(page)).toHaveCount(i + 1);
  }
  const ids = await windowIds(page);
  const places = await Promise.all(ids.map((id) => placeOf(page, id)));
  const apart = (a: typeof places[number], b: typeof places[number]) =>
    a.x + a.width + GRID <= b.x || b.x + b.width + GRID <= a.x || a.y + a.height + GRID <= b.y || b.y + b.height + GRID <= a.y;
  for (let i = 0; i < places.length; i += 1) {
    for (let j = i + 1; j < places.length; j += 1) expect(apart(places[i], places[j])).toBe(true);
  }
  // The newest is in view without the person looking for it.
  await expect(nodeOf(page, ids.find((id) => !ids.slice(0, 2).includes(id))!)).toBeInViewport();

  // An app asks for a window: it lands right of the window that asked, tops level.
  await resetWorkspaces(page);
  const origin = await openAt(page, 0, 0);
  await expect(frameOf(page, origin).getByRole('heading', { name: 'Agents' }).first()).toBeVisible();
  await page.frame({ url: (url) => url.pathname === '/agents' })!.evaluate(() => {
    window.parent.postMessage({ jsonrpc: '2.0', id: 'open-1', method: 'gc/open', params: { address: '/agents' } }, '*');
  });
  await expect(windows(page)).toHaveCount(2);
  const opened = (await windowIds(page)).find((id) => id !== origin)!;
  expect(await placeOf(page, opened)).toMatchObject({ x: 480 + GRID, y: 0 });
});

test('scrolling over a window zooms the canvas, and the camera is kept across a reload', async ({ page }) => {
  const id = await openAt(page, 0, 0);
  await showAll(page, id);
  const zoom = await zoomLevel(page);
  const box = (await nodeOf(page, id).boundingBox())!;

  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => zoomLevel(page)).toBeLessThan(zoom);
  await page.waitForTimeout(800);
  const zoomed = await zoomLevel(page);
  const there = (await nodeOf(page, id).boundingBox())!;

  await page.reload();
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
  await expect.poll(() => zoomLevel(page)).toBe(zoomed);
  await expect.poll(async () => (await nodeOf(page, id).boundingBox())!.x).toBeCloseTo(there.x, 0);
});
