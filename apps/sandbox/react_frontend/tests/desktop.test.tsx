// The sandbox's page as a desktop: a menu bar, windows, and a dock of its terminal, browser, coding agents, editor
// and settings.
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);
// The windows themselves have tests of their own: here each is a stand-in that says how it was shown.
vi.mock('../windows/TerminalView', () => ({
  TerminalPane: ({ embedded }: { embedded?: boolean }) => <div data-testid="terminal-pane" data-embedded={String(!!embedded)} />,
}));
vi.mock('../windows/BrowserView', () => ({ BrowserPane: () => <div data-testid="browser-pane" /> }));
vi.mock('../windows/FrameViews', () => ({ EditorPane: () => <div data-testid="editor-pane" /> }));
vi.mock('../windows/AgentsView', () => ({
  AgentsPane: ({ embedded }: { embedded?: boolean }) => <div data-testid="agents-pane" data-embedded={String(!!embedded)} />,
}));

import { SandboxView, fitted } from '../SandboxView';
import { windowPath } from '../model';
import { READY_WITHIN } from '../windows/readiness';
import { SANDBOX_ID, kernel, later, press, proxy, reset, router, sandbox, settle, show, stopped } from './kernel';

afterEach(reset);

const page = () => show(<SandboxView entityId={SANDBOX_ID} />);
const dock = () => screen.getByRole('navigation', { name: 'Dock' });
const item = (label: string) => within(dock()).getByRole('button', { name: label });
const chosen = () => within(dock()).getAllByRole('button').filter((each) => each.getAttribute('aria-current') === 'true').map((each) => each.getAttribute('aria-label'));
/** The windows open on the desktop and not minimized, back to front. */
const shown = () => [...document.querySelectorAll<HTMLElement>('[data-window]')].filter((each) => !each.hidden)
  .sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex)).map((each) => each.getAttribute('aria-label'));
const win = (label: string) => screen.getByRole('region', { name: label });

