import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import { BrowserView } from '../windows/BrowserView';
import { SANDBOX_ID, button, kernel, proxy, reset, router, sandbox, settle, show } from './kernel';

// --- the sandbox's end of the window's socket ------------------------------------

class Socket extends EventTarget {
  static last: Socket | null = null;
  readyState = 0;
  binaryType = 'blob';
  bufferedAmount = 0;
  sent: string[] = [];
  /** The pieces of files the window sent, as text. */
  pieces: string[] = [];

  constructor(readonly url: string, readonly protocols: string[]) {
    super();
    Socket.last = this;
  }

  send(data: string | ArrayBuffer) {
    if (typeof data === 'string') this.sent.push(data);
    else this.pieces.push(new TextDecoder().decode(data));
  }
  close() { this.readyState = 3; }

  /** Everything the window sent that is not an ack, oldest first. */
  get said(): Record<string, unknown>[] {
    return this.sent.map((each) => JSON.parse(each) as Record<string, unknown>).filter((each) => each.type !== 'ack');
  }

  of(type: string) { return this.said.filter((each) => each.type === type); }
  get acks() { return this.sent.filter((each) => each === '{"type":"ack"}').length; }
  clear() { this.sent.length = 0; }
}

/** A binary frame: the page's size in CSS px, a sequence number, and a picture. */
function frame(width: number, height: number, seq: number): ArrayBuffer {
  const bytes = new Uint8Array(15);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, 1);
  view.setUint16(4, width);
  view.setUint16(6, height);
  view.setUint32(8, seq);
  bytes.set([0xff, 0xd8, 0xff], 12);
  return bytes.buffer;
}

/** The sandbox says something to the window. */
async function hear(socket: Socket, message: object | ArrayBuffer) {
  await act(async () => {
    socket.dispatchEvent(new MessageEvent('message', { data: message instanceof ArrayBuffer ? message : JSON.stringify(message) }));
  });
  await settle();
}

// --- what jsdom has not got --------------------------------------------------------

let frames: FrameRequestCallback[] = [];
let drawImage = vi.fn();
let clock = 0;

/** Lets one frame of the screen pass, `ms` later. */
async function tick(ms = 16) {
  clock += ms;
  const due = frames;
  frames = [];
  await act(async () => { due.forEach((run) => run(clock)); });
}

function world({ width = 1000, height = 600 } = {}) {
  frames = [];
  clock = 1000;
  drawImage = vi.fn();
  Socket.last = null;
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => { delete frames[handle - 1]; });
  vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1280, height: 720, close: vi.fn() })));
  vi.spyOn(performance, 'now').mockImplementation(() => clock);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
  // The page area's size, which jsdom does not lay out.
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(height);
}

/**
 * A browser window, open on a running sandbox, its socket connected. `v` is the protocol the sandbox speaks;
 * `keep` leaves what the window said as it opened to be read.
 */
async function openWindow({ v = 2, search = '', keep = false, upload = 1024 } = {}): Promise<Socket> {
  world();
  kernel.put(sandbox());
  proxy();
  router.search = search;
  await show(<BrowserView entityId={SANDBOX_ID} />);
  await settle();
  const socket = Socket.last!;
  await act(async () => {
    socket.readyState = 1;
    socket.dispatchEvent(new Event('open'));
  });
  if (v >= 2) await hear(socket, { type: 'hello', v, dpr: 1, fps: 30, upload });
  if (!keep) socket.clear();
  return socket;
}

const pad = () => screen.getByLabelText('The page in the sandbox’s browser') as HTMLTextAreaElement;
const address = () => screen.getByRole('textbox', { name: 'Address' }) as HTMLInputElement;
const NAV = { type: 'nav', url: 'http://localhost:3000/', title: 'My app', canGoBack: false, canGoForward: false, loading: false };

afterEach(reset);

describe('a browser window’s connection', () => {
  it('asks for binary frames, at this screen’s density and this window’s size, on the address it was opened for', async () => {
    // A sandbox has one browser: a window that names another (`s`) still opens that one.
    const socket = await openWindow({ search: '?s=7&url=localhost:5173', keep: true });

    const asked = new URL(socket.url);
    expect(asked.origin).toBe('wss://browser-sbx000000001.sbx.example');
    expect(Object.fromEntries(asked.searchParams)).toEqual({ s: '1', v: '2', dpr: '1', url: 'http://localhost:5173', w: '1000', h: '600' });
    // A window that exists is as large as its last viewer left it: this one says its own size.
    expect(socket.of('resize')).toEqual([{ type: 'resize', width: 1000, height: 600 }]);
  });

  it('says the browser is starting until its first picture arrives', async () => {
    const socket = await openWindow();
    expect(screen.getByRole('status').textContent).toContain('Starting the browser…');

    await hear(socket, frame(1000, 600, 1));

    expect(screen.queryByText('Starting the browser…')).toBeNull();
  });
});

