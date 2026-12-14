import fs from 'node:fs';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { does, openTracks, pathOf, project, workItem } from './tracks';
import { api, closeAll, principalId, runStrategy, shownWorkspace, windows } from './workspace';
import { signInOwner } from './sandbox';

// Every app's main views at phone (390px) and tablet (768px) width: none may scroll the page sideways, and
// every button stays inside the screen. MOBILE_SCREENSHOTS=<dir> also takes a picture of each.
const SIZES = [['phone', { width: 390, height: 844 }], ['tablet', { width: 768, height: 1024 }]] as const;
const SHOTS = process.env.MOBILE_SCREENSHOTS;

const BODY = `# Launch plan

We ship the guest checkout in three steps. Each step is behind a flag and can be turned off on its own.

## Steps

1. Card form in one step
2. Apple Pay and Google Pay
3. Receipt email with an offer to save details

## Risks

The postcode validator is shared with the billing address check, so a fix there touches both.`;

const SOURCE = `flowchart TD
  A[Shopper opens checkout] --> B{Signed in?}
  B -- yes --> C[Saved card]
  B -- no --> D[Guest card form]
  C --> E[Pay]
  D --> E
  E --> F[Receipt email]`;

interface Seed { project: string; feature: string; stack: string; document: string; diagram: string; sandbox: string | null }

/** Removes what an earlier run made with the same name, so each run starts the same. */
async function fresh(page: Page, type: string, field: string, name: string): Promise<void> {
  const me = await principalId(page);
  const { entities } = await api(page, 'POST', 'list_entities/', { type_ids: [type], where: { equal: { field: 'owner', value: me } } });
  for (const old of (entities ?? []).filter((e: any) => e[field] === name)) await runStrategy(page, 'DeleteEntity', old.entity_id, {});
}

async function seed(page: Page): Promise<Seed> {
  const id = await project(page, 'Checkout redesign');
  await does(page, 'UpdateProject', id, { description: 'One-step checkout for guests and returning shoppers.' });
  const me = await principalId(page);
  const epic = await workItem(page, id, 'Guest checkout', 'epic', { status: 'started', assignee: me });
  const feature = await workItem(page, epic, 'Pay without an account', 'feature', { status: 'started', assignee: me, description: BODY });
  await workItem(page, feature, 'Enter card details in one step', 'story', { status: 'completed', assignee: me });
  await workItem(page, feature, 'Offer Apple Pay and Google Pay', 'story', { status: 'started' });
  await workItem(page, feature, 'Postcode field rejects valid UK postcodes', 'bug', { status: 'blocked' });
  await workItem(page, feature, 'Send analytics events for each step', 'task');
  const book = await workItem(page, id, 'Address book', 'epic');
  await workItem(page, book, 'Address lookup times out on slow connections', 'bug', { status: 'started', assignee: me });
  await does(page, 'CreateBoard', id, { name: 'Delivery', types: ['story', 'task', 'bug'] });
  const artifact = (await does(page, 'AttachArtifact', feature, { type: 'pr', title: 'One-step card form', links: ['https://example.com/acme/shop/pull/412'] })).artifact_id;
  await does(page, 'RequestReview', artifact, { reviewer: me });
  await does(page, 'AddComment', feature, { body: 'Card form is merged. Wallets are next, then the receipt email.' });

  await fresh(page, 'stacks.Stack', 'name', 'Checkout');
  const stack = (await does(page, 'CreateStack', null, { name: 'Checkout', description: 'Plans and notes for the checkout redesign.' })).stack_id;
  const folder = (await does(page, 'CreateFolder', stack, { name: 'Research' })).folder_id;
  const document = (await does(page, 'CreateDocument', stack, { title: 'Launch plan', body: BODY })).document_id;
  await does(page, 'CreateDocument', folder, { title: 'Interview notes', body: 'Five shoppers, two on phones.' });
  await does(page, 'CreateComment', document, { body: 'Can the flags be turned off per country?', quote: 'behind a flag' });
  const diagram = (await does(page, 'CreateDiagram', stack, { title: 'Checkout flow', source: SOURCE })).diagram_id;
  await fresh(page, 'diagrams.Diagram', 'title', 'Order states');
  await does(page, 'CreateDiagram', null, { title: 'Order states', source: 'stateDiagram-v2\n  [*] --> Placed\n  Placed --> Paid\n  Paid --> Shipped\n  Shipped --> [*]' });

  let sandbox: string | null = null;
  const made = await runStrategy(page, 'CreateSandbox', null, { name: 'api-server' });
  if (made.status === 'succeeded') sandbox = made.ret_val.sandbox_id;
  return { project: id, feature, stack, document, diagram, sandbox };
}

interface View { app: string; name: string; open: (page: Page) => Promise<void> }

