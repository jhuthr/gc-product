import { expect, test, type Page, type Request } from '@playwright/test';
import {
  canvas, claimsOf, dragWindow, EMAIL, leaveFocus, resetWorkspaces, sessionToken, reachRenewal, useFakeClock, frameOf, openWorkspace, principalId,
  windowIds, windowOf, windows,
} from './workspace';

const dockApp = (page: Page, name: string) => page.locator('[data-testid="open-app"]', { hasText: name });
const AGENTS = (page: Page) => dockApp(page, 'Agents');

/** Open Agents in a new window and answer the window's id. */
async function openAgents(page: Page): Promise<string> {
  const before = await windowIds(page);
  await AGENTS(page).click();
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

/** An app's own page in a window, signed in from the workspace: no sign-in page, and no user menu or app heading, inside. */
async function expectAgentsSignedIn(page: Page, id: string) {
  const frame = frameOf(page, id);
  await expect(frame.getByRole('button', { name: 'New agent' }).first()).toBeVisible();
  await expect(frame.getByRole('heading', { name: 'Agents', level: 1 })).toHaveCount(0);
  await expect(frame.getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await expect(frame.getByRole('button', { name: EMAIL })).toHaveCount(0);
}

test.beforeEach(async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('opens apps in windows, signed in', async ({ page }) => {
  const first = await openAgents(page);
  await expectAgentsSignedIn(page, first);
  await expect(windowOf(page, first)).toHaveAttribute('data-address', /^\/c\/[0-9a-z]{10}\/agents$/);

  await dockApp(page, 'Stacks').click();
  await expect(windows(page)).toHaveCount(2);
  const second = (await windowIds(page)).find((id) => id !== first)!;
  await expect(frameOf(page, second).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
  await expect(windowOf(page, second)).toHaveAttribute('data-address', /^\/c\/[0-9a-z]{10}\/stacks$/);
});

test('a page that already has a window is shown in that window, not opened again', async ({ page }) => {
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);
  await expect(canvas(page)).toHaveAttribute('data-mode', 'canvas');

  // From the dock: the window it has is focused, and no second one is made.
  await AGENTS(page).click();
  await expect(windowOf(page, id)).toHaveAttribute('data-focused', '');
  await expect(windows(page)).toHaveCount(1);
  await leaveFocus(page);

  // Asked for by an app, the same: the address is the same page whichever way it is written.
  const frame = page.frame({ url: (url) => url.pathname === '/agents' })!;
  await frame.evaluate(() => {
    window.parent.postMessage({ jsonrpc: '2.0', id: 'open-1', method: 'gc/open', params: { address: '/agents/' } }, '*');
  });
  await expect(windowOf(page, id)).toHaveAttribute('data-focused', '');
  await expect(windows(page)).toHaveCount(1);
});

test('keeps a moved window where it was left', async ({ page }) => {
  const id = await openAgents(page);
  const titlebar = page.locator(`[data-window="${id}"] .gc-window-titlebar`);
  const before = (await titlebar.boundingBox())!;

  await dragWindow(page, id, 200, 140);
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
  await expect(windows(page).first()).toHaveAttribute('data-address', me);

  // Reloaded, the window opens where it was.
  await page.reload();
  await expect(windows(page).first()).toHaveAttribute('data-address', me);
  await expect.poll(() => page.frames().some((f) => f.url().endsWith(entityAddress))).toBe(true);
});

test('lets an app open another window', async ({ page }) => {
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);

  const frame = page.frame({ url: (url) => url.pathname === '/agents' })!;
  await frame.evaluate(() => {
    window.parent.postMessage({ jsonrpc: '2.0', id: 'open-1', method: 'gc/open', params: { address: '/stacks' } }, '*');
  });
  await expect(windows(page)).toHaveCount(2);
});

test('ignores a page that is not one of its frames', async ({ page }) => {
  await page.evaluate(() => {
    window.postMessage({ jsonrpc: '2.0', id: 'x', method: 'gc/open', params: { address: '/agents' } }, '*');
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
  await dragWindow(page, id, 300, 60);
  const there = other.locator(`[data-window="${id}"] .gc-window-titlebar`);
  await expect.poll(async () => (await there.boundingBox())!.x).toBeGreaterThan(box.x + 250);

  // The page this tab's frame goes to is stored; the other tab's frame is sent there without reloading.
  const me = await principalId(page);
  const entityAddress = `/e/${me.replace('gc://', '')}`;
  const otherFrame = other.frame({ url: (url) => url.pathname === '/agents' })!;
  await otherFrame.evaluate(() => { (window as any).__kept = true; });
  await page.frame({ url: (url) => url.pathname === '/agents' })!.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, entityAddress);
  await expect(other.locator(`[data-window="${id}"]`)).toHaveAttribute('data-address', me);
  await expect.poll(() => otherFrame.url()).toContain(entityAddress);
  expect(await otherFrame.evaluate(() => (window as any).__kept)).toBe(true);
  await other.close();
});

test('a window’s token is renewed before it expires, and the API accepts the new one', async ({ page }) => {
  await useFakeClock(page);
  const id = await openAgents(page);
  await expectAgentsSignedIn(page, id);
  const frame = page.frame({ url: (url) => url.pathname === '/agents' })!;
  const entityAddress = `/e/${(await principalId(page)).replace('gc://', '')}`;
  const session = await sessionToken(page);
  await frame.evaluate(() => addEventListener('message', (e) => {
    if (typeof e.data?.result?.token === 'string') (window as any).__renewed = e.data.result.token;
  }));

  await reachRenewal(page);

  // The workspace's own session renews, then the window is handed the new token.
  const issued = (token: string | null) => (token ? claimsOf(token).iat : 0);
  await expect.poll(async () => issued(await sessionToken(page)), { timeout: 15_000 }).toBeGreaterThan(issued(session));
  await expect.poll(async () => issued(await frame.evaluate(() => (window as any).__renewed ?? null)), { timeout: 15_000 }).toBeGreaterThan(issued(session));

  // Every request the window sends from now on carries a renewed token, and the API accepts it.
  const sent: Request[] = [];
  page.on('request', (r) => { if (r.frame() === frame && r.url().includes('/graphcore/api/') && r.headers().authorization) sent.push(r); });
  await frame.evaluate((to) => {
    history.pushState({}, '', to);
    dispatchEvent(new PopStateEvent('popstate'));
  }, entityAddress);
  await expect.poll(() => sent.length).toBeGreaterThan(0);
  for (const request of sent) {
    const token = request.headers().authorization.replace('Bearer ', '');
    expect(issued(token)).toBeGreaterThan(issued(session));
    expect([claimsOf(token).aud].flat()).toContain('gc_product-backend');
    expect((await request.response())?.status()).toBe(200);
  }
  // The window is on the person's own entity page now, which shows their email.
  await expect(frameOf(page, id).getByText(EMAIL)).toBeVisible();
  await expect(frameOf(page, id).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
});