describe('the page’s picture', () => {
  it('is drawn as it arrives and acknowledged, so the sandbox sends the next', async () => {
    const socket = await openWindow();

    await hear(socket, frame(1000, 600, 1));

    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(socket.acks).toBe(1);
    // The picture is as large on this page as the page is there, however many pixels it has.
    const canvas = document.querySelector('canvas')!;
    expect(canvas.style.width).toBe('1000px');
    expect(canvas.style.height).toBe('600px');
    expect(canvas.width).toBe(1280);
  });

  it('is read from base64 when the sandbox is one from before binary frames', async () => {
    const socket = await openWindow({ v: 0 });

    await hear(socket, { type: 'frame', data: btoa('\xff\xd8'), metadata: { deviceWidth: 800, deviceHeight: 500 } });

    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(socket.acks).toBe(1);
    expect(document.querySelector('canvas')!.style.width).toBe('800px');
  });

  it('is acknowledged even when it cannot be drawn: the next one is sent only after that', async () => {
    const socket = await openWindow();
    vi.mocked(createImageBitmap).mockRejectedValueOnce(new Error('not a picture'));

    await hear(socket, frame(1000, 600, 1));

    expect(drawImage).not.toHaveBeenCalled();
    expect(socket.acks).toBe(1);
  });

  it('is never drawn over by an older one that took longer to decode', async () => {
    const socket = await openWindow();
    const decoded: ((bitmap: unknown) => void)[] = [];
    vi.mocked(createImageBitmap).mockImplementation(() => new Promise((resolve) => { decoded.push(resolve as never); }));

    await hear(socket, frame(1000, 600, 1));
    await hear(socket, frame(1000, 600, 2));
    await act(async () => { decoded[1]({ width: 2, height: 2, close: vi.fn() }); });
    await act(async () => { decoded[0]({ width: 1, height: 1, close: vi.fn() }); });
    await settle();

    expect(drawImage).toHaveBeenCalledTimes(1);
    expect(drawImage.mock.calls[0][0]).toMatchObject({ width: 2 });
    expect(socket.acks).toBe(2);
  });

  it('follows the window’s size one step at a time: the next size is sent when the last one shows', async () => {
    let resized: () => void = () => undefined;
    world();
    vi.stubGlobal('ResizeObserver', class { constructor(run: () => void) { resized = run; } observe() {} disconnect() {} });
    vi.useFakeTimers();
    kernel.put(sandbox());
    proxy();
    await show(<BrowserView entityId={SANDBOX_ID} />);
    await settle();
    const socket = Socket.last!;
    await act(async () => { socket.readyState = 1; socket.dispatchEvent(new Event('open')); });
    await hear(socket, frame(1000, 600, 1));
    socket.clear();

    const size = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get');
    for (const width of [900, 800, 700]) {
      size.mockReturnValue(width);
      resized();
      clock += 100;
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    }
    // The first size went; the others wait for it to show.
    expect(socket.of('resize')).toEqual([{ type: 'resize', width: 900, height: 600 }]);

    await hear(socket, frame(900, 600, 2));
    expect(socket.of('resize')).toEqual([{ type: 'resize', width: 900, height: 600 }, { type: 'resize', width: 700, height: 600 }]);
  });
});

describe('where the page is', () => {
  it('is shown in the address bar and the tab’s title, with where it can go from here', async () => {
    const socket = await openWindow();
    expect((button('Back') as HTMLButtonElement).disabled).toBe(true);

    await hear(socket, { ...NAV, canGoBack: true });

    expect(address().value).toBe('http://localhost:3000/');
    expect(document.title).toBe('My app · scratch');
    expect((button('Back') as HTMLButtonElement).disabled).toBe(false);
    expect((button('Forward') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button('Back'));
    expect(socket.of('back')).toHaveLength(1);
  });

  it('keeps the address just asked for in the bar until the page has gone there', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);

    fireEvent.change(address(), { target: { value: 'example.com/docs' } });
    fireEvent.submit(address().closest('form')!);
    await settle();

    expect(socket.of('navigate')).toEqual([{ type: 'navigate', url: 'http://example.com/docs' }]);
    expect(address().value).toBe('http://example.com/docs');
    // Its keys are the page's again.
    expect(document.activeElement).toBe(pad());

    // Loading has begun, and the page is still the old one.
    await hear(socket, { ...NAV, loading: true });
    expect(address().value).toBe('http://example.com/docs');

    await hear(socket, { ...NAV, url: 'https://example.com/docs/', loading: true });
    expect(address().value).toBe('https://example.com/docs/');
  });

  it('goes back to the page’s own address when the page went nowhere', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);
    fireEvent.change(address(), { target: { value: 'localhost:9/file.zip' } });
    fireEvent.submit(address().closest('form')!);
    await hear(socket, { ...NAV, loading: true });

    await hear(socket, NAV);

    expect(address().value).toBe('http://localhost:3000/');
  });

  it('offers to stop a page that is loading, and shows that it is', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);
    expect(screen.queryByRole('progressbar')).toBeNull();
    fireEvent.click(button('Reload'));
    expect(socket.of('reload')).toHaveLength(1);

    await hear(socket, { ...NAV, loading: true });

    expect(document.contains(screen.getByRole('progressbar', { name: 'The page is loading' }))).toBe(true);
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
    fireEvent.click(button('Stop loading'));
    expect(socket.of('stop')).toHaveLength(1);
  });
});

describe('the keyboard', () => {
  it('sends a key to the page as this computer reported it, and keeps it from this page', async () => {
    const socket = await openWindow();

    const kept = !fireEvent.keyDown(pad(), { key: 'é', code: 'Digit2', keyCode: 50 });
    fireEvent.keyUp(pad(), { key: 'é', code: 'Digit2', keyCode: 50 });

    expect(kept).toBe(true);
    expect(socket.of('key')).toEqual([
      { type: 'key', kind: 'down', key: 'é', code: 'Digit2', keyCode: 50, location: 0, mods: 0, text: 'é' },
      { type: 'key', kind: 'up', key: 'é', code: 'Digit2', keyCode: 50, location: 0, mods: 0 },
    ]);
  });

  it('sends Tab to the page too, and leaves the page for the address with Ctrl+L', async () => {
    const socket = await openWindow();
    pad().focus();

    fireEvent.keyDown(pad(), { key: 'Tab', code: 'Tab', keyCode: 9 });
    expect(socket.of('key')).toHaveLength(1);
    expect(document.activeElement).toBe(pad());

    fireEvent.keyDown(pad(), { key: 'l', code: 'KeyL', keyCode: 76, ctrlKey: true });
    expect(document.activeElement).toBe(address());
    expect(socket.of('key')).toHaveLength(1);
  });

  it('reloads and goes back by the keys a browser has for them', async () => {
    const socket = await openWindow();
    await hear(socket, { ...NAV, canGoBack: true });

    fireEvent.keyDown(pad(), { key: 'F5', code: 'F5', keyCode: 116 });
    fireEvent.keyDown(pad(), { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, altKey: true });
    // Nowhere to go forward to: nothing is sent.
    fireEvent.keyDown(pad(), { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, altKey: true });

    expect(socket.said.map((each) => each.type)).toEqual(['reload', 'back']);
  });

  it('lets go of everything held when the keyboard goes elsewhere', async () => {
    const socket = await openWindow();
    pad().focus();
    socket.clear();

    fireEvent.blur(pad());
    expect(socket.said).toEqual([{ type: 'release' }]);

    fireEvent.blur(window);
    expect(socket.of('release')).toHaveLength(2);
  });

  it('shows that the page has the keyboard when it got it from the keyboard, not from a click', async () => {
    await openWindow();

    act(() => pad().focus());
    expect(pad().className).toContain('outline-accent');

    fireEvent.mouseDown(pad(), { button: 0, clientX: 10, clientY: 10 });
    expect(pad().className).not.toContain('outline-accent');
    expect(document.activeElement).toBe(pad());
  });
});

