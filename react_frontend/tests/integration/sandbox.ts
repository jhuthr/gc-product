import { execFileSync } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, type Browser, type BrowserContext, type FrameLocator, type Locator, type Page } from '@playwright/test';

import { api, principalId, runStrategy } from './workspace';

// The sandbox specs' people, in the local realm. The first creates sandboxes (the specs make it a
// deployment administrator, which the creator role comes with); the second is a plain member, for what a
// sandbox's owner shares and what someone with no role is told.
export const OWNER = process.env.INTEGRATION_EMAIL ?? 'integration@example.com';
export const OTHER = process.env.INTEGRATION_OTHER_EMAIL ?? 'integration2@example.com';
const PASSWORD = process.env.INTEGRATION_PASSWORD ?? 'testpass123';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/** Sign in as `email` if the page is not signed in, registering it in the local realm the first time. */
export async function signIn(page: Page, email: string = OWNER): Promise<void> {
  await page.goto('/sandbox');
  const home = page.getByRole('heading', { name: 'Sandboxes', level: 1 });
  const signInButton = page.getByRole('button', { name: 'Sign in' });
  await expect(home.or(signInButton)).toBeVisible();
  if (await home.isVisible()) return;
  await signInButton.click();
  // The sign-in page is at /sandbox already, so the address alone does not say the redirect has happened: the
  // realm's form, or the page itself when the realm still knows the person, does.
  const form = page.getByRole('textbox', { name: 'Email' });
  await expect(form.or(home)).toBeVisible({ timeout: 30_000 });
  if (await form.isVisible()) {
    await form.fill(email);
    await page.getByRole('textbox', { name: 'Password' }).fill(PASSWORD);
    await page.getByRole('textbox', { name: 'Password' }).press('Enter');
    const register = page.getByRole('link', { name: 'Register' });
    await expect(home.or(register)).toBeVisible({ timeout: 30_000 });
    if (await register.isVisible()) {
      await register.click();
      await page.getByRole('textbox', { name: 'Email' }).fill(email);
      await page.getByRole('textbox', { name: 'Password', exact: true }).fill(PASSWORD);
      await page.getByRole('textbox', { name: 'Confirm password' }).fill(PASSWORD);
      await page.getByRole('button', { name: 'Register' }).click();
    }
  }
  await expect(home).toBeVisible({ timeout: 30_000 });
}

let ownerReady = false;

/**
 * The owner, signed in and able to create sandboxes. Creating one needs the “sandbox creator” role, which
 * only an administrator gives: the specs make their own person one with the project's CLI, once.
 */
export async function signInOwner(page: Page): Promise<void> {
  await signIn(page, OWNER);
  if (ownerReady) return;
  try {
    execFileSync('graphcore', ['createadmin', OWNER], { cwd: PROJECT, stdio: 'pipe' });
  } catch (error) {
    throw new Error(
      `Could not make ${OWNER} an administrator with \`graphcore createadmin\`. Run the specs from the project's `
      + `virtualenv, with its .env loaded. (${(error as Error).message.split('\n')[0]})`,
    );
  }
  ownerReady = true;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
}

/** A second person in a browser context of their own, signed in. */
export async function otherPerson(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signIn(page, OTHER);
  return { context, page };
}

/** The entity id in a sandbox's or a run's page address (`/e/<backend>/<local>`). */
export function entityIdOf(page: Page): string {
  const [, backend, local] = new URL(page.url()).pathname.match(/^\/e\/([^/]+)\/([^/]+)/) ?? [];
  if (!backend || !local) throw new Error(`Not an entity's page: ${page.url()}`);
  return `gc://${backend}/${local}`;
}

const localOf = (entityId: string) => entityId.replace('gc://', '');

/** Where a sandbox's window is: `terminal`, `browser`, `editor` or `preview`, with its query. */
export const windowUrl = (sandboxId: string, kind: string, query = '') => `/sandbox/${localOf(sandboxId)}/${kind}${query ? `?${query}` : ''}`;
export const pageUrl = (entityId: string) => `/e/${localOf(entityId)}`;
/** A sandbox's page with its settings in front: a running one otherwise opens on its terminal. */
export const settingsUrl = (sandboxId: string) => `${pageUrl(sandboxId)}?w=settings`;

