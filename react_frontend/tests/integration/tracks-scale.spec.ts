import { expect, test, type Page } from '@playwright/test';
import { dialog, does, openSettings, openTracks, pathOf, project, workItem } from './tracks';

// Tracks at its edges: the narrowest window gc allows, and a project far larger than a person makes by hand.

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test('no view scrolls sideways in a 280px window', async ({ page }) => {
  await openTracks(page);
  const id = await project(page, 'Spec: narrow');
  const epic = await workItem(page, id, 'A long title that has to wrap or cut off rather than push the row wider than its window', 'epic');
  const item = await workItem(page, epic, 'Narrow work', 'story', { status: 'started' });
  await does(page, 'CreateBoard', id, { name: 'Flow' });
  const artifact = (await does(page, 'AttachArtifact', item, { type: 'pr', title: 'Narrow PR', links: ['https://example.com/acme/shop/pull/9'] })).artifact_id;
  await page.setViewportSize({ width: 280, height: 640 });

  await page.goto('/tracks');
  await expect(page.getByRole('list', { name: 'My projects' })).toBeVisible();
  expect(await sideways(page), 'home').toBeLessThanOrEqual(0);
  await page.goto(pathOf(id));
  for (const tab of ['Outline', 'Boards']) {
    await page.getByRole('tab', { name: tab }).click();
    await expect(page.getByRole('tabpanel')).toBeVisible();
    expect(await sideways(page), tab).toBeLessThanOrEqual(0);
  }
  await openSettings(page);
  expect(await sideways(page), 'Settings').toBeLessThanOrEqual(0);
  await page.getByRole('tab', { name: 'Outline' }).click();
  // An item opened from the outline is a dialog over it, and that fits too.
  await page.getByRole('button', { name: 'Expand all' }).click();
  await expect(page.getByRole('button', { name: 'Collapse all' })).toBeVisible();
  await page.getByRole('link', { name: 'Narrow work' }).click();
  await expect(dialog(page, 'Narrow work')).toBeVisible();
  expect(await sideways(page), 'item dialog').toBeLessThanOrEqual(0);
  await page.goto(pathOf(item));
  await expect(page.getByRole('heading', { name: 'Narrow work' })).toBeVisible();
  expect(await sideways(page), 'work item').toBeLessThanOrEqual(0);
  await page.goto(pathOf(artifact));
  await expect(page.getByRole('heading', { name: 'Narrow PR', level: 1 })).toBeVisible();
  expect(await sideways(page), 'artifact').toBeLessThanOrEqual(0);
  await page.goto('/tracks/inbox');
  await expect(page.getByRole('region', { name: 'Needs my review' }).or(page.getByRole('region', { name: 'Selected artifact' })).first()).toBeVisible();
  expect(await sideways(page), 'inbox').toBeLessThanOrEqual(0);
  await does(page, 'DeleteEntity', id);
});

test('a project of six hundred items opens, filters and shows its board', async ({ page }) => {
  test.setTimeout(240_000);
  await openTracks(page);
  const id = await project(page, 'Spec: large');
  const epics: string[] = [];
  for (let e = 0; e < 20; e += 1) epics.push(await workItem(page, id, `Epic ${e + 1}`, 'epic'));
  // Siblings are made one after another; the twenty epics fill side by side.
  await Promise.all(epics.map(async (epic, e) => {
    for (let t = 0; t < 29; t += 1) await workItem(page, epic, `Task ${e + 1}.${t + 1}`, 'task', { status: t % 3 === 0 ? 'started' : 'not_started' });
  }));
  await does(page, 'CreateBoard', id, { name: 'Everything', types: ['task'] });

  await page.goto(pathOf(id));
  await expect(page.getByRole('treeitem', { name: 'Epic 20' }).first()).toBeVisible({ timeout: 15_000 });
  const expand = page.getByRole('button', { name: 'Expand all' });
  if (await expand.isVisible()) await expand.click();
  await expect(page.getByRole('link', { name: 'Task 1.1', exact: true })).toBeVisible({ timeout: 15_000 });

  await page.getByRole('searchbox').first().fill('Task 20.29');
  await expect(page.getByRole('link', { name: 'Task 20.29', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Task 1.1', exact: true })).toHaveCount(0);
  await page.getByRole('searchbox').first().fill('');

  await page.getByRole('tab', { name: 'Boards' }).click();
  await expect(page.getByRole('region', { name: /^Not started, \d+ cards$/ })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('region', { name: 'Started, 200 cards' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('tab', { name: 'Outline' }).click();
  await does(page, 'DeleteEntity', id);
});