describe('the clipboard', () => {
  const clipboard = (given: object) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: given });
  afterEach(() => { delete (navigator as { clipboard?: unknown }).clipboard; });

  it('pastes this computer’s text into the page, from the paste the browser makes', async () => {
    const socket = await openWindow();

    // The key is left to the browser, whose paste carries the text.
    expect(fireEvent.keyDown(pad(), { key: 'v', code: 'KeyV', keyCode: 86, ctrlKey: true })).toBe(true);
    fireEvent.paste(pad(), { clipboardData: { getData: () => 'from here' } });

    expect(socket.said).toEqual([{ type: 'text', value: 'from here' }]);
  });

  it('copies what the page has selected onto this computer’s clipboard', async () => {
    const writeText = vi.fn(async () => undefined);
    clipboard({ writeText });
    const socket = await openWindow();

    fireEvent.keyDown(pad(), { key: 'c', code: 'KeyC', keyCode: 67, ctrlKey: true });
    expect(socket.said).toEqual([{ type: 'copy' }]);
    await hear(socket, { type: 'clipboard', text: 'from there' });

    expect(writeText).toHaveBeenCalledWith('from there');
    expect(socket.of('key')).toEqual([]);
  });

  it('begins the write with the key press, for a browser that lets a page write only then', async () => {
    const written: { 'text/plain': Promise<Blob> }[] = [];
    vi.stubGlobal('ClipboardItem', class { constructor(readonly parts: { 'text/plain': Promise<Blob> }) { written.push(parts); } });
    const write = vi.fn(async (items: { parts: { 'text/plain': Promise<Blob> } }[]) => { await items[0].parts['text/plain']; });
    clipboard({ write, writeText: vi.fn() });
    const socket = await openWindow();

    fireEvent.keyDown(pad(), { key: 'x', code: 'KeyX', keyCode: 88, ctrlKey: true });
    expect(socket.said).toEqual([{ type: 'cut' }]);
    expect(write).toHaveBeenCalledTimes(1);
    await hear(socket, { type: 'clipboard', text: 'cut out' });

    expect(await (await written[0]['text/plain']).text()).toBe('cut out');
    expect(navigator.clipboard.writeText).not.toHaveBeenCalled();
  });

  it('gives Ctrl+C to the page as a key when nothing was selected: a terminal’s interrupt', async () => {
    const writeText = vi.fn(async () => undefined);
    clipboard({ writeText });
    const socket = await openWindow();

    fireEvent.keyDown(pad(), { key: 'c', code: 'KeyC', keyCode: 67, ctrlKey: true });
    await hear(socket, { type: 'clipboard', text: '' });

    expect(writeText).not.toHaveBeenCalled();
    expect(socket.of('key').map(({ kind, key, mods }) => ({ kind, key, mods }))).toEqual([
      { kind: 'down', key: 'c', mods: 2 }, { kind: 'up', key: 'c', mods: 2 },
    ]);
  });
});

describe('text that comes from no key', () => {
  it('shows an input method’s text in the page as it is composed, and types what it settles on', async () => {
    const socket = await openWindow();
    const field = pad();

    // The keys are the input method's: the page is told of none.
    expect(fireEvent.keyDown(field, { key: 'Process', code: 'KeyN', keyCode: 229, isComposing: true })).toBe(true);
    fireEvent.compositionStart(field);
    fireEvent.input(field, { target: { value: 'にほ' } });
    fireEvent.compositionEnd(field, { data: '日本' });

    expect(socket.said).toEqual([
      { type: 'compose', text: 'にほ', start: 2, end: 2 },
      { type: 'insert', text: '日本' },
    ]);
    expect(field.value).toBe('');
  });

  it('takes a composition that was given up out of the page', async () => {
    const socket = await openWindow();
    fireEvent.compositionStart(pad());
    fireEvent.input(pad(), { target: { value: 'に' } });
    socket.clear();

    fireEvent.compositionEnd(pad(), { data: '' });

    expect(socket.said).toEqual([{ type: 'compose', text: '', start: 0, end: 0 }]);
  });

  it('types what a dead key, a picker or an on-screen keyboard put in the field', async () => {
    const socket = await openWindow();

    fireEvent.input(pad(), { target: { value: 'ê' }, data: 'ê', inputType: 'insertText' });

    expect(socket.said).toEqual([{ type: 'insert', text: 'ê' }]);
    expect(pad().value).toBe('');
  });

  it('makes a key press of an on-screen keyboard’s Backspace', async () => {
    const socket = await openWindow();

    const kept = !pad().dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true, bubbles: true }));

    expect(kept).toBe(true);
    expect(socket.of('key').map(({ kind, key }) => ({ kind, key }))).toEqual([{ kind: 'down', key: 'Backspace' }, { kind: 'up', key: 'Backspace' }]);
  });

  it('pastes it, for a sandbox from before it could be typed', async () => {
    const socket = await openWindow({ v: 0 });
    fireEvent.compositionStart(pad());
    fireEvent.input(pad(), { target: { value: 'にほ' } });
    fireEvent.compositionEnd(pad(), { data: '日本' });

    expect(socket.said).toEqual([{ type: 'text', value: '日本' }]);
  });
});

