// A browser window of a sandbox: the screen of a page in the sandbox's own Chromium, with this window's
// mouse and keyboard sent to it (apps/sandbox/image/PROTOCOL.md, Browser WebSocket). The page outlives the
// window, and everyone with the window open sees and drives the same page.
//
// The page is a picture, drawn on a canvas as its frames arrive. Over it lies a text field nobody sees, and
// that is what the mouse and the keyboard are heard on: a field is where a browser sends a paste, an input
// method's text and an on-screen keyboard's, and a canvas gets none of them. What a browser draws over a page
// (its dialogs, its file dialog, the menu of a right-click, the mouse cursor) is drawn here, as the page asks.
//
// An agent may be using the same page (PROTOCOL.md, Agents in the browser). The sandbox says when one is:
// this window then watches, with the agent's pointer drawn where it is, and what is done here is not sent
// until its person takes control, which holds the agent off until they hand the page back.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { defineView, type ViewProps } from '@graphcore/react-kernel';

import { useSandbox, useSocketLink, useTitle } from '../hooks';
import { nameOf, phaseOf, tabLabel, tabsOf, typedAddress, windowOrigin, type BrowserTabs, type SandboxEntity } from '../model';
import { BackIcon, ForwardIcon, IconButton, ReloadIcon, Spin, XIcon, copyText } from '../ui';
import {
  AgentBar, AgentPointer, LoadingBar, PageCrashed, PageDialog, PageFileAsk, PageMenu, PageNote, PageSelect, agentStateOf,
  crashStateOf, hostOf, type AgentState, type CrashState, type PageDialogState, type PageFileState, type PageMenuItem, type PageNoteState, type PageSelectState,
} from './BrowserParts';
import { CTRL, INPUT_KEYS, MODIFIERS, keyAnswer, modsOf, pageKeys, type KeyLike, type KeyMessage, type WindowAction } from './keys';
import type { SocketLink } from './link';
import { overlayOf } from './overlay';
import {
  FRAME_HEADER, WheelFeed, base64Bytes, cursorOf, decodeJpeg, density, frameHead, pagePoint, shownPoint, type PageSize,
} from './screen';
import { Address, WindowShell, unavailable } from './Shell';
import { Strip } from './Strip';

const BUTTONS = ['left', 'middle', 'right'] as const;
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const ACK = '{"type":"ack"}';
/** The protocol this window speaks. A sandbox from before it sends its frames as text, and no `hello`. */
const SPEAKS = 2;
/** How long a right-click waits for the page to say that it has no menu of its own, in ms. */
const MENU_WAIT = 2_000;
/** How long a word about a download stays, in ms. */
const NOTE_FOR = 8_000;
/** How much of a file goes to the sandbox in one message, in bytes. */
const FILE_PIECE = 256 * 1024;
/** How much may wait in the socket before the next piece of a file is read, in bytes. */
const FILE_AHEAD = 4 * FILE_PIECE;
/** How long the window's size is left to settle before the page is told it, in ms. */
const RESIZE_SETTLE = 60;
/** How long the page gets to show one size before it is told the next, in ms. */
const RESIZE_WAIT = 600;
/** How long the page gets to say what it copied, in ms. */
const COPY_WAIT = 4_000;
/** A finger that stays put this long has pressed, as a right-click does, in ms. */
const LONG_PRESS = 550;
/** A finger that has moved less than this, in px, has not moved. */
const SLOP = 8;
/** Taps this close together, in ms and px, are one double tap. */
const DOUBLE_TAP = { ms: 350, px: 24 };
/** A finger lifted while moving faster than this, in px a ms, leaves the page moving. */
const FLICK = 0.3;
/** What a person does to the page: none of it is passed on while an agent has it, so none of it is sent. */
const THE_PERSONS = new Set([
  'navigate', 'back', 'forward', 'reload', 'stop', 'mouse', 'wheel', 'key', 'text', 'insert', 'compose', 'copy', 'cut', 'files',
]);
/** How long the way to take control stands out after a click on a page an agent has, in ms. */
const NUDGE_FOR = 1_200;

interface Nav { url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading: boolean }
const NO_PAGE: Nav = { url: '', title: '', canGoBack: false, canGoForward: false, loading: false };

/** An address as its bar shows it: a blank page has none. */
const barAddress = (url: string): string => (url.startsWith('about:') ? '' : url);

interface Pointed { x: number; y: number; mods: number }

/**
 * Moves and wheel turns, sent once a frame: of the pointer only where it has got to matters, and of a wheel
 * the sum of its turns. A press or a release sends what is owed first, so the page hears things in order.
 */
function makeMotion(send: (message: object) => void) {
  const feed = new WheelFeed();
  let owed: Pointed | null = null;
  let last: Pointed | null = null;
  let mods = 0;
  let frame: number | null = null;
  const turn = (by: { dx: number; dy: number } | null) => {
    // `ctrl` is how a sandbox from before `mods` hears a pinch.
    if (by) send({ type: 'wheel', dx: by.dx, dy: by.dy, ctrl: (mods & CTRL) !== 0, mods });
  };
  const tick = () => {
    frame = null;
    if (owed) send({ type: 'mouse', kind: 'move', ...owed });
    owed = null;
    turn(feed.take(performance.now()));
    if (feed.moving) schedule();
  };
  const schedule = () => {
    if (frame === null) frame = requestAnimationFrame(tick);
  };
  /** A wheel under other modifiers is another gesture: what the last one is owed goes as it was. */
  const under = (bits: number) => {
    if (bits === mods) return;
    turn(feed.flush());
    mods = bits;
  };
  return {
    move(at: Pointed) {
      owed = last = at;
      schedule();
    },
    /** The pointer is here, said only if the page does not know: a wheel turns what is under it. */
    at(point: Pointed) {
      if (!last || last.x !== point.x || last.y !== point.y) this.move(point);
    },
    /** Where the page was last told the pointer is, however it was told. */
    told(point: Pointed) {
      last = point;
    },
    wheel(event: WheelEvent, pageHeight: number, bits: number) {
      under(bits);
      // A pinch arrives as a wheel with Ctrl: its steps are a zoom's, and are not smoothed.
      feed.add(event, performance.now(), pageHeight, !(bits & CTRL));
      schedule();
    },
    /** A finger moved the page by this much. */
    drag(dx: number, dy: number) {
      under(0);
      feed.add({ deltaX: dx, deltaY: dy, deltaMode: 0 }, performance.now(), 0, false);
      schedule();
    },
    fling(vx: number, vy: number) {
      feed.fling(vx, vy, performance.now());
      schedule();
    },
    halt() {
      feed.halt();
    },
    /** Send what is owed, now. */
    now() {
      if (frame !== null) cancelAnimationFrame(frame);
      tick();
    },
    /** The pointer left: a move not yet sent no longer matters. */
    forget() {
      owed = last = null;
    },
    stop() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      owed = null;
    },
  };
}

