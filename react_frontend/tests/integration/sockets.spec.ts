import { expect, test, type Page } from '@playwright/test';
import { api, focusWindow, frameOf, openWorkspace, resetWorkspaces, runStrategy, shownWorkspace, windowIds, windows } from './workspace';
import { socketCount } from './sockets';

// Each deployment's pages share one socket, through a worker on its own origin.
const GC = process.env.INTEGRATION_REDIS_NS ?? 'gc_product';
const MOCK = process.env.INTEGRATION_MOCK_REDIS_NS ?? 'gc_mock';

const dockApp = (page: Page, label: string) => page.getByRole('navigation', { name: 'Dock' }).locator('[data-testid="open-app"]', { hasText: label });

async function openWindow(page: Page, address: string, title: string): Promise<string> {
  const before = await windowIds(page);
  expect((await runStrategy(page, 'OpenWindow', await shownWorkspace(page), { address, title })).status).toBe('succeeded');
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((w) => !before.includes(w))!;
}

test('the workspace and its windows hold one socket per deployment', async ({ page }) => {
  test.setTimeout(180_000);
  const gcBefore = await socketCount(GC);
  const mockBefore = await socketCount(MOCK);
  await openWorkspace(page);
  await resetWorkspaces(page);
  await expect.poll(() => socketCount(GC)).toBe(gcBefore + 1);

  // gc's own windows: frames on the workspace's origin.
  for (let i = 0; i < 9; i += 1) {
    await dockApp(page, 'Agents').click();
    await expect(windows(page)).toHaveCount(i + 1);
  }
  for (const id of await windowIds(page)) {
    await expect(frameOf(page, id).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  }

  // The mock connection's windows: frames on another origin.
  const catalog = await api(page, 'GET', 'catalog/');
  const deployment = catalog.deployments.find((d: any) => !d.home);
  const notes = catalog.entries.find((e: any) => e.backend_id === deployment?.backend_id && e.route === '/notes');
  const mockWindows = [await openWindow(page, notes.address, 'Notes'), await openWindow(page, notes.address, 'Notes')];
  for (const id of mockWindows) await expect(frameOf(page, id).getByRole('heading', { name: 'Notes' })).toBeVisible();

  // Both are live on that one socket: a note added in one shows in the other.
  await focusWindow(page, mockWindows[0]);
  const title = `Note ${Date.now()}`;
  await frameOf(page, mockWindows[0]).getByLabel('New note title').fill(title);
  await frameOf(page, mockWindows[0]).getByRole('button', { name: 'Add' }).click();
  await expect(frameOf(page, mockWindows[1]).getByTestId('note').filter({ hasText: title })).toBeVisible();

  // Every frame has connected by now; a socket per frame would show here.
  await page.waitForTimeout(2000);
  expect(await socketCount(GC)).toBe(gcBefore + 1);
  expect(await socketCount(MOCK)).toBe(mockBefore + 1);

  await resetWorkspaces(page);
  await expect.poll(() => socketCount(MOCK)).toBe(mockBefore);
  await page.close();
  await expect.poll(() => socketCount(GC)).toBe(gcBefore);
});