describe('the mouse', () => {
  it('tells the page where the pointer has got to once a frame, not of every move', async () => {
    const socket = await openWindow();
    socket.clear();

    fireEvent.mouseMove(pad(), { clientX: 10, clientY: 10 });
    fireEvent.mouseMove(pad(), { clientX: 30, clientY: 20 });
    fireEvent.mouseMove(pad(), { clientX: 50, clientY: 40, shiftKey: true });
    expect(socket.said).toEqual([]);
    await tick();

    expect(socket.said).toEqual([{ type: 'mouse', kind: 'move', x: 50, y: 40, mods: 8 }]);
  });

  it('sends a press with the browser’s own click count, and what was owed before it', async () => {
    const socket = await openWindow();
    socket.clear();

    fireEvent.mouseMove(pad(), { clientX: 10, clientY: 10 });
    const kept = !fireEvent.mouseDown(pad(), { button: 0, clientX: 12, clientY: 14, detail: 2 });
    fireEvent.mouseUp(window, { button: 0, clientX: 12, clientY: 14 });

    expect(kept).toBe(true);
    expect(socket.said).toEqual([
      { type: 'mouse', kind: 'move', x: 10, y: 10, mods: 0 },
      { type: 'mouse', kind: 'down', x: 12, y: 14, mods: 0, button: 'left', clickCount: 2 },
      { type: 'mouse', kind: 'up', x: 12, y: 14, mods: 0, button: 'left', clickCount: 2 },
    ]);
    expect(document.activeElement).toBe(pad());
  });

  it('follows a drag off the page, and always sends its release', async () => {
    const socket = await openWindow();
    fireEvent.mouseDown(pad(), { button: 0, clientX: 100, clientY: 100, detail: 1 });
    socket.clear();

    fireEvent.mouseMove(document.body, { clientX: 5000, clientY: 300 });
    await tick();
    fireEvent.mouseUp(document.body, { button: 0, clientX: 5000, clientY: 300 });

    // Off the picture is its nearest edge.
    expect(socket.said).toEqual([
      { type: 'mouse', kind: 'move', x: 1280, y: 300, mods: 0 },
      { type: 'mouse', kind: 'up', x: 1280, y: 300, mods: 0, button: 'left', clickCount: 1 },
    ]);
  });

  it('says when the pointer leaves the page, so nothing stays hovered', async () => {
    const socket = await openWindow();
    fireEvent.mouseMove(pad(), { clientX: 10, clientY: 10 });
    socket.clear();

    fireEvent.mouseLeave(pad());
    await tick();

    expect(socket.said).toEqual([{ type: 'mouse', kind: 'leave' }]);
  });

  it('uses a mouse’s own back button for the page’s history', async () => {
    const socket = await openWindow();
    await hear(socket, { ...NAV, canGoBack: true });
    socket.clear();

    fireEvent.mouseDown(pad(), { button: 3, clientX: 10, clientY: 10 });

    expect(socket.said).toEqual([{ type: 'back' }]);
  });

  it('shows the cursor the page asks for', async () => {
    const socket = await openWindow();

    await hear(socket, { type: 'cursor', value: 'pointer' });
    expect(pad().style.cursor).toBe('pointer');

    await hear(socket, { type: 'cursor', value: 'url(x), auto' });
    expect(pad().style.cursor).toBe('default');
  });
});

describe('the wheel', () => {
  it('eases a mouse wheel’s notch into the page over a few frames', async () => {
    const socket = await openWindow();
    socket.clear();

    const kept = !fireEvent.wheel(pad(), { deltaY: 100, clientX: 200, clientY: 150 });
    expect(kept).toBe(true);
    await tick();
    // The page is told where the pointer is first: the wheel turns what is under it.
    expect(socket.said[0]).toEqual({ type: 'mouse', kind: 'move', x: 200, y: 150, mods: 0 });
    const first = socket.of('wheel');
    expect(first).toHaveLength(1);
    expect(first[0].dy).toBeLessThan(70);
    for (let frame = 0; frame < 12; frame += 1) await tick();

    const turned = socket.of('wheel').reduce((sum, each) => sum + (each.dy as number), 0);
    expect(turned).toBeCloseTo(100, 0);
    expect(socket.of('wheel').length).toBeGreaterThan(3);
    expect(socket.of('mouse')).toHaveLength(1);
  });

  it('passes a trackpad’s turns on as they are, summed by the frame, and a pinch as a zoom', async () => {
    const socket = await openWindow();
    fireEvent.mouseMove(pad(), { clientX: 200, clientY: 150 });
    await tick();
    socket.clear();

    fireEvent.wheel(pad(), { deltaY: 4, deltaX: 1, clientX: 200, clientY: 150 });
    fireEvent.wheel(pad(), { deltaY: 6, clientX: 200, clientY: 150 });
    await tick();
    expect(socket.said).toEqual([{ type: 'wheel', dx: 1, dy: 10, ctrl: false, mods: 0 }]);

    fireEvent.wheel(pad(), { deltaY: -120, ctrlKey: true, clientX: 200, clientY: 150 });
    await tick();
    expect(socket.said[1]).toEqual({ type: 'wheel', dx: 0, dy: -120, ctrl: true, mods: 2 });
  });
});

describe('a finger', () => {
  const touch = (clientX: number, clientY: number) => ({ pointerType: 'touch', isPrimary: true, pointerId: 3, clientX, clientY });

  it('clicks where it taps, and gives the page the keyboard', async () => {
    const socket = await openWindow();
    socket.clear();

    const kept = !fireEvent.pointerDown(pad(), touch(300, 200));
    fireEvent.pointerUp(pad(), touch(301, 200));

    // No mouse is made up from the touch by the browser.
    expect(kept).toBe(true);
    expect(socket.said).toEqual([
      { type: 'mouse', kind: 'move', x: 300, y: 200, mods: 0 },
      { type: 'mouse', kind: 'down', x: 301, y: 200, mods: 0, button: 'left', clickCount: 1 },
      { type: 'mouse', kind: 'up', x: 301, y: 200, mods: 0, button: 'left', clickCount: 1 },
    ]);
    expect(document.activeElement).toBe(pad());
  });

  it('moves the page with it, and leaves it moving after a flick', async () => {
    const socket = await openWindow();
    fireEvent.pointerDown(pad(), touch(300, 400));
    await tick();
    socket.clear();

    fireEvent.pointerMove(pad(), touch(300, 340));
    await tick();
    fireEvent.pointerMove(pad(), touch(300, 280));
    await tick();
    expect(socket.said).toEqual([
      { type: 'wheel', dx: 0, dy: 60, ctrl: false, mods: 0 },
      { type: 'wheel', dx: 0, dy: 60, ctrl: false, mods: 0 },
    ]);

    fireEvent.pointerUp(pad(), touch(300, 280));
    for (let frame = 0; frame < 5; frame += 1) await tick();
    // No click, and the page goes on the way it was going.
    expect(socket.of('mouse')).toEqual([]);
    expect(socket.of('wheel').length).toBeGreaterThan(4);
    expect(socket.of('wheel').every((each) => (each.dy as number) > 0)).toBe(true);

    // A finger put down again stops it.
    fireEvent.pointerDown(pad(), touch(300, 300));
    await tick();
    const count = socket.of('wheel').length;
    await tick();
    expect(socket.of('wheel')).toHaveLength(count);
  });

  it('right-clicks where it presses and holds', async () => {
    const socket = await openWindow();
    vi.useFakeTimers();
    socket.clear();

    fireEvent.pointerDown(pad(), touch(300, 200));
    await act(async () => { await vi.advanceTimersByTimeAsync(600); });
    fireEvent.pointerUp(pad(), touch(300, 200));

    expect(socket.of('mouse').map(({ kind, button }) => ({ kind, button }))).toEqual([
      { kind: 'move', button: undefined }, { kind: 'down', button: 'right' }, { kind: 'up', button: 'right' },
    ]);
  });
});

