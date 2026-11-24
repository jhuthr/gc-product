import { expect, test, type Page } from '@playwright/test';
import { api, claimsOf, focusWindow, lastTokenTo, resetWorkspaces, reachRenewal, useFakeClock, frameOf, openWorkspace, runStrategy, shownWorkspace, windowIds, windowOf, windows } from './workspace';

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

  // Acting there works on the connection's own token, once the window is focused.
  await focusWindow(page, id);
  const title = await addNote(page, id);

  // The connection's app opens another window, on its own deployment, and focus follows it there.
  await frame.getByTestId('note').getByRole('link', { name: title }).click();
  await expect(windows(page)).toHaveCount(before.length + 2);
  const [noteWindow] = (await windowIds(page)).filter((w) => w !== id && !before.includes(w));
  await expect(windowOf(page, noteWindow)).toHaveAttribute('data-focused', '');
  await expect(page.locator(`[data-window="${noteWindow}"]`)).toHaveAttribute('data-address', new RegExp(`^gc://${(await mock(page)).deployment.backend_id}/[0-9a-z]{12}$`));
  await expect(frameOf(page, noteWindow).getByTestId('note-title')).toHaveText(title);

  // ⌃Space typed inside the connection's app, a page on another origin, still reaches the workspace.
  await frameOf(page, noteWindow).getByTestId('note-title').click();
  await page.keyboard.press('Control+Space');
  await expect(page.getByTestId('canvas')).toHaveAttribute('data-mode', 'navigate');
  await page.keyboard.press('Control+Space');
  await expect(windowOf(page, noteWindow)).toHaveAttribute('data-focused', '');
});

test('a connection’s window gets a renewed token, for the connection alone', async ({ page }) => {
  await useFakeClock(page);
  const sent = lastTokenTo(page, 'http://localhost:8043');
  const id = await openNotes(page);
  await focusWindow(page, id);
  await addNote(page, id);
  const before = sent();
  expect(before).toBeTruthy();

  await reachRenewal(page);

  // The window's token is renewed through gc's backend: a new token, for the mock alone.
  await expect.poll(async () => { await addNote(page, id); return sent(); }, { timeout: 20_000 }).not.toBe(before);
  const token = sent()!;
  expect([claimsOf(token).aud].flat()).toEqual(['gc_mock-backend']);
  await expect(frameOf(page, id).getByRole('button', { name: 'Sign in' })).toHaveCount(0);
});
