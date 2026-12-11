import { expect, test, type CDPSession, type Locator, type Page } from '@playwright/test';

import { createSandbox, deleteSandboxes, session, signIn, signInOwner, windowUrl } from './sandbox';
import { runStrategy } from './workspace';

// A sandbox's browser window, used as a person uses a browser: every spec drives the window's own page with a
// real mouse and keyboard, through the proxy, to a real Chromium in the local machine. The page there says what
// happened to it in its title, which the window shows as the tab's. Chromium only: the specs press keys and
// read the clipboard through its debugging protocol. `sandbox.windows` runs the window in the other engines.
test.describe.configure({ timeout: 120_000 });

const PORT = 3120;
const SITE = `localhost:${PORT}`;

/** A page of the lab: nothing but what one spec needs, at fixed places, saying what happened in its title. */
const html = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title>`
  + '<style>body{margin:0;font:16px sans-serif}.b{position:fixed;left:20px;width:240px;height:60px;border:1px solid #888;'
  + `display:flex;align-items:center;justify-content:center;user-select:none}</style>${body}`;

const FILES: Record<string, string> = {
  'index.html': html('Lab', '<h1>Lab</h1><a href="/two.html" style="position:fixed;left:20px;top:100px;font-size:24px">Second page</a>'),
  'two.html': html('Two', '<h1>Second page</h1>'),
  'text.html': html('Text', '<textarea id="t" style="position:fixed;left:20px;top:20px;width:600px;height:200px;font:20px monospace"></textarea>'
    + `<script>
      const show = () => { document.title = '[' + t.value.replace(/\\n/g, '⏎') + '] ' + t.selectionStart + '-' + t.selectionEnd; };
      for (const name of ['input', 'keyup', 'select', 'click']) t.addEventListener(name, show);
      document.addEventListener('selectionchange', show);
      show();
    </script>`),
  'form.html': html('Form', '<form id="f"><input id="q" style="position:fixed;left:20px;top:20px;width:400px;font:20px monospace"></form>'
    + `<script>f.onsubmit = (event) => { event.preventDefault(); document.title = 'sent:' + q.value; };</script>`),
  'keys.html': html('Keys', '<h1>Keys</h1>'
    + `<script>
      onkeydown = (event) => {
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
        const held = (event.ctrlKey ? 'C' : '') + (event.shiftKey ? 'S' : '') + (event.altKey ? 'A' : '') + (event.metaKey ? 'M' : '');
        document.title = [event.key, event.code, held].join('|');
      };
    </script>`),
  'mouse.html': html('Mouse', '<div id="btn" class="b" style="top:20px">Click</div><div id="hover" class="b" style="top:100px">Hover</div>'
    + '<a id="link" href="/two.html" style="position:fixed;left:20px;top:190px;font-size:20px">Second page</a>'
    + '<div id="own" class="b" style="top:260px">Own menu</div>'
    + '<p id="word" style="position:fixed;left:20px;top:340px;margin:0;font:32px monospace">alpha beta gamma</p>'
    + '<div id="track" style="position:fixed;left:20px;top:420px;width:600px;height:40px;background:#ddd">'
    + '<div id="knob" style="position:absolute;left:0;top:0;width:40px;height:40px;background:#333;cursor:grab"></div></div>'
    + `<script>
      const s = { c: 0, d: 0, h: 'out', own: 0, sel: '', knob: 0 };
      const show = () => { document.title = 'c' + s.c + ' d' + s.d + ' h:' + s.h + ' own' + s.own + ' sel:' + s.sel + ' knob:' + s.knob; };
      btn.onclick = () => { s.c++; show(); };
      btn.ondblclick = () => { s.d++; show(); };
      hover.onmouseenter = () => { s.h = 'in'; show(); };
      hover.onmouseleave = () => { s.h = 'out'; show(); };
      own.oncontextmenu = (event) => { event.preventDefault(); s.own++; show(); };
      document.onselectionchange = () => { s.sel = String(getSelection()); show(); };
      let held = null;
      knob.onmousedown = (event) => { held = event.clientX - knob.offsetLeft; event.preventDefault(); };
      onmousemove = (event) => {
        if (held === null) return;
        knob.style.left = Math.max(0, Math.min(560, event.clientX - held)) + 'px';
        s.knob = knob.offsetLeft;
        show();
      };
      onmouseup = () => { held = null; };
      show();
    </script>`),
  'scroll.html': html('y:0', '<div style="height:6000px;background:linear-gradient(#fff,#888)"></div>'
    + `<script>onscroll = () => { document.title = 'y:' + Math.round(scrollY); };</script>`),
  'dialogs.html': html('Dialogs', '<div id="a" class="b" style="top:20px">Alert</div><div id="c" class="b" style="top:100px">Confirm</div>'
    + '<div id="p" class="b" style="top:180px">Prompt</div>'
    + `<script>
      a.onclick = () => { alert('Saved.'); document.title = 'alert:done'; };
      c.onclick = () => { document.title = 'confirm:' + confirm('Delete everything?'); };
      p.onclick = () => { document.title = 'prompt:' + prompt('Your name?', 'Ada'); };
    </script>`),
  'leave.html': html('Leave', '<div id="e" class="b" style="top:20px">Edit</div>'
    + `<script>e.onclick = () => { document.title = 'edited'; onbeforeunload = (event) => { event.preventDefault(); event.returnValue = ''; }; };</script>`),
  'download.html': html('Download', '<a href="/report.csv" style="position:fixed;left:20px;top:20px;font-size:24px">The report</a>'),
  'upload.html': html('Upload', '<input id="f" type="file" multiple accept=".txt,.csv" style="position:fixed;left:20px;top:20px;width:400px;height:40px;font-size:18px">'
    + `<script>
      f.onchange = async () => {
        const read = [...f.files].map(async (file) => { const text = await file.text(); return file.name + '=' + text.length + ':' + text.slice(0, 10); });
        document.title = 'got ' + (await Promise.all(read)).join(' | ');
      };
    </script>`),
  'popup.html': html('Popup', '<a target="_blank" href="/two.html" style="position:fixed;left:20px;top:20px;font-size:24px">In a new tab</a>'),
  'size.html': html('Size', `<script>const show = () => { document.title = innerWidth + 'x' + innerHeight; }; onresize = show; show();</script>`),
  'anim.html': html('Anim', '<style>@keyframes m{to{transform:translateX(600px)}}</style>'
    + '<div style="width:100px;height:100px;background:#c33;animation:m 1s linear infinite alternate"></div>'),
  // What a file server does not do: a page that never finishes loading, and a file sent to be saved.
  'lab.py': `