describe('a right-click the page has no menu for', () => {
  const rightClick = async (socket: Socket, said: object) => {
    fireEvent.mouseDown(pad(), { button: 2, clientX: 120, clientY: 80, detail: 1 });
    fireEvent.mouseUp(window, { button: 2, clientX: 120, clientY: 80 });
    await hear(socket, { type: 'menu', link: '', selection: false, editable: false, ...said });
    socket.clear();
  };
  const items = () => within(screen.getByRole('menu')).getAllByRole('menuitem').map((item) => item.textContent);

  it('opens the browser’s menu where the pointer is', async () => {
    const socket = await openWindow();
    await hear(socket, { ...NAV, canGoBack: true });

    await rightClick(socket, {});

    expect(items()).toEqual(['Back', 'Forward', 'Reload']);
    expect((screen.getByRole('menuitem', { name: 'Forward' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Back' }));
    expect(socket.said).toEqual([{ type: 'back' }]);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(pad());
  });

  it('offers what can be done with a selection, a field and a link', async () => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { readText: vi.fn(async () => 'from here'), writeText: vi.fn(async () => undefined) } });
    const socket = await openWindow();

    await rightClick(socket, { link: 'http://localhost:3000/docs', selection: true, editable: true });
    expect(items()).toEqual(['Back', 'Forward', 'Reload', 'Cut', 'Copy', 'Paste', 'Open link in a new tab', 'Copy link address']);

    fireEvent.click(screen.getByRole('menuitem', { name: 'Paste' }));
    await settle();
    expect(socket.said).toEqual([{ type: 'text', value: 'from here' }]);

    await rightClick(socket, { link: 'http://localhost:3000/docs' });
    expect(items()).toEqual(['Back', 'Forward', 'Reload', 'Open link in a new tab', 'Copy link address']);
    socket.clear();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open link in a new tab' }));
    expect(socket.said).toEqual([{ type: 'tab_open', url: 'http://localhost:3000/docs' }]);
    expect(kernel.host.open).not.toHaveBeenCalled();

    await rightClick(socket, { link: 'http://localhost:3000/docs' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Copy link address' }));
    await settle();
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('http://localhost:3000/docs');
    delete (navigator as { clipboard?: unknown }).clipboard;
  });

  it('closes with Escape, and is not opened for a right-click someone else made', async () => {
    const socket = await openWindow();
    await rightClick(socket, {});

    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();

    // Another viewer of the same page right-clicked: every window is told, and only theirs opens a menu.
    await hear(socket, { type: 'menu', link: '', selection: false, editable: false });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('a drop-down of the page’s', () => {
  const LIST = {
    type: 'select', id: 3, x: 20, y: 20, width: 200, height: 40, selected: 0,
    options: [
      { label: 'apple', disabled: false, group: '' },
      { label: 'banana', disabled: false, group: '' },
      { label: 'cherry', disabled: true, group: '' },
      { label: 'date', disabled: false, group: 'Dried' },
    ],
  };

  it('is drawn over the page, and the option chosen goes back', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);

    await hear(socket, LIST);

    const list = screen.getByRole('listbox');
    expect(within(list).getAllByRole('option').map((each) => each.textContent)).toEqual(['apple', 'banana', 'cherry', 'date']);
    expect(screen.getByRole('option', { name: 'apple' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('option', { name: 'cherry' }).getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(screen.getByRole('option', { name: 'cherry' }));       // a disabled one cannot be chosen
    expect(socket.of('select')).toEqual([]);
    fireEvent.click(screen.getByRole('option', { name: 'banana' }));
    expect(socket.of('select')).toEqual([{ type: 'select', id: 3, index: 1 }]);
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.activeElement).toBe(pad());
  });

  it('is chosen from with the keyboard, skipping what is disabled', async () => {
    const socket = await openWindow();
    await hear(socket, LIST);
    const list = screen.getByRole('listbox');

    fireEvent.keyDown(list, { key: 'ArrowDown' });
    fireEvent.keyDown(list, { key: 'ArrowDown' });                           // past cherry
    fireEvent.keyDown(list, { key: 'Enter' });

    expect(socket.of('select')).toEqual([{ type: 'select', id: 3, index: 3 }]);
  });

  it('answers with no option when it is dismissed, and closes when the sandbox says so', async () => {
    const socket = await openWindow();
    await hear(socket, LIST);
    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    expect(socket.of('select')).toEqual([{ type: 'select', id: 3 }]);
    expect(screen.queryByRole('listbox')).toBeNull();

    socket.clear();
    await hear(socket, { ...LIST, id: 4 });
    fireEvent.pointerDown(pad());                                           // a press away from it
    expect(socket.of('select')).toEqual([{ type: 'select', id: 4 }]);

    socket.clear();
    await hear(socket, { ...LIST, id: 5 });
    await hear(socket, { type: 'select', id: 5, closed: true });            // the page went elsewhere
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(socket.of('select')).toEqual([]);
  });
});

describe('a dialog of the page’s', () => {
  it('is asked in the window, and the answer sent back', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);

    await hear(socket, { type: 'dialog', id: 4, kind: 'confirm', message: 'Delete everything?', value: '' });

    const asked = screen.getByRole('alertdialog', { name: 'localhost:3000 says' });
    expect(asked.textContent).toContain('Delete everything?');
    expect(document.activeElement).toBe(button('OK', asked));
    fireEvent.click(button('Cancel', asked));
    expect(socket.of('dialog')).toEqual([{ type: 'dialog', id: 4, accept: false }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(pad());
  });

  it('takes a prompt’s answer, starting from what the page suggests', async () => {
    const socket = await openWindow();

    await hear(socket, { type: 'dialog', id: 5, kind: 'prompt', message: 'Your name?', value: 'Ada' });

    const asked = screen.getByRole('alertdialog', { name: 'This page says' });
    const answer = within(asked).getByRole('textbox', { name: 'Your answer' }) as HTMLInputElement;
    expect(document.activeElement).toBe(answer);
    expect(answer.value).toBe('Ada');
    fireEvent.change(answer, { target: { value: 'Grace' } });
    fireEvent.submit(answer.form!);
    expect(socket.of('dialog')).toEqual([{ type: 'dialog', id: 5, accept: true, text: 'Grace' }]);
  });

  it('has one answer for an alert, and Escape gives it', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'dialog', id: 6, kind: 'alert', message: 'Saved.', value: '' });
    const asked = screen.getByRole('alertdialog');
    expect(within(asked).queryByRole('button', { name: 'Cancel' })).toBeNull();

    fireEvent.keyDown(asked, { key: 'Escape' });

    expect(socket.of('dialog')).toEqual([{ type: 'dialog', id: 6, accept: true }]);
  });

  it('asks whether to leave a page that asks not to be left', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'dialog', id: 7, kind: 'beforeunload', message: '', value: '' });

    const asked = screen.getByRole('alertdialog', { name: 'Leave this page?' });
    fireEvent.click(button('Stay', asked));

    expect(socket.of('dialog')).toEqual([{ type: 'dialog', id: 7, accept: false }]);
  });

  it('goes when someone else has answered it', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'dialog', id: 8, kind: 'alert', message: 'Hello', value: '' });

    await hear(socket, { type: 'dialog', id: 8, closed: true });

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(socket.of('dialog')).toEqual([]);
  });
});

