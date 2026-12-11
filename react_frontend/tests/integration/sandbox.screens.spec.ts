import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

import {
  OWNER, createSandbox, deleteSandboxes, deleteSecrets, framed, signIn, signInOwner, status, stop, terminalText, typeLine,
  windowUrl,
} from './sandbox';
import { runStrategy } from './workspace';

// Every view and state of the app over one realistic set of sandboxes, when asked for with SANDBOX_SCREENSHOTS=1:
// the pictures in docs/screenshots/sandbox, light and dark, at window and phone width.
const SHOTS = fileURLToPath(new URL('../../../docs/screenshots/sandbox', import.meta.url));
const SIZES = [['window', { width: 1280, height: 800 }], ['narrow', { width: 390, height: 844 }]] as const;
const SITE = '<!doctype html><meta name="viewport" content="width=device-width"><title>Acme API</title>'
  + '<style>body{font:16px/1.5 system-ui;margin:0;padding:48px 24px;background:#f8fafc;color:#0f172a}'
  + 'main{max-width:560px;margin:auto}h1{font-size:28px;margin:0 0 8px}code{background:#e2e8f0;padding:2px 6px;border-radius:4px}'
  + 'li{margin:6px 0}</style><main><h1>Acme API</h1><p>Development server, all systems normal.</p>'
  + '<ul><li><code>GET /health</code> ok</li><li><code>GET /v1/orders</code> 12 ms</li><li><code>POST /v1/checkout</code> 48 ms</li></ul></main>';

// A terminal and a browser session of this run's own: the shared machine keeps every earlier run's.
const SESSION = `s=shots-${Date.now().toString(36)}`;

/** A framed window has shown its page, and takes away its "Connecting…" once the page has settled. */
const settled = (page: Page) => expect(page.getByText(/^(Connecting|Starting)…$/)).toHaveCount(0, { timeout: 20_000 });

interface Seed { api: string; experiments: string }
interface View { name: string; open: (page: Page) => Promise<void> }

const run = async (page: Page, sandbox: string, command: string, wait = true) => {
  const done = await runStrategy(page, 'RunCommand', sandbox, { command, wait, request_id: `shot-${Math.random().toString(36).slice(2, 10)}` });
  expect(done.status, JSON.stringify(done)).toBe('succeeded');
  return done;
};

/** The sandboxes the views are shown with: one at work with its runs and an app, one stopped, one about to expire. */
async function seed(page: Page): Promise<Seed> {
  await runStrategy(page, 'SetSecret', null, { name: 'CLAUDE_CODE_OAUTH_TOKEN', value: 'made-up-for-screenshots', hosts: ['api.anthropic.com'] });
  await runStrategy(page, 'SetSecret', null, { name: 'GH_TOKEN', value: 'made-up-for-screenshots', hosts: ['api.github.com', 'github.com'] });

  const api = await createSandbox(page, 'api-server', '3000, 5173');
  // The specs' sandboxes share one local machine: what earlier ones left goes first, the last run's server too
  // (the pattern does not match this command's own line). Then the page the app serves is written, and those runs
  // deleted: only the server shows among its runs.
  const cleared = await run(page, api, "pkill -f 'http[.]server 3000'; rm -rf /workspace/* /workspace/.[!.]* /tmp/acme");
  expect((await runStrategy(page, 'DeleteEntity', cleared.ret_val.run_id, {})).status).toBe('succeeded');
  const written = await run(page, api, `mkdir -p /tmp/acme && printf '%s' '${SITE}' > /tmp/acme/index.html`);
  expect(written.ret_val?.run_id, JSON.stringify(written)).toBeTruthy();
  const writer = await runStrategy(page, 'DeleteEntity', written.ret_val.run_id, {});
  expect(writer.status, JSON.stringify(writer)).toBe('succeeded');
  await run(page, api, 'ls /workspace/missing');
  // Tools the base image has: the local machine is the base image, not `standard`.
  await run(page, api, 'git --version && python3 --version && docker --version');
  await run(page, api, 'python3 -m http.server 3000 --directory /tmp/acme', false);

  const docs = await createSandbox(page, 'docs-site', '4000');
  await stop(page, docs);
  const made = await runStrategy(page, 'CreateSandbox', null, { name: 'experiments', keep_saved_for: 1 });
  expect(made.status, JSON.stringify(made)).toBe('succeeded');
  const experiments = made.ret_val?.sandbox_id;
  expect(experiments, JSON.stringify(made)).toBeTruthy();
  await stop(page, experiments);

  // A terminal with some history, and the browser on the app.
  await page.goto(windowUrl(api, 'terminal', SESSION));
  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
  await typeLine(page, 'git clone -q https://github.com/octocat/Hello-World.git && git -C Hello-World log --oneline -3');
  await typeLine(page, 'ls -la Hello-World && uname -sr');
  await typeLine(page, "curl -s localhost:3000 | grep -o '<h1>.*</h1>'");
  await page.goto(windowUrl(api, 'browser', SESSION));
  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeEnabled({ timeout: 45_000 });
  await address.fill('localhost:3000');
  await address.press('Enter');
  await expect(address).toHaveValue(/localhost:3000/, { timeout: 20_000 });
  return { api, experiments };
}

