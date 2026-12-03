import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { another, does, openSettings, openTracks, OWNER, pathOf, project, REVIEWER, share, workItem } from './tracks';
import { principalId } from './workspace';

// Every Tracks view over one realistic project: an accessibility scan of each, and, when asked for with
// TRACKS_SCREENSHOTS=1, the pictures in docs/screenshots/tracks (light and dark, at window and phone width).
const SHOTS = fileURLToPath(new URL('../../../docs/screenshots/tracks', import.meta.url));
const NAME = 'Checkout redesign';

interface Seed { project: string; feature: string; artifact: string }

const DESCRIPTION = `## Why

A third of new shoppers leave when asked to make an account. Let them **pay first** and offer the account afterwards.

## Done when

- A guest pays with a card, Apple Pay or Google Pay in one step
- The receipt email offers to save their details
- Nothing changes for shoppers who are signed in

> Out of scope: saved cards for guests.`;

/** The project the views are shown with: three levels of work, a board, and artifacts in each state of review. */
async function seed(page: Page, reviewer: Page): Promise<Seed> {
  const id = await project(page, NAME);
  await does(page, 'UpdateProject', id, { description: 'One-step checkout for guests and returning shoppers.' });
  const me = await principalId(page);
  const them = await share(page, id, reviewer, 'editor');
  const add = (parent: string, title: string, type: string, status = 'not_started', more: object = {}) =>
    workItem(page, parent, title, type, { status, ...more });

  const guest = await add(id, 'Guest checkout', 'epic', 'started', { assignee: me });
  const pay = await add(guest, 'Pay without an account', 'feature', 'started', { assignee: me, description: DESCRIPTION });
  await add(pay, 'Enter card details in one step', 'story', 'completed', { assignee: me });
  await add(pay, 'Offer Apple Pay and Google Pay', 'story', 'started', { assignee: them });
  await add(pay, 'Postcode field rejects valid UK postcodes', 'bug', 'blocked', { assignee: them });
  await add(pay, 'Send analytics events for each step', 'task');
  const confirmation = await add(guest, 'Order confirmation', 'feature');
  await add(confirmation, 'Email a receipt with an offer to save details', 'story', 'started', { assignee: me });
  await add(confirmation, 'Design the confirmation page', 'task', 'completed');
  const addresses = await add(id, 'Address book', 'epic');
  const saved = await add(addresses, 'Saved addresses', 'feature');
  await add(saved, 'Pick a saved address at checkout', 'story');
  await add(saved, 'Address lookup times out on slow connections', 'bug', 'started', { assignee: me });
  const speed = await add(id, 'Faster checkout', 'epic', 'completed');
  await add(speed, 'Cache shipping rates for the session', 'task', 'completed', { assignee: them });

  await does(page, 'CreateBoard', id, { name: 'Delivery', types: ['story', 'task', 'bug'] });
  await does(page, 'CreateBoard', id, { name: 'Roadmap', types: ['epic', 'feature'] });

  const attach = async (by: Page, title: string, type: string, link: string) =>
    (await does(by, 'AttachArtifact', pay, { type, title, links: [link] })).artifact_id as string;
  const decide = async (by: Page, artifact: string, to: string, decision: string, note?: string) => {
    const review = (await does(page, 'RequestReview', artifact, { reviewer: to })).review_id;
    await does(by, 'DecideReview', review, { decision, note });
  };
  await attach(page, 'Guest checkout: product scope', 'document', 'https://example.com/docs/guest-checkout-scope');
  const design = await attach(page, 'Guest checkout: technical design', 'document', 'https://example.com/docs/guest-checkout-tdd');
  const cardForm = await attach(page, 'One-step card form', 'pr', 'https://example.com/acme/shop/pull/412');
  const wallets = await attach(page, 'Apple Pay and Google Pay buttons', 'pr', 'https://example.com/acme/shop/pull/418');
  const theirs = await attach(reviewer, 'Postcode validation fix', 'pr', 'https://example.com/acme/shop/pull/421');
  await decide(reviewer, cardForm, them, 'approved', 'Clean. The error states read well.');
  await decide(reviewer, design, them, 'changes_requested', 'Say what happens when the **wallet sheet** is dismissed, and add the retry limits.');
  await does(page, 'RequestReview', wallets, { reviewer: them });
  await does(reviewer, 'RequestReview', theirs, { reviewer: me });

  await does(page, 'AddComment', pay, { body: 'Card form is merged. Wallets are next, then the receipt email.' });
  await does(reviewer, 'AddComment', pay, { body: 'The postcode bug blocks the wallet work: the **billing address** check shares that validator.' });
  await does(page, 'AddComment', design, { body: 'I will add the dismissal flow and the retry limits today.' });
  return { project: id, feature: pay, artifact: design };
}

interface View { name: string; open: (page: Page) => Promise<void> }