describe('a file the page asks for', () => {
  const ASK = { type: 'file', id: 3, multiple: false, accept: '.csv' };
  const fileField = (within_: HTMLElement) => within_.querySelector('input[type=file]') as HTMLInputElement;
  /** Lets the pieces of a file be read and sent. */
  const sent = async () => { for (let turn = 0; turn < 5; turn += 1) await settle(); };
  /** What the window says of the file, under the page. */
  const noted = () => screen.getAllByRole('status').map((each) => each.textContent).join(' / ');

  it('is chosen on this computer and sent to the page: its name and size, then its bytes', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);

    await hear(socket, ASK);

    const asked = screen.getByRole('alertdialog', { name: 'localhost:3000 asks for a file' });
    expect(fileField(asked).accept).toBe('.csv');
    expect(fileField(asked).multiple).toBe(false);
    expect(document.activeElement).toBe(button('Choose a file…', asked));
    fireEvent.change(fileField(asked), { target: { files: [new File(['a,b\n1,2\n'], 'report.csv')] } });
    await sent();

    expect(socket.of('files')).toEqual([{ type: 'files', id: 3, files: [{ name: 'report.csv', size: 8 }] }]);
    expect(socket.pieces.join('')).toBe('a,b\n1,2\n');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(pad());
    // It is said to be on its way until the sandbox says the page has it.
    expect(noted()).toContain('Giving report.csv to the page…');
    await tick(20_000);
    expect(noted()).toContain('Giving report.csv to the page…');
    await hear(socket, { type: 'upload', id: 3, state: 'done' });
    expect(noted()).toContain('report.csv was given to the page.');
  });

  it('takes several files where the page’s field does, one after another', async () => {
    const socket = await openWindow();

    await hear(socket, { ...ASK, multiple: true, accept: '' });

    const asked = screen.getByRole('alertdialog', { name: 'This page asks for files' });
    expect(fileField(asked).multiple).toBe(true);
    expect(fileField(asked).accept).toBe('');
    fireEvent.change(fileField(asked), { target: { files: [new File(['one'], 'a.txt'), new File([], 'empty.txt'), new File(['three'], 'c.txt')] } });
    await sent();

    expect(socket.of('files')).toEqual([{
      type: 'files', id: 3, files: [{ name: 'a.txt', size: 3 }, { name: 'empty.txt', size: 0 }, { name: 'c.txt', size: 5 }],
    }]);
    expect(socket.pieces).toEqual(['one', 'three']);
    await hear(socket, { type: 'upload', id: 3, state: 'done' });
    expect(noted()).toContain('3 files were given to the page.');
  });

  it('opens this computer’s file dialog at once when the click on the page was a moment ago', async () => {
    const socket = await openWindow();
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { userActivation: { isActive: true } }));

    await hear(socket, ASK);

    expect(opened).toHaveBeenCalledTimes(1);
    // Closed without a file: the answer a browser's own dialog gives.
    fireEvent(fileField(screen.getByRole('alertdialog')), new Event('cancel'));
    expect(socket.of('files')).toEqual([{ type: 'files', id: 3, files: [] }]);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('gives the page no file when the person chooses none', async () => {
    const socket = await openWindow();
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});

    await hear(socket, ASK);
    expect(opened).not.toHaveBeenCalled();
    fireEvent.click(button('Choose a file…', screen.getByRole('alertdialog')));
    expect(opened).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Cancel', screen.getByRole('alertdialog')));
    expect(socket.of('files')).toEqual([{ type: 'files', id: 3, files: [] }]);

    await hear(socket, { ...ASK, id: 4 });
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    expect(socket.of('files')[1]).toEqual({ type: 'files', id: 4, files: [] });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(socket.pieces).toEqual([]);
  });

  it('is asked no longer once someone else has answered', async () => {
    const socket = await openWindow();
    await hear(socket, ASK);

    await hear(socket, { type: 'file', id: 2, closed: true });
    expect(screen.queryByRole('alertdialog')).not.toBeNull();
    await hear(socket, { type: 'file', id: 3, closed: true });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(socket.of('files')).toEqual([]);
  });

  it('says so when the files are more than the sandbox takes, or did not reach the page', async () => {
    const socket = await openWindow({ upload: 4 * 1024 * 1024 });

    await hear(socket, ASK);
    fireEvent.change(fileField(screen.getByRole('alertdialog')), { target: { files: [new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'film.mov')] } });
    await sent();
    expect(socket.of('files')).toEqual([{ type: 'files', id: 3, files: [] }]);
    expect(socket.pieces).toEqual([]);
    expect(noted()).toContain('film.mov is more than the 4 MB the sandbox takes at once.');

    await hear(socket, { ...ASK, id: 4 });
    fireEvent.change(fileField(screen.getByRole('alertdialog')), { target: { files: [new File(['x'], 'a.txt')] } });
    await sent();
    await hear(socket, { type: 'upload', id: 4, state: 'failed', reason: 'page gone' });
    expect(noted()).toContain('a.txt couldn’t be given to the page.');
  });
});

