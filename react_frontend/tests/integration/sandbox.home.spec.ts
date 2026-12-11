import { expect, test } from '@playwright/test';

import { backHome, createSandbox, deleteSandboxes, deleteSecrets, otherPerson, openSettings, signInOwner, status } from './sandbox';

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
  await deleteSecrets(page);
  await page.goto('/sandbox');
});

test('a first sandbox is created from the empty page and opens running', async ({ page }) => {
  await expect(page.getByText('No sandboxes yet')).toBeVisible();

  await page.getByRole('button', { name: 'New sandbox' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New sandbox' });
  // The field a person came to fill has the keyboard.
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type('api-server');
  await dialog.getByRole('textbox', { name: 'Preview ports' }).fill('3000, 5173');
  await dialog.getByRole('button', { name: 'Create sandbox' }).click();

  // It opens running, on its terminal; its settings say how it is.
  await expect(page.getByRole('heading', { name: 'api-server', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Terminal' })).toBeVisible();
  await openSettings(page);
  await expect(status(page)).toHaveText('Running');
  await expect(page.getByText(':3000', { exact: true })).toBeVisible();
  await expect(page.getByText(':5173', { exact: true })).toBeVisible();

  await backHome(page);
  await expect(page.getByRole('tab', { name: /My sandboxes/ })).toContainText('1');
  await expect(page.getByRole('link', { name: /api-server/ })).toContainText('Running');
});

test('a port that is not a port is refused in the dialog, and nothing is created', async ({ page }) => {
  await page.getByRole('button', { name: 'New sandbox' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New sandbox' });
  await dialog.getByRole('textbox', { name: 'Preview ports' }).fill('3000, web');

  await expect(dialog.getByRole('textbox', { name: 'Preview ports' })).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('button', { name: 'Create sandbox' })).toBeDisabled();
});

test('a sandbox is stopped and started from its row', async ({ page }) => {
  await createSandbox(page, 'rows');
  await page.goto('/sandbox');
  const row = page.getByRole('listitem').filter({ hasText: 'rows' });

  await row.getByRole('button', { name: 'Stop rows' }).click();
  await expect(row).toContainText('Stopped');
  await expect(row).toContainText(/Saved state kept until/);

  await row.getByRole('button', { name: 'Start rows' }).click();
  await expect(row).toContainText('Running');
});

test('a sandbox is deleted from its row, after the dialog says what goes with it', async ({ page }) => {
  await createSandbox(page, 'short-lived');
  await page.goto('/sandbox');

  await page.getByRole('button', { name: 'More for short-lived' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete “short-lived”?' });
  await expect(dialog).toContainText('its machine');
  await expect(dialog).toContainText('can’t be undone');
  await dialog.getByRole('button', { name: 'Delete' }).click();

  await expect(page.getByText('No sandboxes yet')).toBeVisible();
});

test('a secret is stored by name and hosts, replaced, and deleted, and its value is never shown', async ({ page }) => {
  await page.getByRole('tab', { name: /Secrets/ }).click();
  await expect(page.getByText('No secrets yet')).toBeVisible();

  await page.getByRole('button', { name: 'Add a secret' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a secret' });
  await expect(dialog.getByLabel('Value')).toBeFocused();
  // A preset names the variable and the hosts.
  await dialog.getByRole('radio', { name: 'GitHub' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('GH_TOKEN');
  await dialog.getByRole('radio', { name: 'Something else' }).click();
  await dialog.getByLabel('Value').fill('made-up-value-1');
  await dialog.getByRole('textbox', { name: 'Name' }).fill('DEMO_TOKEN');
  await dialog.getByRole('textbox', { name: 'Sent to' }).fill('example.com, api.example.com');
  await dialog.getByRole('button', { name: 'Save secret' }).click();

  const row = page.getByRole('listitem').filter({ hasText: 'DEMO_TOKEN' });
  await expect(row).toContainText('example.com');
  await expect(page.getByText('made-up-value-1')).toHaveCount(0);

  await page.getByRole('button', { name: 'More for DEMO_TOKEN' }).click();
  await page.getByRole('menuitem', { name: 'Replace the value' }).click();
  const replace = page.getByRole('dialog', { name: 'Replace DEMO_TOKEN' });
  await expect(replace.getByRole('textbox', { name: 'Name' })).toBeDisabled();
  await expect(replace.getByLabel('Value')).toHaveValue('');
  await replace.getByLabel('Value').fill('made-up-value-2');
  await replace.getByRole('button', { name: 'Replace' }).click();
  await expect(replace).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /Secrets/ })).toContainText('1');

  await page.getByRole('button', { name: 'More for DEMO_TOKEN' }).click();
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await page.getByRole('dialog', { name: 'Delete DEMO_TOKEN?' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No secrets yet')).toBeVisible();
});

test('a secret with a name a shell cannot use, or with no host, is refused in the dialog', async ({ page }) => {
  await page.getByRole('tab', { name: /Secrets/ }).click();
  await page.getByRole('button', { name: 'Add a secret' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add a secret' });
  await dialog.getByRole('radio', { name: 'Something else' }).click();
  await dialog.getByLabel('Value').fill('made-up-value');
  await dialog.getByRole('textbox', { name: 'Name' }).fill('has-dash');
  await dialog.getByRole('button', { name: 'Save secret' }).click();

  // Nothing is sent: the dialog stays, and says what is wrong with each field.
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByRole('textbox', { name: 'Sent to' })).toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText('No secrets yet')).toBeVisible();
});

test('someone without the creator role is told what the role is and who gives it', async ({ browser }) => {
  const { context, page } = await otherPerson(browser);
  try {
    await page.getByRole('button', { name: 'New sandbox' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'New sandbox' });

    // Before anything is typed: this person may not read the deployment, let alone create in it.
    await expect(dialog).toContainText('needs the “sandbox creator” role');
    await expect(dialog).toContainText('Ask an administrator');
    // Said once, in the dialog: the app's shell adds no message of its own.
    await expect(page.getByText(/is not allowed on entity/)).toHaveCount(0);
    await expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.close();
  }
});
