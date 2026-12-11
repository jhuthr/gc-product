import { expect, test, type Locator, type Page } from '@playwright/test';

import {
  BrowserAgent, accessToken, createSandbox, deleteSandboxes, mcpUrl, noBrowser, otherPerson, send, session, share, signInOwner,
  windowUrl,
} from './sandbox';
import { runStrategy } from './workspace';

// An agent in the sandbox's browser, and the person watching it. The agent is a real MCP client talking to
// the real Playwright MCP server in the local machine: from outside, at the sandbox's `mcp-<id>` address with
// its person's token, and from inside, at localhost:8931. The person is at a browser window, as in
// `sandbox.browser`. The page says what happened to it in its title, which the window shows as the tab's.
//
// The local machine's image has to carry Playwright MCP (the standard image does; for the base image, see
// apps/sandbox/image/README.md, Running locally). Without it these specs are skipped, saying so.
test.describe.configure({ timeout: 180_000 });

const PORT = 3130;
const SITE = `http://localhost:${PORT}`;

const page_ = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title>`
  + `<style>body{margin:0;font:16px sans-serif}</style>${body}`;

const FILES: Record<string, string> = {
  // A button that counts its clicks, and a field that says what was typed into it.
  'index.html': page_('c0', '<button id="b" style="position:fixed;left:20px;top:20px;width:240px;height:60px">Count</button>'
    + '<input id="t" aria-label="Name" style="position:fixed;left:20px;top:120px;width:300px;height:30px">'
    + `<script>let c = 0; b.onclick = () => { document.title = 'c' + (++c); }; t.oninput = () => { document.title = 't:' + t.value; };</script>`),
  'two.html': page_('Two', '<h1>Second page</h1>'),
};

/**
 * The two pages, served in the machine, answering before this returns. The specs' sandboxes share one local
 * machine: the server an earlier scenario started on the port may still be on its way out with that
 * scenario's sandbox, so this one waits for the port to be free before it listens.
 */
async function serve(page: Page, sandboxId: string): Promise<void> {
  const dir = `/tmp/agent-${PORT}`;
  const write = Object.entries(FILES)
    .map(([name, text]) => `printf '%s' '${Buffer.from(text, 'utf8').toString('base64')}' | base64 -d > ${name}`)
    .join(' && ');
  const free = `python3 -c "import socket; s = socket.socket(); s.bind(('127.0.0.1', ${PORT}))"`;
  const started = await runStrategy(page, 'RunCommand', sandboxId, {
    command: `mkdir -p ${dir} && cd ${dir} && ${write} && for i in $(seq 100); do ${free} 2>/dev/null && break; sleep 0.2; done`
      + ` && exec python3 -u -m http.server ${PORT} --bind 127.0.0.1`,
    wait: false, request_id: `agent-site-${Math.random().toString(36).slice(2, 10)}`,
  });
  expect(started.status, JSON.stringify(started)).toBe('succeeded');
  const answered = await runStrategy(page, 'RunCommand', sandboxId, {
    command: `for i in $(seq 150); do python3 -c "import urllib.request; urllib.request.urlopen('${SITE}/two.html', timeout=1)" 2>/dev/null`
      + ' && echo SERVED && exit 0; sleep 0.2; done; echo NOT-SERVED',
    wait: true, request_id: `agent-site-up-${Math.random().toString(36).slice(2, 10)}`,
  });
  expect(answered.status, JSON.stringify(answered)).toBe('succeeded');
  expect(answered.ret_val.output, JSON.stringify(answered.ret_val)).toContain('SERVED');
  expect(answered.ret_val.output).not.toContain('NOT-SERVED');
}

const agents: BrowserAgent[] = [];

/** An agent of the signed-in person, at the sandbox's outside address, its handshake done. */
async function agentOf(page: Page, sandboxId: string): Promise<BrowserAgent> {
  const agent = new BrowserAgent(await mcpUrl(page, sandboxId), await accessToken(page));
  const hello = await agent.start();
  test.skip(hello.status === 503 && /not installed/.test(hello.body), 'The local machine’s image has no Playwright MCP.');
  expect(hello.status, hello.body.slice(0, 300)).toBe(200);
  agents.push(agent);
  return agent;
}

/** The agent goes to a page of the site, asking again while its server is still starting. */
async function agentGoes(agent: BrowserAgent, path: string, title: string): Promise<void> {
  await expect(async () => {
    const went = await agent.call('browser_navigate', { url: `${SITE}/${path}` });
    expect(went.failed, went.text.slice(0, 300)).toBe(false);
    expect(went.text).toContain(`Page Title: ${title}`);
  }).toPass({ timeout: 30_000 });
}

const titled = (text: string, name: string) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} · ${name}$`, 'u');
const bar = (page: Page): Locator => page.getByRole('status').filter({ hasText: /agent/ });
const pointer = (page: Page): Locator => page.locator('[data-agent-pointer]');

