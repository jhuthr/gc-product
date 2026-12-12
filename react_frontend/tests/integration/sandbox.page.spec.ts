import { expect, test, type Page } from '@playwright/test';

import {
  backHome, createSandbox, deleteSandboxes, fakeCloud, keyOf, openSettings, signInOwner, slowly, start, status, stop,
} from './sandbox';

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
});

/** Run a command from the sandbox page's command box, as a person does. */
async function runCommand(page: Page, command: string): Promise<void> {
  await page.getByRole('textbox', { name: 'Command' }).fill(command);
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Command' })).toHaveValue('');
}

test('a run carries on with no window open, its output is followed, and it ends with its exit code', async ({ page }) => {
  await createSandbox(page, 'runs');
  await expect(page.getByText('No runs yet.')).toBeVisible();

  await runCommand(page, 'echo first-line && sleep 4 && echo second-line && exit 3');
  const row = page.getByRole('link', { name: /echo first-line/ });
  await expect(row).toContainText('Running');

  await row.click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('echo first-line && sleep 4 && echo second-line && exit 3');
  await expect(status(page)).toHaveText('Running');
  const output = page.getByLabel('The run’s output');
  await expect(output).toContainText('first-line');
  await expect(output).toContainText('second-line');
  await expect(status(page)).toHaveText('Exited 3');
  await expect(page.getByText(/^Took /)).toBeVisible();

  // Back on the sandbox, which opens on its terminal, its settings list the run.
  await page.getByRole('link', { name: 'runs' }).click();
  await openSettings(page);
  await expect(page.getByRole('link', { name: /echo first-line/ })).toContainText('Exited 3');
});

test('deleting a run that is still going says it stops the command, and does', async ({ page }) => {
  await createSandbox(page, 'long-run');
  await runCommand(page, 'sleep 600');
  await page.getByRole('link', { name: /sleep 600/ }).click();
  await expect(page.getByRole('heading', { name: 'sleep 600', level: 1 })).toBeVisible();
  await expect(status(page)).toHaveText('Running');

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Stop and delete this run' }).click();
  const dialog = page.getByRole('dialog', { name: 'Stop and delete this run?' });
  await expect(dialog).toContainText('deleting the run stops it');
  await dialog.getByRole('button', { name: 'Delete' }).click();

  await expect(page.getByRole('heading', { name: 'long-run', level: 1 })).toBeVisible();
  await openSettings(page);
  await expect(page.getByText('No runs yet.')).toBeVisible();
});

test('a run on a stopped sandbox is paused, and its output waits for the sandbox to start', async ({ page }) => {
  const id = await createSandbox(page, 'paused');
  await runCommand(page, 'echo kept && sleep 600');
  await page.getByRole('link', { name: /echo kept/ }).click();
  await expect(page.getByLabel('The run’s output')).toContainText('kept');

  await stop(page, id);
  await expect(status(page)).toHaveText('Paused');
  await expect(page.getByText('It is saved with the sandbox, and carries on when the sandbox starts.')).toBeVisible();
  await expect(page.getByText(/Start the sandbox to read it/)).toBeVisible();

  await page.getByRole('button', { name: 'Start the sandbox' }).click();
  await expect(status(page)).toHaveText('Running');
  await expect(page.getByLabel('The run’s output')).toContainText('kept');
});