describe('a file the page downloads', () => {
  it('is said to be saved in the sandbox, and where', async () => {
    const socket = await openWindow();

    await hear(socket, { type: 'download', state: 'saved', name: 'report.csv', path: '/root/Downloads/report.csv' });

    const note = screen.getByText('report.csv was saved to /root/Downloads in the sandbox.');
    fireEvent.click(button('Dismiss'));
    expect(document.contains(note)).toBe(false);
  });

  it('is said to have failed when it did', async () => {
    const socket = await openWindow();

    await hear(socket, { type: 'download', state: 'failed', name: 'report.csv' });

    expect(document.contains(screen.getByText('report.csv couldn’t be downloaded.'))).toBe(true);
  });
});

describe('a page that crashed', () => {
  const panel = () => document.querySelector<HTMLElement>('[data-page-crashed]');

  it('says it is reopening, over the page’s last picture, and goes once the page is back', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);
    expect(panel()).toBeNull();

    await hear(socket, { type: 'crash', state: 'reopening' });

    expect(panel()!.textContent).toContain('This page stopped working');
    expect(within(panel()!).getByRole('status').textContent).toContain('Reopening it');
    expect(within(panel()!).queryByRole('button')).toBeNull();
    expect(pad().tabIndex).toBe(-1);

    await hear(socket, { type: 'crash', state: 'none' });
    expect(panel()).toBeNull();
    expect(pad().tabIndex).toBe(0);
  });

  it('offers a reload, and a new browser, when it is not coming back by itself', async () => {
    const socket = await openWindow();
    await hear(socket, NAV);
    await hear(socket, { type: 'crash', state: 'crashed' });

    const alert = within(panel()!).getByRole('alert');
    expect(alert.textContent).toContain('short of memory');
    socket.clear();
    fireEvent.click(within(alert).getByRole('button', { name: 'Reload' }));
    fireEvent.click(within(alert).getByRole('button', { name: 'Restart browser' }));
    expect(socket.said).toEqual([{ type: 'reload' }, { type: 'restart' }]);
  });

  it('is forgotten with the connection: the sandbox says again what its page is like', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'crash', state: 'crashed' });
    expect(panel()).not.toBeNull();
    await act(async () => { socket.dispatchEvent(new Event('close')); });
    await settle();
    expect(panel()).toBeNull();
  });
});

describe('an agent in the page', () => {
  const bar = () => screen.queryAllByRole('status').find((each) => /agent/.test(each.textContent ?? ''));
  const mark = () => document.querySelector<HTMLElement>('[data-agent-pointer]')!;
  const cover = () => document.querySelector<HTMLElement>('[data-agent-cover]');

  it('says so while an agent is using it, and sends nothing a person does there', async () => {
    const socket = await openWindow();
    await hear(socket, { ...NAV, canGoBack: true });
    expect(bar()).toBeUndefined();

    await hear(socket, { type: 'agent', state: 'driving' });

    expect(bar()!.textContent).toContain('An agent is using this browser.');
    for (const name of ['Back', 'Reload']) expect((button(name) as HTMLButtonElement).disabled).toBe(true);
    expect(address().disabled).toBe(true);
    // The address still follows the agent.
    await hear(socket, { ...NAV, url: 'http://localhost:3000/next' });
    expect(address().value).toBe('http://localhost:3000/next');
    socket.clear();
    fireEvent.keyDown(pad(), { key: 'a', code: 'KeyA', keyCode: 65 });
    fireEvent.keyUp(pad(), { key: 'a', code: 'KeyA', keyCode: 65 });
    fireEvent.mouseMove(pad(), { clientX: 10, clientY: 10 });
    fireEvent.mouseDown(pad(), { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseUp(window, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.wheel(pad(), { deltaY: 120 });
    fireEvent.paste(pad(), { clipboardData: { getData: () => 'pasted', types: ['text/plain'], files: [] } });
    await tick();
    await tick(200);
    expect(socket.said.filter((each) => each.type !== 'release')).toEqual([]);
  });

  it('lies over the page while the agent has it, and a press there shows the way to take control', async () => {
    vi.useFakeTimers();
    try {
      const socket = await openWindow();
      expect(cover()).toBeNull();
      await hear(socket, { type: 'agent', state: 'driving' });

      fireEvent.pointerDown(cover()!);
      expect(bar()!.className).toContain('outline-accent');
      await act(async () => { await vi.advanceTimersByTimeAsync(1300); });

      expect(bar()!.className).not.toContain('outline-accent');
      await hear(socket, { type: 'agent', state: 'none' });
      expect(cover()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('is reached with the keyboard alone: Tab in the page goes to the way to take control, and a key shows it', async () => {
    const socket = await openWindow();
    pad().focus();
    await hear(socket, { type: 'agent', state: 'driving' });
    // The page is not a stop for Tab while it is the agent's, and the bar is ahead of it for Tab from the address.
    expect(pad().tabIndex).toBe(-1);
    expect(bar()!.compareDocumentPosition(pad()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    socket.clear();

    fireEvent.keyDown(pad(), { key: 'Shift', code: 'ShiftLeft', keyCode: 16 });
    expect(bar()!.className).not.toContain('outline-accent');
    fireEvent.keyDown(pad(), { key: 'a', code: 'KeyA', keyCode: 65 });
    expect(bar()!.className).toContain('outline-accent');
    fireEvent.keyDown(pad(), { key: 'Tab', code: 'Tab', keyCode: 9 });
    expect(document.activeElement).toBe(button('Take control'));
    pad().focus();
    fireEvent.keyDown(pad(), { key: 'F6', code: 'F6', keyCode: 117 });
    expect(document.activeElement).toBe(button('Take control'));
    expect(socket.said.filter((each) => each.type !== 'release')).toEqual([]);

    // Theirs again, Tab is the page's as it was.
    await hear(socket, { type: 'agent', state: 'held' });
    expect(pad().tabIndex).toBe(0);
    pad().focus();
    socket.clear();
    fireEvent.keyDown(pad(), { key: 'Tab', code: 'Tab', keyCode: 9 });
    expect(socket.of('key')).toHaveLength(1);
    expect(document.activeElement).toBe(pad());
  });

  it('is taken from the agent by its person, who then has the page and hands it back', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'agent', state: 'driving' });
    socket.clear();

    fireEvent.click(button('Take control'));
    expect(socket.said).toEqual([{ type: 'takeover' }]);
    expect(document.activeElement).toBe(pad());
    // It is theirs when the sandbox says so, not before.
    expect(cover()).not.toBeNull();

    await hear(socket, { type: 'agent', state: 'held' });
    expect(bar()!.textContent).toContain('You have control. The agent waits until you hand it back.');
    expect(cover()).toBeNull();
    expect((button('Reload') as HTMLButtonElement).disabled).toBe(false);
    socket.clear();
    fireEvent.keyDown(pad(), { key: 'a', code: 'KeyA', keyCode: 65 });
    expect(socket.of('key')).toHaveLength(1);

    fireEvent.click(button('Hand back'));
    expect(socket.of('handback')).toEqual([{ type: 'handback' }]);
    await hear(socket, { type: 'agent', state: 'none' });
    expect(bar()).toBeUndefined();
  });

  it('shows where the agent points and presses, on the picture as it is shown here', async () => {
    const socket = await openWindow();
    await hear(socket, frame(1000, 600, 1));
    // The picture is shown at half its size, 40px into this page.
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 40, top: 20, width: 500, height: 300 } as DOMRect);
    vi.spyOn(HTMLDivElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 40, top: 20, width: 500, height: 300 } as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(500);

    // Before the sandbox says an agent has the page, a pointer is nobody's.
    await hear(socket, { type: 'pointer', kind: 'move', x: 200, y: 100 });
    expect(mark().dataset.shown).toBeUndefined();

    await hear(socket, { type: 'agent', state: 'driving' });
    await hear(socket, { type: 'pointer', kind: 'move', x: 200, y: 100 });
    expect(mark().style.transform).toBe('translate(100px, 50px)');
    expect(mark().dataset.shown).toBe('');
    expect(mark().dataset.pressed).toBeUndefined();

    await hear(socket, { type: 'pointer', kind: 'down', x: 400, y: 300 });
    expect(mark().style.transform).toBe('translate(200px, 150px)');
    expect(mark().dataset.pressed).toBe('');

    await hear(socket, { type: 'agent', state: 'held' });
    expect(mark().dataset.shown).toBeUndefined();
  });

  it('leaves the page’s own question to the person, who may answer it while the agent has the page', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'agent', state: 'driving' });
    await hear(socket, { type: 'dialog', id: 9, kind: 'confirm', message: 'Leave?', value: '' });
    socket.clear();

    fireEvent.click(button('OK', screen.getByRole('alertdialog')));

    expect(socket.said).toEqual([{ type: 'dialog', id: 9, accept: true }]);
  });

  it('closes what the person had open over the page when the agent takes it', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'file', id: 3, multiple: false, accept: '' });
    expect(screen.queryByRole('alertdialog')).not.toBeNull();

    await hear(socket, { type: 'agent', state: 'driving' });

    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('stands a word about a download above itself', async () => {
    const socket = await openWindow();
    await hear(socket, { type: 'agent', state: 'driving' });

    await hear(socket, { type: 'download', state: 'saved', name: 'report.csv', path: '/root/Downloads/report.csv' });

    const note = screen.getByText('report.csv was saved to /root/Downloads in the sandbox.').closest('[role=status]')!;
    expect(note.className).toContain('bottom-16');
    expect(bar()!.className).toContain('bottom-3');
  });

  it('is never there for a sandbox that does not say who has its page', async () => {
    const socket = await openWindow({ v: 0 });
    await hear(socket, frame(1000, 600, 1));

    expect(bar()).toBeUndefined();
    expect(cover()).toBeNull();
    fireEvent.keyDown(pad(), { key: 'a', code: 'KeyA', keyCode: 65 });
    expect(socket.of('key')).toHaveLength(1);
  });
});

