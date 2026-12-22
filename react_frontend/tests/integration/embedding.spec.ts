import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { frameOf, openWorkspace, resetWorkspaces, runStrategy, shownWorkspace, windowIds, windowOf, windows } from './workspace';

// An app in a window leaves the window's chrome to the workspace; the same app in a tab of its own
// gets the kernel's bar, whose Home goes back to the workspace last open. EMBEDDING_SCREENSHOTS=<dir>
// also takes a picture of each, at a phone's and a tablet's size.
const SHOTS = process.env.EMBEDDING_SCREENSHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
};

async function openAt(page: Page, address: string, x: number): Promise<string> {
  const before = await windowIds(page);
  const opened = await runStrategy(page, 'OpenWindow', await shownWorkspace(page), { address, x, y: 0, width: 900, height: 600 });
  expect(opened.status).toBe('succeeded');
  await expect(windows(page)).toHaveCount(before.length + 1);
  return (await windowIds(page)).find((id) => !before.includes(id))!;
}

const entityAddress = (id: string) => `/e/${id.replace('gc://', '')}`;

/** Open `address` in a tab signed in already at the issuer: a new tab signs in once, without a password. */
async function openSignedIn(tab: Page, address: string) {
  await tab.goto(address);
  const shell = tab.getByTestId('app-shell');
  const signIn = tab.getByRole('button', { name: 'Sign in' });
  await expect(shell.or(signIn)).toBeVisible({ timeout: 30_000 });
  if (await signIn.isVisible()) {
    await signIn.click();
    await tab.waitForURL((url) => url.port !== '8180' && !url.pathname.startsWith('/auth/'));
    await tab.goto(address);
  }
}

test.beforeEach(async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
});

test('in a window, an app leaves out its name, badge and account, and the window is named after it', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const tracks = await openAt(page, '/tracks', 0);
  const stacks = await openAt(page, '/stacks', 950);

  const inTracks = frameOf(page, tracks);
  await expect(inTracks.getByRole('button', { name: /New project/ }).first()).toBeVisible();
  await expect(inTracks.getByRole('heading', { name: 'Tracks', exact: true })).toHaveCount(0);
  await expect(inTracks.getByRole('button', { name: /^Account/ })).toHaveCount(0);
  await expect(inTracks.locator('header span.bg-accent')).toHaveCount(0);
  await expect(inTracks.getByTestId('app-shell')).toHaveCount(0);
  await expect(windowOf(page, tracks).getByTestId('window-title')).toHaveText('Tracks');

  const inStacks = frameOf(page, stacks);
  await expect(inStacks.getByRole('tablist', { name: 'Stacks' })).toBeVisible();
  await expect(inStacks.getByRole('heading', { name: 'Stacks', exact: true })).toHaveCount(0);
  await expect(inStacks.getByTestId('app-shell')).toHaveCount(0);
  await expect(windowOf(page, stacks).getByTestId('window-title')).toHaveText('Stacks');
  await shot(page, 'workspace-windows');
});

test('on its own, an app has the kernel’s bar, and Home goes back to the workspace last open', async ({ page, context }) => {
  const created = await runStrategy(page, 'CreateWorkspace', null, { name: 'Second workspace' });
  expect(created.status).toBe('succeeded');
  const second = created.ret_val.workspace_id as string;
  await page.goto(entityAddress(second));
  await expect(page.getByTestId('workspace-name')).toContainText('Second workspace');
  await expect(page.getByTestId('app-shell')).toHaveCount(0);

  for (const [name, size] of [['phone', { width: 390, height: 844 }], ['tablet', { width: 768, height: 1024 }]] as const) {
    const tab = await context.newPage();
    await tab.setViewportSize(size);
    await openSignedIn(tab, '/tracks');
    const bar = tab.getByTestId('app-shell');
    await expect(bar).toBeVisible();
    await expect(tab.getByRole('heading', { name: 'Tracks', exact: true })).toBeVisible();
    await expect(tab).toHaveTitle('Tracks');
    const home = tab.getByTestId('app-shell-home');
    await expect(home).toHaveAccessibleName(/Workspace/);
    const box = (await home.boundingBox())!;
    if (name === 'phone') expect(box.height).toBeGreaterThanOrEqual(44);
    await shot(tab, `tracks-standalone-${name}`);

    // The Apps menu lists the catalog, this app marked, and goes to another.
    await tab.getByTestId('app-shell-apps').click();
    await expect(tab.getByRole('menuitem', { name: 'Tracks' })).toHaveAttribute('aria-current', 'page');
    await shot(tab, `apps-menu-${name}`);
    await tab.getByRole('menuitem', { name: 'Stacks' }).click();
    await expect(tab).toHaveURL(/\/stacks$/);
    await expect(tab.getByRole('tablist', { name: 'Stacks' })).toBeVisible();

    await tab.getByTestId('app-shell-home').click();
    await expect(tab).toHaveURL(/:\d+\/$/);
    await expect(tab.getByTestId('workspace-name')).toContainText('Second workspace');
    expect(await shownWorkspace(tab)).toBe(second);
    await expect(tab.getByTestId('app-shell')).toHaveCount(0);
    await tab.close();
  }
});
