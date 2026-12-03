import { expect, test, type Page } from '@playwright/test';
import { dialog, does, openSettings, openTracks, option, pathOf, project, workItem } from './tracks';

test.beforeEach(async ({ page }) => { await openTracks(page); });

const column = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(`^${name}, `) });
const card = (page: Page, title: string) => page.getByRole('group', { name: new RegExp(`^${title}\\. `) });

async function board(page: Page, projectId: string, name: string, statuses = ['not_started', 'started', 'completed'], types: string[] = []): Promise<string> {
  return (await does(page, 'CreateBoard', projectId, { name, statuses, types })).board_id;
}

test('a board is created from the Boards tab with the project’s statuses as columns', async ({ page }) => {
  const id = await project(page, 'Spec: new board');
  await workItem(page, id, 'A card');
  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Boards' }).click();
  await expect(page.getByText('No boards yet')).toBeVisible();
  await page.getByRole('button', { name: 'New board' }).first().click();
  await dialog(page, 'New board').getByLabel('Name', { exact: true }).fill('Sprint');
  await page.getByRole('button', { name: 'Create board' }).click();
  await expect(page.getByRole('tab', { name: 'Sprint' })).toHaveAttribute('aria-selected', 'true');
  await expect(column(page, 'Not started')).toContainText('A card');
  await expect(column(page, 'Completed')).toBeVisible();
});

test('a card dragged to another column changes status, here and in the outline', async ({ page }) => {
  const id = await project(page, 'Spec: drag');
  await workItem(page, id, 'Dragged');
  await workItem(page, id, 'Left alone');
  await board(page, id, 'Flow');
  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Boards' }).click();
  await expect(column(page, 'Not started')).toContainText('Dragged');

  const from = (await card(page, 'Dragged').boundingBox())!;
  const to = (await column(page, 'Started').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2 + 4, { steps: 3 });
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 12 });
  await page.mouse.up();
  await expect(column(page, 'Started')).toContainText('Dragged');
  await expect(column(page, 'Not started')).not.toContainText('Dragged');
  await expect(page.getByText('Moved “Dragged” to Started')).toBeVisible();

  await page.getByRole('tab', { name: 'Outline' }).click();
  await expect(page.getByRole('button', { name: 'Status of Dragged' })).toContainText('Started');
  await expect(page.getByRole('button', { name: 'Status of Left alone' })).toContainText('Not started');
});

test('the keyboard moves a card a column over, and Undo puts it back', async ({ page }) => {
  const id = await project(page, 'Spec: board keys');
  await workItem(page, id, 'Keyed');
  await board(page, id, 'Flow');
  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Boards' }).click();
  await card(page, 'Keyed').focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(column(page, 'Started')).toContainText('Keyed');
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(column(page, 'Not started')).toContainText('Keyed');
});

test('a board says which items its columns leave out, and adds the column', async ({ page }) => {
  const id = await project(page, 'Spec: left out');
  await workItem(page, id, 'Stuck', 'task', { status: 'blocked' });
  await board(page, id, 'Narrow', ['not_started', 'started']);
  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Boards' }).click();
  await expect(page.getByText(/1 item in Blocked isn’t shown/)).toBeVisible();
  await page.getByRole('button', { name: 'Add column' }).click();
  await expect(column(page, 'Blocked')).toContainText('Stuck');
  await expect(page.getByText(/isn’t shown/)).toHaveCount(0);
});

test('a board shows only its types, and a card is added in a column', async ({ page }) => {
  const id = await project(page, 'Spec: board types');
  await workItem(page, id, 'A bug', 'bug');
  await workItem(page, id, 'A story', 'story');
  await board(page, id, 'Bugs', ['not_started', 'started'], ['bug']);
  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Boards' }).click();
  await expect(column(page, 'Not started')).toContainText('A bug');
  await expect(column(page, 'Not started')).not.toContainText('A story');
  await page.getByRole('button', { name: 'Add an item to Started' }).click();
  await page.getByLabel('Title of the new item').fill('Fresh bug');
  await page.getByLabel('Title of the new item').press('Enter');
  await expect(column(page, 'Started')).toContainText('Fresh bug');
});

test('a custom type with a field and a custom status work end to end', async ({ page }) => {
  const id = await project(page, 'Spec: custom');
  await board(page, id, 'Flow');
  await page.goto(pathOf(id));
  const settings = await openSettings(page);

  await page.getByRole('button', { name: 'New type' }).click();
  const type = page.getByRole('dialog');
  await type.getByLabel('Name', { exact: true }).fill('Spike');
  await expect(type.getByLabel('Identifier')).toHaveValue('spike');
  await type.getByLabel('New field name', { exact: true }).fill('Time box');
  await type.getByRole('button', { name: 'Add field' }).click();
  await type.getByRole('button', { name: /^(Create|Save|Add)/ }).last().click();
  await expect(settings).toContainText('Spike');
  await expect(settings).toContainText('Time box');

  await page.getByRole('button', { name: 'New status' }).click();
  const status = page.getByRole('dialog');
  await status.getByLabel('Name', { exact: true }).fill('In QA');
  await status.getByRole('button', { name: /^(Create|Save|Add)/ }).last().click();
  const boards = dialog(page, 'Show “In QA” on boards?');
  await boards.getByRole('button', { name: 'Add column' }).click();
  await expect(boards).toContainText('Column added');
  await boards.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('tab', { name: 'Outline' }).click();
  await page.getByRole('button', { name: 'Add the first item' }).click();
  await page.getByRole('button', { name: 'Type of the new item' }).click();
  await option(page, 'Spike').click();
  await page.getByLabel('Title of the new item').fill('Try the new gateway');
  await page.getByLabel('Title of the new item').press('Enter');
  await page.getByLabel('Title of the new item').press('Escape');
  await page.getByRole('button', { name: 'Status of Try the new gateway' }).click();
  await option(page, 'In QA').click();
  // The item opens in a dialog over the outline, and what is set there is kept.
  await page.getByRole('link', { name: 'Try the new gateway' }).click();
  const item = dialog(page, 'Try the new gateway');
  await item.getByLabel('Time box').fill('Two days');
  await item.getByLabel('Time box').press('Enter');
  await page.reload();
  await expect(item).toHaveCount(0);
  await page.getByRole('link', { name: 'Try the new gateway' }).click();
  await expect(item.getByLabel('Time box')).toHaveValue('Two days');

  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Boards' }).click();
  await expect(column(page, 'In QA')).toContainText('Try the new gateway');
});

test('project details are edited in settings and the project is deleted from there', async ({ page }) => {
  const id = await project(page, 'Spec: settings');
  await project(page, 'Spec: settings renamed').then((old) => does(page, 'DeleteEntity', old));
  await page.goto(pathOf(id));
  await openSettings(page);
  await page.getByLabel('Name', { exact: true }).fill('Spec: settings renamed');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('banner')).toContainText('Spec: settings renamed');
  await page.getByRole('button', { name: 'Delete project' }).click();
  await dialog(page, 'Delete “Spec: settings renamed”?').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('heading', { name: 'Tracks', exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'My projects' })).not.toContainText('Spec: settings renamed');
});
