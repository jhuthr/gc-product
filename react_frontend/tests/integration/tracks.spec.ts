import { expect, test } from '@playwright/test';
import { dialog, does, menuItem, openTracks, option, pathOf, project, row, workItem } from './tracks';

test.beforeEach(async ({ page }) => { await openTracks(page); });

test('a person creates a project and lands in its empty outline', async ({ page }) => {
  await project(page, 'Spec: new project').then((id) => does(page, 'DeleteEntity', id));
  await page.getByRole('button', { name: 'New project' }).first().click();
  await dialog(page, 'New project').getByLabel('Name', { exact: true }).fill('Spec: new project');
  await dialog(page, 'New project').getByLabel('Description').fill('Made by a browser spec');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByText('Nothing in this project yet')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Outline' })).toHaveAttribute('aria-selected', 'true');

  await page.getByRole('link', { name: 'All projects' }).click();
  await expect(page.getByRole('list', { name: 'My projects' })).toContainText('Spec: new project');
  await expect(page.getByRole('list', { name: 'My projects' })).toContainText('Made by a browser spec');
});

test('items are added in a row and nested from the outline', async ({ page }) => {
  const id = await project(page, 'Spec: outline');
  await page.goto(pathOf(id));
  await page.getByRole('button', { name: 'Add the first item' }).click();
  const title = page.getByLabel('Title of the new item');
  await title.fill('Checkout');
  await title.press('Enter');
  await expect(row(page, 'Checkout')).toBeVisible();
  await expect(title).toBeFocused();
  await title.fill('Accounts');
  await title.press('Enter');
  await title.press('Escape');
  await expect(row(page, 'Accounts')).toBeVisible();

  await page.getByRole('button', { name: 'More for Checkout' }).click();
  await menuItem(page, 'Add item inside').click();
  await title.fill('Guest checkout');
  await title.press('Enter');
  await title.press('Escape');
  await expect(row(page, 'Guest checkout')).toHaveAttribute('aria-level', '2');
  await expect(row(page, 'Checkout')).toHaveAttribute('aria-expanded', 'true');

  await page.reload();
  await expect(row(page, 'Checkout')).toBeVisible();
});

test('the outline filters by title and keeps the ancestors of what matches', async ({ page }) => {
  const id = await project(page, 'Spec: filter');
  const epic = await workItem(page, id, 'Checkout', 'epic');
  await workItem(page, epic, 'Saved cards', 'story');
  await workItem(page, id, 'Accounts', 'epic');
  await page.goto(pathOf(id));
  await expect(row(page, 'Checkout')).toBeVisible();
  await page.getByLabel('Filter items by title').fill('cards');
  await expect(row(page, 'Saved cards')).toBeVisible();
  await expect(row(page, 'Checkout')).toBeVisible();
  await expect(row(page, 'Accounts')).toHaveCount(0);
  await page.getByLabel('Filter items by title').fill('nothing like this');
  await expect(page.getByText('Nothing matches these filters')).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(row(page, 'Accounts')).toBeVisible();
});

test('status changes from the outline, for one item and for a selection', async ({ page }) => {
  const id = await project(page, 'Spec: status');
  await workItem(page, id, 'One');
  await workItem(page, id, 'Two');
  await workItem(page, id, 'Three');
  await page.goto(pathOf(id));
  await page.getByRole('button', { name: 'Status of One' }).click();
  await option(page, 'Started').click();
  await expect(page.getByRole('button', { name: 'Status of One' })).toContainText('Started');

  await page.getByRole('checkbox', { name: 'Select Two' }).check();
  await page.getByRole('checkbox', { name: 'Select Three' }).check();
  const bar = page.getByRole('toolbar', { name: 'Selected items' });
  await expect(bar).toContainText('2');
  await bar.getByRole('button', { name: 'Set status of selected items' }).click();
  await option(page, 'Blocked').click();
  await expect(page.getByRole('button', { name: 'Status of Two' })).toContainText('Blocked');
  await expect(page.getByRole('button', { name: 'Status of Three' })).toContainText('Blocked');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Status of Three' })).toContainText('Blocked');
});

test('the keyboard reorders, nests and opens an item', async ({ page }) => {
  const id = await project(page, 'Spec: keyboard');
  const first = await workItem(page, id, 'First');
  await workItem(page, id, 'Second');
  await page.goto(pathOf(id));
  await row(page, 'Second').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(page.getByRole('treeitem').first()).toHaveAccessibleName(/Second/);
  await expect(page.getByText('Moved “Second”')).toBeVisible();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('treeitem').first()).toHaveAccessibleName(/First/);

  await row(page, 'Second').focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect(row(page, 'Second')).toHaveAttribute('aria-level', '2');
  await page.keyboard.press('?');
  await expect(dialog(page, 'Keyboard shortcuts')).toBeVisible();
  await page.keyboard.press('Escape');
  await row(page, 'First').focus();
  // Enter opens the item in a dialog over the outline; from there it opens as a page of its own.
  await page.keyboard.press('Enter');
  const item = dialog(page, 'First');
  await expect(item.getByRole('region', { name: 'Activity' })).toBeVisible();
  const opened = page.waitForEvent('popup');
  await item.getByRole('button', { name: 'Open in new tab' }).click();
  // A browser tab has a session of its own, so here the address is what is checked.
  const tab = await opened;
  await tab.waitForURL((url) => url.pathname === pathOf(first));
  await expect(item).toHaveCount(0);
  await tab.close();
});

test('an item moves to another project with what is inside it', async ({ page }) => {
  const from = await project(page, 'Spec: move from');
  const to = await project(page, 'Spec: move to');
  const epic = await workItem(page, from, 'Travelling', 'epic');
  await workItem(page, epic, 'Passenger', 'story');
  await page.goto(pathOf(from));
  await page.getByRole('button', { name: 'More for Travelling' }).click();
  await menuItem(page, 'Move').click();
  const moving = dialog(page, /Move “Travelling”/);
  await moving.getByRole('button', { name: 'Project to move into' }).click();
  await option(page, 'Spec: move to').click();
  await moving.getByRole('button', { name: 'Move here' }).click();
  await expect(page.getByText('Nothing in this project yet')).toBeVisible();
  await page.goto(pathOf(to));
  await row(page, 'Travelling').getByRole('button', { name: 'Expand Travelling' }).click();
  await expect(row(page, 'Passenger')).toBeVisible();
});

test('deleting an item asks first and takes its children', async ({ page }) => {
  const id = await project(page, 'Spec: delete');
  const epic = await workItem(page, id, 'Doomed', 'epic');
  await workItem(page, epic, 'Also doomed', 'story');
  await workItem(page, id, 'Kept');
  await page.goto(pathOf(id));
  await page.getByRole('button', { name: 'More for Doomed' }).click();
  await menuItem(page, 'Delete').click();
  await expect(dialog(page, 'Delete “Doomed”?')).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(row(page, 'Doomed')).toBeVisible();
  await page.getByRole('button', { name: 'More for Doomed' }).click();
  await menuItem(page, 'Delete').click();
  await dialog(page, 'Delete “Doomed”?').getByRole('button', { name: 'Delete' }).click();
  await expect(row(page, 'Doomed')).toHaveCount(0);
  await expect(row(page, 'Kept')).toBeVisible();
});
