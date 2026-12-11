import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  BrowserAgent, accessToken, createSandbox, deleteSandboxes, deleteSecrets, fakeCloud, framed, mcpUrl, noBrowser, serveSite, session,
  dock, signInOwner, status, stop, terminalText, windowUrl,
} from './sandbox';
import { runStrategy } from './workspace';

// Every page, dialog and window of the app is scanned in both themes against WCAG 2.1 AA and axe's best
// practices, and a person with only a keyboard does what the pages are for.
test.describe.configure({ timeout: 240_000 });

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
  await deleteSecrets(page);
});

/**
 * What the scan finds in the kernel's parts of the page rather than the app's, each a kernel follow-up. Matched
 * by rule and markup, so a new finding of the same rule elsewhere still fails.
 */
const KERNEL: { rule: string; html: RegExp }[] = [
  // The account menu in the page's bar keeps Tailwind's light grays in dark mode.
  { rule: 'color-contrast', html: /^<span class="truncate">[^<]*@/ },
  // The access panel's role for a new person has no label.
  { rule: 'select-name', html: /^<select class="w-full rounded-md border border-fg\/20 bg-surface/ },
];

/** The scan's findings on the page as it is now, in light and in dark, as lines a person can read. */
async function audit(page: Page, where: string, exclude: string[] = []): Promise<string[]> {
  const found: string[] = [];
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(page.locator('html')).toHaveAttribute('data-theme', scheme);
    // Controls ease their colors over 150 ms: a scan any sooner measures a color between the two themes.
    await page.waitForTimeout(400);
    let scan = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']);
    for (const selector of exclude) scan = scan.exclude(selector);
    const { violations } = await scan.analyze();
    for (const violation of violations) {
      for (const node of violation.nodes) {
        if (KERNEL.some(({ rule, html }) => rule === violation.id && html.test(node.html))) continue;
        found.push(`${where}, ${scheme}: ${violation.id} at ${node.target.join(' ')}: ${node.failureSummary?.split('\n')[1]?.trim()}`);
      }
    }
  }
  await page.emulateMedia({ colorScheme: null });
  return found;
}

test('every page and dialog of the app passes the scan, in light and in dark', async ({ page }) => {
  const found: string[] = [];
  await page.goto('/sandbox');
  await expect(page.getByText('No sandboxes yet')).toBeVisible();
  found.push(...await audit(page, 'home, empty'));

  await page.getByRole('button', { name: 'New sandbox' }).first().click();
  await page.getByRole('dialog', { name: 'New sandbox' }).getByRole('button', { name: 'Stopping and saved state' }).click();
  found.push(...await audit(page, 'new sandbox dialog'));
  await page.keyboard.press('Escape');

  await page.getByRole('tab', { name: /Secrets/ }).click();
  await expect(page.getByText('No secrets yet')).toBeVisible();
  found.push(...await audit(page, 'secrets, empty'));
  await page.getByRole('button', { name: 'Add a secret' }).first().click();
  found.push(...await audit(page, 'secret dialog'));
  await page.keyboard.press('Escape');

  const id = await createSandbox(page, 'scanned', '3107');
  await page.getByRole('textbox', { name: 'Command' }).fill('echo scanned');
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await expect(page.getByRole('link', { name: /echo scanned/ })).toContainText('Exited 0');
  found.push(...await audit(page, 'sandbox, running, with a run'));

  for (const [opens, dialog] of [
    [page.getByRole('button', { name: 'Share' }), 'Share “scanned”'],
    [null, 'Settings'],
    [null, 'Delete “scanned”?'],
  ] as const) {
    if (opens) await opens.click();
    else {
      await page.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: dialog.startsWith('Delete') ? 'Delete' : 'Settings' }).click();
    }
    await expect(page.getByRole('dialog')).toBeVisible();
    found.push(...await audit(page, `${dialog} dialog`));
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }

  await page.getByRole('link', { name: /echo scanned/ }).click();
  await expect(page.getByLabel('The run’s output')).toContainText('scanned');
  found.push(...await audit(page, 'run, ended'));

  await stop(page, id);
  await page.goBack();
  await expect(status(page)).toHaveText('Stopped');
  found.push(...await audit(page, 'sandbox, stopped'));

  // More failures than a start is tried: the executor tries a strategy that meets an outage up to six times,
  // so it is refused, and the reconciler's next tries meet the outage too, which the page shows.
  fakeCloud("cloud.fail('restore', times=8, message='The provider did not answer')");
  await page.locator('header').getByRole('button', { name: 'Start' }).click();
  await expect(page.getByText('Something is in the way')).toBeVisible({ timeout: 45_000 });
  found.push(...await audit(page, 'sandbox, provider failing'));

  await page.goto('/sandbox');
  await expect(page.getByRole('link', { name: /scanned/ })).toBeVisible();
  found.push(...await audit(page, 'home, one sandbox'));

  expect(found).toEqual([]);
});

