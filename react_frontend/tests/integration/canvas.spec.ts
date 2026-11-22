import { expect, test, type Page } from '@playwright/test';
import { resetWorkspaces, frameOf, openWorkspace, principalId, windowIds, windows } from './workspace';

const AGENTS = (page: Page) => page.locator('[data-testid="open-app"]', { hasText: 'Agents' });

/** Open Agents in a new window and answer the window's id. */
async function openAgents(page: Page): Promise<string> {
  const before = await windowIds(page);
  await AGENTS(page).click();
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

/** An app's own page in a window, signed in from the workspace: no sign-in page inside. */
async function expectAgentsSignedIn(page: Page, id: string) {
  const frame = frameOf(page, id);
  await expect(frame.getByRole('heading', { name: 'Agents' }).first()).toBeVisible();
  await expect(frame.getByText('test@example.com')).toBeVisible();
  await expect(frame.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('opens apps in windows, signed in', async ({ page }) => {
  const first = await openAgents(page);
  const second = await openAgents(page);
  await expectAgentsSignedIn(page, first);
  await expectAgentsSignedIn(page, second);
  await expect(windows(page).first()).toHaveAttribute('data-address', /^\/c\/[0-9a-z]{10}\/agents$/);
});

test('keeps a moved window where it was left', async ({ page }) => {
  const id = await openAgents(page);
  const titlebar = page.locator(`[data-window="${id}"] .gc-window-titlebar`);
  const before = (await titlebar.boundingBox())!;

  await page.mouse.move(before.x + 40, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + 240, before.y + 140, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await titlebar.boundingBox())!.x).toBeGreaterThan(before.x + 150);
  const moved = (await titlebar.boundingBox())!;
  // The move is written when the drag ends; give it a moment before reloading.
  await page.waitForTimeout(1000);

  await page.reload();
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
  await expect.poll(async () => (await page.locator(`[data-window="${id}"] .gc-window-titlebar`).boundingBox())?.x)
    .toBeCloseTo(moved.x, 0);
});

test('records the page a window moves to, and sends it where its address is set', async ({ page }) => {
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);
  const me = await principalId(page);
  const entityAddress = `/e/${me.replace('gc://', '')}`;

  // The framed app navigates on its own: the workspace records where it went.
  const frame = page.frame({ url: (url) => url.pathname === '/agents' })!;
  await frame.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, entityAddress);
  await expect(windows(page).first()).toHaveAttribute('data-address', entityAddress);

  // Reloaded, the window opens where it was.
  await page.reload();
  await expect(windows(page).first()).toHaveAttribute('data-address', entityAddress);
  await expect.poll(() => page.frames().some((f) => f.url().endsWith(entityAddress))).toBe(true);
});

test('lets an app open another window', async ({ page }) => {
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);

  const frame = page.frame({ url: (url) => url.pathname === '/agents' })!;
  await frame.evaluate(() => {
    window.parent.postMessage({ jsonrpc: '2.0', id: 'open-1', method: 'gc/open-window', params: { address: '/agents' } }, '*');
  });
  await expect(windows(page)).toHaveCount(2);
});

test('ignores a page that is not one of its frames', async ({ page }) => {
  await page.evaluate(() => {
    window.postMessage({ jsonrpc: '2.0', id: 'x', method: 'gc/open-window', params: { address: '/agents' } }, '*');
  });
  await page.waitForTimeout(1000);
  await expect(windows(page)).toHaveCount(0);
});

test('another tab follows: a move, and a page set elsewhere', async ({ page, context }) => {
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);
  const other = await context.newPage();
  await openWorkspace(other);
  await expect(other.locator(`[data-window="${id}"]`)).toBeVisible();
  await expectAgentsSignedIn(other, id);

  const titlebar = page.locator(`[data-window="${id}"] .gc-window-titlebar`);
  const box = (await titlebar.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 340, box.y + 60, { steps: 10 });
  await page.mouse.up();
  const there = other.locator(`[data-window="${id}"] .gc-window-titlebar`);
  await expect.poll(async () => (await there.boundingBox())!.x).toBeGreaterThan(box.x + 250);

  // The page this tab's frame goes to is stored; the other tab's frame is sent there without reloading.
  const entityAddress = `/e/${(await principalId(page)).replace('gc://', '')}`;
  const otherFrame = other.frame({ url: (url) => url.pathname === '/agents' })!;
  await otherFrame.evaluate(() => { (window as any).__kept = true; });
  await page.frame({ url: (url) => url.pathname === '/agents' })!.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, entityAddress);
  await expect(other.locator(`[data-window="${id}"]`)).toHaveAttribute('data-address', entityAddress);
  await expect.poll(() => otherFrame.url()).toContain(entityAddress);
  expect(await otherFrame.evaluate(() => (window as any).__kept)).toBe(true);
  await other.close();
});

test('a window stays signed in past one token lifetime', async ({ page }) => {
  test.skip(!process.env.INTEGRATION_SLOW, 'Takes one token lifetime (5 minutes locally); set INTEGRATION_SLOW=1');
  test.setTimeout(9 * 60_000);
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);
  const frame = page.frame({ url: (url) => url.pathname === '/agents' })!;
  const entityAddress = `/e/${(await principalId(page)).replace('gc://', '')}`;

  await page.waitForTimeout(6 * 60_000);

  // The workspace's own session was renewed, and so was the window's.
  expect(await principalId(page)).toBeTruthy();
  const answered = page.waitForResponse((r) => r.frame() === frame && r.url().includes('/graphcore/api/') && r.request().headers().authorization !== undefined);
  await frame.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, entityAddress);
  const response = await answered;
  expect(response.status()).toBe(200);
  const token = response.request().headers().authorization.replace('Bearer ', '');
  const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp;
  expect(exp * 1000).toBeGreaterThan(Date.now());
  await expect(frameOf(page, id).getByText('test@example.com')).toBeVisible();
  await expect(frameOf(page, id).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
});