import http.server, sys, time

class Lab(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path.startswith('/slow'):
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(b'<!doctype html><title>Slow</title><h1>Part one</h1>' + b' ' * 2048)
            self.wfile.flush()
            time.sleep(60)
            return
        if self.path.startswith('/report.csv'):
            body = b'name,count\\nwidgets,12\\n'
            self.send_response(200)
            self.send_header('Content-Type', 'text/csv')
            self.send_header('Content-Disposition', 'attachment; filename="report.csv"')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def log_message(self, *args):
        pass

for attempt in range(50):
    try:
        server = http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), Lab)
        break
    except OSError:
        # The lab an earlier spec left is still letting go of the port.
        time.sleep(0.1)
server.serve_forever()
`,
};

/**
 * The lab, served in the machine. The specs' sandboxes share one local machine, so a server an earlier spec
 * left is this same one: it is replaced, in case its files have changed since.
 */
async function serveLab(page: Page, sandboxId: string): Promise<void> {
  const dir = `/tmp/lab-${PORT}`;
  const write = Object.entries(FILES)
    .map(([name, text]) => `printf '%s' '${Buffer.from(text, 'utf8').toString('base64')}' | base64 -d > ${name}`)
    .join(' && ');
  // The pattern is anchored so that it is not this command's own shell that is stopped.
  const command = `pkill -f '^python3 -u lab[.]py ${PORT}$'; mkdir -p ${dir} && cd ${dir} && ${write} && exec python3 -u lab.py ${PORT}`;
  const result = await runStrategy(page, 'RunCommand', sandboxId, {
    command, wait: false, request_id: `lab-${Math.random().toString(36).slice(2, 10)}`,
  });
  expect(result.status, JSON.stringify(result)).toBe('succeeded');
}

interface Lab { id: string; address: Locator; screen: Locator; go: (path: string, title: RegExp) => Promise<void> }

/** A browser window on a new sandbox, with the lab served in it and one of its pages open. */
async function openLab(page: Page, name: string, path: string, title: RegExp): Promise<Lab> {
  const id = await createSandbox(page, name);
  await serveLab(page, id);
  await page.goto(windowUrl(id, 'browser', `s=${session()}`));
  const address = page.getByRole('textbox', { name: 'Address' });
  await expect(address).toBeEnabled({ timeout: 45_000 });
  const go = async (to: string, shows: RegExp) => {
    await address.fill(`${SITE}/${to}`);
    await address.press('Enter');
    await expect(page).toHaveTitle(shows, { timeout: 20_000 });
  };
  // The server may still be starting: the first page is asked for until it answers.
  await expect(async () => {
    await address.fill(`${SITE}/${path}`);
    await address.press('Enter');
    await expect(page).toHaveTitle(title, { timeout: 5_000 });
  }).toPass({ timeout: 30_000 });
  return { id, address, screen: page.getByLabel('The page in the sandbox’s browser'), go };
}

/** The page's title there, as the window shows it: `<title> · <sandbox>`. */
const titled = (text: string | RegExp, name: string) =>
  new RegExp(`^${typeof text === 'string' ? text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : text.source} · ${name}$`, 'u');

/** A key as a keyboard with another layout sends it: Playwright's own keyboard is a US one. */
async function pressKey(cdp: CDPSession, key: string, code: string, keyCode: number, text = key) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode, text });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
}

test.beforeEach(async ({ page }) => {
  await signInOwner(page);
  await deleteSandboxes(page);
});

test('a page that is loading shows it, and can be stopped; an address nothing answers at stays in the bar', async ({ page }) => {
  const { address } = await openLab(page, 'loads', 'index.html', titled('Lab', 'loads'));
  await expect(page.getByRole('button', { name: 'Reload' })).toBeEnabled();
  await expect(page.getByRole('progressbar')).toHaveCount(0);

  await address.fill(`${SITE}/slow`);
  await address.press('Enter');
  await expect(page.getByRole('button', { name: 'Stop loading' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('progressbar', { name: 'The page is loading' })).toBeVisible();
  await expect(page).toHaveTitle(titled('Slow', 'loads'), { timeout: 15_000 });

  await page.getByRole('button', { name: 'Stop loading' }).click();
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('progressbar')).toHaveCount(0);

  // The address typed is shown at once, and stays when the page could not be reached: it is what Reload tries again.
  await address.fill('localhost:9');
  await address.press('Enter');
  await expect(address).toHaveValue('http://localhost:9');
  await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible({ timeout: 15_000 });
  await expect(address).toHaveValue('http://localhost:9/');
});

test('the keyboard types what this computer’s layout types, edits, selects, and submits a form', async ({ page }) => {
  const { screen, go } = await openLab(page, 'keys', 'text.html', titled('[] 0-0', 'keys'));
  const cdp = await page.context().newCDPSession(page);
  await screen.click({ position: { x: 100, y: 100 } });

  // A US keyboard's keys, then a French one's é and a German one's ß, each a key press with its own character.
  await page.keyboard.type('Hi there');
  await pressKey(cdp, 'é', 'Digit2', 50);
  await pressKey(cdp, 'ß', 'Minus', 189);
  await expect(page).toHaveTitle(titled('[Hi thereéß] 10-10', 'keys'), { timeout: 15_000 });

  // Enter breaks the line, Backspace takes it back, and a held key repeats.
  await page.keyboard.press('Enter');
  await page.keyboard.type('x');
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await page.keyboard.down('z');
  await page.keyboard.down('z');
  await page.keyboard.down('z');
  await page.keyboard.up('z');
  await expect(page).toHaveTitle(titled('[Hi thereéßzzz] 13-13', 'keys'), { timeout: 15_000 });

  // Shift with the arrows selects, and what is typed replaces the selection.
  for (let times = 0; times < 5; times += 1) await page.keyboard.press('Shift+ArrowLeft');
  await expect(page).toHaveTitle(titled('[Hi thereéßzzz] 8-13', 'keys'), { timeout: 15_000 });
  await page.keyboard.type('!');
  await expect(page).toHaveTitle(titled('[Hi there!] 9-9', 'keys'), { timeout: 15_000 });

  // Select all, and type over it.
  await page.keyboard.press('Control+a');
  await page.keyboard.type('new');
  await expect(page).toHaveTitle(titled('[new] 3-3', 'keys'), { timeout: 15_000 });

  // Text that comes from no key at all, as an emoji picker's does.
  await page.keyboard.insertText(' 😀 ok');
  await expect(page).toHaveTitle(titled('[new 😀 ok] 9-9', 'keys'), { timeout: 15_000 });

  // Enter in a form's field submits the form.
  await go('form.html', titled('Form', 'keys'));
  await screen.click({ position: { x: 100, y: 34 } });
  await page.keyboard.type('find me');
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle(titled('sent:find me', 'keys'), { timeout: 15_000 });
});

test('an input method composes in the page, and what it settles on is typed', async ({ page }) => {
  const { screen } = await openLab(page, 'ime', 'text.html', titled('[] 0-0', 'ime'));
  const cdp = await page.context().newCDPSession(page);
  await screen.click({ position: { x: 100, y: 100 } });

  // The text so far shows in the page's own field, as it would in any field of this computer's.
  await cdp.send('Input.imeSetComposition', { text: 'にほ', selectionStart: 2, selectionEnd: 2 });
  await expect(page).toHaveTitle(titled(/\[にほ\] \d-\d/, 'ime'), { timeout: 15_000 });
  await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
  await cdp.send('Input.insertText', { text: '日本' });
  await expect(page).toHaveTitle(titled('[日本] 2-2', 'ime'), { timeout: 15_000 });

  // The window's own field keeps none of it, and plain keys go on as before.
  await expect(screen).toHaveValue('');
  await page.keyboard.type('go');
  await expect(page).toHaveTitle(titled('[日本go] 4-4', 'ime'), { timeout: 15_000 });
});

test('the keys a browser keeps for itself work on the window, and the rest reach the page', async ({ page }) => {
  const { address, screen, go } = await openLab(page, 'shortcuts', 'index.html', titled('Lab', 'shortcuts'));
  await go('keys.html', titled('Keys', 'shortcuts'));
  await screen.click({ position: { x: 300, y: 300 } });

  // Tab, Escape and a shortcut of the page's own are the page's.
  await page.keyboard.press('Tab');
  await expect(page).toHaveTitle(titled('Tab|Tab|', 'shortcuts'), { timeout: 15_000 });
  await expect(screen).toBeFocused();
  await page.keyboard.press('Control+Shift+K');
  await expect(page).toHaveTitle(titled('K|KeyK|CS', 'shortcuts'), { timeout: 15_000 });
  // With nothing selected there, Ctrl+C is a key like another: a terminal's interrupt.
  await page.keyboard.press('Control+c');
  await expect(page).toHaveTitle(titled('c|KeyC|C', 'shortcuts'), { timeout: 15_000 });

  // Back, by the keyboard; then forward.
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page).toHaveTitle(titled('Lab', 'shortcuts'), { timeout: 15_000 });
  await page.keyboard.press('Alt+ArrowRight');
  await expect(page).toHaveTitle(titled('Keys', 'shortcuts'), { timeout: 15_000 });

  // Reload: the page starts over.
  await page.keyboard.press('x');
  await expect(page).toHaveTitle(titled('x|KeyX|', 'shortcuts'), { timeout: 15_000 });
  await page.keyboard.press('F5');
  await expect(page).toHaveTitle(titled('Keys', 'shortcuts'), { timeout: 15_000 });

  // The way out of the page with the keyboard alone: to the address, which is ready to be typed over.
  await page.keyboard.press('Control+l');
  await expect(address).toBeFocused();
  await page.keyboard.type(`${SITE}/two.html`);
  await page.keyboard.press('Enter');
  await expect(page).toHaveTitle(titled('Two', 'shortcuts'), { timeout: 15_000 });
  await expect(screen).toBeFocused();
});

test('the mouse clicks, double-clicks, hovers and drags as it does on a page of this computer’s', async ({ page }) => {
  const name = 'mouse';
  const { screen } = await openLab(page, name, 'mouse.html', titled(/c0 d0 h:out own0 sel: knob:0/, name));
  const box = (await screen.boundingBox())!;
  const at = (x: number, y: number) => [box.x + x, box.y + y] as const;

  await screen.click({ position: { x: 100, y: 50 } });
  await expect(page).toHaveTitle(titled(/c1 d0 .*/, name), { timeout: 15_000 });
  await screen.dblclick({ position: { x: 100, y: 50 } });
  await expect(page).toHaveTitle(titled(/c3 d1 .*/, name), { timeout: 15_000 });

  // What is under the pointer is hovered, until the pointer leaves the page for the window's own bar.
  await page.mouse.move(...at(100, 130));
  await expect(page).toHaveTitle(titled(/.* h:in .*/, name), { timeout: 15_000 });
  await page.mouse.move(box.x + 100, box.y - 15);
  await expect(page).toHaveTitle(titled(/.* h:out .*/, name), { timeout: 15_000 });

  // The cursor is the one the page asks for: a hand over a link, the arrow over nothing.
  await page.mouse.move(...at(60, 200));
  await expect(screen).toHaveCSS('cursor', 'pointer', { timeout: 15_000 });
  await page.mouse.move(...at(700, 600));
  await expect(screen).toHaveCSS('cursor', 'default', { timeout: 15_000 });

  // A double click selects the word under it.
  await screen.dblclick({ position: { x: 170, y: 358 } });
  await expect(page).toHaveTitle(titled(/.* sel:beta .*/, name), { timeout: 15_000 });

  // A drag follows the pointer, also when it leaves the picture, and ends where the button is let go.
  await page.mouse.move(...at(40, 440));
  await page.mouse.down();
  await page.mouse.move(...at(140, 440), { steps: 5 });
  await page.mouse.move(...at(340, 445), { steps: 5 });
  await page.mouse.up();
  await expect(page).toHaveTitle(titled(/.* knob:300/, name), { timeout: 15_000 });
  await page.mouse.move(...at(500, 440));
  await page.waitForTimeout(1_500);
  await expect(page).toHaveTitle(titled(/.* knob:300/, name));
});

test('what is selected there is copied to this computer’s clipboard, and a right-click opens the browser’s menu', async ({ page }) => {
  const name = 'copies';
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const { screen } = await openLab(page, name, 'mouse.html', titled(/c0 .*/, name));
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await page.evaluate(() => navigator.clipboard.writeText('before'));

  await screen.dblclick({ position: { x: 170, y: 358 } });
  await expect(page).toHaveTitle(titled(/.* sel:beta .*/, name), { timeout: 15_000 });
  await page.keyboard.press('Control+c');
  await expect.poll(clipboard, { timeout: 15_000 }).toBe('beta');

  // The same from the menu a right-click on the selection opens.
  await page.evaluate(() => navigator.clipboard.writeText('before'));
  await screen.click({ position: { x: 170, y: 358 }, button: 'right' });
  const menu = page.getByRole('menu', { name: 'Page' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Back', 'Forward', 'Reload', 'Copy']);
  await menu.getByRole('menuitem', { name: 'Copy' }).click();
  await expect(menu).toHaveCount(0);
  await expect.poll(clipboard, { timeout: 15_000 }).toBe('beta');
  await expect(screen).toBeFocused();

  // On a link, the menu offers the link; Escape closes it.
  await screen.click({ position: { x: 60, y: 200 }, button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Open link in a new window' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await screen.click({ position: { x: 60, y: 200 }, button: 'right' });
  await menu.getByRole('menuitem', { name: 'Copy link address' }).click();
  await expect.poll(clipboard, { timeout: 15_000 }).toBe(`http://${SITE}/two.html`);

  // A page with a menu of its own for the place keeps it: the browser's does not open over it.
  await screen.click({ position: { x: 100, y: 290 }, button: 'right' });
  await expect(page).toHaveTitle(titled(/.* own1 .*/, name), { timeout: 15_000 });
  await expect(menu).toHaveCount(0);

  // A link opened from the menu gets a window of its own, on that page.
  await screen.click({ position: { x: 60, y: 200 }, button: 'right' });
  await menu.getByRole('menuitem', { name: 'Open link in a new window' }).click();
  await expect(page).toHaveURL(/\/browser\?s=\w+&url=http%3A%2F%2Flocalhost%3A3120%2Ftwo\.html$/);
  await expect(page).toHaveTitle(titled('Two', name), { timeout: 45_000 });
});