function views(made: Seed): View[] {
  const tab = (label: string, ready: (page: Page) => Promise<void>) => async (page: Page) => {
    await page.goto(pathOf(made.project));
    await page.getByRole('tab', { name: label }).click();
    await ready(page);
  };
  return [
    { name: 'home', open: async (page) => {
      await page.goto('/tracks');
      await expect(page.getByRole('list', { name: 'My projects' }).getByRole('link', { name: new RegExp(NAME) })).toBeVisible();
    } },
    { name: 'outline', open: tab('Outline', async (page) => {
      await expect(page.getByRole('treeitem', { name: 'Guest checkout' }).first()).toBeVisible();
      const expand = page.getByRole('button', { name: 'Expand all' });
      if (await expand.isVisible()) await expand.click();
      await expect(page.getByRole('treeitem', { name: 'Offer Apple Pay and Google Pay' })).toBeVisible();
    }) },
    { name: 'board', open: tab('Boards', async (page) => {
      await page.getByRole('tab', { name: 'Delivery' }).click();
      await expect(page.getByRole('region', { name: /^Started, \d+ cards?$/ })).toBeVisible();
    }) },
    { name: 'item-dialog', open: tab('Outline', async (page) => {
      await page.getByRole('treeitem', { name: 'Guest checkout' }).first().getByRole('link', { name: 'Guest checkout' }).click();
      await expect(page.getByRole('dialog', { name: 'Guest checkout' }).getByRole('region', { name: 'Activity' })).toBeVisible();
    }) },
    { name: 'settings', open: async (page) => {
      await page.goto(pathOf(made.project));
      await expect(await openSettings(page)).toContainText('Epic');
    } },
    { name: 'work-item', open: async (page) => {
      await page.goto(pathOf(made.feature));
      await expect(page.getByRole('region', { name: 'Artifacts' })).toContainText('One-step card form');
      await expect(page.getByRole('region', { name: 'Activity' })).toContainText('Card form is merged');
    } },
    { name: 'artifact', open: async (page) => {
      await page.goto(pathOf(made.artifact));
      await expect(page.getByRole('region', { name: 'Review', exact: true })).toContainText('Changes requested');
    } },
    { name: 'inbox', open: async (page) => {
      await page.goto('/tracks/inbox');
      // At phone width the list gives way to the artifact once one is selected, and the selection is remembered.
      const listed = page.getByRole('region', { name: 'Needs my review' }).getByText('Postcode validation fix');
      const shown = page.getByRole('region', { name: 'Selected artifact' }).getByText('Waiting on your review');
      await expect(listed.or(shown).first()).toBeVisible();
      if (await listed.isVisible()) await listed.click();
      await expect(shown).toBeVisible();
    } },
  ];
}

/** Puts the project's tabs back where a person starts, so the next run and the other specs find the outline. */
async function tidy(page: Page, made: Seed): Promise<void> {
  await page.goto(pathOf(made.project));
  await page.getByRole('tab', { name: 'Outline' }).click();
}

test('every view passes an accessibility scan in light and dark', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await openTracks(page);
  const reviewer = await another(browser, REVIEWER);
  const made = await seed(page, reviewer);
  await reviewer.context().close();
  const found: string[] = [];
  const detail: object[] = [];
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    for (const view of views(made)) {
      await view.open(page);
      // The sharing panel is the framework's own component (AccessPanel), with its own colours and unnamed selects.
      const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
        .exclude('section[aria-label="Sharing"]').analyze();
      for (const violation of violations) {
        detail.push({ view: view.name, colorScheme, id: violation.id, nodes: violation.nodes.map((node) => ({ target: node.target, html: node.html.slice(0, 300), why: node.failureSummary })) });
        found.push(`${view.name} (${colorScheme}): ${violation.id}: ${violation.nodes.map((node) => node.target.join(' ')).slice(0, 4).join(' | ')}`);
      }
    }
  }
  await tidy(page, made);
  if (detail.length) fs.writeFileSync(test.info().outputPath('axe.json'), JSON.stringify(detail, null, 1));
  expect(found).toEqual([]);
});

test('screenshots of every view', async ({ page, browser }) => {
  test.skip(!process.env.TRACKS_SCREENSHOTS, 'Set TRACKS_SCREENSHOTS=1 to take the pictures again');
  test.setTimeout(300_000);
  await openTracks(page);
  const reviewer = await another(browser, REVIEWER);
  const made = await seed(page, reviewer);
  await reviewer.context().close();
  fs.mkdirSync(SHOTS, { recursive: true });
  const camera = await another(browser, OWNER, { deviceScaleFactor: 2, viewport: { width: 1280, height: 800 } });
  for (const colorScheme of ['light', 'dark'] as const) {
    await camera.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const [size, viewport] of [['window', { width: 1280, height: 800 }], ['narrow', { width: 390, height: 844 }]] as const) {
      await camera.setViewportSize(viewport);
      for (const view of views(made)) {
        await view.open(camera);
        await camera.mouse.move(0, 0);
        await camera.screenshot({ path: path.join(SHOTS, `${view.name}-${size}-${colorScheme}.png`), animations: 'disabled' });
      }
    }
  }
  await tidy(camera, made);
  await camera.context().close();
});