test('every window passes the scan, in light and in dark', async ({ page }) => {
  const found: string[] = [];
  const id = await createSandbox(page, 'windows', '3108');

  await page.goto(windowUrl(id, 'terminal', `s=${session()}`));
  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
  found.push(...await audit(page, 'terminal'));

  await page.goto(windowUrl(id, 'preview', 'port=3108'));
  await expect(page.getByText('Nothing is listening on port 3108 yet')).toBeVisible({ timeout: 45_000 });
  found.push(...await audit(page, 'preview, nothing listening'));
  // The frame asks again by itself, and shows the app once it answers.
  await serveSite(page, id, 3108, 'Site 3108');
  await expect(framed(page).getByRole('heading', { name: 'Site 3108' })).toBeVisible({ timeout: 30_000 });

  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeEnabled({ timeout: 45_000 });
  found.push(...await audit(page, 'browser'));

  // What the browser window draws over the page: the menu of a right-click, a word about a file it saved, a
  // question the page asks, and its request for a file.
  const added = await runStrategy(page, 'RunCommand', id, {
    command: `cd /tmp/site-3108 && printf '%s' '<!doctype html><title>Asks</title><h1>Asks</h1>`
      + `<script>onload = () => setTimeout(() => prompt("Your name?", "Ada"), 300)</script>' > asks.html && printf 'saved' > report.bin`
      + ` && printf '%s' '<!doctype html><title>File</title><input type="file" style="position:fixed;left:20px;top:20px;width:400px;height:40px">' > file.html`,
    wait: true, request_id: `asks-${Date.now()}`,
  });
  expect(added.status, JSON.stringify(added)).toBe('succeeded');
  const screen = page.getByLabel('The page in the sandbox’s browser');
  const go = async (to: string) => {
    await address.fill(`localhost:3108/${to}`);
    await address.press('Enter');
  };
  await go('');
  await expect(page).toHaveTitle(/^Site 3108 · /, { timeout: 20_000 });
  await screen.click({ button: 'right', position: { x: 300, y: 300 } });
  await expect(page.getByRole('menu', { name: 'Page' })).toBeVisible();
  found.push(...await audit(page, 'browser, the menu of a right-click'));
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  await go('report.bin');
  // The specs' sandboxes share one local machine, so the file may be the second of its name there: `report (1).bin`.
  await expect(page.getByRole('status').filter({ hasText: /report( \(\d+\))?\.bin was saved/ })).toBeVisible({ timeout: 20_000 });
  found.push(...await audit(page, 'browser, a file saved'));

  await go('asks.html');
  const asked = page.getByRole('alertdialog', { name: 'localhost:3108 says' });
  await expect(asked).toBeVisible({ timeout: 20_000 });
  found.push(...await audit(page, 'browser, a question from the page'));
  await asked.getByRole('button', { name: 'OK' }).click();
  await expect(asked).toHaveCount(0);

  await go('file.html');
  await expect(page).toHaveTitle(/^File · /, { timeout: 20_000 });
  // This computer's file dialog is held open, as a person's is while they look for the file.
  page.on('filechooser', () => {});
  await screen.click({ position: { x: 70, y: 40 } });
  const wanted = page.getByRole('alertdialog', { name: 'localhost:3108 asks for a file' });
  await expect(wanted).toBeVisible({ timeout: 20_000 });
  found.push(...await audit(page, 'browser, a file asked for'));
  await wanted.getByRole('button', { name: 'Cancel' }).click();
  await expect(wanted).toHaveCount(0);

  // The editor's own page is openvscode's, not the app's: the window around it is scanned.
  await page.goto(windowUrl(id, 'editor'));
  await expect(framed(page).locator('.monaco-workbench')).toBeVisible({ timeout: 60_000 });
  found.push(...await audit(page, 'editor', ['iframe']));

  expect(found).toEqual([]);
});

