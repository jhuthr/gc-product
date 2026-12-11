import { expect, test, type Page } from '@playwright/test';

import {
  createSandbox, deleteSandboxes, framed, serveSite, session, signInOwner, stop, terminalText, typeLine, windowUrl,
} from './sandbox';

// A window hands the viewer's session to the sandbox's own origin inside a frame, which each engine treats in
// its own way: these run in Chromium, Firefox and WebKit. The specs' sandboxes share one local machine, so each
// uses a terminal or browser session and a port of its own.
test.describe.configure({ timeout: 120_000 });

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
});

/** A terminal window, open and ready for typing. */
async function openTerminal(page: Page, sandboxId: string, name = session()): Promise<string> {
  await page.goto(windowUrl(sandboxId, 'terminal', `s=${name}`));
  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
  return name;
}

test('a terminal runs what is typed, and keeps its session and scrollback across a reload', async ({ page }) => {
  const id = await createSandbox(page, 'term');
  await openTerminal(page, id);
  await expect(page).toHaveTitle(/term/);

  await typeLine(page, 'echo "answer-$((6 * 7))"');
  await expect(terminalText(page)).toContainText('answer-42');

  await page.reload();
  await expect(terminalText(page)).toContainText('answer-42', { timeout: 45_000 });
  await typeLine(page, 'echo "still-$((1 + 1))"');
  await expect(terminalText(page)).toContainText('still-2');
});

test('a second terminal is a shell of its own', async ({ page }) => {
  const id = await createSandbox(page, 'two-shells');
  await openTerminal(page, id);
  await typeLine(page, 'export MARK=first-shell');

  await page.getByRole('tablist', { name: 'Shells' }).locator('..').getByRole('button', { name: 'New shell' }).click();
  await expect(page.getByRole('tab', { name: 'Shell 2', selected: true })).toBeVisible();
  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
  await typeLine(page, 'echo "[mark:$MARK]"');
  await expect(terminalText(page)).toContainText('[mark:]');
});

test('a shell that exits says so, and a new one is a click away', async ({ page }) => {
  const id = await createSandbox(page, 'exits');
  await openTerminal(page, id);

  await typeLine(page, 'exit');
  await expect(page.getByText('The shell exited')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'New shell' }).click();

  await expect(terminalText(page)).toContainText('/workspace', { timeout: 45_000 });
  await typeLine(page, 'echo "fresh-$((2 * 3))"');
  await expect(terminalText(page)).toContainText('fresh-6');
});

test('a terminal follows its sandbox through a stop, and comes back to the same session when started', async ({ page }) => {
  const id = await createSandbox(page, 'follows');
  await openTerminal(page, id);
  await typeLine(page, 'echo "before-$((3 * 3))"');
  await expect(terminalText(page)).toContainText('before-9');

  await stop(page, id);
  await expect(page.getByText('The sandbox is stopped')).toBeVisible();
  await page.getByRole('button', { name: 'Start' }).click();

  await expect(page.getByText('The sandbox is stopped')).toHaveCount(0, { timeout: 45_000 });
  await expect(terminalText(page)).toContainText('before-9');
  await typeLine(page, 'echo "after-$((4 * 4))"');
  await expect(terminalText(page)).toContainText('after-16');
});

/** The rows and columns a program in the terminal sees, as `stty` reports them. */
async function sttySize(page: Page): Promise<[number, number]> {
  const mark = `size${Math.random().toString(36).slice(2, 6)}`;
  await typeLine(page, `echo "${mark}:$(stty size)"`);
  await expect(terminalText(page)).toContainText(new RegExp(`${mark}:\\d+ \\d+`));
  const [, rows, cols] = (await terminalText(page).textContent())!.match(new RegExp(`${mark}:(\\d+) (\\d+)`))!;
  return [Number(rows), Number(cols)];
}

test('a terminal takes its window’s size, and a program in it hears when the window is resized', async ({ page }) => {
  const id = await createSandbox(page, 'resizes');
  await page.setViewportSize({ width: 1200, height: 800 });
  await openTerminal(page, id);
  const [rows, cols] = await sttySize(page);
  expect(cols).toBeGreaterThan(100);

  await page.setViewportSize({ width: 640, height: 480 });
  await expect.poll(async () => (await sttySize(page))[1], { timeout: 15_000 }).toBeLessThan(cols);
  expect((await sttySize(page))[0]).toBeLessThan(rows);
});

