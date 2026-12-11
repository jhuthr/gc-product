// A browser window's keyboard: what a key pressed on this computer is to the page in the sandbox
// (apps/sandbox/image/PROTOCOL.md, Browser WebSocket; tests/keys.test.ts).
//
// The page runs in a Chromium on Linux, and is told every key as this computer's own browser reports it: the
// character it types under the layout in use here, and where it sits on the keyboard. So a French or a
// Japanese keyboard types what it types everywhere else. What Linux does with another key than a Mac does
// (Command for shortcuts, Option for words and for more characters) is carried across.

/** Modifier bits, as Chromium counts them. */
export const ALT = 1;
export const CTRL = 2;
export const META = 4;
export const SHIFT = 8;

/** What is read of a `KeyboardEvent`. */
export interface KeyLike {
  key: string;
  code: string;
  keyCode: number;
  location: number;
  repeat: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  getModifierState?: (name: string) => boolean;
}

export interface KeyMessage {
  type: 'key';
  kind: 'down' | 'up';
  key: string;
  code: string;
  keyCode: number;
  location: number;
  mods: number;
  /** What the key types, when it types something. */
  text?: string;
  repeat?: true;
}

/** What the window does itself with a key, in place of the page. */
export type WindowAction = 'copy' | 'cut' | 'reload' | 'back' | 'forward' | 'address';

export type KeyAnswer =
  /** Left to this computer's browser: a paste, an input method's key, a zoom. Its default is not prevented. */
  | { to: 'browser' }
  /** The window's own. `action` is absent on the key's release and while it repeats. */
  | { to: 'window'; action?: WindowAction }
  /** The page's: these messages, in order. */
  | { to: 'page'; messages: KeyMessage[] };

const BROWSER: KeyAnswer = { to: 'browser' };
export const MODIFIERS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph']);
/** Keys that hold a state on this computer which the page has no use for: what they change arrives as text. */
const LOCKS = new Set(['CapsLock', 'NumLock', 'ScrollLock', 'Fn', 'FnLock', 'Hyper', 'Super', 'Symbol', 'SymbolLock']);
/** What a Mac moves a word at a time with Option, and Linux with Ctrl. */
const BY_WORD = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete']);

interface Named { key: string; code: string; keyCode: number }
const HOME: Named = { key: 'Home', code: 'Home', keyCode: 36 };
const END: Named = { key: 'End', code: 'End', keyCode: 35 };

/** One character, whatever it takes to write it down (an emoji is two UTF-16 units). */
const typesOne = (key: string): boolean => key.length === 1 || (key.length <= 4 && [...key].length === 1);

/** The modifier bits of a key, mouse or wheel event, for the page: a Mac's Command is the page's Ctrl. */
export function modsOf(event: Pick<KeyLike, 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>, mac: boolean): number {
  return (event.altKey ? ALT : 0) | (event.ctrlKey ? CTRL : 0) | (event.metaKey ? (mac ? CTRL : META) : 0) | (event.shiftKey ? SHIFT : 0);
}

/**
 * Whether AltGr made this character. It is a key of its own on some systems and Ctrl with Alt on Windows,
 * where a letter or a digit that comes out unchanged is a shortcut (Ctrl+Alt+S) and anything else was typed.
 */
function byAltGraph(event: KeyLike): boolean {
  if (event.getModifierState?.('AltGraph')) return true;
  return event.ctrlKey && event.altKey && !event.metaKey && !/^[a-z0-9]$/i.test(event.key);
}

/**
 * A key as the page gets it: these messages, in order. Empty for a key the page is not told of.
 * `kind` is whether it went down or came up; `mac` whether this computer is a Mac.
 */