test('a browser window an agent is in passes the scan and is worked with only a keyboard', async ({ page }) => {
  const found: string[] = [];
  const id = await createSandbox(page, 'agent', '3109');
  await serveSite(page, id, 3109, 'Site 3109');
  await noBrowser(page, id);
  // A real MCP client at the sandbox's outside address, as in `sandbox.agent`. The local machine's image has
  // to carry Playwright MCP (apps/sandbox/image/README.md, Running locally).
  const agent = new BrowserAgent(await mcpUrl(page, id), await accessToken(page));
  const hello = await agent.start();
  test.skip(hello.status === 503 && /not installed/.test(hello.body), 'The local machine’s image has no Playwright MCP.');
  expect(hello.status, hello.body.slice(0, 300)).toBe(200);
  try {
    await page.goto(windowUrl(id, 'browser', `s=${session()}`));
    const address = page.getByRole('textbox', { name: 'Address' });
    await expect(address).toBeEnabled({ timeout: 45_000 });
    await expect(async () => {
      const went = await agent.call('browser_navigate', { url: 'http://localhost:3109/' });
      expect(went.failed, went.text.slice(0, 300)).toBe(false);
    }).toPass({ timeout: 30_000 });
    const bar = page.getByRole('status').filter({ hasText: /agent/ });
    await expect(bar).toContainText('An agent is using this browser.', { timeout: 20_000 });
    // The agent's pointer is on the page, where it clicked.
    const typed = await agent.click('textbox', 'Type here');
    expect(typed.failed, typed.text.slice(0, 300)).toBe(false);
    await expect(page.locator('[data-agent-pointer]')).toHaveAttribute('data-shown', '');
    found.push(...await audit(page, 'browser, an agent using it'));

    // With only a keyboard: Tab comes to the way to take control, and taken, the keyboard is the page's.
    const screen = page.getByLabel('The page in the sandbox’s browser');
    await tabTo(page, page.getByRole('button', { name: 'Take control' }));
    await page.keyboard.press('Enter');
    await expect(bar).toContainText('You have control.', { timeout: 15_000 });
    await expect(screen).toBeFocused();
    await page.keyboard.type('held');
    await expect(page).toHaveTitle(/^held · /, { timeout: 15_000 });
    found.push(...await audit(page, 'browser, taken from an agent'));
    // Tab is the page's again, so the way out of it is the key for the address, and the way back is after it.
    await page.keyboard.press('F6');
    await expect(address).toBeFocused();
    await tabTo(page, page.getByRole('button', { name: 'Hand back' }));
    await page.keyboard.press('Enter');
    await expect(bar).not.toContainText('You have control.', { timeout: 15_000 });
    // The agent has the page again, and a key pressed in it goes to the way to take it, not to the page.
    const again = await agent.click('textbox', 'Type here');
    expect(again.failed, again.text.slice(0, 300)).toBe(false);
    await expect(bar).toContainText('An agent is using this browser.', { timeout: 15_000 });
    await screen.focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Take control' })).toBeFocused();
  } finally {
    await agent.end();
  }
  expect(found).toEqual([]);
});

/** Tab forward until `target` has the focus, as a person with only a keyboard does. */
async function tabTo(page: Page, target: Locator, most = 60, key: 'Tab' | 'Shift+Tab' = 'Tab'): Promise<void> {
  for (let presses = 0; presses < most; presses += 1) {
    if (await target.evaluate((element) => element === document.activeElement).catch(() => false)) {
      // Where the focus is shows: the control, or the box a field sits in, looks different focused.
      const look = (element: HTMLElement) => [element, element.parentElement].map((each) => {
        const style = getComputedStyle(each!);
        return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.borderColor, style.boxShadow].join(' ');
      }).join(' / ');
      const focusedLook = await target.evaluate(look);
      await target.evaluate((element: HTMLElement) => element.blur());
      const restingLook = await target.evaluate(look);
      await target.focus();
      expect(focusedLook, 'the focused control shows where the focus is').not.toBe(restingLook);
      return;
    }
    await page.keyboard.press(key);
  }
  throw new Error(`${key} never reached ${target}`);
}

