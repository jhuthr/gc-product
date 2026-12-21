import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { canvas, nodeOf, openWorkspace, resetWorkspaces, runStrategy, shownWorkspace, windowIds, windowOf, windows } from './workspace';

// Back and Forward between windows, driven with the real mouse and keyboard. HISTORY_SCREENSHOTS=<dir>
// also takes a picture of each place the buttons show.
const SHOTS = process.env.HISTORY_SCREENSHOTS;
const shot = async (target: Page | Locator, name: string) => {
  if (SHOTS) await target.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

/** Open a window on `address` at a place of its own, and answer its id. */
async function openAt(page: Page, address: string, x: number, workspace?: string): Promise<string> {
  const before = await windowIds(page);
  const opened = await runStrategy(page, 'OpenWindow', workspace ?? await shownWorkspace(page), { address, x, y: 0, width: 960, height: 600 });
  expect(opened.status).toBe('succeeded');
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

/** Double-click the middle of a window on the canvas with the mouse. */
async function doubleClick(page: Page, id: string) {
  const box = (await windowOf(page, id).getByTestId('window-shield').boundingBox())!;
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await expect(windowOf(page, id)).toHaveAttribute('data-focused', '');
  // The window grows to fill the view.
  await page.waitForTimeout(400);
}

const focusBar = (page: Page) => page.getByTestId('history-window');
const canvasPair = (page: Page) => page.getByTestId('history-canvas');
const phoneBar = (page: Page) => page.getByTestId('history-phone');

async function expectPair(pair: Locator, back: string | null, forward: string | null) {
  for (const [verb, to] of [['back', back], ['forward', forward]] as const) {
    const button = pair.getByTestId(`history-${verb}`);
    if (to === null) {
      await expect(button).toBeDisabled();
    } else {
      await expect(button).toBeEnabled();
      await expect(button).toHaveAttribute('title', new RegExp(`^${verb === 'back' ? 'Back' : 'Forward'} to ${to} / `));
    }
  }
}

const done = async (page: Page) => {
  await page.getByTestId('leave-focus').click();
  await expect(canvas(page)).toHaveAttribute('data-mode', 'canvas');
  // The camera goes back to where it was.
  await page.waitForTimeout(400);
};

/** Whether a key pressed now reaches the page's default handling: the browser would act on it. */
async function pressedUnclaimed(page: Page, key: string): Promise<boolean> {
  const main = key.split('+').pop()!;
  await page.evaluate((main) => {
    (window as any).__claimed = null;
    const hear = (e: KeyboardEvent) => {
      if (e.key !== main) return;
      (window as any).__claimed = e.defaultPrevented;
      window.removeEventListener('keydown', hear);
    };
    // Last to hear it, after the page's own handlers; one that stops the key there claimed it too.
    window.addEventListener('keydown', hear);
    setTimeout(() => { if ((window as any).__claimed === null) (window as any).__claimed = true; window.removeEventListener('keydown', hear); }, 300);
  }, main);
  await page.keyboard.press(key);
  await page.waitForTimeout(350);
  return page.evaluate(() => (window as any).__claimed === false);
}

/** The window's box lies inside the canvas's. */
async function inView(page: Page, id: string): Promise<boolean> {
  const view = (await canvas(page).boundingBox())!;
  const box = (await nodeOf(page, id).boundingBox())!;
  return box.x >= view.x - 1 && box.y >= view.y - 1 && box.x + box.width <= view.x + view.width + 1 && box.y + box.height <= view.y + view.height + 1;
}

test('Back and Forward move between windows on a desktop, in focus and on the canvas, and survive a reload', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openWorkspace(page);
  await resetWorkspaces(page);
  const a = await openAt(page, '/stacks', 0);
  const b = await openAt(page, '/tracks', 1200);
  const c = await openAt(page, '/diagrams', 2400);
  await page.getByTestId('show-all').click();
  await page.waitForTimeout(400);

  // Double-click A, B and C in turn, leaving focus between them.
  await doubleClick(page, a);
  await expectPair(focusBar(page), null, null);
  await shot(windowOf(page, a).getByTestId('window-titlebar'), 'focus-bar-start');
  await done(page);
  await doubleClick(page, b);
  await expectPair(focusBar(page), 'STACKS', null);
  await done(page);
  await doubleClick(page, c);
  await expectPair(focusBar(page), 'TRACKS', null);
  await shot(page, 'focus-mode');
  await shot(windowOf(page, c).getByTestId('window-titlebar'), 'focus-bar');

  // Back twice, Forward once, in focus.
  await focusBar(page).getByTestId('history-back').click();
  await expect(windowOf(page, b)).toHaveAttribute('data-focused', '');
  await expectPair(focusBar(page), 'STACKS', 'DIAGRAMS');
  await focusBar(page).getByTestId('history-back').click();
  await expect(windowOf(page, a)).toHaveAttribute('data-focused', '');
  await expectPair(focusBar(page), null, 'TRACKS');
  await focusBar(page).getByTestId('history-forward').click();
  await expect(windowOf(page, b)).toHaveAttribute('data-focused', '');
  await expectPair(focusBar(page), 'STACKS', 'DIAGRAMS');
  // Only one pair is ever on screen.
  await expect(canvasPair(page)).toBeHidden();

  // On the canvas: Back raises A and pans to it, without focusing it.
  await done(page);
  await page.getByTestId('zoom-level').click();
  await page.waitForTimeout(400);
  await expect(canvasPair(page)).toBeVisible();
  await shot(page.locator('[data-workspace]'), 'canvas-name-box');
  await shot(page, 'canvas-mode');
  await canvasPair(page).getByTestId('history-back').click();
  await expect(canvas(page)).toHaveAttribute('data-mode', 'canvas');
  await expect(nodeOf(page, a)).toHaveClass(/selected/);
  await expect.poll(() => inView(page, a)).toBe(true);
  await expectPair(canvasPair(page), null, 'TRACKS');

  // ⌥→ and ⌥← on the canvas; the browser never sees them.
  expect(await pressedUnclaimed(page, 'Alt+ArrowRight')).toBe(false);
  await expect(nodeOf(page, b)).toHaveClass(/selected/);
  await expect.poll(() => inView(page, b)).toBe(true);
  expect(await pressedUnclaimed(page, 'Alt+ArrowLeft')).toBe(false);
  await expect(nodeOf(page, a)).toHaveClass(/selected/);
  await expect(canvas(page)).toHaveAttribute('data-mode', 'canvas');

  // ] and [ in navigate, which lists them.
  await page.keyboard.press('Control+Space');
  await expect(canvas(page)).toHaveAttribute('data-mode', 'navigate');
  await expect(page.getByTestId('mode-indicator')).toContainText('back / forward');
  await page.keyboard.press(']');
  await expect(nodeOf(page, b)).toHaveClass(/selected/);
  await page.keyboard.press(']');
  await expect(nodeOf(page, c)).toHaveClass(/selected/);
  await shot(page, 'navigate-mode');
  await page.keyboard.press('[');
  await expect(nodeOf(page, b)).toHaveClass(/selected/);
  await expect(canvas(page)).toHaveAttribute('data-mode', 'navigate');
  await page.keyboard.press(']');
  await expect(nodeOf(page, c)).toHaveClass(/selected/);

  // In focus the keys stay the app's: ⌥← is not claimed and the window stays.
  await page.keyboard.press('Enter');
  await expect(windowOf(page, c)).toHaveAttribute('data-focused', '');
  // Once the app has taken the keyboard, give it to the page itself, so the page's own handling is what is tested.
  await page.waitForTimeout(600);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  expect(await pressedUnclaimed(page, 'Alt+ArrowLeft')).toBe(true);
  await expect(windowOf(page, c)).toHaveAttribute('data-focused', '');

  // Close B: Back from C skips it.
  await done(page);
  await page.getByTestId('show-all').click();
  await page.waitForTimeout(400);
  await windowOf(page, b).getByTestId('close-window').click();
  await expect(windows(page)).toHaveCount(2);
  await doubleClick(page, c);
  await expectPair(focusBar(page), 'STACKS', null);
  await focusBar(page).getByTestId('history-back').click();
  await expect(windowOf(page, a)).toHaveAttribute('data-focused', '');
  await expectPair(focusBar(page), null, 'DIAGRAMS');

  // A reload keeps this tab's history.
  await page.reload();
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
  await expect(windows(page)).toHaveCount(2);
  await expectPair(canvasPair(page), null, 'DIAGRAMS');
  await canvasPair(page).getByTestId('history-forward').click();
  await expect(nodeOf(page, c)).toHaveClass(/selected/);
  await expectPair(canvasPair(page), 'STACKS', null);

  // On a phone the bar carries the same pair, over the same history.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('mobile-shell')).toBeVisible();
  await expectPair(phoneBar(page), 'STACKS', null);
  await shot(page, 'phone-390');
  await phoneBar(page).getByTestId('history-back').click();
  await expect(page.locator(`[data-testid="window"][data-window="${a}"]`)).toBeVisible();
  await expectPair(phoneBar(page), null, 'DIAGRAMS');
  // The bar still fits: nothing past the screen's edge.
  const bar = (await page.getByTestId('window-titlebar').boundingBox())!;
  expect(bar.width).toBeLessThanOrEqual(390);
  for (const id of ['history-back', 'history-forward', 'open-switcher', 'close-window']) {
    const box = (await page.getByTestId('window-titlebar').getByTestId(id).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page.getByTestId('window-titlebar'), 'phone-bar');
});

test('on a touch tablet, Back and Forward in the window bar follow the windows shown from the switcher', async ({ browser }) => {
  // Signed in on a wide screen, where the canvas shows the workspace's name; then held upright.
  const context = await browser.newContext({ viewport: { width: 1280, height: 1024 }, hasTouch: true });
  const page = await context.newPage();
  await openWorkspace(page);
  const workspace = await resetWorkspaces(page);
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect(page.getByTestId('mobile-shell')).toBeVisible();
  const a = await openAt(page, '/stacks', 0, workspace);
  await openAt(page, '/tracks', 1200, workspace);
  const c = await openAt(page, '/diagrams', 2400, workspace);

  const showFromSwitcher = async (label: string) => {
    await page.getByTestId('open-switcher').tap();
    await page.getByRole('list', { name: 'Open windows' }).getByTestId('switcher-window').filter({ hasText: label }).getByRole('button').first().tap();
  };
  await showFromSwitcher('Stacks');
  await expect(page.locator(`[data-testid="window"][data-window="${a}"]`)).toBeVisible();
  await showFromSwitcher('Diagrams');
  await expect(page.locator(`[data-testid="window"][data-window="${c}"]`)).toBeVisible();
  await expectPair(phoneBar(page), 'STACKS', null);
  await phoneBar(page).getByTestId('history-back').tap();
  await expect(page.locator(`[data-testid="window"][data-window="${a}"]`)).toBeVisible();
  await expectPair(phoneBar(page), null, 'DIAGRAMS');
  await shot(page, 'tablet-768');
  await phoneBar(page).getByTestId('history-forward').tap();
  await expect(page.locator(`[data-testid="window"][data-window="${c}"]`)).toBeVisible();
  await context.close();
});
