import { expect, type Locator, type Page } from '@playwright/test';

// A user of the local realm for these specs alone: they close its windows and delete its other workspaces.
export const EMAIL = process.env.INTEGRATION_EMAIL ?? 'integration@example.com';
const PASSWORD = process.env.INTEGRATION_PASSWORD ?? 'testpass123';
const API_URL = process.env.INTEGRATION_API_URL ?? 'http://localhost:8042';

/** Sign in as the local realm's test user if needed, and open the workspace at `/`. */
export async function openWorkspace(page: Page): Promise<void> {
  await page.goto('/');
  const name = page.getByTestId('workspace-name');
  const signIn = page.getByRole('button', { name: 'Sign in' });
  await expect(name.or(signIn)).toBeVisible();
  if (!(await name.isVisible())) {
    await signIn.click();
    await page.waitForURL((url) => url.port === '8180' || url.pathname === '/');
    if (new URL(page.url()).port === '8180') {
      await page.getByRole('textbox', { name: 'Email' }).fill(EMAIL);
      await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
      await page.getByRole('textbox', { name: 'Password' }).press('Enter');
      await page.waitForLoadState();
      if (new URL(page.url()).port === '8180' && await page.getByRole('link', { name: 'Register' }).isVisible()) await register(page);
    }
    await page.waitForURL((url) => url.port !== '8180' && !url.pathname.startsWith('/auth/'));
    await page.goto('/');
  }
  await expect(name).toBeVisible();
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
}

/** The first run on a machine: the realm has no such user yet, so sign up as it. */
async function register(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Register' }).click();
  await page.getByRole('textbox', { name: 'Email' }).fill(EMAIL);
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PASSWORD);
  await page.getByRole('textbox', { name: 'Confirm password' }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
}

export const windows = (page: Page): Locator => page.getByTestId('window');

/** Close every window, so each spec starts from an empty canvas. */
export async function closeAll(page: Page): Promise<void> {
  while ((await windows(page).count()) > 0) {
    const count = await windows(page).count();
    await windows(page).first().getByTestId('close-window').dispatchEvent('click');
    await expect(windows(page)).toHaveCount(count - 1);
  }
}

export const canvas = (page: Page): Locator => page.getByTestId('canvas');

/** The window `id`, and the canvas node that carries its place and size. */
export const windowOf = (page: Page, id: string): Locator => page.locator(`[data-window="${id}"]`);
export const nodeOf = (page: Page, id: string): Locator => page.locator(`.react-flow__node[data-id="${id}"]`);

/** Focus the window `id`: it fills the view, and only then does its app take input. */
export async function focusWindow(page: Page, id: string): Promise<void> {
  // Wherever the camera was left, bring the window into view first.
  await page.getByTestId('show-all').click();
  await windowOf(page, id).getByTestId('focus-window').click();
  await expect(windowOf(page, id)).toHaveAttribute('data-focused', '');
}

/** Leave focus by the window's own button, back to the canvas. */
export async function leaveFocus(page: Page): Promise<void> {
  await page.getByTestId('leave-focus').click();
  await expect(canvas(page)).toHaveAttribute('data-mode', 'canvas');
}

/** Drag the window `id` by its title bar, `dx` and `dy` screen pixels; `during` runs before the pointer lifts. */
export async function dragWindow(page: Page, id: string, dx: number, dy: number, during?: () => Promise<void>): Promise<void> {
  const box = (await windowOf(page, id).getByTestId('window-title').boundingBox())!;
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // The drag starts at the first move, so that move is not part of the distance.
  await page.mouse.move(from.x + 3, from.y);
  await page.mouse.move(from.x + 3 + dx, from.y + dy, { steps: 10 });
  await during?.();
  await page.mouse.up();
}