describe('a window nobody can see', () => {
  const hide = async (hidden: boolean) => {
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible');
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  };

  it('tells the sandbox, which then draws nothing for it, and tells it when it is back', async () => {
    const socket = await openWindow();
    socket.clear();

    await hide(true);
    await hide(false);

    expect(socket.said).toEqual([{ type: 'visible', value: false }, { type: 'visible', value: true }]);
  });

  it('says so as it connects, when it opens out of sight', async () => {
    world();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    kernel.put(sandbox());
    proxy();
    await show(<BrowserView entityId={SANDBOX_ID} />);
    await settle();
    const socket = Socket.last!;
    await act(async () => { socket.readyState = 1; socket.dispatchEvent(new Event('open')); });
    expect(socket.of('visible')).toEqual([]);

    await hear(socket, { type: 'hello', v: 2, dpr: 1, fps: 30 });

    expect(socket.of('visible')).toEqual([{ type: 'visible', value: false }]);
  });

  it('says nothing of it to a sandbox from before it could be told', async () => {
    const socket = await openWindow({ v: 0 });

    await hide(true);
    fireEvent.mouseLeave(pad());

    expect(socket.of('visible')).toEqual([]);
    expect(socket.of('mouse')).toEqual([]);
  });
});

describe('a browser’s tabs', () => {
  const TABS = {
    type: 'tabs', active: 'B',
    tabs: [{ id: 'A', url: 'http://localhost:3000/', title: 'My app' }, { id: 'B', url: 'https://example.com/', title: 'Example' }],
  };
  const strip = () => screen.getByRole('tablist', { name: 'Tabs' });

  it('shows the tabs the sandbox says it has, in its order, the active one chosen', async () => {
    const socket = await openWindow();
    expect(screen.queryByRole('tablist', { name: 'Tabs' })).toBeNull();

    await hear(socket, TABS);

    const tabs = within(strip()).getAllByRole('tab');
    expect(tabs.map((tab) => tab.textContent)).toEqual(['My app', 'Example']);
    expect(tabs.map((tab) => tab.getAttribute('aria-selected'))).toEqual(['false', 'true']);
  });

  it('switches, closes and opens tabs by asking the sandbox', async () => {
    const socket = await openWindow();
    await hear(socket, TABS);
    socket.clear();

    fireEvent.click(within(strip()).getByRole('tab', { name: 'My app' }));
    fireEvent.click(screen.getByTitle('Close Example'));
    fireEvent.click(screen.getByRole('button', { name: 'New tab' }));

    // (The page lets go of the keys as the address takes the keyboard: `release`.)
    expect(socket.said.filter((each) => String(each.type).startsWith('tab_')))
      .toEqual([{ type: 'tab_switch', id: 'A' }, { type: 'tab_close', id: 'B' }, { type: 'tab_open' }]);
    expect(document.activeElement).toBe(address());
  });

  it('opens no second browser: there is no new window button', async () => {
    await openWindow();

    expect(screen.queryByRole('button', { name: 'New browser window' })).toBeNull();
  });
});