describe('the dock', () => {
  it('offers the terminal, the browser, the coding agents, the editor and the settings, and opens a running sandbox on its terminal', async () => {
    kernel.put(sandbox());
    await page();

    expect(within(dock()).getAllByRole('button').map((each) => each.getAttribute('aria-label'))).toEqual(['Terminal', 'Browser', 'Agents', 'Editor', 'Settings']);
    expect(chosen()).toEqual(['Terminal']);
    expect(screen.getByTestId('terminal-pane').dataset.embedded).toBe('true');
  });

  it('shows only the settings of a sandbox that is not running, filling the desktop, with no dock', async () => {
    kernel.put(stopped());
    router.search = '?w=browser';
    await page();

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('scratch');
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Dock' })).toBeNull();
    expect(shown()).toEqual([]);
    expect(within(screen.getByRole('banner', { name: 'Menu bar' })).getByText('Settings')).toBeTruthy();
  });

  it('brings the item chosen to the front, keeps the choice in the address, and keeps a window opened before as it was', async () => {
    kernel.put(sandbox());
    await page();

    await press(item('Browser'));

    expect(router.search).toBe('?w=browser');
    expect(chosen()).toEqual(['Browser']);
    // The terminal opened first is still there, behind, with its shells as they were.
    expect(shown()).toEqual(['Terminal', 'Browser']);
    expect(screen.getByTestId('terminal-pane')).toBeTruthy();

    await press(item('Settings'));
    expect(router.search).toBe('?w=settings');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('scratch');
  });

  it('gives the keyboard to the window chosen from the dock, so Tab goes on inside it', async () => {
    kernel.put(sandbox());
    await page();
    // Nothing takes the keyboard as the page opens: a terminal would keep Tab from the rest of it.
    expect(document.activeElement).toBe(document.body);

    await press(item('Settings'));

    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Settings' }));
  });

  it('opens on the item the address names', async () => {
    kernel.put(sandbox());
    router.search = '?w=editor';
    await page();

    expect(chosen()).toEqual(['Editor']);
    expect(screen.getByTestId('editor-pane')).toBeTruthy();
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('starts a stopped sandbox from its settings, and shows its windows only once it is running and they answer', async () => {
    kernel.put(stopped());
    router.search = '?w=terminal';
    await page();

    expect(shown()).toEqual([]);

    const ready = proxy(200, { state: 'ready', daemons: { terminal: true, browser: true, editor: true } });
    await press(screen.getByRole('button', { name: 'Start' }));

    expect(kernel.sentOf('Start')).toEqual([{ strategy_name: 'Start', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(screen.getByRole('region', { name: 'Starting' })).toBeTruthy();
    expect(shown()).toEqual([]);
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'Dock' })).toBeNull();
    expect(ready).not.toHaveBeenCalled();

    await act(async () => { kernel.put(sandbox({ saved_at: null })); await settle(); });
    await settle();

    expect(ready.mock.calls[0][0]).toBe('https://terminal-sbx000000001.sbx.example/__gc/ready');
    expect(shown()).toEqual(['Terminal']);
    expect(screen.getByTestId('terminal-pane')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Dock' })).toBeTruthy();
  });

  it('takes a running sandbox’s windows off the page when it stops, and brings them back where they were once it answers again', async () => {
    kernel.put(sandbox());
    await page();
    await press(item('Browser'));

    await act(async () => { kernel.put(stopped()); await settle(); });
    expect(shown()).toEqual([]);
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();

    proxy(200, { state: 'ready', daemons: { terminal: true, browser: true, editor: true } });
    await act(async () => { kernel.put(sandbox()); await settle(); });
    await settle();
    expect(shown()).toEqual(['Terminal', 'Browser']);
  });

  it('says where the deployment serves no windows', async () => {
    kernel.put(sandbox({ window_urls: {} }));
    router.search = '?w=browser';
    await page();

    expect(screen.getByRole('heading', { name: 'Windows aren’t set up here' })).toBeTruthy();
    expect(screen.queryByTestId('browser-pane')).toBeNull();
  });

  it('goes back to all sandboxes', async () => {
    kernel.put(sandbox());
    await page();

    expect(screen.getByRole('link', { name: 'All sandboxes' }).getAttribute('href')).toBe('/sandbox');
  });

  it('under a host, keeps the way back and the sandbox’s name and leaves out the clock', async () => {
    kernel.host.hosted = true;
    kernel.put(sandbox());
    await page();

    const bar = screen.getByRole('banner', { name: 'Menu bar' });
    expect(within(bar).getByRole('link', { name: 'All sandboxes' })).toBeTruthy();
    expect(within(bar).getByText('scratch')).toBeTruthy();
    expect(bar.querySelector('time')).toBeNull();
  });

  it('on its own page, shows the clock', async () => {
    kernel.put(sandbox());
    await page();

    expect(screen.getByRole('banner', { name: 'Menu bar' }).querySelector('time')).toBeTruthy();
  });
});

describe('the windows', () => {
  it('names the sandbox, how it is and the window in front in the menu bar', async () => {
    kernel.put(sandbox());
    await page();

    const bar = screen.getByRole('banner', { name: 'Menu bar' });
    expect(within(bar).getByText('scratch')).toBeTruthy();
    expect(within(bar).getByText('Running')).toBeTruthy();
    expect(within(bar).getByText('Terminal')).toBeTruthy();
  });

  it('minimizes a window out of sight but keeps it, and brings it back from the dock', async () => {
    kernel.put(sandbox());
    router.search = '?w=terminal';
    await page();
    await press(item('Browser'));

    await press(within(win('Browser')).getByRole('button', { name: 'Minimize Browser' }));

    expect(router.search).toBe('?w=terminal');
    expect(shown()).toEqual(['Terminal']);
    expect(screen.getByTestId('browser-pane')).toBeTruthy();

    await press(item('Browser'));
    expect(shown()).toEqual(['Terminal', 'Browser']);
  });

  it('closes a window, ending what it shows, and brings the one behind it forward', async () => {
    kernel.put(sandbox());
    await page();
    await press(item('Browser'));

    await press(within(win('Browser')).getByRole('button', { name: 'Close Browser' }));

    expect(router.search).toBe('?w=terminal');
    expect(shown()).toEqual(['Terminal']);
    expect(screen.queryByTestId('browser-pane')).toBeNull();
  });

  it('closes a window behind without bringing it forward first', async () => {
    kernel.put(sandbox());
    await page();
    await press(item('Browser'));

    const close = within(win('Terminal')).getByRole('button', { name: 'Close Terminal' });
    fireEvent.pointerDown(close);
    await press(close);

    expect(router.search).toBe('?w=browser');
    expect(shown()).toEqual(['Browser']);
    expect(screen.queryByTestId('terminal-pane')).toBeNull();
  });

  it('brings a window behind to the front when it is clicked', async () => {
    kernel.put(sandbox());
    await page();
    await press(item('Browser'));

    fireEvent.pointerDown(within(win('Terminal')).getByTestId('terminal-pane'));

    expect(router.search).toBe('?w=terminal');
  });

  it('shows an empty desktop when every window is closed', async () => {
    kernel.put(sandbox());
    await page();

    await press(within(win('Terminal')).getByRole('button', { name: 'Close Terminal' }));

    expect(router.search).toBe('?w=none');
    expect(shown()).toEqual([]);
    expect(chosen()).toEqual([]);
    expect(screen.getByText('Open something from the dock.')).toBeTruthy();
  });

  it('fills the screen with a window and puts it back', async () => {
    kernel.put(sandbox());
    await page();
    const sides = () => (['top', 'left', 'right', 'bottom'] as const).map((side) => win('Terminal').style[side]);

    const fill = within(win('Terminal')).getByRole('button', { name: 'Fill the screen with Terminal' });
    await press(fill);
    expect(sides()).toEqual(['0px', '0px', '0px', '80px']);

    await press(within(win('Terminal')).getByRole('button', { name: 'Restore Terminal' }));
    expect(sides()).not.toEqual(['0px', '0px', '0px', '80px']);
  });

  it('keeps the dock in sight over a window that fills the screen, so another window is one click away', async () => {
    kernel.put(sandbox());
    await page();
    await press(within(win('Terminal')).getByRole('button', { name: 'Fill the screen with Terminal' }));

    // The window stops above the dock, and nothing hides the dock until the pointer finds it.
    expect(win('Terminal').style.bottom).toBe('80px');
    expect(dock().closest('[data-hide]')).toBeNull();

    await press(item('Browser'));
    expect(router.search).toBe('?w=browser');
    expect(chosen()).toEqual(['Browser']);
  });

  it('shows the coding agents in a window of the desktop, under `coding-agents` in the address', async () => {
    kernel.put(sandbox());
    await page();

    await press(item('Agents'));

    expect(router.search).toBe('?w=coding-agents');
    expect(chosen()).toEqual(['Agents']);
    expect(shown()).toEqual(['Terminal', 'Agents']);
    expect(within(win('Agents')).getByTestId('agents-pane').dataset.embedded).toBe('true');
    expect(within(screen.getByRole('banner', { name: 'Menu bar' })).getByText('Agents')).toBeTruthy();
  });

  it('opens on the coding agents when the address names them, and opens them on their own at their address', async () => {
    kernel.put(sandbox());
    router.search = '?w=coding-agents';
    await page();

    expect(chosen()).toEqual(['Agents']);
    await press(within(win('Agents')).getByRole('button', { name: 'Open in a new window' }));

    expect(kernel.host.open).toHaveBeenCalledWith('/sandbox/0123456789/sbx000000001/coding-agents');
    expect(windowPath(SANDBOX_ID, 'agents')).toBe('/sandbox/0123456789/sbx000000001/coding-agents');
  });

  it('opens a window on its own from its title bar', async () => {
    kernel.put(sandbox());
    await page();

    await press(within(win('Terminal')).getByRole('button', { name: 'Open in a new window' }));

    expect(kernel.host.open).toHaveBeenCalledWith(windowPath(SANDBOX_ID, 'terminal'));
  });
});

describe('moving and sizing a window', () => {
  // jsdom lays nothing out: the desktop is 1000 × 700, and a window is where its insets put it.
  const AREA = { width: 1000, height: 700 };
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const rect = (left: number, top: number, width: number, height: number) =>
        ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
      if (this.matches('section[data-window]')) {
        const px = (side: 'top' | 'left' | 'right' | 'bottom') => Number.parseFloat(this.style[side]);
        return rect(px('left'), px('top'), AREA.width - px('left') - px('right'), AREA.height - px('top') - px('bottom'));
      }
      return rect(0, 0, AREA.width, AREA.height);
    });
    HTMLElement.prototype.setPointerCapture = () => undefined;
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const grab = (target: Element, from: [number, number], to: [number, number]) => {
    fireEvent.pointerDown(target, { button: 0, clientX: from[0], clientY: from[1], pointerId: 1 });
    fireEvent.pointerMove(target, { clientX: to[0], clientY: to[1], pointerId: 1 });
    fireEvent.pointerUp(target, { clientX: to[0], clientY: to[1], pointerId: 1 });
  };
  const handle = (hold: string) => win('Terminal').querySelector(`[data-resize="${hold}"]`)!;
  const insets = () => (['top', 'left', 'right', 'bottom'] as const).map((side) => win('Terminal').style[side]);

  it('opens a window where it first opens, with an edge and a corner on every side to size it by', async () => {
    kernel.put(sandbox());
    await page();

    // The terminal is the first of five windows: 16 from the left, 12 from the top, room for the dock below.
    expect(insets()).toEqual(['12px', '16px', '128px', '180px']);
    expect([...win('Terminal').querySelectorAll('[data-resize]')].map((each) => each.getAttribute('data-resize')))
      .toEqual(['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']);
  });

  it('sizes a window by an edge, moving only that edge', async () => {
    kernel.put(sandbox());
    await page();

    grab(handle('e'), [900, 300], [950, 320]);

    expect(insets()).toEqual(['12px', '16px', '78px', '180px']);
  });

  it('sizes a window by a corner, moving both of its edges', async () => {
    kernel.put(sandbox());
    await page();

    grab(handle('nw'), [16, 12], [116, 62]);

    expect(insets()).toEqual(['62px', '116px', '128px', '180px']);
  });

  it('keeps a window no smaller than it can be shown, with its title bar under the menu bar', async () => {
    kernel.put(sandbox());
    await page();

    grab(handle('w'), [16, 300], [990, 300]);
    grab(handle('n'), [16, 12], [16, -200]);

    // 288 wide at the least: the right edge stays at 900, so the left one stops at 612.
    expect(insets()).toEqual(['0px', '584px', '128px', '180px']);

    grab(handle('s'), [600, 542], [600, 0]);
    // 192 high at the least.
    expect(win('Terminal').style.bottom).toBe(`${700 - 192}px`);
  });

  it('moves a window by its title bar, keeping enough of it on the desktop to take hold of again', async () => {
    kernel.put(sandbox());
    await page();
    const bar = within(win('Terminal')).getByText('Terminal').closest('div')!;

    grab(bar, [400, 20], [450, 60]);
    expect(insets()).toEqual(['52px', '66px', '78px', '140px']);

    grab(bar, [400, 20], [-2000, -2000]);
    // Up to the menu bar, and off to the left all but 80 pixels of it.
    expect(win('Terminal').style.top).toBe('0px');
    expect(Number.parseFloat(win('Terminal').style.left) + 856).toBe(80);
  });

  it('puts a window back where it was after filling the screen with it', async () => {
    kernel.put(sandbox());
    await page();
    grab(handle('e'), [900, 300], [950, 300]);

    await press(within(win('Terminal')).getByRole('button', { name: 'Fill the screen with Terminal' }));
    expect(win('Terminal').querySelector('[data-resize]')).toBeNull();
    await press(within(win('Terminal')).getByRole('button', { name: 'Restore Terminal' }));

    expect(insets()).toEqual(['12px', '16px', '78px', '180px']);
  });
});

describe('a desktop that gets smaller', () => {
  const AREA = { width: 1000, height: 700 };

  it('leaves a window as it is while it fits', () => {
    expect(fitted({ top: 12, left: 16, right: 100, bottom: 158 }, AREA)).toEqual({ top: 12, left: 16, right: 100, bottom: 158 });
  });

  it('keeps a window as big as a window can be when the desktop shrinks under it, rather than letting it vanish', () => {
    // A quarter of a 1000 × 700 desktop, top left: on a 500 × 300 desktop its insets alone would leave nothing.
    const quarter = { top: 0, left: 0, right: 500, bottom: 350 };
    expect(fitted(quarter, { width: 500, height: 300 })).toEqual({ top: 0, left: 0, right: 212, bottom: 108 });
  });

  it('fills a desktop smaller than any window', () => {
    expect(fitted({ top: 12, left: 16, right: 100, bottom: 158 }, { width: 200, height: 120 }))
      .toEqual({ top: 0, left: 0, right: 0, bottom: 0 });
  });

  it('brings a window that is off the desktop back onto it, keeping its size', () => {
    const right = { top: 400, left: 700, right: 16, bottom: 0 };
    expect(fitted(right, { width: 500, height: 450 })).toEqual({ top: 258, left: 212, right: 0, bottom: 0 });
  });
});


describe('starting', () => {
  const ALL = { terminal: true, browser: true, editor: true };
  const loading = () => screen.queryByRole('region', { name: 'Starting' });
  const failed = () => screen.queryByRole('region', { name: 'The sandbox did not start' });
  const said = () => within(loading()!).getByRole('status').textContent;
  const panes = () => [...document.querySelectorAll('[data-testid$="-pane"]')].map((each) => each.getAttribute('data-testid'));
  const menu = () => screen.getByRole('banner', { name: 'Menu bar' }).textContent;
  /** The sandbox as a save from the server says it is now. */
  const becomes = async (entity: ReturnType<typeof sandbox>) => { await act(async () => { kernel.put(entity); await settle(); }); await settle(); };
  /** The proxy's answer to the page's question, from now on. */
  const answering = (state: string, daemons: Record<string, boolean> = {}) => proxy(200, { state, daemons });

  it('shows a running sandbox’s windows at once when its page opens again, and asks nothing', async () => {
    const asked = answering('starting');
    kernel.put(sandbox());
    router.search = '?w=browser';
    await page();

    expect(loading()).toBeNull();
    expect(shown()).toEqual(['Browser']);
    expect(panes()).toEqual(['browser-pane']);
    expect(asked).not.toHaveBeenCalled();
  });

  it('says how far a stopped sandbox has got from the click on Start, and mounts no window before it answers', async () => {
    kernel.put(stopped());
    const asked = answering('starting', { terminal: true, browser: false, editor: false });
    await page();

    await press(screen.getByRole('button', { name: 'Start' }));

    expect(said()).toMatch(/^Restoring its saved state…/);
    expect(within(loading()!).getAllByRole('listitem').map((each) => each.dataset.step)).toEqual(['now', 'next']);
    expect(menu()).toContain('Starting');
    expect(panes()).toEqual([]);
    expect(screen.queryByRole('navigation', { name: 'Dock' })).toBeNull();

    // Running at the provider, but its daemons are still coming up: still no window.
    await becomes(sandbox({ saved_at: stopped().saved_at }));
    expect(asked).toHaveBeenCalled();
    expect(said()).toMatch(/^Connecting to its windows…/);
    expect(within(loading()!).getAllByRole('listitem').map((each) => each.dataset.step)).toEqual(['done', 'now']);
    expect(within(loading()!).getByText('Terminal')).toBeTruthy();
    expect(panes()).toEqual([]);

    // The next ask, a moment later, finds them all answering.
    answering('ready', ALL);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
    await settle();

    expect(loading()).toBeNull();
    // The settings it was started from stay open, behind the terminal, as they always have.
    expect(shown()).toEqual(['Settings', 'Terminal']);
    expect(panes()).toEqual(['terminal-pane']);
  });

  it('opens the window a link names once the sandbox answers, whether it was stopped or starting when the link was opened', async () => {
    kernel.put(stopped());
    router.search = '?w=browser';
    await page();
    // Stopped: its settings, with the way to start it.
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    expect(panes()).toEqual([]);

    // Started by someone else, or by an agent: the link's window waits too.
    await becomes(sandbox({ observed_status: 'stopped', saved_at: stopped().saved_at }));
    expect(said()).toMatch(/^Restoring its saved state…/);
    expect(panes()).toEqual([]);

    answering('ready', ALL);
    await becomes(sandbox());
    expect(shown()).toEqual(['Browser']);
    expect(router.search).toBe('?w=browser');
  });

  it('says a sandbox just created is setting up its machine', async () => {
    kernel.put(sandbox({ observed_status: null, saved_at: null, started_at: new Date().toISOString() }));
    router.search = '?w=terminal';
    await page();

    expect(said()).toMatch(/^Setting up its machine…/);
    expect(panes()).toEqual([]);
  });

  it('shows the same in a second page on the same sandbox, started from the first', async () => {
    kernel.put(stopped());
    const asked = answering('ready', ALL);
    await page();
    await page();
    expect(screen.getAllByRole('button', { name: 'Start' })).toHaveLength(2);

    await press(screen.getAllByRole('button', { name: 'Start' })[0]);
    // The other page has not asked for anything: it hears of the start from the sandbox itself.
    await becomes(sandbox({ observed_status: 'stopped', saved_at: stopped().saved_at }));
    expect(screen.getAllByRole('region', { name: 'Starting' })).toHaveLength(2);
    expect(kernel.sentOf('Start')).toHaveLength(1);

    await becomes(sandbox());
    expect(screen.queryAllByRole('region', { name: 'Starting' })).toHaveLength(0);
    expect(panes()).toEqual(['terminal-pane', 'terminal-pane']);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it('says why a start failed, and tries again from there', async () => {
    kernel.put(stopped());
    kernel.refuse('Start', 'transient', 'The provider has no room for another machine.');
    await page();

    await press(screen.getByRole('button', { name: 'Start' }));
    // The app wants it running and tries again by itself; it says what is in the way.
    await becomes(sandbox({ observed_status: 'stopped', saved_at: stopped().saved_at, error: 'The provider has no room for another machine' }));

    expect(failed()).toBeTruthy();
    expect(within(failed()!).getByRole('alert').textContent).toBe('The provider has no room for another machine.');
    expect(panes()).toEqual([]);

    kernel.answer('Start', {});
    await press(within(failed()!).getByRole('button', { name: 'Try again' }));
    expect(kernel.sentOf('Start')).toHaveLength(2);
  });

  it('stops a sandbox on its way up from the loading view', async () => {
    kernel.put(sandbox({ observed_status: 'stopped', saved_at: stopped().saved_at }));
    await page();

    await press(within(loading()!).getByRole('button', { name: 'Cancel' }));

    expect(kernel.sentOf('Stop')).toHaveLength(1);
    expect(loading()).toBeNull();
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
  });

  it('shows its settings while it starts, and goes back to how far it has got', async () => {
    kernel.put(sandbox({ observed_status: 'stopped', saved_at: stopped().saved_at, ports: [3000] }));
    await page();

    await press(within(loading()!).getByRole('button', { name: 'Settings' }));
    expect(screen.getByText(':3000')).toBeTruthy();
    await press(screen.getByRole('button', { name: 'Show progress' }));

    expect(said()).toMatch(/^Restoring its saved state…/);
  });

  it('says when a running sandbox’s windows do not answer in time, and asks again on Try again', async () => {
    vi.useFakeTimers();
    const asked = answering('starting', { terminal: true, browser: false, editor: true });
    kernel.put(sandbox({ observed_status: 'stopped' }));
    await page();
    await becomes(sandbox());

    await later(READY_WITHIN + 5_000);

    expect(failed()).toBeTruthy();
    expect(within(failed()!).getByRole('alert').textContent).toMatch(/did not answer/);
    const before = asked.mock.calls.length;
    await press(within(failed()!).getByRole('button', { name: 'Try again' }));
    expect(asked.mock.calls.length).toBe(before + 1);
    expect(loading()).toBeTruthy();
  });

  it('goes back to the stopped view when the sandbox stops under its windows, by a person or by itself', async () => {
    kernel.put(sandbox());
    await page();
    expect(panes()).toEqual(['terminal-pane']);

    // The idle rule, or another page, stops it.
    await becomes(sandbox({ desired_state: 'stopped' }));
    expect(panes()).toEqual([]);
    expect(loading()).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('scratch');

    await becomes(stopped());
    expect(screen.getByRole('button', { name: 'Start' })).toBeTruthy();
    expect(panes()).toEqual([]);
  });

  it('keeps the windows of a sandbox whose stop was refused, without waiting for them again', async () => {
    const asked = answering('ready', ALL);
    kernel.put(sandbox());
    kernel.refuse('Stop', 'conflict', 'A held run is keeping it on.');
    router.search = '?w=settings';
    await page();

    await press(within(win('Settings')).getByRole('button', { name: 'Stop' }));

    expect(loading()).toBeNull();
    expect(shown()).toEqual(['Settings']);
    expect(asked).not.toHaveBeenCalled();
  });
});