/** The dock at the bottom of a sandbox's page. */
export const dock = (page: Page): Locator => page.getByRole('navigation', { name: 'Dock' });

/** Bring a running sandbox's settings to the front, from the dock, as a person does. */
export async function openSettings(page: Page): Promise<void> {
  await dock(page).getByRole('button', { name: 'Settings' }).click();
}

/** Create a sandbox through the page, as a person does, and answer its id once its page shows it running. */
export async function createSandbox(page: Page, name: string, ports = ''): Promise<string> {
  await page.goto('/sandbox');
  await page.getByRole('button', { name: 'New sandbox' }).first().click();
  const dialog = page.getByRole('dialog', { name: 'New sandbox' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill(name);
  if (ports) await dialog.getByRole('textbox', { name: 'Preview ports' }).fill(ports);
  await dialog.getByRole('button', { name: 'Create sandbox' }).click();
  // It opens on its terminal, as a running sandbox does; its settings say how it is.
  await page.waitForURL(/\/e\//);
  await openSettings(page);
  await expect(page.getByRole('heading', { name, level: 1 })).toBeVisible();
  await expect(status(page)).toHaveText('Running');
  return entityIdOf(page);
}

/** The status pill of the sandbox or run a page is about: in its settings or the run's page, not the desktop's menu bar. */
export const status = (page: Page): Locator => page.locator('header').getByRole('status');

/** Every sandbox the signed-in person owns, deleted: each spec starts with none. */
export async function deleteSandboxes(page: Page): Promise<void> {
  const me = await principalId(page);
  const { entities } = await api(page, 'POST', 'list_entities/', {
    type_ids: ['sandbox.Sandbox'], where: { equal: { field: 'owner', value: me } },
  });
  for (const entity of entities ?? []) await runStrategy(page, 'DeleteEntity', entity.entity_id, {});
}

/** Every secret the signed-in person owns, deleted. */
export async function deleteSecrets(page: Page): Promise<void> {
  const me = await principalId(page);
  const { entities } = await api(page, 'POST', 'list_entities/', {
    type_ids: ['sandbox.Secret'], where: { equal: { field: 'owner', value: me } },
  });
  for (const entity of entities ?? []) await runStrategy(page, 'DeleteEntity', entity.entity_id, {});
}

/** Stop or start a sandbox without the page, as another person or an agent would. */
export const stop = (page: Page, sandboxId: string) => runStrategy(page, 'Stop', sandboxId, {});
export const start = (page: Page, sandboxId: string) => runStrategy(page, 'Start', sandboxId, {});

/** A name no other spec's terminal or browser window uses: the specs' sandboxes share one local machine. */
export const session = () => `t${Math.random().toString(36).slice(2, 8)}`;

/** The text a terminal window shows. */
export const terminalText = (page: Page): Locator => page.locator('.sandbox-terminal .xterm-rows');

/** Type a line into the terminal a page shows, as a person does, and run it. */
export async function typeLine(page: Page, line: string): Promise<void> {
  await page.locator('.sandbox-terminal').click();
  await page.keyboard.type(line);
  await page.keyboard.press('Enter');
}

/** The sandbox's own page inside an editor or preview window. */
export const framed = (page: Page): FrameLocator => page.frameLocator('iframe:not([hidden])');

/**
 * A small site in the machine, served on `port`. The specs' sandboxes share one local machine, so a server
 * an earlier spec left on the port is this same site: starting another then fails, and that is fine.
 */
export async function serveSite(page: Page, sandboxId: string, port: number, title: string): Promise<void> {
  const dir = `/tmp/site-${port}`;
  const html = `<!doctype html><title>${title}</title><h1>${title}</h1><a href="/two.html">Second page</a>`
    + '<input id="t" aria-label="Type here"><p id="o"></p>'
    + '<script>t.oninput=()=>{o.textContent=t.value.toUpperCase();document.title=t.value||document.title}</script>';
  const command = `mkdir -p ${dir} && cd ${dir} && printf '%s' '${html}' > index.html && `
    + `printf '%s' '<!doctype html><title>Two</title><h1>Second page</h1>' > two.html && `
    + `exec python3 -u -m http.server ${port}`;
  const result = await runStrategy(page, 'RunCommand', sandboxId, {
    command, wait: false, request_id: `site-${port}-${Math.random().toString(36).slice(2, 10)}`,
  });
  expect(result.status, JSON.stringify(result)).toBe('succeeded');
}

/** The key the provider knows a sandbox's machine and saved state by (`keys.key_of`). */
export const keyOf = (sandboxId: string) => `gc-${localOf(sandboxId).replace('/', '-')}`;

/**
 * Do something to the local `fake` provider's project, as the backend's spec scenarios do (`FakeCloud`):
 * `cloud.lose(key)`, `cloud.fail('restore', times=2)`, `cloud.delay('snapshot', 4)`. Needs the project's
 * virtualenv and .env, as `graphcore createadmin` does.
 */
export function fakeCloud(code: string): string {
  const script = `from sandbox.providers.fake import FakeCloud\ncloud = FakeCloud()\n${code}`;
  try {
    return execFileSync('python', ['manage.py', 'shell', '-c', script], { cwd: path.join(PROJECT, 'backend'), encoding: 'utf8', stdio: 'pipe' });
  } catch (error) {
    throw new Error(`The fake provider could not be scripted: ${(error as { stderr?: string }).stderr ?? (error as Error).message}`);
  }
}

/** Every call of `op` at the fake provider takes `seconds`, for as long as `body` runs. */
export async function slowly<T>(op: string, seconds: number, body: () => Promise<T>): Promise<T> {
  fakeCloud(`cloud.delay(${JSON.stringify(op)}, ${seconds})`);
  try {
    return await body();
  } finally {
    fakeCloud(`cloud.delay(${JSON.stringify(op)}, 0)`);
  }
}

/** Share a sandbox with the person signed in on `with`, as its owner does from the Share dialog. */
export async function share(owner: Page, sandboxId: string, withPage: Page, role: 'viewer' | 'editor' | 'admin'): Promise<void> {
  const subject = await principalId(withPage);
  const result = await runStrategy(owner, 'CreateGrant', sandboxId, { subject_id: subject, role_name: role });
  expect(result.status, JSON.stringify(result)).toBe('succeeded');
}

/**
 * Back to the home page by a page's "All sandboxes" link. The kernel reuses a list's first load for 5 s, even on a
 * later visit, so coming back sooner than a person would shows the list as it was (a kernel follow-up): this
 * waits that out first. Drop the wait once the kernel refetches on every visit.
 */
export async function backHome(page: Page): Promise<void> {
  await page.waitForTimeout(5_500);
  await page.getByRole('link', { name: 'All sandboxes' }).click();
  await expect(page.getByRole('heading', { name: 'Sandboxes', level: 1 })).toBeVisible();
}

// --- an agent at the sandbox's browser ---------------------------------------------

/** The signed-in person's access token: what an agent of theirs, outside the app, sends as its own. */
export async function accessToken(page: Page): Promise<string> {
  return page.evaluate(() => {
    const key = Object.keys(sessionStorage).find((k) => k.startsWith('oidc.user:'))
      ?? Object.keys(localStorage).find((k) => k.startsWith('oidc.user:'));
    const raw = key ? sessionStorage.getItem(key) ?? localStorage.getItem(key) : null;
    return raw ? String(JSON.parse(raw).access_token) : '';
  });
}

/** Where an agent outside a sandbox reaches its browser: the sandbox's own word for it. */
export async function mcpUrl(page: Page, sandboxId: string): Promise<string> {
  const entity = await api(page, 'GET', `get_entity/${sandboxId}/`);
  expect(entity.mcp_url, JSON.stringify(entity)).toBeTruthy();
  return entity.mcp_url;
}

/**
 * No browser is running in the machine, and so no agent is in one. The specs' sandboxes share one local
 * machine: an earlier spec's windows, and an agent it left connected, are not this spec's.
 */
export async function noBrowser(page: Page, sandboxId: string): Promise<void> {
  const ended = await runStrategy(page, 'RunCommand', sandboxId, {
    command: 'pkill -x chromium; sleep 2; true', wait: true, request_id: `no-browser-${Math.random().toString(36).slice(2, 10)}`,
  });
  expect(ended.status, JSON.stringify(ended)).toBe('succeeded');
}

export interface Answered { status: number; headers: http.IncomingHttpHeaders; body: string }

/** One request from outside any browser, as an agent's program makes it. */
export function send(url: string, method: string, headers: Record<string, string> = {}, body?: string): Promise<Answered> {
  const to = new URL(url);
  // A name under .localhost is this computer: a browser knows that by itself, and Node's resolver may not.
  const host = to.hostname.endsWith('.localhost') ? '127.0.0.1' : to.hostname;
  return new Promise((resolve, reject) => {
    const request = http.request({
      host, port: to.port || 80, path: `${to.pathname}${to.search}`, method, headers: { Host: to.host, ...headers },
    }, (answer) => {
      let text = '';
      answer.setEncoding('utf8');
      answer.on('data', (piece) => { text += piece; });
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, headers: answer.headers, body: text }));
    });
    request.on('error', reject);
    request.setTimeout(90_000, () => request.destroy(new Error(`${method} ${url} did not answer`)));
    request.end(body);
  });
}