test('the wheel scrolls the page by what was turned, however it is eased in', async ({ page }) => {
  const name = 'scrolls';
  const { screen } = await openLab(page, name, 'scroll.html', titled('y:0', name));
  const box = (await screen.boundingBox())!;
  await page.mouse.move(box.x + 300, box.y + 300);

  // Three notches of a mouse wheel, each eased over a few frames: the page ends where a browser here would put it.
  for (let notch = 0; notch < 3; notch += 1) {
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(60);
  }
  await expect(page).toHaveTitle(titled('y:300', name), { timeout: 15_000 });

  // A trackpad's stream of small turns goes through as it comes.
  for (let turn = 0; turn < 40; turn += 1) {
    await page.mouse.wheel(0, 5);
    await page.waitForTimeout(8);
  }
  await expect(page).toHaveTitle(titled('y:500', name), { timeout: 15_000 });

  await page.mouse.wheel(0, -1000);
  await expect(page).toHaveTitle(titled('y:0', name), { timeout: 15_000 });
});

test('a page’s alert, confirm and prompt are asked in the window, and so is leaving a page with unsaved changes', async ({ page }) => {
  const name = 'asks';
  const { address, screen, go } = await openLab(page, name, 'dialogs.html', titled('Dialogs', name));

  await screen.click({ position: { x: 100, y: 50 } });
  const asked = page.getByRole('alertdialog', { name: `${SITE} says` });
  await expect(asked).toContainText('Saved.');
  // The page waits: nothing else of it can be used, and Enter answers.
  await expect(asked.getByRole('button', { name: 'OK' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(asked).toHaveCount(0);
  await expect(page).toHaveTitle(titled('alert:done', name), { timeout: 15_000 });
  await expect(screen).toBeFocused();

  await screen.click({ position: { x: 100, y: 130 } });
  await expect(asked).toContainText('Delete everything?');
  await asked.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveTitle(titled('confirm:false', name), { timeout: 15_000 });
  await screen.click({ position: { x: 100, y: 130 } });
  await asked.getByRole('button', { name: 'OK' }).click();
  await expect(page).toHaveTitle(titled('confirm:true', name), { timeout: 15_000 });

  await screen.click({ position: { x: 100, y: 210 } });
  const answer = asked.getByRole('textbox', { name: 'Your answer' });
  await expect(answer).toBeFocused();
  await expect(answer).toHaveValue('Ada');
  await answer.fill('Grace');
  await answer.press('Enter');
  await expect(page).toHaveTitle(titled('prompt:Grace', name), { timeout: 15_000 });
  await screen.click({ position: { x: 100, y: 210 } });
  await expect(asked).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveTitle(titled('prompt:null', name), { timeout: 15_000 });

  // A page that asks not to be left is left only when the person says so.
  await go('leave.html', titled('Leave', name));
  await screen.click({ position: { x: 100, y: 50 } });
  await expect(page).toHaveTitle(titled('edited', name), { timeout: 15_000 });
  await address.fill(`${SITE}/two.html`);
  await address.press('Enter');
  const leaving = page.getByRole('alertdialog', { name: 'Leave this page?' });
  await leaving.getByRole('button', { name: 'Stay' }).click();
  await expect(leaving).toHaveCount(0);
  await expect(address).toHaveValue(/leave\.html$/, { timeout: 15_000 });
  await address.fill(`${SITE}/two.html`);
  await address.press('Enter');
  await leaving.getByRole('button', { name: 'Leave' }).click();
  await expect(page).toHaveTitle(titled('Two', name), { timeout: 15_000 });
});

test('a file the page downloads is kept in the sandbox, and a link that opens a new tab opens over the page', async ({ page }) => {
  const name = 'saves';
  const { id, screen, go } = await openLab(page, name, 'download.html', titled('Download', name));

  await screen.click({ position: { x: 60, y: 34 } });
  // The specs' sandboxes share one local machine, so the file may be the second of its name there: `report (1).csv`.
  const note = page.getByRole('status').filter({ hasText: 'was saved' });
  await expect(note).toHaveText(/report( \(\d+\))?\.csv was saved to \S+\/Downloads in the sandbox\./, { timeout: 20_000 });
  const listed = await runStrategy(page, 'RunCommand', id, { command: 'cat ~/Downloads/report*.csv | head -2', wait: true, request_id: `ls-${Date.now()}` });
  expect(JSON.stringify(listed.ret_val)).toContain('widgets,12');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
  await expect(page).toHaveTitle(titled('Download', name));

  // A window shows one page: the tab a link opens is shown over the page it came from, and Back closes it.
  await go('popup.html', titled('Popup', name));
  await screen.click({ position: { x: 60, y: 34 } });
  await expect(page).toHaveTitle(titled('Two', name), { timeout: 20_000 });
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page).toHaveTitle(titled('Popup', name), { timeout: 20_000 });
});

test('a page’s file field is given files from this computer', async ({ page }) => {
  const name = 'uploads';
  const { screen } = await openLab(page, name, 'upload.html', titled('Upload', name));
  const field = { position: { x: 70, y: 40 } };
  const asked = page.getByRole('alertdialog', { name: `${SITE} asks for files` });
  // This computer's file dialog is held open for the spec to answer. (With nobody listening, a browser that
  // shows no windows closes it at once, which is an answer of no file.)
  page.on('filechooser', () => {});

  // A click on the field opens this computer's own file dialog, as it does on a page here. The second file
  // is larger than one message to the sandbox carries.
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), screen.click(field)]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles([
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello from here') },
    { name: 'rows.csv', mimeType: 'text/csv', buffer: Buffer.alloc(700_000, 'a') },
  ]);
  await expect(page).toHaveTitle(titled('got notes.txt=15:hello from | rows.csv=700000:aaaaaaaaaa', name), { timeout: 30_000 });
  await expect(page.getByRole('status').filter({ hasText: '2 files were given to the page.' })).toBeVisible();
  await expect(asked).toHaveCount(0);
  await expect(screen).toBeFocused();

  // Asked again and given nothing, the page keeps what it had. The window says what the page wants for as
  // long as it waits.
  await screen.click(field);
  await expect(asked).toBeVisible();
  await asked.getByRole('button', { name: 'Cancel' }).click();
  await expect(asked).toHaveCount(0);
  await expect(page).toHaveTitle(titled(/got notes\.txt=15.*/, name));

  // Where the browser here opens no dialog by itself, the window's own button does.
  await screen.click(field);
  await expect(asked).toBeVisible();
  const [again] = await Promise.all([page.waitForEvent('filechooser'), asked.getByRole('button', { name: 'Choose files…' }).click()]);
  await again.setFiles({ name: 'one.txt', mimeType: 'text/plain', buffer: Buffer.from('1') });
  await expect(page).toHaveTitle(titled('got one.txt=1:1', name), { timeout: 30_000 });
  await expect(page.getByRole('status').filter({ hasText: 'one.txt was given to the page.' })).toBeVisible();
});