function views(made: Seed): View[] {
  const home = (tab = '') => async (page: Page) => {
    await page.goto(`/sandbox${tab ? `?tab=${tab}` : ''}`);
    await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
  };
  const sandboxPage = (id: string) => `/e/${id.replace('gc://', '')}`;
  return [
    { name: 'home', open: async (page) => {
      await home()(page);
      await expect(page.getByRole('tabpanel').getByRole('listitem')).toHaveCount(3);
      await expect(page.getByText(/experiments is about to lose its saved state/)).toBeVisible();
    } },
    { name: 'secrets', open: async (page) => {
      await home('secrets')(page);
      await expect(page.getByText('GH_TOKEN')).toBeVisible();
    } },
    { name: 'new-sandbox', open: async (page) => {
      await home()(page);
      await page.getByRole('button', { name: 'New sandbox' }).first().click();
      await expect(page.getByRole('dialog', { name: 'New sandbox' }).getByRole('textbox', { name: 'Name' })).toBeFocused();
    } },
    { name: 'new-secret', open: async (page) => {
      await home('secrets')(page);
      await page.getByRole('button', { name: 'Add a secret' }).first().click();
      const claude = page.getByRole('dialog').getByRole('radio', { name: 'Claude subscription' });
      await claude.click();
      await expect(claude).toHaveAttribute('aria-checked', 'true');
    } },
    { name: 'sandbox', open: async (page) => {
      await page.goto(sandboxPage(made.api));
      await expect(status(page)).toHaveText('Running');
      await expect(page.getByRole('link', { name: /python3 -m http.server/ })).toContainText('Running');
    } },
    { name: 'sandbox-stopped', open: async (page) => {
      await page.goto(sandboxPage(made.experiments));
      await expect(status(page)).toHaveText('Stopped');
      await expect(page.getByText(/Its saved state is deleted in /)).toBeVisible();
    } },
    { name: 'run', open: async (page) => {
      await page.goto(sandboxPage(made.api));
      await page.getByRole('link', { name: /git --version/ }).click();
      await expect(page.getByLabel('The run’s output')).toContainText('Python');
    } },
    { name: 'share', open: async (page) => {
      await page.goto(sandboxPage(made.api));
      await page.getByRole('button', { name: 'Share' }).click();
      await expect(page.getByRole('dialog', { name: 'Share “api-server”' })).toBeVisible();
    } },
    { name: 'terminal', open: async (page) => {
      await page.goto(windowUrl(made.api, 'terminal', SESSION));
      await expect(terminalText(page)).toContainText('Acme API', { timeout: 45_000 });
    } },
    { name: 'browser', open: async (page) => {
      await page.goto(windowUrl(made.api, 'browser', SESSION));
      await expect(page.getByRole('textbox', { name: 'Address' })).toHaveValue(/localhost:3000/, { timeout: 45_000 });
      await page.waitForTimeout(1_500);
    } },
    { name: 'preview', open: async (page) => {
      await page.goto(windowUrl(made.api, 'preview', 'port=3000'));
      await expect(framed(page).getByRole('heading', { name: 'Acme API' })).toBeVisible({ timeout: 45_000 });
      await settled(page);
    } },
    { name: 'editor', open: async (page) => {
      await page.goto(windowUrl(made.api, 'editor'));
      await expect(framed(page).locator('.monaco-workbench')).toBeVisible({ timeout: 60_000 });
      await settled(page);
      await page.waitForTimeout(2_000);
    } },
  ];
}

test('screenshots of every view', async ({ page, browser }) => {
  test.skip(!process.env.SANDBOX_SCREENSHOTS, 'Set SANDBOX_SCREENSHOTS=1 to take the pictures again');
  test.setTimeout(900_000);
  await signInOwner(page);
  await deleteSandboxes(page);
  await deleteSecrets(page);
  fs.mkdirSync(SHOTS, { recursive: true });

  const context = await browser.newContext({ deviceScaleFactor: 2, viewport: SIZES[0][1] });
  const camera = await context.newPage();
  camera.setDefaultTimeout(30_000);
  await signIn(camera, OWNER);
  const shoot = async (name: string, size: string, colorScheme: string) => {
    await camera.mouse.move(0, 0);
    await camera.screenshot({ path: path.join(SHOTS, `${name}-${size}-${colorScheme}.png`), animations: 'disabled' });
  };

  // The first visit, before anything is made.
  for (const colorScheme of ['light', 'dark'] as const) {
    await camera.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const [size, viewport] of SIZES) {
      await camera.setViewportSize(viewport);
      await camera.goto('/sandbox');
      await expect(camera.getByText('No sandboxes yet')).toBeVisible();
      await shoot('first-visit', size, colorScheme);
    }
  }

  const made = await seed(page);
  // Seeding typed in another page, left on the sandbox's browser window, which takes the keyboard when it can: it
  // goes to a blank page, and the camera's page takes the focus back, as a person's would.
  await page.goto('about:blank');
  await camera.bringToFront();
  for (const colorScheme of ['light', 'dark'] as const) {
    await camera.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    for (const [size, viewport] of SIZES) {
      await camera.setViewportSize(viewport);
      for (const view of views(made)) {
        await camera.bringToFront();
        await view.open(camera);
        await shoot(view.name, size, colorScheme);
      }
    }
  }
  await context.close();
});