function views(made: Seed): View[] {
  const tracksTab = (label: string, then?: (page: Page) => Promise<void>) => async (page: Page) => {
    await page.goto(pathOf(made.project));
    await page.getByRole('tab', { name: label }).click();
    await then?.(page);
  };
  const list: View[] = [
    { app: 'workspace', name: 'canvas', open: async (page) => {
      await page.goto('/');
      await expect(page.getByTestId('windows-loaded')).toBeAttached();
      await expect(windows(page).first()).toBeVisible();
    } },
    { app: 'tracks', name: 'home', open: async (page) => {
      await page.goto('/tracks');
      await expect(page.getByRole('heading', { name: 'Tracks', exact: true })).toBeVisible();
    } },
    { app: 'tracks', name: 'outline', open: tracksTab('Outline', async (page) => {
      await expect(page.getByRole('treeitem', { name: 'Guest checkout' }).first()).toBeVisible();
    }) },
    { app: 'tracks', name: 'board', open: tracksTab('Boards', async (page) => {
      await page.getByRole('tab', { name: 'Delivery' }).click();
      await expect(page.getByRole('region', { name: /^Started, \d+ cards?$/ })).toBeVisible();
    }) },
    { app: 'tracks', name: 'work-item', open: async (page) => {
      await page.goto(pathOf(made.feature));
      await expect(page.getByRole('region', { name: 'Activity' })).toContainText('Card form is merged');
    } },
    { app: 'tracks', name: 'inbox', open: async (page) => {
      await page.goto('/tracks/inbox');
      await page.waitForTimeout(1000);
    } },
    { app: 'stacks', name: 'home', open: async (page) => {
      await page.goto('/stacks');
      await expect(page.getByText('Checkout').first()).toBeVisible();
    } },
    { app: 'stacks', name: 'stack', open: async (page) => {
      await page.goto(pathOf(made.stack));
      await expect(page.getByText('Launch plan').first()).toBeVisible();
    } },
    { app: 'stacks', name: 'document', open: async (page) => {
      await page.goto(pathOf(made.document));
      await expect(page.getByText('three steps').first()).toBeVisible();
    } },
    { app: 'diagrams', name: 'home', open: async (page) => {
      await page.goto('/diagrams');
      await expect(page.getByText('Order states').first()).toBeVisible();
    } },
    { app: 'diagrams', name: 'diagram', open: async (page) => {
      await page.goto(pathOf(made.diagram));
      await expect(page.locator('svg').first()).toBeVisible();
    } },
    { app: 'sandbox', name: 'home', open: async (page) => {
      await page.goto('/sandbox');
      await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
    } },
  ];
  if (made.sandbox) {
    list.push({ app: 'sandbox', name: 'settings', open: async (page) => {
      await page.goto(`${pathOf(made.sandbox!)}?w=settings`);
      await expect(page.getByRole('heading', { name: 'api-server', level: 1 })).toBeVisible();
    } });
  }
  return list;
}

/** What spills out of the screen: the page's own sideways scroll, and buttons or links beyond its right edge. */
async function spills(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const width = window.innerWidth;
    const root = document.scrollingElement ?? document.documentElement;
    if (root.scrollWidth > width + 1) found.push(`page scrolls sideways: ${root.scrollWidth} > ${width}`);
    for (const el of document.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [role="tab"]')) {
      const box = el.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      // Inside a row meant to scroll sideways (a board, a row of tabs) is fine: the person scrolls it. A box that
      // scrolls only because it scrolls down (`overflow-y-auto` makes it scroll both ways) is not.
      let scroller: HTMLElement | null = el.parentElement;
      let scrolls = false;
      while (scroller && scroller !== document.body) {
        const sideways = /\boverflow-(x-)?(auto|scroll)\b/.test(scroller.getAttribute('class') ?? '');
        if (sideways && scroller.scrollWidth > scroller.clientWidth) { scrolls = true; break; }
        scroller = scroller.parentElement;
      }
      if (scrolls) continue;
      // Hidden behind something else (a window behind the one in front) is not on screen.
      if (el.closest('[hidden], [inert], [aria-hidden="true"]')) continue;
      if (box.right > width + 1 || box.left < -1) found.push(`off screen: ${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 40)}" at ${Math.round(box.left)}–${Math.round(box.right)}`);
    }
    return found;
  });
}

test('every main view fits a phone and a tablet', async ({ page, browser }) => {
  test.setTimeout(300_000);
  await signInOwner(page);
  await openTracks(page);
  const made = await seed(page);
  // The workspace shows three of them, in windows.
  await page.goto('/');
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
  await closeAll(page);
  const workspace = await shownWorkspace(page);
  for (const [address, title] of [['/tracks', 'Tracks'], [pathOf(made.document), 'Launch plan'], [pathOf(made.diagram), 'Checkout flow']]) {
    expect((await runStrategy(page, 'OpenWindow', workspace, { address, title })).status).toBe('succeeded');
  }
  const state = await page.context().storageState();
  const found: string[] = [];
  for (const [size, viewport] of SIZES) {
    const context = await browser.newContext({ storageState: state, viewport, deviceScaleFactor: SHOTS ? 2 : 1, hasTouch: true, isMobile: size === 'phone' });
    const camera = await context.newPage();
    // The session is in sessionStorage, which a new context does not carry: sign in again (the realm remembers).
    await openTracks(camera);
    await camera.emulateMedia({ reducedMotion: 'reduce' });
    for (const view of views(made)) {
      await view.open(camera);
      await camera.waitForTimeout(600);
      for (const problem of await spills(camera)) found.push(`${view.app}/${view.name} at ${size}: ${problem}`);
      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        await camera.screenshot({ path: path.join(SHOTS, `${view.app}-${view.name}-${size}.png`), animations: 'disabled' });
      }
    }
    await context.close();
  }
  expect(found).toEqual([]);
});