test('the page is as large as the window, follows it to a new size, and is found as it was left', async ({ page }) => {
  const name = 'sizes';
  const { screen, address } = await openLab(page, name, 'size.html', titled(/\d+x\d+/, name));
  const size = async () => {
    const box = (await screen.boundingBox())!;
    return `${Math.round(box.width)}x${Math.round(box.height)}`;
  };

  await expect(page).toHaveTitle(titled(await size(), name), { timeout: 15_000 });
  await page.setViewportSize({ width: 900, height: 620 });
  await expect.poll(size).toMatch(/^900x/);
  await expect(page).toHaveTitle(titled(await size(), name), { timeout: 15_000 });
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(size).toMatch(/^1400x/);
  await expect(page).toHaveTitle(titled(await size(), name), { timeout: 15_000 });

  // The picture is drawn at the page's own size: never stretched to a window that has grown past it.
  const drawn = await page.locator('canvas').evaluate((canvas: HTMLCanvasElement) => `${canvas.clientWidth}x${canvas.clientHeight}`);
  expect(drawn).toBe(await size());

  // The page outlives the window: a reload finds it where it was.
  await page.reload();
  await expect(address).toHaveValue(/size\.html$/, { timeout: 45_000 });
  await expect(page).toHaveTitle(titled(await size(), name), { timeout: 15_000 });
});

