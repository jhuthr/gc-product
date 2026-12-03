import { expect, test, type Page } from '@playwright/test';
import { MAX_LIVE_WINDOWS } from '../../../apps/workspace/react_frontend/live';
import { closeAll, leaveFocus, openWorkspace, resetWorkspaces, runStrategy, shownWorkspace, windowIds, windows } from './workspace';

const dockApp = (page: Page, label: string) => page.getByRole('navigation', { name: 'Dock' }).locator('[data-testid="open-app"]', { hasText: label });

type Section = 'Apps' | 'Shortcuts' | 'Connections' | 'Appearance' | 'Account';

/** Open the settings dialog at one of its sections. */
async function openSettings(page: Page, section: Section = 'Apps') {
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('settings')).toBeVisible();
  await showSection(page, section);
}

const showSection = (page: Page, section: Section) => page.getByTestId('settings').getByRole('button', { name: section, exact: true }).click();

async function closeSettings(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('settings')).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('the dock shows this deployment’s apps until the person chooses', async ({ page }) => {
  await expect(dockApp(page, 'Agents')).toHaveCount(1);
  await expect(dockApp(page, 'Notes')).toHaveCount(0);

  await openSettings(page, 'Connections');
  await expect(page.getByTestId('settings-connections')).toContainText('Mock');
  await expect(page.getByTestId('settings-connections')).toContainText('Answered');
  await showSection(page, 'Apps');
  // The connection's own Agents is offered too, marked as installed here as well.
  await expect(page.getByRole('button', { name: 'Add Agents · Mock' })).toContainText('also here');
  await page.getByRole('button', { name: 'Add Notes · Mock' }).click();

  await expect(dockApp(page, 'Notes')).toHaveCount(1);
  // The connection shows as its initial on the icon, and in full on hover.
  await expect(dockApp(page, 'Notes')).toHaveAttribute('title', 'Notes · Mock');
  await expect(dockApp(page, 'Notes').getByTestId('app-connection')).toHaveText('M');
  await expect(dockApp(page, 'Notes')).not.toContainText('Mock');
  // Each app's icon wears its hue; an app on a connection takes none (docs/APP_STYLING.md).
  await expect(dockApp(page, 'Stacks').getByTestId('app-tile')).toHaveClass(/bg-app-ember/);
  await expect(dockApp(page, 'Notes').getByTestId('app-tile')).toHaveClass(/bg-app-none/);
  // Added last; each move up takes it one place nearer the front.
  const labels = () => page.getByTestId('open-app').evaluateAll((nodes) => nodes.map((n) => n.textContent ?? ''));
  const place = async () => (await labels()).findIndex((label) => label.includes('Notes'));
  const added = await place();
  expect(added).toBe((await labels()).length - 1);
  await page.getByRole('button', { name: 'Move Notes · Mock up' }).click();
  await expect.poll(place).toBe(added - 1);

  await page.getByRole('button', { name: 'Remove Agents' }).click();
  await expect(dockApp(page, 'Agents')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(dockApp(page, 'Agents')).toHaveCount(1);
  await expect(dockApp(page, 'Notes')).toHaveCount(0);
});

test('a shortcut opens the page it was made from', async ({ page }) => {
  await dockApp(page, 'Agents').click();
  await expect(windows(page)).toHaveCount(1);
  await openSettings(page, 'Shortcuts');
  await page.getByTestId('add-shortcut').click();
  await expect(page.getByTestId('open-shortcut')).toHaveCount(1);
  await closeSettings(page);

  // The page still has its window, so the shortcut goes to it.
  const [first] = await windowIds(page);
  const address = await windows(page).first().getAttribute('data-address');
  await page.getByTestId('open-shortcut').click();
  await expect(page.locator(`[data-window="${first}"]`)).toHaveAttribute('data-focused', '');
  await expect(windows(page)).toHaveCount(1);
  await leaveFocus(page);

  // With that window closed, it opens the page in a new one.
  await closeAll(page);
  await page.getByTestId('open-shortcut').click();
  await expect(windows(page)).toHaveCount(1);
  await expect(windows(page).first()).toHaveAttribute('data-address', address!);
  expect(await windowIds(page)).not.toContain(first);
});

test('the workspace is renamed in place, and the name is kept', async ({ page }) => {
  await expect(page.getByTestId('switcher')).toHaveCount(0);
  await page.getByTestId('workspace-name').click();
  await page.getByTestId('workspace-name-input').fill('Studio');
  await page.getByTestId('workspace-name-input').press('Enter');
  await expect(page.getByTestId('workspace-name')).toContainText('Studio');

  // Esc leaves the name as it was.
  await page.getByTestId('workspace-name').click();
  await page.getByTestId('workspace-name-input').fill('Not this');
  await page.getByTestId('workspace-name-input').press('Escape');
  await expect(page.getByTestId('workspace-name')).toContainText('Studio');

  await page.reload();
  await expect(page.getByTestId('workspace-name')).toContainText('Studio');
});

test('the account and sign-out are behind the settings button', async ({ page }) => {
  await expect(page.getByText('integration@example.com')).toHaveCount(0);
  await openSettings(page, 'Account');
  const account = page.getByTestId('settings-account');
  await expect(account).toContainText('integration@example.com');
  await expect(account.getByRole('button', { name: 'Sign out' })).toBeVisible();
  // The dialog closes by Esc, by its own button, or by a click outside it.
  await closeSettings(page);
  await openSettings(page);
  await page.getByRole('button', { name: 'Close settings' }).click();
  await expect(page.getByTestId('settings')).toHaveCount(0);
  await openSettings(page);
  await page.getByTestId('settings-scrim').click({ position: { x: 5, y: 300 } });
  await expect(page.getByTestId('settings')).toHaveCount(0);
});

test('light, dark or the system’s, chosen in settings and kept', async ({ page }) => {
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  await page.emulateMedia({ colorScheme: 'dark' });
  await openSettings(page, 'Appearance');
  const appearance = page.getByRole('group', { name: 'Appearance' });

  await appearance.getByRole('button', { name: 'Light' }).click();
  await expect.poll(theme).toBe('light');
  await page.reload();
  expect(await theme()).toBe('light');

  await openSettings(page, 'Appearance');
  await expect(appearance.getByRole('button', { name: 'Light' })).toHaveAttribute('aria-pressed', 'true');
  await appearance.getByRole('button', { name: 'System' }).click();
  await expect.poll(theme).toBe('dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(theme).toBe('light');

  await appearance.getByRole('button', { name: 'Dark' }).click();
  await expect.poll(theme).toBe('dark');
  await appearance.getByRole('button', { name: 'System' }).click();
  await expect.poll(theme).toBe('light');
});

test('Kai opens beside the canvas, resizes from its edge, and closes from itself', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const panel = page.getByTestId('assistant');
  // The panel's openness is kept per person, so an earlier run may have left it open.
  if (await panel.isVisible()) {
    await page.getByTestId('close-assistant').click();
    await expect(panel).toHaveCount(0);
  }
  await page.getByTestId('open-assistant').click();
  await expect(panel).toBeVisible();
  await expect(panel.getByPlaceholder('Message Kai')).toBeVisible();
  // A double-click on the edge gives back the usual width, whatever an earlier run left.
  await page.getByTestId('assistant-resize').dblclick({ position: { x: 6, y: 200 } });
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(440);
  const before = 440;

  const edge = (await page.getByTestId('assistant-resize').boundingBox())!;
  const y = edge.y + 200;
  await page.mouse.move(edge.x + edge.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(edge.x - 150, y, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await panel.boundingBox())!.width)).toBe(Math.round(before + 150 + edge.width / 2));
  const wider = (await panel.boundingBox())!.width;

  await page.getByTestId('close-assistant').click();
  await expect(panel).toHaveCount(0);
  // It comes back at the width it was left at, after a reload too.
  await page.waitForTimeout(800);
  await page.reload();
  await page.getByTestId('open-assistant').click();
  await expect.poll(async () => (await page.getByTestId('assistant').boundingBox())!.width).toBeCloseTo(wider, 0);

  // Dragged nearly shut, it closes.
  const again = (await page.getByTestId('assistant-resize').boundingBox())!;
  await page.mouse.move(again.x + again.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(again.x + wider - 100, y, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByTestId('assistant')).toHaveCount(0);

  await page.getByTestId('open-assistant').click();
  await expect(page.getByTestId('assistant')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await expect(page.getByTestId('assistant')).toHaveCount(0);
});

test('loads at most the cap of windows, the most recently focused', async ({ page }) => {
  test.setTimeout(240_000);
  const workspace = await shownWorkspace(page);
  for (let i = 0; i < MAX_LIVE_WINDOWS; i += 1) {
    expect((await runStrategy(page, 'OpenWindow', workspace, { address: '/agents', title: `Agents ${i}` })).status).toBe('succeeded');
  }
  await expect(windows(page)).toHaveCount(MAX_LIVE_WINDOWS);
  await dockApp(page, 'Stacks').click();
  await expect(windows(page)).toHaveCount(MAX_LIVE_WINDOWS + 1);
  await expect(page.locator('[data-testid="window"] iframe')).toHaveCount(MAX_LIVE_WINDOWS);
  await expect(page.getByTestId('window-card')).toHaveCount(1);
  const waiting = await page.locator('[data-testid="window"]', { has: page.getByTestId('window-card') }).getAttribute('data-window');

  await page.locator(`[data-window="${waiting}"]`).getByTestId('window-card').dispatchEvent('click');
  await expect(page.locator(`[data-window="${waiting}"] iframe`)).toHaveCount(1);
  await expect(page.locator('[data-testid="window"] iframe')).toHaveCount(MAX_LIVE_WINDOWS);
  await expect(page.getByTestId('window-card')).toHaveCount(1);
  expect(await page.locator('[data-testid="window"]', { has: page.getByTestId('window-card') }).getAttribute('data-window')).not.toBe(waiting);
});