/** Where the window `id` sits on the canvas, in canvas coordinates. */
export async function placeOf(page: Page, id: string): Promise<{ x: number; y: number; width: number; height: number }> {
  return nodeOf(page, id).evaluate((node: HTMLElement) => {
    const [x, y] = (node.style.transform.match(/-?[\d.]+/g) ?? ['0', '0']).map(Number);
    return { x, y, width: parseFloat(node.style.width), height: parseFloat(node.style.height) };
  });
}

/** The frame of the window `id`. */
export const frameOf = (page: Page, id: string) => page.frameLocator(`[data-window="${id}"] iframe`);

/** The ids of the windows on the canvas, in DOM order. */
export async function windowIds(page: Page): Promise<string[]> {
  return windows(page).evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-window') ?? ''));
}

/** A call to gc's HTTP API with this page's own session. */
export async function api(page: Page, method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  return page.evaluate(async ({ base, method, path, body }) => {
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('oidc.user:'))
      ?? Object.keys(localStorage).find((k) => k.startsWith('oidc.user:'));
    const raw = key ? sessionStorage.getItem(key) ?? localStorage.getItem(key) : null;
    const token = raw ? JSON.parse(raw).access_token : null;
    const response = await fetch(`${base}/graphcore/api/${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.json();
  }, { base: API_URL, method, path, body });
}

/** The signed-in person's principal entity id. */
export async function principalId(page: Page): Promise<string> {
  return (await api(page, 'GET', 'auth/me/')).principal_entity_id;
}

/** Run one strategy as the signed-in person and answer its outcome. */
export async function runStrategy(page: Page, name: string, target: string | null, params: object): Promise<any> {
  const reply = await api(page, 'POST', 'execute_strategy_req/', {
    strategy: [{ strategy_name: name, target_entity_id: target, param_config: params }], await_response: true,
  });
  return reply.results[0];
}

/** The workspace the page shows. */
export async function shownWorkspace(page: Page): Promise<string> {
  return (await page.locator('[data-workspace]').getAttribute('data-workspace')) ?? '';
}

/** The signed-in person's workspaces. */
export async function myWorkspaces(page: Page): Promise<string[]> {
  const me = await principalId(page);
  const { entities } = await api(page, 'POST', 'list_entities/', {
    type_ids: ['workspace.Workspace'], where: { equal: { field: 'owner', value: me } },
  });
  return entities.map((e: any) => e.entity_id);
}

/** Leave only the shown workspace, named "My workspace", with no windows, apps or shortcuts chosen. */
export async function resetWorkspaces(page: Page): Promise<string> {
  await closeAll(page);
  const shown = await shownWorkspace(page);
  for (const id of await myWorkspaces(page)) {
    if (id !== shown) await runStrategy(page, 'DeleteEntity', id, {});
  }
  await runStrategy(page, 'UpdateWorkspace', shown, { name: 'My workspace', apps: null, shortcuts: [] });
  return shown;
}

/**
 * Puts the page and its frames on a fake clock, so a spec can reach a token's renewal at
 * once (`reachRenewal`). Renewals then run for real, at the issuer and at each backend.
 */
export async function useFakeClock(page: Page): Promise<void> {
  await page.clock.install();
  await page.reload();
  await expect(page.getByTestId('windows-loaded')).toBeAttached();
}

/** Moves the page to where its tokens are due for renewal: within a minute of a five-minute token's expiry. */
export async function reachRenewal(page: Page): Promise<void> {
  await page.clock.fastForward('04:30');
}

/** The bearer token of the last request this page sent to `origin`. */
export function lastTokenTo(page: Page, origin: string): () => string | null {
  let token: string | null = null;
  page.on('request', (r) => {
    const header = r.headers().authorization;
    if (r.url().startsWith(`${origin}/graphcore/api/`) && header) token = header.replace('Bearer ', '');
  });
  return () => token;
}

/** A token's claims. */
export const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());

/** The access token of the page's own session. */
export async function sessionToken(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('oidc.user:'));
    return key ? JSON.parse(sessionStorage.getItem(key)!).access_token : null;
  });
}