test('stopping and starting show at once, and settle when the machine has', async ({ page }) => {
  await createSandbox(page, 'slow');
  const header = page.locator('header');

  await slowly('snapshot', 5, async () => {
    await header.getByRole('button', { name: 'Stop' }).click();
    await expect(status(page)).toHaveText('Stopping');
    await expect(page.getByText('Saving its disk and processes')).toBeVisible();
    await expect(status(page)).toHaveText('Stopped', { timeout: 30_000 });
  });
  await expect(page.getByText(/Saved state kept until/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Command' })).toBeDisabled();

  await slowly('restore', 5, async () => {
    await header.getByRole('button', { name: 'Start' }).click();
    // On its way up, the page says how far it has got in place of its settings and windows.
    const starting = page.getByRole('region', { name: 'Starting' });
    await expect(starting).toContainText('Restoring its saved state');
    await expect(page.getByRole('banner', { name: 'Menu bar' })).toContainText('Starting');
    await expect(starting).toHaveCount(0, { timeout: 30_000 });
    await expect(status(page)).toHaveText('Running');
  });
  await expect(page.getByText(/Stops after|Stops in/)).toBeVisible();
});

test('a sandbox whose saved state is lost at the provider says so, and can only be deleted', async ({ page }) => {
  test.setTimeout(120_000);
  const id = await createSandbox(page, 'lost');
  await stop(page, id);
  await expect(status(page)).toHaveText('Stopped');

  fakeCloud(`cloud.lose(${JSON.stringify(keyOf(id))})`);
  // The reconciler finds out on its next pass, every 30 seconds.
  await expect(status(page)).toHaveText('Gone', { timeout: 75_000 });
  await expect(page.getByText('Its saved state is gone')).toBeVisible();
  await expect(page.locator('header').getByRole('button', { name: 'Start' })).toHaveCount(0);
  // Its settings are all there is of it: no dock, and nothing opens a terminal.
  await expect(page.getByRole('navigation', { name: 'Dock' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Terminal/ })).toHaveCount(0);

  await page.getByRole('main').getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete “lost”?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
});

test('a provider that fails is shown on the page, retried, and cleared', async ({ page }) => {
  test.setTimeout(150_000);
  const id = await createSandbox(page, 'flaky');
  await stop(page, id);
  await expect(status(page)).toHaveText('Stopped');

  // More failures than a start is tried: the executor tries a strategy that meets an outage up to six times,
  // so it is refused, and the reconciler's next tries meet the outage too, which the page shows.
  fakeCloud("cloud.fail('restore', times=8, message='The provider did not answer')");
  // The start is refused only after the executor's tries; the page says what is in the way before then.
  const started = start(page, id);
  // While it is not up, the page says why it did not start, in place of its settings and windows.
  const failed = page.getByRole('region', { name: 'The sandbox did not start' });
  await expect(failed.getByRole('alert')).toContainText('The provider did not answer', { timeout: 45_000 });
  await expect(failed.getByRole('button', { name: 'Try again' })).toBeVisible();

  await started;
  await expect(failed).toHaveCount(0, { timeout: 100_000 });
  await expect(status(page)).toHaveText('Running');
  await expect(page.getByText('Something is in the way')).toHaveCount(0);
});

test('a stopped sandbox whose saved state is about to be deleted warns on its page and on the home page', async ({ page }) => {
  await page.goto('/sandbox');
  await page.getByRole('button', { name: 'New sandbox' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New sandbox' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('short-keep');
  await dialog.getByRole('button', { name: 'Stopping and saved state' }).click();
  await dialog.getByRole('spinbutton', { name: 'Keep saved for, in days' }).fill('1');
  await dialog.getByRole('button', { name: 'Create sandbox' }).click();
  await openSettings(page);
  await expect(status(page)).toHaveText('Running');

  await page.locator('header').getByRole('button', { name: 'Stop' }).click();
  await expect(status(page)).toHaveText('Stopped');
  const warning = page.getByText(/Its saved state is deleted in 1 day\. Start it to keep it\./).first();
  await expect(warning).toBeVisible();

  await backHome(page);
  await expect(page.getByText('short-keep is about to lose its saved state')).toBeVisible();
});

test('settings rename the sandbox and change its preview ports', async ({ page }) => {
  await createSandbox(page, 'before', '3000');
  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sandbox settings' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('after');
  await dialog.getByRole('textbox', { name: 'Preview ports' }).fill('3000, 8080');
  await dialog.getByRole('button', { name: 'Save' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'after', level: 1 })).toBeVisible();
  await expect(page.getByText(':8080', { exact: true })).toBeVisible();
  await expect(page).toHaveTitle('after');
});

test('deleting a sandbox from its page names what goes with it', async ({ page }) => {
  await createSandbox(page, 'doomed');
  await runCommand(page, 'true');
  await expect(page.getByRole('link', { name: /^Exited 0/ })).toBeVisible();

  await page.getByRole('button', { name: 'More' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete “doomed”?' });
  await expect(dialog).toContainText('its machine, its saved disk and the record of its 1 run');
  await dialog.getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
});
