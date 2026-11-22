import { expect, test, type Page } from '@playwright/test';
import { myWorkspaces, openWorkspace, resetWorkspaces, runStrategy, shownWorkspace, windows } from './workspace';

const dockApp = (page: Page, label: string) => page.getByRole('navigation', { name: 'Dock' }).locator('[data-testid="open-app"]', { hasText: label });

async function openSettings(page: Page) {
  await page.getByTestId('open-settings').click();
  await expect(page.getByTestId('settings')).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('the dock shows this deployment’s apps until the person chooses', async ({ page }) => {
  await expect(dockApp(page, 'Agents')).toHaveCount(1);
  await expect(dockApp(page, 'Notes')).toHaveCount(0);

  await openSettings(page);
  await expect(page.getByTestId('settings-connections')).toContainText('Mock');
  await expect(page.getByTestId('settings-connections')).toContainText('Answered');
  // The connection's own Agents is offered too, marked as installed here as well.
  await expect(page.getByRole('button', { name: 'Add Agents · Mock' })).toContainText('also here');
  await page.getByRole('button', { name: 'Add Notes · Mock' }).click();

  await expect(dockApp(page, 'Notes')).toHaveCount(1);
  await expect(dockApp(page, 'Notes')).toContainText('Mock');
  await page.getByRole('button', { name: 'Move Notes · Mock up' }).click();
  await expect(page.getByTestId('open-app').first()).toContainText('Notes');

  await page.getByRole('button', { name: 'Remove Agents' }).click();
  await expect(dockApp(page, 'Agents')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reset' }).click();
  await expect(dockApp(page, 'Agents')).toHaveCount(1);
  await expect(dockApp(page, 'Notes')).toHaveCount(0);
});

test('a shortcut opens the page it was made from', async ({ page }) => {
  await dockApp(page, 'Agents').click();
  await expect(windows(page)).toHaveCount(1);
  await openSettings(page);
  await page.getByTestId('add-shortcut').click();
  await expect(page.getByTestId('open-shortcut')).toHaveCount(1);

  await page.getByTestId('open-shortcut').click();
  await expect(windows(page)).toHaveCount(2);
  const addresses = await windows(page).evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-address')));
  expect(new Set(addresses).size).toBe(1);
});

test('renames the workspace, and switches to a new one and back', async ({ page }) => {
  await dockApp(page, 'Agents').click();
  await expect(windows(page)).toHaveCount(1);
  const first = await shownWorkspace(page);

  await openSettings(page);
  await page.getByLabel('Workspace name').fill('Studio');
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByTestId('workspace-name')).toContainText('Studio');

  await page.getByTestId('workspace-name').click();
  await page.getByLabel('New workspace name').fill('Second');
  await page.getByRole('button', { name: 'New', exact: true }).click();
  await expect(page.getByTestId('workspace-name')).toContainText('Second');
  await expect(windows(page)).toHaveCount(0);

  await page.reload();
  await expect(page.getByTestId('workspace-name')).toContainText('Second');

  await page.getByTestId('workspace-name').click();
  await page.getByTestId('switch-workspace').filter({ hasText: 'Studio' }).click();
  await expect(page.getByTestId('workspace-name')).toContainText('Studio');
  await expect(windows(page)).toHaveCount(1);

  expect(await shownWorkspace(page)).toBe(first);
  expect(await myWorkspaces(page)).toHaveLength(2);
});

test('loads at most eight windows, the most recently focused', async ({ page }) => {
  test.setTimeout(120_000);
  for (let i = 0; i < 9; i += 1) {
    await dockApp(page, 'Agents').click();
    await expect(windows(page)).toHaveCount(i + 1);
  }
  await expect(page.locator('[data-testid="window"] iframe')).toHaveCount(8);
  await expect(page.getByTestId('window-card')).toHaveCount(1);
  const waiting = await page.locator('[data-testid="window"]', { has: page.getByTestId('window-card') }).getAttribute('data-window');

  await page.locator(`[data-window="${waiting}"]`).getByTestId('window-card').dispatchEvent('click');
  await expect(page.locator(`[data-window="${waiting}"] iframe`)).toHaveCount(1);
  await expect(page.locator('[data-testid="window"] iframe')).toHaveCount(8);
  await expect(page.getByTestId('window-card')).toHaveCount(1);
  expect(await page.locator('[data-testid="window"]', { has: page.getByTestId('window-card') }).getAttribute('data-window')).not.toBe(waiting);
});