/** What a tool answered: its text, and whether it said it failed. */
export interface ToolAnswer { failed: boolean; text: string }

/**
 * An agent outside the sandbox, using its browser over MCP (Streamable HTTP) with a person's token, as a
 * coding agent's MCP client does. `token` null is an agent that has not signed in.
 */
export class BrowserAgent {
  private session = '';
  private count = 0;

  constructor(readonly url: string, private readonly token: string | null) {}

  /** One JSON-RPC message; the answer's `message` is the reply to it, when there is one. */
  async post(message: object): Promise<Answered & { message: any }> {
    const answer = await send(this.url, 'POST', {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
      ...(this.session ? { 'Mcp-Session-Id': this.session } : {}),
    }, JSON.stringify(message));
    const session = answer.headers['mcp-session-id'];
    if (typeof session === 'string') this.session = session;
    // An answer comes as JSON, or as the last event of a short stream.
    const events = answer.body.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim());
    let reply: any = null;
    try {
      reply = JSON.parse(events.length ? events[events.length - 1] : answer.body);
    } catch {
      reply = null;
    }
    return { ...answer, message: reply };
  }

  /** The handshake every MCP client begins with. Its answer says whether the agent was let in. */
  async start(): Promise<Answered & { message: any }> {
    const answer = await this.post({
      jsonrpc: '2.0', id: ++this.count, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'gc-specs', version: '1' } },
    });
    if (answer.status === 200) await this.post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return answer;
  }

  async call(tool: string, args: object = {}): Promise<ToolAnswer> {
    const answer = await this.post({ jsonrpc: '2.0', id: ++this.count, method: 'tools/call', params: { name: tool, arguments: args } });
    const result = answer.message?.result;
    if (!result) throw new Error(`${tool} was not answered: ${answer.status} ${answer.body.slice(0, 300)}`);
    const text = (result.content ?? []).filter((part: any) => part.type === 'text').map((part: any) => part.text).join('\n');
    return { failed: !!result.isError, text };
  }

  /** The agent is done: its session ends, and with it its hold on the browser. */
  async end(): Promise<void> {
    if (!this.session) return;
    await send(this.url, 'DELETE', {
      'Mcp-Session-Id': this.session, ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
    }).catch(() => undefined);
    this.session = '';
  }

  /** Click what the page's snapshot names `role "name"`, with the mouse, as an agent does. */
  async click(role: string, name: string): Promise<ToolAnswer> {
    const seen = await this.call('browser_snapshot');
    const ref = seen.text.match(new RegExp(`${role} "${name}"[^\\n]*\\[ref=([\\w-]+)\\]`))?.[1];
    if (!ref) throw new Error(`The agent's snapshot shows no ${role} "${name}": ${seen.text.slice(0, 400)}`);
    return this.call('browser_click', { element: `${name} ${role}`, target: ref });
  }
}