/** A real click of the person's mouse at a point of the page's picture, whatever lies over it. */
async function clickAt(page: Page, x: number, y: number): Promise<void> {
  const box = (await page.getByLabel('The page in the sandbox’s browser').boundingBox())!;
  await page.mouse.click(box.x + x, box.y + y);
}

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
});

test.afterEach(async () => {
  for (const agent of agents.splice(0)) await agent.end();
});

test('a person watches an agent use the page, takes control, uses it, and hands it back', async ({ page }) => {
  const id = await createSandbox(page, 'watch');
  await serve(page, id);
  await noBrowser(page, id);
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeEnabled({ timeout: 45_000 });
  await expect(bar(page)).toHaveCount(0);

  // The agent starts on the page this person is looking at, not on a tab of its own.
  const agent = await agentOf(page, id);
  await agentGoes(agent, 'index.html', 'c0');
  await expect(page).toHaveTitle(titled('c0', 'watch'), { timeout: 20_000 });
  await expect(address).toHaveValue(`${SITE}/index.html`);

  // The window says whose page it is now, and is this person's to watch only.
  await expect(bar(page)).toContainText('An agent is using this browser.');
  await expect(address).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Reload' })).toBeDisabled();

  // What the agent does is seen as it happens: its click counts, and its pointer is drawn where it clicked.
  const clicked = await agent.click('button', 'Count');
  expect(clicked.failed, clicked.text.slice(0, 600)).toBe(false);
  await expect(page).toHaveTitle(titled('c1', 'watch'), { timeout: 20_000 });
  await expect(pointer(page)).toHaveAttribute('data-shown', '');
  const shown = (await pointer(page).boundingBox())!;
  const picture = (await page.getByLabel('The page in the sandbox’s browser').boundingBox())!;
  // The middle of the button, which is 240 by 60 at 20, 20 of the page.
  expect(Math.abs(shown.x - picture.x - 140)).toBeLessThan(12);
  expect(Math.abs(shown.y - picture.y - 50)).toBeLessThan(12);

  // The person's own click on the page reaches nothing while the agent has it.
  await clickAt(page, 140, 50);
  await page.waitForTimeout(1_000);
  await expect(page).toHaveTitle(titled('c1', 'watch'));

  // Take control: the agent is told, in words it can read, and what it tried is not done.
  await page.getByRole('button', { name: 'Take control' }).click();
  await expect(bar(page)).toContainText('You have control.', { timeout: 15_000 });
  await expect(address).toBeEnabled();
  const refused = await agent.call('browser_navigate', { url: `${SITE}/two.html` });
  expect(refused.failed).toBe(true);
  expect(refused.text).toContain('The user has taken control of the browser');
  // Reading the page is still the agent's to do.
  const read = await agent.call('browser_snapshot');
  expect(read.failed, read.text.slice(0, 300)).toBe(false);
  expect(read.text).toContain('button "Count"');
  await expect(page).toHaveTitle(titled('c1', 'watch'));

  // The page is the person's: the mouse and the keyboard work as in any window.
  await clickAt(page, 140, 50);
  await expect(page).toHaveTitle(titled('c2', 'watch'), { timeout: 15_000 });
  await clickAt(page, 100, 135);
  await page.keyboard.type('Ada');
  await expect(page).toHaveTitle(titled('t:Ada', 'watch'), { timeout: 15_000 });

  // Handed back, the agent carries on where the person left the page.
  await page.getByRole('button', { name: 'Hand back' }).click();
  await expect(bar(page)).not.toContainText('You have control.', { timeout: 15_000 });
  const again = await agent.click('button', 'Count');
  expect(again.failed, again.text.slice(0, 600)).toBe(false);
  await expect(page).toHaveTitle(titled('c3', 'watch'), { timeout: 20_000 });
  await expect(bar(page)).toContainText('An agent is using this browser.');
});

test('an agent works with no window open, and a window opened later is on what it is doing', async ({ page }) => {
  const id = await createSandbox(page, 'alone');
  await serve(page, id);
  await noBrowser(page, id);

  // The agent's first call starts the browser, at a page of its own.
  const agent = await agentOf(page, id);
  await agentGoes(agent, 'two.html', 'Two');

  // The first window anybody opens shows that page, and says an agent has it.
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  await expect(page).toHaveTitle(titled('Two', 'alone'), { timeout: 45_000 });
  await expect(bar(page)).toContainText('An agent is using this browser.');
  await agentGoes(agent, 'index.html', 'c0');
  await expect(page).toHaveTitle(titled('c0', 'alone'), { timeout: 20_000 });
});

