import { expect, test } from '@playwright/test';

import {
  createSandbox, deleteSandboxes, framed, openSettings, otherPerson, settingsUrl, serveSite, session, share, signInOwner, start, status, stop,
  terminalText, typeLine, windowUrl,
} from './sandbox';

// Two people at once: the owner on `page`, and someone else in a browser of their own.
test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
});

test('a viewer finds it shared with them, follows it live, opens its preview, and may not open its terminal', async ({ page, browser }) => {
  const id = await createSandbox(page, 'for-viewing', '3105');
  await serveSite(page, id, 3105, 'Site 3105');
  const { context, page: other } = await otherPerson(browser);
  try {
    await share(page, id, other, 'viewer');
    // The kernel tells only sockets on the server process that made the grant (a kernel follow-up): with more than
    // one process, an open page may not hear of it. Reload, as the person would.
    await other.reload();

    await other.getByRole('tab', { name: /Shared with me/ }).click();
    await expect(other.getByRole('tab', { name: /Shared with me/ })).toContainText('1');
    await other.getByRole('link', { name: /for-viewing/ }).click();
    await openSettings(other);
    await expect(status(other)).toHaveText('Running');

    // What the owner does shows for the viewer without a reload.
    await stop(page, id);
    await expect(status(other)).toHaveText('Stopped');
    await start(page, id);
    await expect(status(other)).toHaveText('Running');

    await other.goto(windowUrl(id, 'preview', 'port=3105'));
    await expect(framed(other).getByRole('heading', { name: 'Site 3105' })).toBeVisible({ timeout: 45_000 });

    await other.goto(windowUrl(id, 'terminal', `s=${session()}`));
    await expect(other.getByText('You can’t open this window')).toBeVisible({ timeout: 45_000 });
    await expect(other.getByRole('button', { name: 'Open the sandbox' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('an editor shares the owner’s terminal, and each sees what the other types', async ({ page, browser }) => {
  const id = await createSandbox(page, 'pairing');
  const name = session();
  const { context, page: other } = await otherPerson(browser);
  try {
    await share(page, id, other, 'editor');
    await page.goto(windowUrl(id, 'terminal', `s=${name}`));
    await other.goto(windowUrl(id, 'terminal', `s=${name}`));
    await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
    await expect(terminalText(other)).toContainText('/workspace', { timeout: 45_000 });

    await typeLine(page, 'echo "from-owner-$((5 * 5))"');
    await expect(terminalText(other)).toContainText('from-owner-25');

    await typeLine(other, 'echo "from-editor-$((7 * 7))"');
    await expect(terminalText(page)).toContainText('from-editor-49');
  } finally {
    await context.close();
  }
});

test('someone it is not shared with is refused its page, and told why in its windows', async ({ page, browser }) => {
  const id = await createSandbox(page, 'private');
  const { context, page: other } = await otherPerson(browser);
  try {
    // The kernel answers an entity's page itself when it may not be read (a kernel follow-up: it says no more).
    await other.goto(settingsUrl(id));
    await expect(other.getByText('No permission')).toBeVisible();

    await other.goto(windowUrl(id, 'terminal'));
    await expect(other.getByRole('heading', { name: 'This sandbox isn’t shared with you' })).toBeVisible();
  } finally {
    await context.close();
  }
});
