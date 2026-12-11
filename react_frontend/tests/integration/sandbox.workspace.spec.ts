import { expect, test, type Page } from '@playwright/test';

import { createSandbox, deleteSandboxes, serveSite, signInOwner, windowUrl } from './sandbox';
import {
  focusWindow, frameOf, leaveFocus, nodeOf, openWorkspace, resetWorkspaces, runStrategy, shownWorkspace, windowIds, windowOf,
  windows,
} from './workspace';

// The sandbox's pages and windows inside gc's workspace: each in a window of its own on the canvas, its app in a
// frame, and a window's own page from the sandbox in a frame inside that.
test.describe.configure({ timeout: 180_000 });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await signInOwner(page);
  await deleteSandboxes(page);
});

/** Open `address` in a workspace window at a place of its own, and answer the window's id. */
async function openAt(page: Page, address: string, x: number, y = 0): Promise<string> {
  const before = await windowIds(page);
  const opened = await runStrategy(page, 'OpenWindow', await shownWorkspace(page), { address, x, y, width: 760, height: 520 });
  expect(opened.status, JSON.stringify(opened)).toBe('succeeded');
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

/**
 * Wait until the focused window `id` takes input: it is inert on the way in, and moves until it fills the view. A
 * click in a frame inside it is placed by where the window was, so it waits for the window to stop.
 */
async function settled(page: Page, id: string): Promise<void> {
  await expect(windowOf(page, id)).toHaveAttribute('data-focused', '');
  await expect(windowOf(page, id).getByTestId('window-content')).not.toHaveAttribute('inert', '');
  let last = '';
  await expect.poll(async () => {
    const now = JSON.stringify(await nodeOf(page, id).boundingBox());
    const still = now === last;
    last = now;
    return still;
  }, { intervals: [150] }).toBe(true);
}

/** Focus the window `id` from the canvas, and wait until it takes input. */
async function focusOn(page: Page, id: string): Promise<void> {
  await focusWindow(page, id);
  await settled(page, id);
}

/** The window that appeared since `before`. */
async function newWindow(page: Page, before: string[]): Promise<string> {
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

test('the sandbox pages work in a workspace window, and a sandbox’s windows open beside it as windows of their own', async ({ page }) => {
  await createSandbox(page, 'in-workspace');
  await openWorkspace(page);
  await resetWorkspaces(page);

  const home = await openAt(page, '/sandbox', 0);
  await focusOn(page, home);
  // In the workspace a link opens its page in a window beside the one it is in, as every app's does.
  let before = await windowIds(page);
  await frameOf(page, home).getByRole('link', { name: /in-workspace/ }).click();
  const sandboxWindow = await newWindow(page, before);
  const app = frameOf(page, sandboxWindow);
  await expect(app.getByRole('heading', { level: 1 })).toHaveText('in-workspace');
  await expect(frameOf(page, home).getByRole('heading', { level: 1 })).toHaveText('Sandboxes');

  // A window opened from the focused window takes the focus.
  await settled(page, sandboxWindow);
  // The sandbox opens on its desktop, its terminal in front; that window opens out into a canvas window of its own.
  before = await windowIds(page);
  await app.getByRole('region', { name: 'Terminal' }).getByRole('button', { name: 'Open in a new window' }).click();
  const terminal = await newWindow(page, before);

  await settled(page, terminal);
  const shell = frameOf(page, terminal);
  await expect(shell.locator('.sandbox-terminal .xterm-rows')).toContainText('/workspace', { timeout: 45_000 });
  await shell.locator('.sandbox-terminal').click();
  await page.keyboard.type('echo "canvas-$((9 * 9))"');
  await page.keyboard.press('Enter');
  await expect(shell.locator('.sandbox-terminal .xterm-rows')).toContainText('canvas-81');

  // Back on the canvas the terminal keeps its session.
  await leaveFocus(page);
  await expect(shell.locator('.sandbox-terminal .xterm-rows')).toContainText('canvas-81');
});

test('a preview in a workspace window shows the sandbox’s app, two frames deep', async ({ page }) => {
  const id = await createSandbox(page, 'previewed', '3110');
  await serveSite(page, id, 3110, 'Site 3110');
  await openWorkspace(page);
  await resetWorkspaces(page);

  const preview = await openAt(page, windowUrl(id, 'preview', 'port=3110'), 0);
  const site = frameOf(page, preview).frameLocator('iframe:not([hidden])');
  await expect(site.getByRole('heading', { name: 'Site 3110' })).toBeVisible({ timeout: 45_000 });

  // Focused, the app in the sandbox takes the keyboard.
  await focusOn(page, preview);
  await site.getByRole('textbox', { name: 'Type here' }).click();
  await page.keyboard.type('deep');
  await expect(site.getByRole('textbox', { name: 'Type here' })).toHaveValue('deep');
  await expect(site.locator('#o')).toHaveText('DEEP');
  await leaveFocus(page);

  // The window keeps its port in its address: the workspace opened again shows the same app.
  await page.reload();
  await expect(frameOf(page, preview).getByRole('textbox', { name: 'Path' })).toBeVisible({ timeout: 45_000 });
  await expect(frameOf(page, preview).getByText(':3110')).toBeVisible();
  await expect(site.getByRole('heading', { name: 'Site 3110' })).toBeVisible({ timeout: 45_000 });
});
