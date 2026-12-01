import { expect, test, type Page } from '@playwright/test';
import { another, dialog, does, menuItem, openTracks, option, pathOf, project, REVIEWER, share, versionOf, VIEWER, workItem } from './tracks';

test.beforeEach(async ({ page }) => { await openTracks(page); });

const details = (page: Page) => page.getByRole('complementary', { name: 'Details' });

test('a work item is renamed, described in Markdown and given a type and status', async ({ page }) => {
  const id = await project(page, 'Spec: work item');
  const item = await workItem(page, id, 'Chekout', 'story');
  await page.goto(pathOf(item));
  await page.getByRole('button', { name: 'Rename' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Checkout');
  await page.getByLabel('Title', { exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Checkout', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: /Add a description/ }).click();
  await page.getByRole('textbox', { name: 'Description' }).fill('## Goal\n\nPay in **one** step.');
  await page.getByRole('textbox', { name: 'Description' }).press('Control+Enter');
  const description = page.getByRole('region', { name: 'Description' });
  await expect(description.getByRole('heading', { name: 'Goal' })).toBeVisible();
  await expect(description.locator('strong')).toHaveText('one');

  await details(page).getByRole('button', { name: 'Status of Checkout' }).click();
  await option(page, 'Started').click();
  await details(page).getByRole('button', { name: 'Type of Checkout' }).click();
  await option(page, 'Bug').click();
  await page.reload();
  await expect(details(page).getByRole('button', { name: 'Status of Checkout' })).toContainText('Started');
  await expect(details(page).getByRole('button', { name: 'Type of Checkout' })).toContainText('Bug');
  await expect(page.getByRole('navigation', { name: 'Where this item is' })).toContainText('Spec: work item');
});

test('a description changed by someone else is shown beside the unsaved one', async ({ page }) => {
  const id = await project(page, 'Spec: conflict');
  const item = await workItem(page, id, 'Contested', 'task', { description: 'First words.' });
  await page.goto(pathOf(item));
  await page.getByRole('region', { name: 'Description' }).getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('textbox', { name: 'Description' }).fill('My words.');
  await does(page, 'UpdateWorkItem', item, { description: 'Their words.', base_version: await versionOf(page, item) });
  await expect(page.getByText('Someone changed this description while you were writing')).toBeVisible();
  await expect(page.getByLabel('The newer description')).toContainText('Their words.');
  await expect(page.getByRole('textbox', { name: 'Description' })).toHaveValue('My words.');
  await page.getByRole('button', { name: 'Save mine over it' }).click();
  await expect(page.getByRole('region', { name: 'Description' })).toContainText('My words.');
  await expect(page.getByText('Someone changed this description')).toHaveCount(0);
});

test('child items are added from the item and counted as they complete', async ({ page }) => {
  const id = await project(page, 'Spec: children');
  const item = await workItem(page, id, 'Parent', 'epic');
  await page.goto(pathOf(item));
  const children = page.getByRole('region', { name: 'Child items' });
  await children.getByRole('button', { name: 'Add' }).click();
  await page.getByLabel('Title of the new item').fill('Kid one');
  await page.getByLabel('Title of the new item').press('Enter');
  await page.getByLabel('Title of the new item').fill('Kid two');
  await page.getByLabel('Title of the new item').press('Enter');
  await page.getByLabel('Title of the new item').press('Escape');
  await expect(children).toContainText('0 of 2 completed');
  await children.getByRole('button', { name: 'Status of Kid one' }).click();
  await option(page, 'Completed').click();
  await expect(children).toContainText('1 of 2 completed');
  await children.getByRole('link', { name: 'Kid two' }).click();
  await expect(page.getByRole('heading', { name: 'Kid two', level: 1 })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Where this item is' })).toContainText('Parent');
});

test('comments thread, reply, edit and resolve', async ({ page }) => {
  const id = await project(page, 'Spec: comments');
  const item = await workItem(page, id, 'Discussed');
  await page.goto(pathOf(item));
  const activity = page.getByRole('region', { name: 'Activity' });
  await activity.getByLabel('Add a comment').fill('Is this **in scope**?');
  await activity.getByRole('button', { name: 'Comment', exact: true }).click();
  const threads = activity.getByRole('list', { name: 'Comment threads' });
  await expect(threads.locator('strong')).toHaveText('in scope');
  await expect(activity.getByLabel('Add a comment')).toHaveValue('');

  await threads.getByRole('button', { name: 'Reply' }).click();
  await threads.getByLabel('Reply').fill('Yes, for launch.');
  await threads.getByLabel('Reply').press('Control+Enter');
  await expect(threads.getByRole('list', { name: 'Replies' })).toContainText('Yes, for launch.');

  await threads.getByRole('button', { name: /More for .* comment/ }).first().click();
  await menuItem(page, 'Edit').click();
  await threads.getByLabel('Edit comment').fill('Is this in scope for launch?');
  await threads.getByLabel('Edit comment').press('Control+Enter');
  await expect(threads).toContainText('Is this in scope for launch?');
  await expect(threads).toContainText('edited');

  await threads.getByRole('button', { name: 'Resolve' }).click();
  await expect(threads).toContainText('You resolved your thread');
  await expect(threads).toContainText('1 reply');
  await page.reload();
  await expect(activity.getByRole('list', { name: 'Comment threads' })).toContainText('You resolved your thread');
});

test('an item refers to another by a pasted address', async ({ page }) => {
  const id = await project(page, 'Spec: references');
  const item = await workItem(page, id, 'Referrer');
  const other = await workItem(page, id, 'Referred to');
  await page.goto(pathOf(item));
  await details(page).getByRole('button', { name: 'Add a reference' }).click();
  await page.getByLabel('Paste a link or identifier').fill('not a link');
  await page.getByLabel('Paste a link or identifier').press('Enter');
  await expect(page.getByRole('alert')).toContainText('That isn’t a link');
  await page.getByLabel('Paste a link or identifier').fill(pathOf(other));
  await page.getByLabel('Paste a link or identifier').press('Enter');
  await expect(details(page).getByRole('link', { name: /Referred to/ })).toBeVisible();
  await details(page).getByRole('button', { name: 'Remove this reference' }).click();
  await expect(details(page)).toContainText('Nothing referenced.');
});

test('an artifact is attached with a link and reviewed by a second person', async ({ page, browser }) => {
  const id = await project(page, 'Spec: review');
  const item = await workItem(page, id, 'Reviewed work', 'story');
  const reviewer = await another(browser, REVIEWER);
  await share(page, id, reviewer, 'editor');

  await page.goto(pathOf(item));
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('button', { name: /Attach/ }).click();
  const attach = dialog(page, 'Attach an artifact');
  await attach.getByLabel('Link to add').fill('https://example.com/acme/shop/pull/42');
  await attach.getByRole('button', { name: 'Add link' }).click();
  await expect(attach.getByRole('button', { name: 'Artifact type' })).toContainText('PR');
  await attach.getByLabel('Title', { exact: true }).fill('Checkout PR');
  await attach.getByRole('button', { name: 'Attach', exact: true }).click();
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Checkout PR' }).click();

  const review = page.getByRole('region', { name: 'Review', exact: true });
  await expect(review).toContainText('Not sent for review yet');
  await review.getByRole('button', { name: 'Request review' }).click();
  await dialog(page, /review/i).getByRole('button', { name: /tracks-reviewer/ }).click();
  await expect(review).toContainText('Waiting on');

  await reviewer.goto('/tracks');
  await expect(reviewer.getByText('Read each one and decide in the inbox.')).toBeVisible();
  await reviewer.getByText('Open inbox').click();
  const needs = reviewer.getByRole('region', { name: 'Needs my review' });
  await needs.getByText('Checkout PR').click();
  const theirs = reviewer.getByRole('region', { name: 'Selected artifact' }).getByRole('region', { name: 'Review', exact: true });
  await expect(theirs).toContainText('Waiting on your review');
  await theirs.getByRole('button', { name: 'Request changes' }).click();
  await theirs.getByLabel('What needs to change').fill('Add a test for **guest** checkout.');
  await theirs.getByRole('button', { name: 'Request changes' }).click();
  await expect(theirs).toContainText('Changes requested');
  await expect(needs).not.toContainText('Checkout PR');
  await expect(reviewer.getByRole('region', { name: 'Waiting on others' })).toContainText('Checkout PR');

  // The author sees the note live, without reloading, and asks again.
  await expect(review.locator('strong')).toHaveText('guest');
  await review.getByRole('button', { name: 'Request review again' }).click();
  await dialog(page, /review/i).getByRole('button', { name: /tracks-reviewer/ }).click();
  await expect(review).toContainText('Waiting on');
  await expect(page.getByRole('region', { name: 'Earlier reviews' })).toContainText('Changes requested');

  await expect(needs).toContainText('Checkout PR');
  await needs.getByText('Checkout PR').click();
  await theirs.getByRole('button', { name: 'Approve' }).click();
  await expect(theirs).toContainText('Approved');
  await expect(review).toContainText('Approved');

  await page.goto(pathOf(id));
  await page.getByRole('tab', { name: 'Pipeline' }).click();
  await expect(page.getByRole('tabpanel')).toContainText('Checkout PR');
  await expect(page.getByRole('tabpanel')).toContainText('Approved');
  await reviewer.context().close();
});

test('a viewer reads a shared project and is told when a change is refused', async ({ page, browser }) => {
  const id = await project(page, 'Spec: viewer');
  await workItem(page, id, 'Read only item');
  const viewer = await another(browser, VIEWER);
  await share(page, id, viewer, 'viewer');
  await viewer.goto('/tracks');
  await viewer.getByRole('tab', { name: /Shared with me/ }).click();
  await viewer.getByRole('list', { name: 'Shared with me' }).getByRole('link', { name: /Spec: viewer/ }).click();
  await expect(viewer.getByRole('treeitem', { name: 'Read only item' })).toBeVisible();
  await viewer.getByRole('button', { name: 'Status of Read only item' }).click();
  await viewer.getByRole('option', { name: 'Started', exact: true }).click();
  await expect(viewer.getByRole('alert').or(viewer.getByRole('status')).filter({ hasText: /not allowed|can’t|permission|Viewer/i }).first()).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'Status of Read only item' })).toContainText('Not started');
  await viewer.context().close();
});
