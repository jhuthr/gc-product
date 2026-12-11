// The sandbox's page as a desktop: a menu bar, windows, and a dock of its terminal, browser, editor and settings.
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

import { SandboxView, fitted } from '../SandboxView';
import { windowPath } from '../model';
import { SANDBOX_ID, kernel, press, reset, router, sandbox, settle, show, stopped } from './kernel';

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
  it('offers the terminal, the browser, the editor and the settings, and opens a running sandbox on its terminal', async () => {
    kernel.put(sandbox());
    await page();

    expect(within(dock()).getAllByRole('button').map((each) => each.getAttribute('aria-label'))).toEqual(['Terminal', 'Browser', 'Editor', 'Settings']);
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

  it('starts a stopped sandbox from its settings, and brings its windows back as they were', async () => {
    kernel.put(stopped());
    router.search = '?w=terminal';
    await page();

    expect(shown()).toEqual([]);

    await press(screen.getByRole('button', { name: 'Start' }));

    expect(kernel.sentOf('Start')).toEqual([{ strategy_name: 'Start', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(shown()).toEqual(['Terminal']);
    expect(screen.getByTestId('terminal-pane')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Dock' })).toBeTruthy();
  });

  it('keeps a running sandbox’s windows when it stops, out of sight, and shows them again when it starts', async () => {
    kernel.put(sandbox());
    await page();
    await press(item('Browser'));

    await act(async () => { kernel.put(stopped()); await settle(); });
    expect(shown()).toEqual([]);
    expect(screen.getByTestId('terminal-pane')).toBeTruthy();

    await act(async () => { kernel.put(sandbox()); await settle(); });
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

    const fill = within(win('Terminal')).getByRole('button', { name: 'Fill the screen with Terminal' });
    await press(fill);
    expect(win('Terminal').style.inset).toBe('0px');

    await press(within(win('Terminal')).getByRole('button', { name: 'Restore Terminal' }));
    expect(win('Terminal').style.inset).toBe('');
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

    // The terminal is the first of four windows: 16 from the left, 12 from the top, room for the dock below.
    expect(insets()).toEqual(['12px', '16px', '100px', '158px']);
    expect([...win('Terminal').querySelectorAll('[data-resize]')].map((each) => each.getAttribute('data-resize')))
      .toEqual(['n', 's', 'w', 'e', 'nw', 'ne', 'sw', 'se']);
  });

  it('sizes a window by an edge, moving only that edge', async () => {
    kernel.put(sandbox());
    await page();

    grab(handle('e'), [900, 300], [950, 320]);

    expect(insets()).toEqual(['12px', '16px', '50px', '158px']);
  });

  it('sizes a window by a corner, moving both of its edges', async () => {
    kernel.put(sandbox());
    await page();

    grab(handle('nw'), [16, 12], [116, 62]);

    expect(insets()).toEqual(['62px', '116px', '100px', '158px']);
  });

  it('keeps a window no smaller than it can be shown, with its title bar under the menu bar', async () => {
    kernel.put(sandbox());
    await page();

    grab(handle('w'), [16, 300], [990, 300]);
    grab(handle('n'), [16, 12], [16, -200]);

    // 288 wide at the least: the right edge stays at 900, so the left one stops at 612.
    expect(insets()).toEqual(['0px', '612px', '100px', '158px']);

    grab(handle('s'), [600, 542], [600, 0]);
    // 192 high at the least.
    expect(win('Terminal').style.bottom).toBe(`${700 - 192}px`);
  });

  it('moves a window by its title bar, keeping enough of it on the desktop to take hold of again', async () => {
    kernel.put(sandbox());
    await page();
    const bar = within(win('Terminal')).getByText('Terminal').closest('div')!;

    grab(bar, [400, 20], [450, 60]);
    expect(insets()).toEqual(['52px', '66px', '50px', '118px']);

    grab(bar, [400, 20], [-2000, -2000]);
    // Up to the menu bar, and off to the left all but 80 pixels of it.
    expect(win('Terminal').style.top).toBe('0px');
    expect(Number.parseFloat(win('Terminal').style.left) + 884).toBe(80);
  });

  it('puts a window back where it was after filling the screen with it', async () => {
    kernel.put(sandbox());
    await page();
    grab(handle('e'), [900, 300], [950, 300]);

    await press(within(win('Terminal')).getByRole('button', { name: 'Fill the screen with Terminal' }));
    expect(win('Terminal').querySelector('[data-resize]')).toBeNull();
    await press(within(win('Terminal')).getByRole('button', { name: 'Restore Terminal' }));

    expect(insets()).toEqual(['12px', '16px', '50px', '158px']);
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