/**
 * Shift+Tab to a control above the focus, as a person does: going on with Tab would come round the page through
 * the terminal, which keeps Tab for the shell (F6 is its way out).
 */
const tabBackTo = (page: Page, target: Locator) => tabTo(page, target, 60, 'Shift+Tab');

const focused = (page: Page) => page.locator(':focus');

test('a person with only a keyboard creates a sandbox, runs a command, stops and starts it, and deletes it', async ({ page }) => {
  await page.goto('/sandbox');
  await expect(page.getByText('No sandboxes yet')).toBeVisible();

  await tabTo(page, page.getByRole('button', { name: 'New sandbox' }).first());
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'New sandbox' });
  await expect(dialog.getByRole('textbox', { name: 'Name' })).toBeFocused();
  await page.keyboard.type('by-keys');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('by-keys');
  // It opens on its terminal; the dock, ahead of the windows for the keyboard, brings its settings to the front.
  await tabTo(page, dock(page).getByRole('button', { name: 'Settings' }));
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Running');

  await tabTo(page, page.getByRole('textbox', { name: 'Command' }));
  await page.keyboard.type('echo "keys-$((8 * 8))"');
  await page.keyboard.press('Enter');
  const run = page.getByRole('link', { name: /keys-/ });
  await expect(run).toContainText('Exited 0');

  await tabBackTo(page, page.locator('header').getByRole('button', { name: 'Stop' }));
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Stopped');
  await tabTo(page, page.locator('header').getByRole('button', { name: 'Start' }));
  await page.keyboard.press('Enter');
  await expect(status(page)).toHaveText('Running');

  // A dialog closed with Escape gives the focus back to what opened it.
  const share = page.getByRole('button', { name: 'Share' });
  await tabBackTo(page, share);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Share “by-keys”' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(share).toBeFocused();

  // The menu opens on Enter, moves with the arrow keys, and its dialog hands the focus back to the menu's button.
  const more = page.getByRole('button', { name: 'More' });
  await tabTo(page, more);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Settings' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('Enter');
  const confirm = page.getByRole('dialog', { name: 'Delete “by-keys”?' });
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeFocused();
  await page.keyboard.press('Enter');
  await tabTo(page, confirm.getByRole('button', { name: 'Delete' }));
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
  await expect(page.getByText('No sandboxes yet')).toBeVisible();
});

test('a person with only a keyboard goes to a page in the sandbox’s browser, uses it, and comes back out', async ({ page }) => {
  const id = await createSandbox(page, 'browsed', '3109');
  await serveSite(page, id, 3109, 'Site 3109');
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  const address = page.getByRole('textbox', { name: 'Address' });
  const screen = page.getByLabel('The page in the sandbox’s browser');
  await expect(address).toBeEnabled({ timeout: 45_000 });

  // The address takes what is typed, and Enter hands the keyboard to the page it opens.
  await tabTo(page, address);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('localhost:3109');
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle(/^Site 3109 · /, { timeout: 20_000 });
  await expect(screen).toBeFocused();

  // In the page, Tab is the page's own: it moves to the page's field, where typing lands.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('typed by keys');
  await expect(page).toHaveTitle(/^typed by keys · /, { timeout: 20_000 });
  await expect(screen).toBeFocused();

  // The way out is the browser's own key for the address; from there Tab reaches the page again, which shows it.
  await page.keyboard.press('Control+l');
  await expect(address).toBeFocused();
  await tabTo(page, screen);
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page).not.toHaveTitle(/^typed by keys · /, { timeout: 20_000 });
});

test('the home page’s tabs move with the arrow keys, and Tab goes on to what the tab shows', async ({ page }) => {
  await page.goto('/sandbox');
  const mine = page.getByRole('tab', { name: /My sandboxes/ });
  await tabTo(page, mine);

  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: /Shared with me/ })).toBeFocused();
  await expect(page.getByRole('tab', { name: /Shared with me/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/[?&]tab=shared/);

  await page.keyboard.press('End');
  await expect(page.getByRole('tab', { name: /Secrets/ })).toBeFocused();
  await expect(page.getByText('No secrets yet')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(focused(page)).toHaveText(/Add a secret/);
});
