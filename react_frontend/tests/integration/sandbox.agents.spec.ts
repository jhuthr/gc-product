import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';

import { createSandbox, deleteSandboxes, deleteSecrets, otherPerson, share, signInOwner, windowUrl } from './sandbox';
import { runStrategy } from './workspace';

// How the coding agents of a sandbox sign in, in its Agents window. The machine is the local one, started with the
// stand-in agents of ./coding-agents first on its PATH (that directory's README): nobody signs in to a real provider.
test.describe.configure({ timeout: 90_000 });
test.use({ actionTimeout: 15_000 });

const SHOTS = fileURLToPath(new URL('../../../docs/screenshots/sandbox', import.meta.url));

/** A command in the machine, waited for. */
async function inMachine(page: Page, sandboxId: string, command: string): Promise<string> {
  const done = await runStrategy(page, 'RunCommand', sandboxId, {
    command, wait: true, request_id: `agents-${Math.random().toString(36).slice(2, 10)}`,
  });
  expect(done.status, JSON.stringify(done)).toBe('succeeded');
  return JSON.stringify(done.ret_val);
}

/** Every login of the machine gone, and no answer waiting for the next: the specs' sandboxes share one machine. */
const signedOut = (page: Page, sandboxId: string) => inMachine(page, sandboxId,
  'rm -rf /root/.codex/auth.json /root/.gemini/antigravity-cli/antigravity-oauth-token* /tmp/fake-login-answer /tmp/fake-acp*; '
  + "readlink -f \"$(command -v codex-acp)\" | grep -q '^/fakes/'");

const agentMenu = (page: Page): Locator => page.getByRole('button', { name: /^Coding agent: / });

/** The Agents window on a new session with this agent picked. */
async function pick(page: Page, sandboxId: string, agent: string): Promise<void> {
  await page.goto(windowUrl(sandboxId, 'coding-agents'));
  // It opens on the last session, when the machine has one.
  const loaded = page.getByRole('button', { name: /^Coding agent: (?!none)/ });
  const conversation = page.getByRole('region', { name: 'Conversation' });
  await expect(loaded.or(conversation)).toBeVisible({ timeout: 45_000 });
  if (await conversation.isVisible()) await page.getByRole('button', { name: 'New session' }).click();
  await loaded.click();
  await page.getByRole('menuitemradio', { name: new RegExp(`^${agent}`) }).click();
  await expect(page.getByRole('button', { name: `Coding agent: ${agent}` })).toBeVisible();
}

async function openSignIn(page: Page): Promise<Locator> {
  await agentMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sign-in settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign-in settings' });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function ask(page: Page, message: string): Promise<void> {
  await page.locator('#new-session-message').fill(message);
  await page.getByRole('button', { name: 'Start session' }).click();
}

let id = '';
test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
  await deleteSecrets(page);
  id = await createSandbox(page, 'agents');
  await signedOut(page, id);
});

test('Codex is connected with a one-time code, works, and is signed out again', async ({ page }) => {
  await pick(page, id, 'Codex');
  await expect(page.getByText('Codex isn’t connected in this sandbox.')).toBeVisible();
  await page.getByRole('button', { name: 'Connect ChatGPT' }).click();
  const login = page.getByRole('region', { name: 'Connect Codex' });
  await expect(login.getByLabel('One-time code')).toHaveText('FAKE-C0DE1');
  await expect(login.getByRole('link', { name: /Open sign-in page/ })).toHaveAttribute('href', 'https://auth.openai.com/codex/device');

  // Given up, and begun again.
  await login.getByRole('button', { name: 'Cancel' }).click();
  await expect(login).toHaveCount(0);
  await page.getByRole('button', { name: 'Connect ChatGPT' }).click();
  await expect(login.getByLabel('One-time code')).toBeVisible();

  // The person finishes at the provider: the window takes it up by itself.
  await inMachine(page, id, 'printf ok > /tmp/fake-login-answer');
  await expect(login).toHaveCount(0, { timeout: 20_000 });
  await ask(page, 'hello from the plan');
  await expect(page.getByText('Echo: hello from the plan')).toBeVisible({ timeout: 30_000 });

  await pick(page, id, 'Codex');
  const settings = await openSignIn(page);
  const codex = settings.getByRole('listitem', { name: 'Codex' });
  await codex.getByRole('button', { name: 'Disconnect' }).click();
  await expect(codex.getByRole('button', { name: 'Connect ChatGPT' })).toBeVisible();
  expect(await inMachine(page, id, 'ls /root/.codex/auth.json 2>&1 || true')).toContain('No such file');
});

test('Antigravity is connected with a code brought back from Google, and a wrong one says so', async ({ page }) => {
  await pick(page, id, 'Antigravity');
  await page.getByRole('button', { name: 'Connect Google' }).click();
  const login = page.getByRole('form', { name: 'Connect Antigravity' });
  await expect(login.getByRole('link', { name: /Open Google sign-in/ })).toHaveAttribute('href', /^https:\/\/accounts\.google\.com\//);
  await login.getByRole('textbox', { name: 'Code from the sign-in page' }).fill('4/wrong');
  await login.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 20_000 });

  await page.getByRole('button', { name: 'Try again' }).click();
  await login.getByRole('textbox', { name: 'Code from the sign-in page' }).fill('4/right-code');
  await login.getByRole('button', { name: 'Connect' }).click();
  await expect(login).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Connect Google' })).toHaveCount(0);
  await ask(page, 'hello from Google');
  await expect(page.getByText('Echo: hello from Google')).toBeVisible({ timeout: 30_000 });
});