test('two windows on one page show the same page, and either answers its dialog', async ({ page }) => {
  const name = 'shared';
  const { screen } = await openLab(page, name, 'dialogs.html', titled('Dialogs', name));
  // A sign-in is a tab's own: the second window signs in as the same person, without being asked who.
  const other = await page.context().newPage();
  await signIn(other);
  await other.goto(page.url());
  await expect(other).toHaveTitle(titled('Dialogs', name), { timeout: 45_000 });

  await page.bringToFront();
  await screen.click({ position: { x: 100, y: 130 } });
  await expect(page.getByRole('alertdialog')).toContainText('Delete everything?');
  await expect(other.getByRole('alertdialog')).toContainText('Delete everything?');

  await other.bringToFront();
  await other.getByRole('alertdialog').getByRole('button', { name: 'OK' }).click();
  await expect(other.getByRole('alertdialog')).toHaveCount(0);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(page).toHaveTitle(titled('confirm:true', name), { timeout: 15_000 });
  await expect(other).toHaveTitle(titled('confirm:true', name), { timeout: 15_000 });
  await other.close();
});

test('the picture comes as binary frames, not deflated, and stops coming while nobody can see the window', async ({ page }) => {
  const name = 'frames';
  const frames: number[] = [];
  let text = 0;
  page.on('websocket', (socket) => {
    if (!socket.url().includes('browser-')) return;
    socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') text += 1;
      else frames.push(Date.now());
    });
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  const handshakes: Record<string, string>[] = [];
  cdp.on('Network.webSocketHandshakeResponseReceived', ({ response }) => handshakes.push(response.headers));

  await openLab(page, name, 'anim.html', titled('Anim', name));
  const since = (ms: number) => frames.filter((at) => at > Date.now() - ms).length;

  // A page that moves by itself keeps sending frames, each a picture and nothing else.
  await page.waitForTimeout(2_000);
  expect(since(1_500)).toBeGreaterThan(8);
  expect(text).toBeLessThan(20);
  const lower = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]));
  expect(handshakes.length).toBeGreaterThan(0);
  for (const headers of handshakes.map(lower)) expect(headers['sec-websocket-extensions'] ?? '').not.toContain('deflate');

  // Out of sight (the tab is behind another): the sandbox is told, and draws nothing for this window.
  const hide = (hidden: boolean) => page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await hide(true);
  await page.waitForTimeout(2_500);
  expect(since(1_500)).toBeLessThanOrEqual(1);

  // In sight again: the picture is current at once, and goes on.
  await hide(false);
  await page.waitForTimeout(1_500);
  expect(since(1_000)).toBeGreaterThan(5);
});

