import { expect, test, type Page } from '@playwright/test';
import { another, dialog, does, openTracks, option, pathOf, project, REVIEWER, share, workItem } from './tracks';
import { focusWindow, frameOf, leaveFocus, openWorkspace, resetWorkspaces, runStrategy, windowIds, windows } from './workspace';

// Tracks beside the rest of gc: in a workspace window, with another app's entity inside it, and live between sessions.

const column = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(`^${name}, `) });
const card = (page: Page, title: string) => page.getByRole('group', { name: new RegExp(`^${title}\\. `) });

test('Tracks opens in a workspace window under its hue, and work is done there', async ({ page }) => {
  await openWorkspace(page);
  await resetWorkspaces(page);
  const id = await project(page, 'Spec: in a window');
  const tile = page.getByRole('navigation', { name: 'Dock' }).locator('[data-testid="open-app"]', { hasText: 'Tracks' });
  await expect(tile.getByTestId('app-tile')).toHaveClass(/bg-app-cobalt/);
  await tile.click();
  await expect(windows(page)).toHaveCount(1);
  const [window] = await windowIds(page);
  await focusWindow(page, window);

  // gc opens a link in a window of its own and brings it forward, so each step is in the focused window.
  const focused = () => page.frameLocator('[data-window][data-focused] iframe');
  await frameOf(page, window).getByRole('list', { name: 'My projects' }).getByRole('link', { name: /Spec: in a window/ }).click();
  await expect(windows(page)).toHaveCount(2);
  const outline = (await windowIds(page)).find((other) => other !== window)!;
  await focused().getByRole('button', { name: 'New item' }).first().click();
  await focused().getByLabel('Title of the new item').fill('Made in a window');
  await focused().getByLabel('Title of the new item').press('Enter');
  const made = focused().getByRole('treeitem', { name: 'Made in a window' }).first();
  await expect(made).toBeVisible();

  // An item opens in a dialog over the outline, in the same window, and work is done there.
  await made.getByRole('link', { name: 'Made in a window' }).click();
  const item = focused().getByRole('dialog', { name: 'Made in a window' });
  await expect(item).toBeVisible();
  await expect(windows(page)).toHaveCount(2);
  await item.getByRole('button', { name: 'Status of Made in a window' }).click();
  await focused().getByRole('option', { name: 'Started', exact: true }).click();
  await expect(item.getByRole('button', { name: 'Status of Made in a window' })).toContainText('Started');

  // From the dialog it opens in a window of its own, which gc brings forward.
  await item.getByRole('button', { name: 'Open in new window' }).click();
  await expect(windows(page)).toHaveCount(3);
  await expect(focused().getByRole('heading', { name: 'Made in a window', level: 1 })).toBeVisible();
  await expect(focused().getByRole('dialog')).toHaveCount(0);

  // Asked for again from the outline's menu, the item's own window is shown; a second is not made.
  await leaveFocus(page);
  await focusWindow(page, outline);
  await frameOf(page, outline).getByRole('treeitem', { name: 'Made in a window' }).first().getByRole('button', { name: /^More/ }).click();
  await frameOf(page, outline).getByRole('menuitem', { name: 'Open in new window' }).click();
  await expect(windows(page)).toHaveCount(3);
  await expect(focused().getByRole('heading', { name: 'Made in a window', level: 1 })).toBeVisible();
  await does(page, 'DeleteEntity', id);
  await resetWorkspaces(page);
});

test('a Stacks document is attached by its address and read inside the artifact', async ({ page }) => {
  await openTracks(page);
  const id = await project(page, 'Spec: linked document');
  const item = await workItem(page, id, 'Scoped work', 'feature');
  const stack = (await does(page, 'CreateStack', null, { name: 'Spec: Tracks links' })).stack_id;
  const document = (await does(page, 'CreateDocument', stack, { title: 'Checkout scope', body: '# Scope\n\nGuests pay in **one** step.' })).document_id;

  await page.goto(pathOf(item));
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('button', { name: /Attach/ }).click();
  const attach = dialog(page, 'Attach an artifact');
  await attach.getByLabel('Link to add').fill(new URL(pathOf(document), page.url()).href);
  await attach.getByRole('button', { name: 'Add link' }).click();
  await attach.getByRole('button', { name: 'Artifact type' }).click();
  await option(page, 'Document').click();
  await attach.getByRole('button', { name: 'Attach', exact: true }).click();

  // With no title given, the artifact is named after the document.
  await page.getByRole('region', { name: 'Artifacts' }).getByRole('link', { name: 'Checkout scope' }).click();
  await expect(page.getByRole('banner').getByRole('heading', { name: 'Checkout scope', level: 1 })).toBeVisible();
  const links = page.getByRole('region', { name: /^Links?$/ });
  // The document is shown as Stacks shows it: under its own title, with its Read and Edit switch.
  await expect(links.getByRole('heading', { name: 'Checkout scope', level: 1 })).toBeVisible();
  await expect(links.getByRole('heading', { name: 'Scope', exact: true })).toBeVisible();
  await expect(links.locator('strong').filter({ hasText: 'one' })).toBeVisible();
  await does(page, 'DeleteEntity', stack);
});

test('a card moved in one session moves in the other, and a decision reaches the author', async ({ page, browser }) => {
  await openTracks(page);
  const id = await project(page, 'Spec: live');
  const item = await workItem(page, id, 'Watched card');
  await does(page, 'CreateBoard', id, { name: 'Flow', statuses: ['not_started', 'started', 'completed'] });
  const reviewer = await another(browser, REVIEWER);
  const them = await share(page, id, reviewer, 'editor');

  for (const session of [page, reviewer]) {
    await session.goto(pathOf(id));
    await session.getByRole('tab', { name: 'Boards' }).click();
    await expect(column(session, 'Not started')).toContainText('Watched card');
  }
  await card(reviewer, 'Watched card').focus();
  await reviewer.keyboard.press('Shift+ArrowRight');
  await expect(column(page, 'Started')).toContainText('Watched card');
  await expect(column(page, 'Not started')).not.toContainText('Watched card');

  // The author watches the artifact while the reviewer decides from another page.
  const artifact = (await does(page, 'AttachArtifact', item, { type: 'pr', title: 'Watched PR', links: ['https://example.com/acme/shop/pull/7'] })).artifact_id;
  const review = (await does(page, 'RequestReview', artifact, { reviewer: them })).review_id;
  await page.goto(pathOf(artifact));
  const shown = page.getByRole('region', { name: 'Review', exact: true });
  await expect(shown).toContainText('Waiting on');
  await does(reviewer, 'DecideReview', review, { decision: 'approved' });
  await expect(shown).toContainText('Approved');

  // A second decision on the same review is refused, and says who decided.
  const again = await runStrategy(reviewer, 'DecideReview', review, { decision: 'changes_requested', note: 'Too late.' });
  expect(again.status).toBe('failed');
  expect(again.error).toContain('already decided');
  await expect(shown).toContainText('Approved');
  await reviewer.context().close();
});