test('an API key is used by the one agent it is switched on for, until it is switched off', async ({ page }) => {
  // Stored, and still no agent's: an agent runs on a key only once the sandbox is set to let it.
  const stored = await runStrategy(page, 'SetSecret', null, { name: 'OPENAI_API_KEY', value: 'made-up-for-this-spec', hosts: ['api.openai.com'] });
  expect(stored.status, JSON.stringify(stored)).toBe('succeeded');
  await pick(page, id, 'Codex');
  await page.getByRole('button', { name: 'Use an API key instead' }).click();
  const settings = page.getByRole('dialog', { name: 'Sign-in settings' });
  const codexKey = settings.getByRole('switch', { name: 'Let Codex use my OpenAI API key' });
  await expect(codexKey).not.toBeChecked();
  await expect(settings.getByRole('switch', { checked: true })).toHaveCount(0);

  await codexKey.click();
  await expect(codexKey).toBeChecked();
  await expect(settings.getByRole('listitem', { name: 'Codex' })).toContainText('Using your OpenAI API key', { timeout: 20_000 });
  await expect(settings.getByRole('switch', { checked: true })).toHaveCount(1);
  await page.keyboard.press('Escape');
  await ask(page, '#env OPENAI_API_KEY');
  await expect(page.getByText('OPENAI_API_KEY=set')).toBeVisible({ timeout: 30_000 });

  await pick(page, id, 'Codex');
  await openSignIn(page);
  await codexKey.click();
  await expect(codexKey).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Codex isn’t connected in this sandbox.')).toBeVisible({ timeout: 20_000 });
});

test('a key that is not stored yet is asked for where it is switched on', async ({ page }) => {
  await pick(page, id, 'Antigravity');
  await page.getByRole('button', { name: 'Use an API key instead' }).click();
  const row = page.getByRole('dialog', { name: 'Sign-in settings' }).getByRole('listitem', { name: 'Antigravity' });
  await row.locator('input[type=password]').fill('made-up-for-this-spec');
  await row.getByRole('button', { name: 'Save and use it' }).click();
  await expect(row.getByRole('switch')).toBeChecked();
  await expect(row).toContainText(/Using your G.* API key/, { timeout: 20_000 });
});

test('someone it is shared with is told to ask its owner, and sees no code', async ({ page, browser }) => {
  const { context, page: other } = await otherPerson(browser);
  try {
    await share(page, id, other, 'editor');
    await pick(page, id, 'Codex');
    await pick(other, id, 'Codex');
    await expect(other.getByText('Ask the sandbox’s owner to connect Codex.')).toBeVisible();
    await page.getByRole('button', { name: 'Connect ChatGPT' }).click();
    await expect(page.getByLabel('One-time code')).toBeVisible();
    await expect(other.getByText('The sandbox’s owner is connecting Codex.')).toBeVisible();
    await expect(other.getByText('FAKE-C0DE1')).toHaveCount(0);
    await expect(other.getByRole('button', { name: /Connect|Cancel/ })).toHaveCount(0);
    await agentMenu(other).click();
    await expect(other.getByRole('menuitem', { name: 'Sign-in settings' })).toHaveCount(0);
    await page.getByRole('region', { name: 'Connect Codex' }).getByRole('button', { name: 'Cancel' }).click();
  } finally {
    await context.close();
  }
});

// The pictures of these states for a pull request, when asked for with SANDBOX_SCREENSHOTS=1.
test('pictures of signing in', async ({ page }) => {
  test.skip(!process.env.SANDBOX_SCREENSHOTS, 'SANDBOX_SCREENSHOTS=1 takes them');
  const shoot = async (name: string) => {
    for (const [size, viewport] of [['phone', { width: 390, height: 844 }], ['tablet', { width: 768, height: 1024 }]] as const) {
      await page.setViewportSize(viewport);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await page.waitForTimeout(250);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${name} fits ${size}`).toBeLessThanOrEqual(0);
        await page.screenshot({ path: path.join(SHOTS, `agents-${name}-${size}-${colorScheme}.png`) });
      }
    }
  };
  await pick(page, id, 'Codex');
  await expect(page.getByRole('button', { name: 'Connect ChatGPT' })).toBeVisible();
  await shoot('not-connected');
  await page.getByRole('button', { name: 'Connect ChatGPT' }).click();
  await expect(page.getByLabel('One-time code')).toBeVisible();
  await shoot('codex-code');
  await openSignIn(page);
  await shoot('settings');
  await page.keyboard.press('Escape');
  await page.getByRole('region', { name: 'Connect Codex' }).getByRole('button', { name: 'Cancel' }).click();
  await pick(page, id, 'Antigravity');
  await page.getByRole('button', { name: 'Connect Google' }).click();
  await expect(page.getByRole('textbox', { name: 'Code from the sign-in page' })).toBeVisible();
  await shoot('google-code');
  await page.getByRole('button', { name: 'Cancel' }).click();
});