test('a finger taps, scrolls and presses on a touch screen', async ({ browser, page }) => {
  const name = 'touch';
  await openLab(page, name, 'mouse.html', titled(/c0 .*/, name));
  const context = await browser.newContext({ hasTouch: true, storageState: await page.context().storageState(), viewport: { width: 1000, height: 700 } });
  const phone = await context.newPage();
  await signIn(phone);
  await phone.goto(page.url());
  await page.goto('about:blank');
  const screen = phone.getByLabel('The page in the sandbox’s browser');
  const address = phone.getByRole('textbox', { name: 'Address' });
  await expect(phone).toHaveTitle(titled(/c0 .*/, name), { timeout: 45_000 });
  const box = (await screen.boundingBox())!;

  // A tap is a click, and gives the page the keyboard.
  await phone.touchscreen.tap(box.x + 100, box.y + 50);
  await expect(phone).toHaveTitle(titled(/c1 d0 .*/, name), { timeout: 15_000 });
  await expect(screen).toBeFocused();

  // A long press is a right-click: the page's own menu where it has one, the browser's where it has not.
  const cdp = await context.newCDPSession(phone);
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x: number, y: number) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: box.x + x, y: box.y + y }] });
  await touch('touchStart', 60, 200);
  await expect(phone.getByRole('menu', { name: 'Page' }).getByRole('menuitem', { name: 'Copy link address' })).toBeVisible({ timeout: 15_000 });
  await touch('touchEnd', 60, 200);
  await phone.keyboard.press('Escape');
  await expect(phone.getByRole('menu')).toHaveCount(0);
  await expect(phone).toHaveTitle(titled(/c1 d0 .*/, name));

  // A finger drawn up the screen scrolls the page down by as much, and a flick leaves it moving.
  await address.fill(`${SITE}/scroll.html`);
  await address.press('Enter');
  await expect(phone).toHaveTitle(titled('y:0', name), { timeout: 20_000 });
  await touch('touchStart', 300, 500);
  for (let step = 1; step <= 10; step += 1) {
    await touch('touchMove', 300, 500 - step * 20);
    await phone.waitForTimeout(40);
  }
  await phone.waitForTimeout(400);
  await touch('touchEnd', 300, 300);
  await expect(phone).toHaveTitle(titled('y:200', name), { timeout: 15_000 });

  await touch('touchStart', 300, 500);
  for (let step = 1; step <= 5; step += 1) {
    await touch('touchMove', 300, 500 - step * 40);
    await phone.waitForTimeout(16);
  }
  await touch('touchEnd', 300, 300);
  await expect.poll(async () => Number((await phone.title()).match(/^y:(\d+)/)?.[1] ?? 0), { timeout: 15_000 }).toBeGreaterThan(450);
  await context.close();
});