test('the sandbox’s browser goes where it is told, and back', async ({ page }) => {
  const id = await createSandbox(page, 'browses');
  await serveSite(page, id, 3102, 'Site 3102');
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeEnabled({ timeout: 45_000 });

  await address.fill('localhost:3102');
  await address.press('Enter');
  await expect(address).toHaveValue(/localhost:3102\/?$/, { timeout: 20_000 });

  await address.fill('localhost:3102/two.html');
  await address.press('Enter');
  await expect(address).toHaveValue(/two\.html$/, { timeout: 20_000 });

  await page.getByRole('button', { name: 'Back' }).click();
  await expect(address).toHaveValue(/localhost:3102\/?$/, { timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Forward' })).toBeEnabled();
});

test('what is typed and pasted in the sandbox’s browser reaches the page there', async ({ page, browserName }) => {
  const id = await createSandbox(page, 'types');
  await serveSite(page, id, 3112, 'Site 3112');
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeEnabled({ timeout: 45_000 });
  await address.fill('localhost:3112');
  await address.press('Enter');
  await expect(page).toHaveTitle(/^Site 3112 · types/, { timeout: 20_000 });

  // The page's field sets the page's title to what is in it, and the window's title shows the page's.
  const screen = page.getByLabel('The page in the sandbox’s browser');
  await screen.click({ position: { x: 600, y: 300 } });
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.type('hello');
  await expect(page).toHaveTitle(/^hello · types/, { timeout: 15_000 });

  // A paste carries this computer's clipboard to the page, whatever the sandbox's clipboard holds: text copied here,
  // in the address box, is pasted there with the keyboard, into the field that still has the focus.
  if (browserName === 'chromium') await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await address.fill('-pasted');
  await address.press('ControlOrMeta+A');
  await address.press('ControlOrMeta+C');
  await screen.focus();
  await page.keyboard.press('ControlOrMeta+V');
  await expect(page).toHaveTitle(/^hello-pasted · types/, { timeout: 15_000 });
  await expect(screen).toBeFocused();
});

/**
 * WebKit keeps no cookie for a frame from another site, Partitioned or not, as Safari does by default. There a framed
 * window says so and opens in a tab of its own instead, signed in there as the person is in the app.
 */
const framesBlocked = () => test.info().project.name === 'webkit';

/** The window's page in a tab of its own, from its "Open in a new tab" button. */
async function ownTab(page: Page): Promise<Page> {
  await expect(page.getByRole('heading', { name: 'Your browser is blocking this window' })).toBeVisible({ timeout: 45_000 });
  const [tab] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Open in a new tab' }).click()]);
  return tab;
}

test.describe(() => {
  test.use({ colorScheme: 'dark' });

  test('the editor opens on the sandbox’s files, as the image sets it up, on a browser’s first visit', async ({ page }) => {
    const id = await createSandbox(page, 'edits');
    await page.goto(windowUrl(id, 'editor'));

    const editor = framesBlocked() ? await ownTab(page) : framed(page);
    await expect(editor.locator('.monaco-workbench')).toBeVisible({ timeout: 60_000 });
    if (!framesBlocked()) await expect(page.getByText('Your browser is blocking this window')).toHaveCount(0);
    // VS Code reads the machine's settings only after it has chosen its theme and what to open; the machine's router
    // hands them over as VS Code's defaults, so even this fresh browser follows the system's dark theme and gets no
    // welcome walkthrough, which used to open a couple of seconds after the workbench showed.
    await expect(editor.locator('.monaco-workbench.vs-dark')).toBeVisible();
    await page.waitForTimeout(4_000);
    await expect(editor.getByRole('tab', { name: /Walkthrough|Welcome/ })).toHaveCount(0);
  });
});

test('a preview says when nothing listens yet, and shows the app as soon as it answers', async ({ page }) => {
  const id = await createSandbox(page, 'previews', '3103');
  await page.goto(windowUrl(id, 'preview', 'port=3103'));
  if (framesBlocked()) {
    await serveSite(page, id, 3103, 'Site 3103');
    const tab = await ownTab(page);
    await expect(tab.getByRole('heading', { name: 'Site 3103' })).toBeVisible({ timeout: 45_000 });
    return;
  }
  await expect(page.getByText('Nothing is listening on port 3103 yet')).toBeVisible({ timeout: 45_000 });

  await serveSite(page, id, 3103, 'Site 3103');
  await expect(framed(page).getByRole('heading', { name: 'Site 3103' })).toBeVisible({ timeout: 30_000 });

  const path = page.getByRole('textbox', { name: 'Path' });
  await path.fill('/two.html');
  await path.press('Enter');
  await expect(framed(page).getByRole('heading', { name: 'Second page' })).toBeVisible();
});

test('a preview link opened in a tab of its own passes through the app and lands on the app in the sandbox', async ({ page, context }) => {
  const id = await createSandbox(page, 'linked', '3104');
  await serveSite(page, id, 3104, 'Site 3104');
  const link = await page.getByRole('link', { name: 'Open port 3104 in a new tab' }).getAttribute('href');
  expect(link).toBeTruthy();

  const tab = await context.newPage();
  await tab.goto(link!);
  // The kernel keeps a sign-in per tab, so a new tab asks once; the identity provider still knows the person,
  // so it comes straight back without a password.
  await tab.getByRole('button', { name: 'Sign in' }).click();
  await expect(tab.getByRole('heading', { name: 'Site 3104' })).toBeVisible({ timeout: 45_000 });
  await expect(tab.getByRole('textbox', { name: 'Password' })).toHaveCount(0);
  expect(new URL(tab.url()).hostname).toMatch(/^p3104-/);
  await tab.close();
});

test('a preview port opened from its sandbox’s page lands on the app in the sandbox, not on a sign-in', async ({ page }) => {
  const id = await createSandbox(page, 'from-page', '3106');
  await serveSite(page, id, 3106, 'Site 3106');

  const [tab] = await Promise.all([
    page.waitForEvent('popup'), page.getByRole('link', { name: 'Open port 3106 in a new tab' }).click()]);
  await expect(tab.getByRole('heading', { name: 'Site 3106' })).toBeVisible({ timeout: 45_000 });
  expect(new URL(tab.url()).hostname).toMatch(/^p3106-/);
  await tab.close();
});
