// The terminal: one per sandbox, holding as many shells as a person opens (PROTOCOL.md, Terminal WebSocket).
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);
// xterm draws on a canvas jsdom does not have: a stand-in takes what it is given and gives nothing back.
const focused = vi.hoisted(() => ({ count: 0, onKey: null as ((event: KeyboardEvent) => boolean) | null }));
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    options: Record<string, unknown> = {};
    parser = { registerOscHandler: () => ({ dispose() {} }) };
    loadAddon() {}
    open() {}
    reset() {}
    focus() { focused.count += 1; }
    dispose() {}
    write(_data: unknown, done?: () => void) { done?.(); }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) { focused.onKey = handler; }
    onData() { return { dispose() {} }; }
    onBinary() { return { dispose() {} }; }
    onResize() { return { dispose() {} }; }
    onTitleChange() { return { dispose() {} }; }
  },
}));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} } }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { TerminalPane, TerminalView } from '../windows/TerminalView';
import { SANDBOX_ID, kernel, press, proxy, reset, sandbox, settle, show } from './kernel';

class Socket extends EventTarget {
  static all: Socket[] = [];
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent: string[] = [];
  constructor(readonly url: string) {
    super();
    Socket.all.push(this);
  }
  send(data: string | ArrayBuffer) { if (typeof data === 'string') this.sent.push(data); }
  close() { this.readyState = 3; }
  get shell() { return new URL(this.url).searchParams.get('s'); }
  said(type: string) { return this.sent.map((each) => JSON.parse(each)).filter((each) => each.type === type); }
}

const last = () => Socket.all[Socket.all.length - 1];

async function connect(socket = last()) {
  await act(async () => {
    socket.readyState = 1;
    socket.dispatchEvent(new Event('open'));
    // The scrollback first, as the sandbox sends it.
    socket.dispatchEvent(new MessageEvent('message', { data: new ArrayBuffer(0) }));
  });
  await settle();
}

async function shells(ids: string[], socket = last()) {
  await act(async () => {
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'shells', ids }) }));
  });
}

async function open(view = <TerminalView entityId={SANDBOX_ID} />) {
  Socket.all = [];
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  kernel.put(sandbox());
  proxy();
  await show(view);
  await settle();
  await connect();
}

const strip = () => screen.getByRole('tablist', { name: 'Shells' });
const names = () => within(strip()).getAllByRole('tab').map((tab) => tab.textContent);

afterEach(reset);

describe('a sandbox’s terminal', () => {
  it('opens on its first shell, and lists every shell the sandbox says it has', async () => {
    await open();
    expect(last().shell).toBe('1');
    expect(names()).toEqual(['Shell 1']);

    await shells(['1', '3', '2']);

    expect(names()).toEqual(['Shell 1', 'Shell 2', 'Shell 3']);
    expect(within(strip()).getByRole('tab', { name: 'Shell 1' }).getAttribute('aria-selected')).toBe('true');
  });

  it('opens a new shell beside the others, and goes back to one', async () => {
    await open();
    await shells(['1', '2']);

    await press(screen.getByRole('button', { name: 'New shell' }));
    expect(last().shell).toBe('3');

    await connect();
    await shells(['1', '2', '3']);
    await press(within(strip()).getByRole('tab', { name: 'Shell 1' }));
    expect(last().shell).toBe('1');
  });

  it('ends the shell shown, for everyone, and shows the one beside it', async () => {
    await open();
    await shells(['1', '2']);
    const first = last();

    await press(screen.getByTitle('End Shell 1'));

    expect(first.said('close')).toEqual([{ type: 'close' }]);
    expect(last().shell).toBe('2');
    // Only the shell shown can be ended from here.
    expect(screen.queryByTitle('End Shell 1')).toBeNull();
  });

  it('takes the keyboard on a page of its own, and not on the sandbox’s desktop, where Tab must lead on', async () => {
    focused.count = 0;
    await open();
    expect(focused.count).toBeGreaterThan(0);
    reset();

    focused.count = 0;
    await open(<TerminalPane sandbox={sandbox()} embedded />);
    expect(focused.count).toBe(0);
    // A person who acts in it gives it the keyboard.
    await press(screen.getByRole('button', { name: 'New shell' }));
    await connect();
    expect(focused.count).toBeGreaterThan(0);
  });

  it('lets the keyboard out with F6, to its shells, as the terminal keeps Tab for the shell', async () => {
    await open(<TerminalPane sandbox={sandbox()} embedded />);
    await shells(['1', '2']);

    const f6 = new KeyboardEvent('keydown', { key: 'F6', cancelable: true });
    expect(focused.onKey!(f6)).toBe(false);
    expect(f6.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(within(strip()).getByRole('tab', { name: 'Shell 1' }));
    // Tab itself stays the shell's.
    expect(focused.onKey!(new KeyboardEvent('keydown', { key: 'Tab' }))).toBe(true);
  });

  it('ends the shell whose tab has the focus with the Delete key, as the tab list holds only tabs', async () => {
    await open();
    await shells(['1', '2']);
    const first = last();

    const tab = within(strip()).getByRole('tab', { name: 'Shell 1' });
    expect(tab.getAttribute('aria-keyshortcuts')).toBe('Delete');
    // A tab list holds tabs: the only button beside them adds a shell.
    expect(within(strip()).queryAllByRole('button')).toEqual([]);
    await act(async () => { fireEvent.keyDown(tab, { key: 'Delete' }); });
    await settle();

    expect(first.said('close')).toEqual([{ type: 'close' }]);
    expect(last().shell).toBe('2');
  });

  it('opens a fresh shell when the last one is ended', async () => {
    await open();
    await shells(['1']);

    await press(screen.getByTitle('End Shell 1'));

    expect(last().shell).toBe('2');
  });

  it('opens no second terminal window', async () => {
    await open();

    expect(screen.queryByRole('button', { name: 'New terminal' })).toBeNull();
  });
});

describe('a terminal inside the sandbox’s page', () => {
  it('leaves the sandbox’s name and its own bar to the desktop’s window, which names it and opens it on its own', async () => {
    await open(<TerminalPane sandbox={sandbox()} embedded />);

    expect(screen.queryByRole('link', { name: /scratch/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open in a new window' })).toBeNull();
    expect(screen.getByRole('tablist', { name: 'Shells' })).toBeTruthy();
  });
});