export function pageKeys(event: KeyLike, kind: 'down' | 'up', mac: boolean): KeyMessage[] {
  const { key } = event;
  if (!key || LOCKS.has(key)) return [];

  let mods = modsOf(event, mac);
  let named: Named = { key, code: event.code, keyCode: event.keyCode };
  /** A key pressed and let go ahead of this one, to do in two steps what Linux has no one key for. */
  let before: { named: Named; mods: number } | null = null;
  const modifier = MODIFIERS.has(key);

  if (mac && key === 'Meta') {
    named = { key: 'Control', code: event.code === 'MetaRight' ? 'ControlRight' : 'ControlLeft', keyCode: 17 };
  } else if (mac && event.metaKey && !event.altKey && !event.ctrlKey) {
    // The ends of the line and of the page: Command and an arrow on a Mac, keys of their own on Linux.
    const shift = mods & SHIFT;
    if (key === 'ArrowLeft') [named, mods] = [HOME, shift];
    else if (key === 'ArrowRight') [named, mods] = [END, shift];
    else if (key === 'ArrowUp') named = HOME;
    else if (key === 'ArrowDown') named = END;
    else if (key === 'Backspace') [before, mods] = [{ named: HOME, mods: SHIFT }, 0];
    else if (key === 'Delete') [before, mods] = [{ named: END, mods: SHIFT }, 0];
  } else if (mac && event.altKey && !event.metaKey && !event.ctrlKey && BY_WORD.has(key)) {
    mods = (mods & ~ALT) | CTRL;
  }

  let text: string | undefined;
  if (!modifier && typesOne(key)) {
    if (!mac && byAltGraph(event)) {
      mods &= ~(CTRL | ALT);
      text = key;
    } else if (mac && event.altKey && !event.metaKey && !event.ctrlKey) {
      // Option made this character. On Linux Alt types nothing, so the page gets the character without it.
      mods &= ~ALT;
      text = key;
    } else if (!(mods & (CTRL | META | ALT))) {
      text = key;
    }
  }

  const message = (how: 'down' | 'up', which: Named, bits: number, typed?: string): KeyMessage => ({
    type: 'key', kind: how, key: which.key, code: which.code, keyCode: which.keyCode, location: event.location, mods: bits,
    ...(typed && how === 'down' ? { text: typed } : {}),
    ...(event.repeat && how === 'down' ? { repeat: true as const } : {}),
  });

  // While Command is held a Mac never says that another key came up, so that key goes down and up at once.
  const whole = mac && event.metaKey && !modifier;
  if (kind === 'up') return whole ? [] : [message('up', named, mods)];
  const messages: KeyMessage[] = [];
  if (before) messages.push(message('down', before.named, before.mods), message('up', before.named, before.mods));
  messages.push(message('down', named, mods, text));
  if (whole) messages.push(message('up', named, mods));
  return messages;
}

/** Where a key goes. The caller prevents the event's default for everything but `browser`. */
export function keyAnswer(event: KeyLike, kind: 'down' | 'up', mac: boolean): KeyAnswer {
  const { key } = event;
  // An input method is at work, or a dead key waits for its letter: the text comes by itself, as text.
  if (event.isComposing || event.keyCode === 229 || key === 'Process' || key === 'Dead' || key === 'Unidentified' || !key) return BROWSER;
  // This computer's own: full screen and its developer tools.
  if (key === 'F11' || key === 'F12') return BROWSER;

  const lower = key.length === 1 ? key.toLowerCase() : key;
  /** The key shortcuts are made with here. */
  const primary = (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey;
  if (primary) {
    // The paste this makes is an event of its own, which carries this computer's clipboard (BrowserView).
    if (lower === 'v') return BROWSER;
    // This page's own zoom: the picture of the sandbox's page grows with it.
    if (key === '+' || key === '=' || key === '-' || key === '_' || key === '0') return BROWSER;
  }
  if (!mac && key === 'Insert' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) return BROWSER;

  const act = (action: WindowAction): KeyAnswer => (kind === 'down' && !event.repeat ? { to: 'window', action } : { to: 'window' });
  if (primary && !event.shiftKey) {
    // The sandbox's clipboard is not this computer's: copy and cut are carried across, not typed.
    if (lower === 'c') return act('copy');
    if (lower === 'x') return act('cut');
    if (lower === 'l') return act('address');
    if (mac && key === '[') return act('back');
    if (mac && key === ']') return act('forward');
  }
  if ((primary && lower === 'r') || key === 'F5' || key === 'BrowserRefresh') return act('reload');
  // Out of the page with the keyboard alone: every other key, Tab among them, is the page's.
  if (key === 'F6') return act('address');
  if (!mac && event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    if (key === 'ArrowLeft') return act('back');
    if (key === 'ArrowRight') return act('forward');
    if (lower === 'd') return act('address');
  }
  if (key === 'BrowserBack') return act('back');
  if (key === 'BrowserForward') return act('forward');

  return { to: 'page', messages: pageKeys(event, kind, mac) };
}

/** One of the page's keys, pressed and let go: what an on-screen keyboard's Backspace or Enter becomes. */
export function keyPress(named: Named, mods = 0): KeyMessage[] {
  const base = { type: 'key' as const, key: named.key, code: named.code, keyCode: named.keyCode, location: 0, mods };
  return [{ ...base, kind: 'down' }, { ...base, kind: 'up' }];
}

/** What an edit made without a key press (`InputEvent.inputType`) is as a key. */
export const INPUT_KEYS: Record<string, KeyMessage[]> = {
  deleteContentBackward: keyPress({ key: 'Backspace', code: 'Backspace', keyCode: 8 }),
  deleteContentForward: keyPress({ key: 'Delete', code: 'Delete', keyCode: 46 }),
  deleteWordBackward: keyPress({ key: 'Backspace', code: 'Backspace', keyCode: 8 }, CTRL),
  deleteWordForward: keyPress({ key: 'Delete', code: 'Delete', keyCode: 46 }, CTRL),
  insertLineBreak: keyPress({ key: 'Enter', code: 'Enter', keyCode: 13 }),
  insertParagraph: keyPress({ key: 'Enter', code: 'Enter', keyCode: 13 }),
};
