import { expect, test, type Page } from '@playwright/test';
import { api, resetWorkspaces, frameOf, openWorkspace, runStrategy, shownWorkspace, windowIds, windows } from './workspace';

// The mock connection (mocks/connection) runs beside gc, in its realm, with an audience of its own.

async function mock(page: Page) {
  const catalog = await api(page, 'GET', 'catalog/');
  const deployment = catalog.deployments.find((d: any) => !d.home);
  const notes = catalog.entries.find((e: any) => e.backend_id === deployment?.backend_id && e.route === '/notes');
  return { deployment, notes };
}

test.beforeEach(async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('lists the connection and its apps in the catalog', async ({ page }) => {
  const { deployment, notes } = await mock(page);
  expect(deployment).toMatchObject({ handle: 'Mock', available: true, web_url: 'http://localhost:3043' });
  expect(notes).toMatchObject({ label: 'Notes', handle: 'Mock', address: `/c/${deployment.backend_id}/notes` });
});

/** Open the mock's Notes in a new window and answer the window's id. */
async function openNotes(page: Page): Promise<string> {
  const { notes } = await mock(page);
  const before = await windowIds(page);
  expect((await runStrategy(page, 'OpenWindow', await shownWorkspace(page), { address: notes.address, title: 'Notes' })).status).toBe('succeeded');
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((w) => !before.includes(w))!;
}

/** Add a note in the window's frame and see it listed. */
async function addNote(page: Page, id: string): Promise<string> {
  const frame = frameOf(page, id);
  const title = `Note ${Date.now()}`;
  await frame.getByLabel('New note title').fill(title);
  await frame.getByRole('button', { name: 'Add' }).click();
  await expect(frame.getByTestId('note').filter({ hasText: title })).toBeVisible();
  return title;
}

test('opens a connection’s app in a window, signed in with no prompt', async ({ page }) => {
  const before = await windowIds(page);
  const id = await openNotes(page);

  await expect(page.locator(`[data-window="${id}"]`)).toContainText('Mock');
  const frame = frameOf(page, id);
  await expect(frame.getByRole('heading', { name: 'Notes' })).toBeVisible();
  await expect(frame.getByTestId('hosted')).toHaveText('In a workspace');
  await expect(frame.getByRole('button', { name: 'Sign in' })).toHaveCount(0);

  // Acting there works on the connection's own token.
  const title = await addNote(page, id);

  // The connection's app opens another window, on its own deployment.
  await frame.getByTestId('note').filter({ hasText: title }).getByRole('button', { name: 'Open in a window' }).click();
  await expect(windows(page)).toHaveCount(before.length + 2);
  const [noteWindow] = (await windowIds(page)).filter((w) => w !== id && !before.includes(w));
  await expect(page.locator(`[data-window="${noteWindow}"]`)).toHaveAttribute('data-address', /^\/e\/[0-9a-z]{10}\/[0-9a-z]{12}$/);
  await expect(frameOf(page, noteWindow).getByTestId('note-title')).toHaveText(title);
});

test('a connection’s window stays signed in past one token lifetime', async ({ page }) => {
  test.skip(!process.env.INTEGRATION_SLOW, 'Takes one token lifetime (5 minutes locally); set INTEGRATION_SLOW=1');
  test.setTimeout(9 * 60_000);
  const id = await openNotes(page);
  await addNote(page, id);

  await page.waitForTimeout(6 * 60_000);

  // The window's token was renewed through gc's backend: a fresh token for the mock's audience alone.
  const sent = page.waitForRequest((r) => r.url().startsWith('http://localhost:8043/graphcore/api/') && r.headers().authorization !== undefined);
  await addNote(page, id);
  const token = (await sent).headers().authorization.replace('Bearer ', '');
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  expect(claims.exp * 1000).toBeGreaterThan(Date.now());
  expect([claims.aud].flat()).toContain('gc_mock');
  expect([claims.aud].flat()).not.toContain('gc_product');
  await expect(frameOf(page, id).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
});