test('an agent inside the sandbox uses the same browser at localhost:8931, and the window shows it', async ({ page }) => {
  const id = await createSandbox(page, 'inside');
  await serve(page, id);
  await noBrowser(page, id);
  await agentOf(page, id);   // skips where the machine has no Playwright MCP
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  await expect(page.getByRole('textbox', { name: 'Address' })).toBeEnabled({ timeout: 45_000 });

  // An MCP client run in the machine itself, as a coding agent started there is: no token, no outside address.
  const client = `
import json, urllib.request
URL, session = 'http://localhost:8931/mcp', None
def post(body):
    global session
    headers = {'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'}
    if session: headers['Mcp-Session-Id'] = session
    with urllib.request.urlopen(urllib.request.Request(URL, json.dumps(body).encode(), headers), timeout=60) as answer:
        session = answer.headers.get('Mcp-Session-Id') or session
        text = answer.read().decode()
    data = [line[5:] for line in text.splitlines() if line.startswith('data:')]
    return json.loads(data[-1] if data else text) if text.strip() else {}
post({'jsonrpc': '2.0', 'id': 1, 'method': 'initialize', 'params': {'protocolVersion': '2025-06-18', 'capabilities': {}, 'clientInfo': {'name': 'inside', 'version': '1'}}})
post({'jsonrpc': '2.0', 'method': 'notifications/initialized'})
went = post({'jsonrpc': '2.0', 'id': 2, 'method': 'tools/call', 'params': {'name': 'browser_navigate', 'arguments': {'url': '${SITE}/two.html'}}})
said = went['result']['content'][0]['text']
print('INSIDE', went['result'].get('isError', False), 'Page Title: Two' in said)
print(said[:400])
`;
  await expect(async () => {
    const ran = await runStrategy(page, 'RunCommand', id, {
      command: `python3 -c "$(printf '%s' '${Buffer.from(client, 'utf8').toString('base64')}' | base64 -d)"`,
      wait: true, request_id: `inside-${Math.random().toString(36).slice(2, 10)}`,
    });
    expect(ran.status, JSON.stringify(ran)).toBe('succeeded');
    expect(ran.ret_val.output, JSON.stringify(ran.ret_val)).toContain('INSIDE False True');
  }).toPass({ timeout: 60_000 });

  await expect(page).toHaveTitle(titled('Two', 'inside'), { timeout: 20_000 });
  await expect(bar(page)).toContainText('An agent is using this browser.');
});

test('the outside address lets in who may change the sandbox, and tells an agent where to sign in', async ({ page, browser }) => {
  const id = await createSandbox(page, 'door');
  const url = await mcpUrl(page, id);
  await agentOf(page, id);   // the owner is let in (and the spec is skipped where there is no Playwright MCP)

  // No token: a 401 that names where the deployment's sign-in is described, as an MCP client follows by itself.
  const unsigned = await new BrowserAgent(url, null).start();
  expect(unsigned.status).toBe(401);
  const named = String(unsigned.headers['www-authenticate']).match(/resource_metadata="([^"]+)"/)?.[1] ?? '';
  expect(named).toBe(`${new URL(url).origin}/.well-known/oauth-protected-resource/mcp`);
  const described = await send(named, 'GET');
  expect(described.status, described.body).toBe(200);
  const metadata = JSON.parse(described.body);
  expect(metadata.resource).toBe(url);
  expect(metadata.authorization_servers.length).toBeGreaterThan(0);
  // A token nobody issued is told so.
  const forged = await new BrowserAgent(url, 'not-a-token').start();
  expect(forged.status).toBe(401);
  expect(String(forged.headers['www-authenticate'])).toContain('error="invalid_token"');
  // The address serves the browser's MCP and nothing else of the machine.
  for (const path of ['/', '/json/version', '/sse']) {
    const other = await send(`${new URL(url).origin}${path}`, 'GET', { Authorization: `Bearer ${await accessToken(page)}` });
    expect(other.status, path).toBe(404);
  }

  // Someone it is not shared with learns nothing; a viewer is told what they lack; an editor is let in.
  const other = await otherPerson(browser);
  try {
    const theirs = () => accessToken(other.page).then((token) => new BrowserAgent(url, token).start());
    expect((await theirs()).status).toBe(404);
    await share(page, id, other.page, 'viewer');
    const watching = await theirs();
    expect(watching.status).toBe(403);
    expect(watching.body).toContain('driving its browser needs permission to change it');
    await share(page, id, other.page, 'editor');
    await expect(async () => expect((await theirs()).status).toBe(200)).toPass({ timeout: 20_000 });
  } finally {
    await other.context.close();
  }
});
