import { expect, test, type Locator, type Page } from '@playwright/test';

import { createSandbox, deleteSandboxes, fakeCloud, pageUrl, signInOwner, slowly, stop, terminalText } from './sandbox';

// A stopped sandbox, started from its page, shows how far it has got and none of its windows until its machine
// answers. The fake provider is slowed with its own test hook (`FakeCloud.delay`), as a real restore is slow.
test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
});
test.afterEach(() => {
  fakeCloud('with cloud._state() as state: state["failures"] = []');
});

const loading = (page: Page): Locator => page.getByRole('region', { name: 'Starting' });
const failed = (page: Page): Locator => page.getByRole('region', { name: 'The sandbox did not start' });
const windows = (page: Page): Locator => page.locator('section[data-window="terminal"], section[data-window="browser"], section[data-window="editor"]');
const startButton = (page: Page): Locator => page.getByRole('main').getByRole('button', { name: 'Start', exact: true });

/** A sandbox of the spec's own, stopped, with its page open at `query`. */
async function stoppedSandbox(page: Page, name: string, query: string): Promise<string> {
  const id = await createSandbox(page, name);
  await stop(page, id);
  await page.goto(`${pageUrl(id)}?${query}`);
  await expect(startButton(page)).toBeVisible({ timeout: 45_000 });
  return id;
}

test('a sandbox started from its page shows how far it has got, and its terminal only once it answers', async ({ page }) => {
  await stoppedSandbox(page, 'starting', 'w=terminal');

  await slowly('restore', 6, async () => {
    await startButton(page).click();
    await expect(loading(page)).toContainText('Restoring its saved state');
    await page.waitForTimeout(2_000);
    await expect(windows(page)).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Dock' })).toHaveCount(0);
  });

  await expect(page.locator('section[data-window="terminal"]')).toBeVisible({ timeout: 45_000 });
  await expect(loading(page)).toHaveCount(0);
  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
});

test('a link to a window of a sandbox that is starting opens that window once it answers, in a second tab too', async ({ page, context }) => {
  const id = await stoppedSandbox(page, 'linked', 'w=terminal');

  await slowly('restore', 8, async () => {
    await startButton(page).click();
    await expect(loading(page)).toBeVisible();
    const other = await context.newPage();
    await other.goto(`${pageUrl(id)}?w=browser`);
    // Each tab signs in for itself; the realm still knows the person, so it is one click.
    await other.getByRole('button', { name: 'Sign in' }).click();
    await expect(loading(other)).toBeVisible({ timeout: 30_000 });
    await expect(windows(other)).toHaveCount(0);
    await expect(other.locator('section[data-window="browser"]')).toBeVisible({ timeout: 45_000 });
    await other.close();
  });
});

test('a sandbox already running shows its windows at once when its page opens, with no loading view', async ({ page }) => {
  const id = await createSandbox(page, 'running');
  await page.addInitScript(() => {
    new MutationObserver(() => {
      if (document.querySelector('section[aria-label="Starting"]')) (window as unknown as { sawLoading: boolean }).sawLoading = true;
    }).observe(document, { subtree: true, childList: true });
  });

  await page.goto(`${pageUrl(id)}?w=terminal`);

  await expect(page.locator('section[data-window="terminal"]')).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { sawLoading?: boolean }).sawLoading ?? false)).toBe(false);
});

test('a start that fails says why, and Try again starts it', async ({ page }) => {
  await stoppedSandbox(page, 'fails', 'w=terminal');
  fakeCloud('cloud.fail("restore", times=1000, code="refused", retryable=False, message="No room for another machine")');

  await startButton(page).click();

  await expect(failed(page).getByRole('alert')).toContainText('No room for another machine', { timeout: 30_000 });
  await expect(windows(page)).toHaveCount(0);
  fakeCloud('with cloud._state() as state: state["failures"] = []');
  await failed(page).getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('section[data-window="terminal"]')).toBeVisible({ timeout: 60_000 });
});

test('a sandbox stopped under its open windows goes back to its stopped view', async ({ page }) => {
  const id = await createSandbox(page, 'stops');
  await page.goto(`${pageUrl(id)}?w=terminal`);
  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });

  await stop(page, id);

  await expect(windows(page)).toHaveCount(0);
  await expect(startButton(page)).toBeVisible({ timeout: 45_000 });
});