/** A sandbox's one browser: every window and the sandbox's page show the same, with its tabs. */
const SESSION = '1';

function BrowserWindow({ entityId }: ViewProps) {
  const sandbox = useSandbox(entityId);
  const [search] = useSearchParams();
  const origin = sandbox ? windowOrigin(sandbox, 'browser') : null;
  const instead = unavailable(sandbox, origin);
  if (instead || !sandbox) return <div className="sandbox-app h-full">{instead}</div>;
  return <BrowserPane key={sandbox.entity_id} sandbox={sandbox} first={search.get('url')} />;
}

/**
 * The browser, in its own window or in the sandbox's page (`embedded`). `first` is where it opens if the
 * sandbox's browser has not started yet.
 */
export function BrowserPane({ sandbox, first = null, embedded = false }: { sandbox: SandboxEntity; first?: string | null; embedded?: boolean }) {
  const session = SESSION;
  const area = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  /** The field over the picture: what the mouse and the keyboard are heard on. */
  const pad = useRef<HTMLTextAreaElement>(null);
  const address = useRef<HTMLInputElement>(null);
  const linkRef = useRef<SocketLink | null>(null);
  /** The page's own size in CSS px: what `mouse` coordinates are in. */
  const page = useRef<PageSize>({ width: 1280, height: 720 });
  /** The protocol the sandbox's browser speaks: 0 until it says, and always from one that never does. */
  const speaks = useRef(0);
  const visible = useRef(true);
  const pressed = useRef(new Set<string>());
  const clicks = useRef(1);
  const composing = useRef(false);
  /** The keyboard is being handed to the page from here, and has not arrived by Tab. */
  const handed = useRef(false);
  /** Takes what the page says it copied, while it is being asked. */
  const copying = useRef<((text: string) => void) | null>(null);
  /** Where the last right-click was, until the page says whether it has a menu of its own for it. */
  const rightClick = useRef<{ x: number; y: number; at: number } | null>(null);
  const sized = useRef({ sent: '', at: 0, waiting: false, timer: undefined as number | undefined });
  const finger = useRef<{
    id: number; x: number; y: number; moved: boolean; held: boolean; timer: number | undefined;
    trail: { x: number; y: number; at: number }[];
  } | null>(null);
  const lastTap = useRef({ x: 0, y: 0, at: -Infinity, count: 0 });
  const navRef = useRef<Nav>(NO_PAGE);
  const [nav, setNav] = useState<Nav>(NO_PAGE);
  /** The browser's tabs, as the sandbox last said. */
  const [tabs, setTabs] = useState<BrowserTabs>({ tabs: [], active: null });
  /** An address just asked for, shown until the page has gone there or has not. */
  const [going, setGoing] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [size, setSize] = useState<PageSize | null>(null);
  const [dialog, setDialog] = useState<PageDialogState | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; link: string; selection: boolean; editable: boolean } | null>(null);
  /** A drop-down of the page was pressed: its list is drawn here, over the page. */
  const [listed, setListed] = useState<PageSelectState | null>(null);
  const [note, setNote] = useState<PageNoteState | null>(null);
  /** Whether the page shows that it has the keyboard: when it got it from the keyboard. */
  const [ring, setRing] = useState(false);
  /** The page's file field was clicked: it waits for a file from this computer. */
  const [asked, setAsked] = useState<PageFileState | null>(null);
  const socketRef = useRef<WebSocket | null>(null);
  /** The most the sandbox takes in the files of one answer, in bytes: what it said on connecting. */
  const fileLimit = useRef(0);
  /** What is being sent to the page, as a note names it, until the sandbox says what came of it. */
  const sending = useRef<{ id: number; label: string; many: boolean } | null>(null);
  /** Who the page answers to, as the sandbox last said. */
  const agentRef = useRef<AgentState>('none');
  const [agent, setAgent] = useState<AgentState>('none');
  /** Whether the page has crashed (its process in the sandbox ended), as the sandbox says. */
  const [crash, setCrash] = useState<CrashState>('none');
  /** A click on the page while an agent has it: the way to take control stands out for a moment. */
  const [nudged, setNudged] = useState(false);
  const nudgeTimer = useRef<number | undefined>(undefined);
  /** The agent's pointer, drawn over the page. */
  const mark = useRef<HTMLDivElement>(null);

  const send = useCallback((message: object) => {
    if (agentRef.current === 'driving' && THE_PERSONS.has(String((message as { type?: unknown }).type))) return;
    linkRef.current?.send(JSON.stringify(message));
  }, []);
  const motion = useMemo(() => makeMotion(send), [send]);
  useEffect(() => () => motion.stop(), [motion]);

  const areaSize = useCallback((): PageSize | null => {
    const element = area.current;
    if (!element) return null;
    const width = Math.round(element.clientWidth);
    const height = Math.round(element.clientHeight);
    return width > 0 && height > 0 ? { width, height } : null;
  }, []);

  // The page is told one size at a time, and the next when that one shows: a window dragged to a size is
  // followed as fast as the sandbox's browser lays its page out again, and no faster.
  const sendSize = useCallback((again = false) => {
    const state = sized.current;
    window.clearTimeout(state.timer);
    const wanted = areaSize();
    if (!wanted || !linkRef.current?.connected) return;
    const key = `${wanted.width}x${wanted.height}`;
    if (!again && key === state.sent) return;
    const now = performance.now();
    if (!again && state.waiting && now - state.at < RESIZE_WAIT) {
      state.timer = window.setTimeout(() => sendSize(), RESIZE_WAIT - (now - state.at));
      return;
    }
    state.sent = key;
    state.at = now;
    state.waiting = true;
    send({ type: 'resize', ...wanted });
  }, [areaSize, send]);

  /** Hand the page the keyboard. No ring is drawn around it: the ring says where Tab has arrived. */
  const focusPad = useCallback(() => {
    const field = pad.current;
    if (!field) return;
    handed.current = true;
    field.focus({ preventScroll: true });
    handed.current = false;
    setRing(false);
  }, []);

  const { link, state } = useSocketLink(sandbox, 'browser', session, {
    // `url` is where a new window opens, and `w` by `h` its size; a window that exists stays as it is.
    query: () => {
      const at = areaSize();
      return new URLSearchParams({
        s: session, v: String(SPEAKS), dpr: String(density()), url: first ? typedAddress(first) : 'about:blank',
        ...(at ? { w: String(at.width), h: String(at.height) } : {}),
      }).toString();
    },
    onSocket: (socket) => {
      speaks.current = 0;
      socketRef.current = socket;
      setDialog(null);
      setMenu(null);
      setAsked(null);
      // Who the page answers to is said again by the sandbox this socket reaches.
      agentRef.current = 'none';
      setAgent('none');
      setCrash('none');
      delete mark.current?.dataset.shown;
      if (sending.current) {
        // The connection it was going over is gone, and what had arrived with it.
        const { label } = sending.current;
        sending.current = null;
        setNote({ tone: 'bad', text: `${label} couldn’t be given to the page: the connection was lost.` });
      }
      let arrived = 0;
      let drawn = 0;
      const say = (text: string) => { if (socket.readyState === 1) socket.send(text); };

      /** Draw one frame, and say so: the sandbox sends the next, the newest it has, only after that. */
      const draw = (jpeg: () => BlobPart, head: PageSize | null) => {
        const order = ++arrived;
        void Promise.resolve().then(() => decodeJpeg(jpeg())).then((frame) => {
          const element = canvas.current;
          // A frame that took longer to decode than the one after it is not drawn over that one.
          if (element && order > drawn) {
            drawn = order;
            if (element.width !== frame.width) element.width = frame.width;
            if (element.height !== frame.height) element.height = frame.height;
            element.getContext('2d', { alpha: false })?.drawImage(frame, 0, 0);
            const now = head && head.width > 0 && head.height > 0 ? head : { width: frame.width, height: frame.height };
            if (now.width !== page.current.width || now.height !== page.current.height) page.current = now;
            setSize((was) => (was && was.width === now.width && was.height === now.height ? was : now));
            setShown(true);
            if (sized.current.waiting && `${now.width}x${now.height}` === sized.current.sent) {
              sized.current.waiting = false;
              sendSize();
            }
          }
          if ('close' in frame) frame.close();
        }).catch(() => undefined).finally(() => say(ACK));
      };

      socket.addEventListener('open', () => sendSize(true));
      socket.addEventListener('message', (event) => {
        if (typeof event.data !== 'string') {
          const data = event.data as ArrayBuffer;
          const head = data instanceof ArrayBuffer ? frameHead(data) : null;
          if (head) draw(() => new Uint8Array(data, FRAME_HEADER), head);
          return;
        }
        let message: Record<string, unknown>;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!message || typeof message !== 'object') return;
        switch (message.type) {
          case 'hello':
            speaks.current = Number(message.v) || 0;
            fileLimit.current = Number(message.upload) || 0;
            // A window that opens out of sight says so, and is sent no frames until it is in sight.
            if (speaks.current >= 2 && !visible.current) say('{"type":"visible","value":false}');
            break;
          case 'frame': {
            // A sandbox from before binary frames.
            const data = message.data;
            const { deviceWidth, deviceHeight } = (message.metadata ?? {}) as { deviceWidth?: number; deviceHeight?: number };
            if (typeof data === 'string') {
              draw(() => base64Bytes(data), deviceWidth && deviceHeight ? { width: deviceWidth, height: deviceHeight } : null);
            }
            break;
          }
          case 'tabs': {
            const said = tabsOf(message);
            if (said) setTabs(said);
            break;
          }
          case 'nav': {
            const next: Nav = {
              url: String(message.url ?? ''), title: String(message.title ?? ''),
              canGoBack: !!message.canGoBack, canGoForward: !!message.canGoForward, loading: !!message.loading,
            };
            // The address asked for stays in the bar until the page has gone somewhere, or has given up.
            if (!next.loading || next.url !== navRef.current.url) setGoing(null);
            navRef.current = next;
            setNav(next);
            break;
          }
          case 'clipboard': {
            const text = String(message.text ?? '');
            const asked = copying.current;
            copying.current = null;
            if (asked) asked(text);
            else if (text) void copyText(text);
            break;
          }
          case 'cursor':
            if (pad.current) pad.current.style.cursor = cursorOf(message.value);
            break;
          case 'agent': {
            const next = agentStateOf(message.state);
            agentRef.current = next;
            setAgent(next);
            if (next === 'driving') {
              // The page is the agent's: nothing of this person's stays open over it or owed to it.
              setMenu(null);
              setAsked(null);
              motion.forget();
            } else {
              delete mark.current?.dataset.shown;
              setNudged(false);
            }
            break;
          }
          case 'crash': {
            const next = crashStateOf(message.state);
            setCrash(next);
            if (next !== 'none') {
              // The page is gone: nothing of it stays open over it, and nothing is owed to it.
              setMenu(null);
              setListed(null);
              motion.forget();
            }
            break;
          }
          case 'pointer': {
            // Where the agent's mouse is, in the page's own px: drawn where that is on the picture here.
            const drawn = mark.current;
            const picture = canvas.current;
            const around = area.current;
            if (!drawn || !picture || !around || agentRef.current !== 'driving') break;
            const box = around.getBoundingClientRect();
            const scale = box.width ? around.offsetWidth / box.width : 1;
            const at = shownPoint({ x: Number(message.x) || 0, y: Number(message.y) || 0 }, picture.getBoundingClientRect(), page.current);
            drawn.style.transform = `translate(${Math.round((at.clientX - box.left) * scale)}px, ${Math.round((at.clientY - box.top) * scale)}px)`;
            drawn.dataset.shown = '';
            if (message.kind === 'down') {
              // Its ring starts again at every press.
              delete drawn.dataset.pressed;
              void drawn.offsetWidth;
              drawn.dataset.pressed = '';
            }
            break;
          }
          case 'dialog':
            if (message.closed) setDialog((now) => (now && now.id === message.id ? null : now));
            else {
              setMenu(null);
              setDialog({
                id: Number(message.id), kind: String(message.kind ?? 'alert'),
                message: String(message.message ?? ''), value: String(message.value ?? ''),
              });
            }
            break;
          case 'download': {
            const name = String(message.name ?? 'The file');
            const path = typeof message.path === 'string' ? message.path : '';
            const folder = path.slice(0, Math.max(path.lastIndexOf('/'), 0));
            setNote(message.state === 'saved'
              ? { tone: 'good', text: `${name} was saved${folder ? ` to ${folder}` : ''} in the sandbox.` }
              : { tone: 'bad', text: `${name} couldn’t be downloaded.` });
            break;
          }
          case 'file':
            if (message.closed) setAsked((now) => (now && now.id === message.id ? null : now));
            else {
              setMenu(null);
              setAsked({ id: Number(message.id), multiple: !!message.multiple, accept: String(message.accept ?? '') });
            }
            break;
          case 'upload': {
            const sent = sending.current;
            if (!sent || sent.id !== message.id) break;
            sending.current = null;
            const verb = sent.many ? 'were' : 'was';
            if (message.state === 'done') setNote({ tone: 'good', text: `${sent.label} ${verb} given to the page.` });
            else if (message.reason === 'too large') setNote({ tone: 'bad', text: `${sent.label} ${sent.many ? 'are' : 'is'} more than the sandbox takes at once.` });
            else setNote({ tone: 'bad', text: `${sent.label} couldn’t be given to the page.` });
            break;
          }
          case 'select':
            if (message.closed) setListed((now) => (now && now.id === message.id ? null : now));
            else {
              setMenu(null);
              setListed(message as unknown as PageSelectState);
            }
            break;
          case 'menu': {
            // The page has no menu of its own for the right-click just made here: this is the browser's.
            const click = rightClick.current;
            const around = area.current;
            if (!click || !around || performance.now() - click.at > MENU_WAIT) break;
            rightClick.current = null;
            const box = around.getBoundingClientRect();
            const scale = box.width ? around.offsetWidth / box.width : 1;
            setMenu({
              x: (click.x - box.left) * scale, y: (click.y - box.top) * scale,
              link: String(message.link ?? ''), selection: !!message.selection, editable: !!message.editable,
            });
            break;
          }
          default:
        }
      });
    },
  });
  linkRef.current = link;
  const live = state.phase === 'live';
  /** An agent has the page: this window watches. */
  const watching = live && agent === 'driving';

  useEffect(() => () => window.clearTimeout(nudgeTimer.current), []);
  const nudge = useCallback(() => {
    setNudged(true);
    window.clearTimeout(nudgeTimer.current);
    nudgeTimer.current = window.setTimeout(() => setNudged(false), NUDGE_FOR);
  }, []);

  /** A point of this page as a point of the sandbox's page. */
  const point = useCallback(
    (event: { clientX: number; clientY: number }) => pagePoint(event, canvas.current!.getBoundingClientRect(), page.current),
    [],
  );

  // --- the clipboard ---------------------------------------------------------------

  /** Put text on this computer's clipboard, and leave the keyboard where it was. */
  const keep = useCallback(async (text: string) => {
    const had = document.activeElement === pad.current;
    await copyText(text);
    if (had && document.activeElement !== pad.current) focusPad();
  }, [focusPad]);

  /**
   * Copy or cut in the page, and put what it gives on this computer's clipboard. `otherwise` is what the key
   * was, for a page with nothing selected: there Ctrl+C is a key like another (a terminal's interrupt).
   */
  const copy = useCallback((cut: boolean, otherwise?: KeyMessage[]) => {
    copying.current?.('');
    const reply = new Promise<string>((resolve) => {
      const timer = window.setTimeout(() => {
        if (copying.current === answer) copying.current = null;
        resolve('');
      }, COPY_WAIT);
      const answer = (text: string) => {
        window.clearTimeout(timer);
        resolve(text);
      };
      copying.current = answer;
    });
    send({ type: cut ? 'cut' : 'copy' });
    const text = reply.then((value) => {
      if (!value) throw new Error('nothing was copied');
      return value;
    });
    // Some browsers let a page write the clipboard only while a key or a click is being handled: the write
    // is begun now, with text that comes when the page has answered. Nothing copied leaves the clipboard be.
    let written: Promise<void> | null = null;
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem === 'function') {
        written = navigator.clipboard.write([
          new ClipboardItem({ 'text/plain': text.then((value) => new Blob([value], { type: 'text/plain' })) }),
        ]);
      }
    } catch {
      written = null;
    }
    void (written ?? Promise.reject(new Error('no clipboard'))).catch(() => text.then(keep)).catch(() => undefined);
    if (otherwise) void reply.then((value) => { if (!value) otherwise.forEach(send); });
  }, [keep, send]);

  /** Text that came from no key the page was told of: an input method's, a dead key's letter, a picker's. */
  const insert = useCallback((text: string) => {
    send(speaks.current >= 2 ? { type: 'insert', text } : { type: 'text', value: text });
  }, [send]);

  const act = (action: WindowAction, key?: KeyLike) => {
    if (action === 'copy' || action === 'cut') {
      copy(action === 'cut', key && !IS_MAC ? [...pageKeys(key, 'down', false), ...pageKeys(key, 'up', false)] : undefined);
    } else if (action === 'reload') send({ type: 'reload' });
    else if (action === 'back') { if (navRef.current.canGoBack) send({ type: 'back' }); }
    else if (action === 'forward') { if (navRef.current.canGoForward) send({ type: 'forward' }); }
    else address.current?.focus();
  };

  // --- listeners the page area needs that React does not give --------------------------

  useEffect(() => {
    const field = pad.current;
    const around = area.current;
    if (!field || !around) return undefined;
    // The wheel needs a listener that may cancel the scroll.
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const mods = modsOf(event, IS_MAC);
      motion.at({ ...point(event), mods });
      motion.wheel(event, page.current.height, mods);
    };
    // An on-screen keyboard's Backspace and Enter are edits of the field, not keys.
    const onBeforeInput = (event: InputEvent) => {
      const keys = event.isComposing || composing.current ? undefined : INPUT_KEYS[event.inputType];
      if (!keys) return;
      event.preventDefault();
      keys.forEach(send);
    };
    // Once a button is down the rest of the press belongs to the whole page, so its release is always sent:
    // a button left held in the sandbox's page would turn every later move into a drag.
    const onMove = (event: MouseEvent) => {
      if (pressed.current.size) motion.move({ ...point(event), mods: modsOf(event, IS_MAC) });
    };
    const onUp = (event: MouseEvent) => {
      const button = BUTTONS[event.button];
      if (!button || !pressed.current.delete(button)) return;
      motion.now();
      const at = { ...point(event), mods: modsOf(event, IS_MAC) };
      motion.told(at);
      send({ type: 'mouse', kind: 'up', ...at, button, clickCount: clicks.current });
    };
    // A key or button held when the keyboard goes elsewhere would stay held in the sandbox's page.
    const release = () => {
      pressed.current.clear();
      send({ type: 'release' });
    };
    field.addEventListener('wheel', onWheel, { passive: false });
    field.addEventListener('beforeinput', onBeforeInput);
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', onUp, true);
    window.addEventListener('blur', release);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => {
      window.clearTimeout(sized.current.timer);
      sized.current.timer = window.setTimeout(() => sendSize(), RESIZE_SETTLE);
    });
    observer?.observe(around);
    const timers = sized.current;
    return () => {
      field.removeEventListener('wheel', onWheel);
      field.removeEventListener('beforeinput', onBeforeInput);
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', onUp, true);
      window.removeEventListener('blur', release);
      observer?.disconnect();
      window.clearTimeout(timers.timer);
    };
  }, [motion, point, send, sendSize]);

  // A page nobody can see is not drawn: the sandbox is told when this window goes out of sight (its tab is
  // behind another, or it is scrolled away), and sends no frames until it is back.
  useEffect(() => {
    let inView = true;
    const tell = () => {
      const now = inView && document.visibilityState !== 'hidden';
      if (now === visible.current) return;
      visible.current = now;
      if (speaks.current >= 2) send({ type: 'visible', value: now });
    };
    document.addEventListener('visibilitychange', tell);
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => {
      inView = entries[entries.length - 1]?.isIntersecting ?? true;
      tell();
    });
    if (area.current) observer?.observe(area.current);
    tell();
    return () => {
      document.removeEventListener('visibilitychange', tell);
      observer?.disconnect();
    };
  }, [send]);

  useEffect(() => {
    // What is still going on stays until what came of it replaces it.
    if (!note || note.tone === 'busy') return undefined;
    const timer = window.setTimeout(() => setNote(null), NOTE_FOR);
    return () => window.clearTimeout(timer);
  }, [note]);

  // --- the mouse ---------------------------------------------------------------------

  /** The field's own caret is where the pointer last pressed: an input method opens its list there. */
  const caretTo = (event: { clientX: number; clientY: number }) => {
    const field = pad.current;
    if (!field) return;
    const box = field.getBoundingClientRect();
    field.style.paddingLeft = `${Math.round(Math.min(Math.max(event.clientX - box.left, 0), Math.max(box.width - 32, 0)))}px`;
    field.style.paddingTop = `${Math.round(Math.min(Math.max(event.clientY - box.top, 0), Math.max(box.height - 24, 0)))}px`;
  };

  const mouseDown = (event: React.MouseEvent) => {
    // The field would take the press for itself: start a selection, or a drag of its own.
    event.preventDefault();
    focusPad();
    setMenu(null);
    // A mouse's own back and forward buttons.
    if (event.button === 3 || event.button === 4) {
      act(event.button === 3 ? 'back' : 'forward');
      return;
    }
    const button = BUTTONS[event.button];
    if (!button) return;
    motion.now();
    const at = { ...point(event), mods: modsOf(event, IS_MAC) };
    motion.told(at);
    pressed.current.add(button);
    // The browser's own count: without it a double click is two clicks, and selects no word.
    clicks.current = Math.min(event.detail || 1, 3);
    rightClick.current = button === 'right' ? { x: event.clientX, y: event.clientY, at: performance.now() } : null;
    caretTo(event);
    send({ type: 'mouse', kind: 'down', ...at, button, clickCount: clicks.current });
  };

  // --- a finger ----------------------------------------------------------------------

  /** A press and its release at one point: a tap, or the right-click a long press is. */
  const click = (event: { clientX: number; clientY: number }, button: 'left' | 'right', count = 1) => {
    motion.now();
    const at = { ...point(event), mods: 0 };
    motion.told(at);
    send({ type: 'mouse', kind: 'down', ...at, button, clickCount: count });
    send({ type: 'mouse', kind: 'up', ...at, button, clickCount: count });
  };

  // A finger still down when the window goes is nobody's press.
  useEffect(() => () => window.clearTimeout(finger.current?.timer), []);

  const fingerDown = (event: React.PointerEvent) => {
    if (event.pointerType !== 'touch' || !event.isPrimary) return;
    // No mouse is made up from this touch: what it is to the page is decided here.
    event.preventDefault();
    motion.halt();
    setMenu(null);
    const where = { clientX: event.clientX, clientY: event.clientY };
    window.clearTimeout(finger.current?.timer);
    finger.current = {
      id: event.pointerId, x: event.clientX, y: event.clientY, moved: false, held: false,
      trail: [{ x: event.clientX, y: event.clientY, at: performance.now() }],
      timer: window.setTimeout(() => {
        const down = finger.current;
        if (!down || down.moved) return;
        down.held = true;
        rightClick.current = { x: where.clientX, y: where.clientY, at: performance.now() };
        click(where, 'right');
      }, LONG_PRESS),
    };
    // What the finger moves is what is under it.
    motion.move({ ...point(event), mods: 0 });
  };

  const fingerMove = (event: React.PointerEvent) => {
    const down = finger.current;
    if (!down || down.id !== event.pointerId || down.held) return;
    const dx = event.clientX - down.x;
    const dy = event.clientY - down.y;
    if (!down.moved && Math.hypot(dx, dy) < SLOP) return;
    down.moved = true;
    window.clearTimeout(down.timer);
    down.x = event.clientX;
    down.y = event.clientY;
    const now = performance.now();
    down.trail = [...down.trail.filter((seen) => now - seen.at < 100), { x: event.clientX, y: event.clientY, at: now }];
    // The page follows the finger: it scrolls the other way.
    motion.drag(-dx, -dy);
  };

  const fingerUp = (event: React.PointerEvent) => {
    const down = finger.current;
    if (!down || down.id !== event.pointerId) return;
    finger.current = null;
    window.clearTimeout(down.timer);
    if (down.held) return;
    const now = performance.now();
    if (!down.moved) {
      const tap = lastTap.current;
      const again = now - tap.at < DOUBLE_TAP.ms && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) < DOUBLE_TAP.px;
      lastTap.current = { x: event.clientX, y: event.clientY, at: now, count: again ? Math.min(tap.count + 1, 3) : 1 };
      // The keyboard is taken as the finger lifts, which is when a phone lets a page raise its own.
      focusPad();
      caretTo(event);
      click(event, 'left', lastTap.current.count);
      return;
    }
    const from = down.trail[0];
    const took = now - from.at;
    if (took <= 0) return;
    const vx = (event.clientX - from.x) / took;
    const vy = (event.clientY - from.y) / took;
    if (Math.hypot(vx, vy) > FLICK) motion.fling(-vx, -vy);
  };

  const fingerGone = (event: React.PointerEvent) => {
    if (finger.current?.id !== event.pointerId) return;
    window.clearTimeout(finger.current.timer);
    finger.current = null;
  };

  // --- the keyboard --------------------------------------------------------------------

  const key = (kind: 'down' | 'up') => (event: React.KeyboardEvent) => {
    const answer = keyAnswer(event.nativeEvent, kind, IS_MAC);
    // A paste, an input method's key, this page's own zoom: the browser does what it does with it.
    if (answer.to === 'browser') return;
    event.preventDefault();
    if (agentRef.current === 'driving') {
      // An agent has the page, and no key reaches it. Tab, and the keys that leave the page for the address,
      // go to the way to take control; any other key shows that way, as a press on the page does.
      if (kind !== 'down' || event.repeat || MODIFIERS.has(event.key)) return;
      const leaves = event.key === 'Tab' || (answer.to === 'window' && answer.action === 'address');
      if (leaves) area.current?.querySelector<HTMLElement>('[data-agent-bar] button')?.focus();
      else nudge();
      return;
    }
    if (answer.to === 'page') answer.messages.forEach(send);
    else if (answer.action) act(answer.action, event.nativeEvent);
  };

  const paste = (event: React.ClipboardEvent) => {
    event.preventDefault();
    const text = event.clipboardData.getData('text/plain');
    if (text) send({ type: 'text', value: text });
  };

  const input = (event: React.FormEvent<HTMLTextAreaElement>) => {
    const field = event.currentTarget;
    const native = event.nativeEvent as InputEvent;
    if (composing.current) {
      // An input method's text so far, shown in the page as it would be in a field of this page's own.
      if (speaks.current >= 2) {
        const end = field.value.length;
        send({ type: 'compose', text: field.value, start: field.selectionStart ?? end, end: field.selectionEnd ?? end });
      }
      return;
    }
    // What a composition leaves when it ends was sent as it ended.
    const text = (native.inputType || '').includes('Composition') ? '' : native.data ?? field.value;
    field.value = '';
    if (text) insert(text);
  };

  const composed = (event: React.CompositionEvent<HTMLTextAreaElement>) => {
    composing.current = false;
    event.currentTarget.value = '';
    if (event.data) insert(event.data);
    else if (speaks.current >= 2) send({ type: 'compose', text: '', start: 0, end: 0 });
  };

  // --- a file for the page ---------------------------------------------------------------

  /**
   * Answer the page's request for a file with files of this computer's, or with none. Their names and sizes
   * go first, then their bytes in pieces, no faster than the connection takes them.
   */
  const giveFiles = async (ask: PageFileState, files: File[]) => {
    setAsked(null);
    focusPad();
    const label = files.length === 1 ? files[0].name : `${files.length} files`;
    const many = files.length > 1;
    const size = files.reduce((sum, file) => sum + file.size, 0);
    if (files.length && fileLimit.current && size > fileLimit.current) {
      send({ type: 'files', id: ask.id, files: [] });
      setNote({
        tone: 'bad',
        text: `${label} ${many ? 'are' : 'is'} more than the ${Math.floor(fileLimit.current / (1024 * 1024))} MB the sandbox takes at once.`,
      });
      return;
    }
    send({ type: 'files', id: ask.id, files: files.map((file) => ({ name: file.name, size: file.size })) });
    if (!files.length) return;
    const socket = socketRef.current;
    const mine = { id: ask.id, label, many };
    sending.current = mine;
    setNote({ tone: 'busy', text: `Giving ${label} to the page…` });
    try {
      for (const file of files) {
        for (let at = 0; at < file.size; at += FILE_PIECE) {
          const piece = await file.slice(at, at + FILE_PIECE).arrayBuffer();
          while (socket && socket.readyState === 1 && socket.bufferedAmount > FILE_AHEAD) {
            await new Promise((resolve) => { window.setTimeout(resolve, 20); });
          }
          if (sending.current !== mine) return;
          if (!socket || socket.readyState !== 1) throw new Error('The connection was lost');
          socket.send(piece);
        }
      }
    } catch {
      if (sending.current !== mine) return;
      sending.current = null;
      setNote({ tone: 'bad', text: `${label} couldn’t be given to the page.` });
    }
  };

  /** How many pixels of this window a CSS px of the page takes: the picture keeps its shape, from its corner. */
  const shownScale = () => {
    const box = canvas.current?.getBoundingClientRect();
    const around = area.current;
    if (!box?.width || !around || !around.getBoundingClientRect().width) return 1;
    const screen = Math.min(box.width / page.current.width, box.height / page.current.height) || 1;
    return screen * (around.offsetWidth / around.getBoundingClientRect().width);
  };

  // --- the menu of a right-click ---------------------------------------------------------

  const menuItems = (): PageMenuItem[] => {
    if (!menu) return [];
    const edits: PageMenuItem[] = [
      ...(menu.editable && menu.selection ? [{ label: 'Cut', onSelect: () => copy(true) }] : []),
      ...(menu.selection ? [{ label: 'Copy', onSelect: () => copy(false) }] : []),
      ...(menu.editable && typeof navigator.clipboard?.readText === 'function' ? [{
        label: 'Paste',
        onSelect: () => void navigator.clipboard.readText()
          .then((text) => { if (text) send({ type: 'text', value: text }); })
          .catch(() => setNote({
            tone: 'bad',
            text: `Your browser didn’t let this page read the clipboard. Press ${IS_MAC ? '⌘V' : 'Ctrl+V'} to paste.`,
          })),
      }] : []),
    ];
    const link = menu.link;
    const links: PageMenuItem[] = link ? [
      { label: 'Open link in a new tab', onSelect: () => send({ type: 'tab_open', url: link }) },
      { label: 'Copy link address', onSelect: () => void keep(link) },
    ] : [];
    const first = (items: PageMenuItem[]) => items.map((item, index) => (index ? item : { ...item, separated: true }));
    return [
      { label: 'Back', disabled: !nav.canGoBack, onSelect: () => send({ type: 'back' }) },
      { label: 'Forward', disabled: !nav.canGoForward, onSelect: () => send({ type: 'forward' }) },
      { label: 'Reload', onSelect: () => send({ type: 'reload' }) },
      ...first(edits),
      ...first(links),
    ];
  };

  useTitle(embedded ? null : `${nav.title || 'Browser'} · ${nameOf(sandbox)}`);

  return (
    <WindowShell sandbox={sandbox} kind="browser" embedded={embedded}
      overlay={overlayOf({ phase: phaseOf(sandbox), link: state, kind: 'browser', shown })}
      onAction={(action) => { if (action === 'start') link?.open(); }}
      strip={live && tabs.tabs.length > 0 && (
        <Strip label="Tabs" active={tabs.active} addLabel="New tab" disabled={watching}
          items={tabs.tabs.map((tab) => ({ id: tab.id, label: tabLabel(tab) }))}
          closeLabel={(item) => `Close ${item.label}`}
          onPick={(id) => { if (id !== tabs.active) send({ type: 'tab_switch', id }); focusPad(); }}
          onClose={(id) => send({ type: 'tab_close', id })}
          onAdd={() => {
            send({ type: 'tab_open' });
            // A new tab is for typing an address into, as in any browser.
            address.current?.focus();
          }} />
      )}
      bar={
        <>
          <IconButton label="Back" disabled={!live || watching || !nav.canGoBack} onClick={() => send({ type: 'back' })}><BackIcon /></IconButton>
          <IconButton label="Forward" disabled={!live || watching || !nav.canGoForward} onClick={() => send({ type: 'forward' })}><ForwardIcon /></IconButton>
          <IconButton label={nav.loading ? 'Stop loading' : 'Reload'} disabled={!live || watching}
            onClick={() => send({ type: nav.loading ? 'stop' : 'reload' })}>
            {nav.loading ? <XIcon /> : <ReloadIcon />}
          </IconButton>
          <Address inputRef={address} shown={barAddress(going ?? nav.url)} disabled={!live || watching} label="Address"
            placeholder="Type an address, such as localhost:3000"
            onGo={(text) => {
              const url = typedAddress(text);
              setGoing(url);
              send({ type: 'navigate', url });
              // The page has the keyboard once it is asked for, as in any browser, and without a ring around it:
              // the ring says where Tab has arrived, and nobody tabbed here.
              focusPad();
            }} />
        </>
      }
>
      <div ref={area} className="relative h-full w-full overflow-hidden bg-surface-2">
        {live && !shown && (
          <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted">
            <Spin />Starting the browser…
          </div>
        )}
        {/* Before the page, where Tab from the address finds it: no Tab comes back out of the page (it is the page's). */}
        {live && agent !== 'none' && (
          <AgentBar state={agent} nudged={nudged}
            onTake={() => {
              send({ type: 'takeover' });
              // The page is this person's as soon as the sandbox says so: the keyboard is there already.
              focusPad();
            }}
            onHandBack={() => send({ type: 'handback' })} />
        )}
        {/* Never larger than life: a window made larger shows the page as it was until the page has grown too. */}
        <canvas ref={canvas} aria-hidden="true" style={size ? { width: size.width, height: size.height } : undefined}
          className={`block max-h-full max-w-full object-contain object-left-top ${shown ? '' : 'invisible'}`} />
        <textarea ref={pad} aria-label="The page in the sandbox’s browser"
          aria-description={`What is typed here goes to the page. ${IS_MAC ? 'Command' : 'Control'}+L leaves it for the address.`}
          tabIndex={dialog || asked || watching || crash !== 'none' ? -1 : 0} rows={1} wrap="off" spellCheck={false} autoCapitalize="off" autoComplete="off" autoCorrect="off"
          data-gramm="false" data-1p-ignore="true" data-lpignore="true"
          className={`sandbox-pad absolute inset-0 block h-full w-full touch-none resize-none overflow-hidden border-0 bg-transparent p-0 text-[16px] leading-none text-transparent caret-transparent ${ring ? 'outline-2 -outline-offset-2 outline-accent' : 'outline-none'}`}
          onFocus={() => setRing(!handed.current)}
          onBlur={() => { setRing(false); send({ type: 'release' }); }}
          onMouseDown={mouseDown}
          onMouseMove={(event) => { if (!pressed.current.size) motion.move({ ...point(event), mods: modsOf(event, IS_MAC) }); }}
          onMouseLeave={() => {
            if (pressed.current.size) return;
            motion.forget();
            // Off the page: whatever the pointer was over is not hovered any more.
            if (speaks.current >= 2) send({ type: 'mouse', kind: 'leave' });
          }}
          // A mouse's back and forward buttons are this window's, not the whole app's.
          onMouseUp={(event) => { if (event.button > 2) event.preventDefault(); }}
          onAuxClick={(event) => { if (event.button > 2) event.preventDefault(); }}
          onContextMenu={(event) => event.preventDefault()}
          onPointerDown={fingerDown} onPointerMove={fingerMove} onPointerUp={fingerUp} onPointerCancel={fingerGone}
          onKeyDown={key('down')} onKeyUp={key('up')}
          onPaste={paste}
          onCopy={(event) => { event.preventDefault(); copy(false); }}
          onCut={(event) => { event.preventDefault(); copy(true); }}
          onInput={input}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={composed}
          // Something dragged here from this computer is not the field's to take, nor the tab's to open.
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => event.preventDefault()} />
        {live && nav.loading && <LoadingBar />}
        {watching && (
          // Over the page while an agent has it: a press here reaches nothing, and shows what would.
          <div aria-hidden="true" data-agent-cover="" onPointerDown={nudge} onContextMenu={(event) => event.preventDefault()}
            className="absolute inset-0 z-10 cursor-default touch-none shadow-[inset_0_0_0_2px_var(--color-info)]" />
        )}
        <AgentPointer ref={mark} />
        {live && crash !== 'none' && (
          <PageCrashed state={crash} onReload={() => send({ type: 'reload' })} onRestart={() => send({ type: 'restart' })} />
        )}
        {listed && live && !dialog && (
          <PageSelect key={listed.id} select={listed} scale={shownScale()}
            onChoose={(index) => {
              send({ type: 'select', id: listed.id, ...(index === null ? {} : { index }) });
              setListed(null);
              focusPad();
            }} />
        )}
        {menu && <PageMenu at={menu} items={menuItems()} onClose={() => { setMenu(null); focusPad(); }} />}
        {note && <PageNote note={note} raised={live && agent !== 'none'} onClose={() => setNote(null)} />}
        {asked && live && !dialog && (
          <PageFileAsk key={asked.id} ask={asked} host={hostOf(nav.url)} onFiles={(files) => { void giveFiles(asked, files); }} />
        )}
        {dialog && live && (
          <PageDialog key={dialog.id} dialog={dialog} host={hostOf(nav.url)}
            onAnswer={(accept, text) => {
              send({ type: 'dialog', id: dialog.id, accept, ...(text === undefined ? {} : { text }) });
              setDialog(null);
              focusPad();
            }} />
        )}
      </div>
    </WindowShell>
  );
}

export const BrowserView = defineView('sandbox.browser', BrowserWindow, {
  label: 'Browser',
  fallback: <div className="flex h-full items-center justify-center text-muted"><Spin size={18} /></div>,
});
