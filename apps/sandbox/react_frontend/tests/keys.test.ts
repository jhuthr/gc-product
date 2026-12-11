import { describe, expect, it } from 'vitest';

import { ALT, CTRL, INPUT_KEYS, META, SHIFT, keyAnswer, modsOf, pageKeys, type KeyLike, type KeyMessage } from '../windows/keys';

/** A key event, as a browser reports it. */
const press = (key: string, code: string, keyCode: number, more: Partial<KeyLike> = {}): KeyLike => ({
  key, code, keyCode, location: 0, repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...more,
});
const A = (more: Partial<KeyLike> = {}) => press('a', 'KeyA', 65, more);
const LEFT = (more: Partial<KeyLike> = {}) => press('ArrowLeft', 'ArrowLeft', 37, more);

/** What the page is told of a key going down. */
const down = (event: KeyLike, mac = false): KeyMessage[] => {
  const answer = keyAnswer(event, 'down', mac);
  if (answer.to !== 'page') throw new Error(`the key went to the ${answer.to}`);
  return answer.messages;
};
const up = (event: KeyLike, mac = false): KeyMessage[] => {
  const answer = keyAnswer(event, 'up', mac);
  if (answer.to !== 'page') throw new Error(`the key went to the ${answer.to}`);
  return answer.messages;
};
/** A message, less what is the same for every key. */
const brief = ({ kind, key, mods, text }: KeyMessage) => ({ kind, key, mods, ...(text === undefined ? {} : { text }) });

describe('a key the page gets', () => {
  it('is carried as the browser reported it, with what it types', () => {
    expect(down(A())).toEqual([{ type: 'key', kind: 'down', key: 'a', code: 'KeyA', keyCode: 65, location: 0, mods: 0, text: 'a' }]);
    expect(up(A())).toEqual([{ type: 'key', kind: 'up', key: 'a', code: 'KeyA', keyCode: 65, location: 0, mods: 0 }]);
  });

  it('types what this computer’s layout makes of it, whatever key it is on', () => {
    // A French keyboard's 2 key types é; with Shift, 2.
    expect(down(press('é', 'Digit2', 50)).map(brief)).toEqual([{ kind: 'down', key: 'é', mods: 0, text: 'é' }]);
    expect(down(press('2', 'Digit2', 50, { shiftKey: true })).map(brief)).toEqual([{ kind: 'down', key: '2', mods: SHIFT, text: '2' }]);
    expect(down(press('A', 'KeyA', 65, { shiftKey: true })).map(brief)).toEqual([{ kind: 'down', key: 'A', mods: SHIFT, text: 'A' }]);
    expect(down(press(' ', 'Space', 32))[0].text).toBe(' ');
  });

  it('types a character that takes two units to write down', () => {
    expect(down(press('😀', '', 0))[0].text).toBe('😀');
  });

  it('types nothing when it is not a character', () => {
    for (const event of [press('Enter', 'Enter', 13), press('Tab', 'Tab', 9), press('Escape', 'Escape', 27), LEFT(), press('F2', 'F2', 113)]) {
      expect(down(event)[0]).not.toHaveProperty('text');
    }
  });

  it('says where on the keyboard it is, and that it is held down', () => {
    expect(down(press('Enter', 'NumpadEnter', 13, { location: 3 }))[0]).toMatchObject({ code: 'NumpadEnter', location: 3 });
    expect(down(press('Shift', 'ShiftRight', 16, { location: 2, shiftKey: true }))[0]).toMatchObject({ key: 'Shift', location: 2, mods: SHIFT });
    expect(down(A({ repeat: true }))[0].repeat).toBe(true);
    expect(down(A())[0]).not.toHaveProperty('repeat');
  });

  it('types nothing with Ctrl, Alt or the Windows key held: that is a shortcut', () => {
    expect(down(A({ ctrlKey: true })).map(brief)).toEqual([{ kind: 'down', key: 'a', mods: CTRL }]);
    expect(down(press('f', 'KeyF', 70, { altKey: true })).map(brief)).toEqual([{ kind: 'down', key: 'f', mods: ALT }]);
    expect(down(A({ metaKey: true })).map(brief)).toEqual([{ kind: 'down', key: 'a', mods: META }]);
    expect(down(press('Z', 'KeyZ', 90, { ctrlKey: true, shiftKey: true })).map(brief)).toEqual([{ kind: 'down', key: 'Z', mods: CTRL | SHIFT }]);
  });

  it('types what AltGr made, without the Ctrl and Alt that AltGr is', () => {
    const altGraph = { getModifierState: (name: string) => name === 'AltGraph' };
    expect(down(press('@', 'KeyQ', 81, altGraph)).map(brief)).toEqual([{ kind: 'down', key: '@', mods: 0, text: '@' }]);
    // On Windows AltGr is Ctrl with Alt.
    expect(down(press('€', 'KeyE', 69, { ctrlKey: true, altKey: true })).map(brief)).toEqual([{ kind: 'down', key: '€', mods: 0, text: '€' }]);
    // A letter that comes out unchanged was a shortcut.
    expect(down(press('s', 'KeyS', 83, { ctrlKey: true, altKey: true })).map(brief)).toEqual([{ kind: 'down', key: 's', mods: CTRL | ALT }]);
  });

  it('is not told of the keys that only change what others type here', () => {
    expect(down(press('CapsLock', 'CapsLock', 20))).toEqual([]);
    expect(up(press('NumLock', 'NumLock', 144))).toEqual([]);
  });
});

describe('a Mac’s keys, for a page on Linux', () => {
  it('sends Command as Ctrl, which is what shortcuts take there', () => {
    expect(down(press('Meta', 'MetaLeft', 91, { metaKey: true }), true)[0]).toMatchObject({ key: 'Control', code: 'ControlLeft', keyCode: 17, mods: CTRL });
    expect(up(press('Meta', 'MetaRight', 93), true)[0]).toMatchObject({ key: 'Control', code: 'ControlRight', mods: 0 });
  });

  it('sends a key pressed with Command down and up at once, as a Mac never says it came up', () => {
    expect(down(A({ metaKey: true }), true).map(brief)).toEqual([{ kind: 'down', key: 'a', mods: CTRL }, { kind: 'up', key: 'a', mods: CTRL }]);
    expect(up(A({ metaKey: true }), true)).toEqual([]);
  });

  it('sends Command with an arrow as the key Linux has for the end of a line or of the page', () => {
    expect(down(LEFT({ metaKey: true }), true).map(brief)).toEqual([{ kind: 'down', key: 'Home', mods: 0 }, { kind: 'up', key: 'Home', mods: 0 }]);
    expect(down(press('ArrowRight', 'ArrowRight', 39, { metaKey: true, shiftKey: true }), true).map(brief)[0]).toEqual({ kind: 'down', key: 'End', mods: SHIFT });
    expect(down(press('ArrowUp', 'ArrowUp', 38, { metaKey: true }), true).map(brief)[0]).toEqual({ kind: 'down', key: 'Home', mods: CTRL });
    expect(down(press('ArrowDown', 'ArrowDown', 40, { metaKey: true }), true).map(brief)[0]).toEqual({ kind: 'down', key: 'End', mods: CTRL });
  });

  it('deletes to the start of the line in two steps: select it, then delete', () => {
    expect(down(press('Backspace', 'Backspace', 8, { metaKey: true }), true).map(brief)).toEqual([
      { kind: 'down', key: 'Home', mods: SHIFT }, { kind: 'up', key: 'Home', mods: SHIFT },
      { kind: 'down', key: 'Backspace', mods: 0 }, { kind: 'up', key: 'Backspace', mods: 0 },
    ]);
  });

  it('moves and deletes a word at a time with Option, as Linux does with Ctrl', () => {
    expect(down(LEFT({ altKey: true }), true).map(brief)).toEqual([{ kind: 'down', key: 'ArrowLeft', mods: CTRL }]);
    expect(down(press('Backspace', 'Backspace', 8, { altKey: true, shiftKey: true }), true).map(brief)).toEqual([{ kind: 'down', key: 'Backspace', mods: CTRL | SHIFT }]);
  });

  it('types the character Option made, without the Alt that would make it a shortcut there', () => {
    expect(down(press('∂', 'KeyD', 68, { altKey: true }), true).map(brief)).toEqual([{ kind: 'down', key: '∂', mods: 0, text: '∂' }]);
  });

  it('leaves Ctrl as Ctrl: Ctrl+C is a terminal’s interrupt, not a copy', () => {
    expect(down(press('c', 'KeyC', 67, { ctrlKey: true }), true).map(brief)).toEqual([{ kind: 'down', key: 'c', mods: CTRL }]);
  });
});

describe('a key left to this computer’s browser', () => {
  const left = (event: KeyLike, mac = false) => expect(keyAnswer(event, 'down', mac)).toEqual({ to: 'browser' });

  it('is an input method’s, whose text comes by itself', () => {
    left(A({ isComposing: true }));
    left(press('Process', 'KeyA', 229));
    left(press('a', 'KeyA', 229));
    left(press('Dead', 'BracketLeft', 219));
    left(press('Unidentified', '', 0));
  });

  it('is a paste, which is an event of its own with this computer’s clipboard in it', () => {
    left(press('v', 'KeyV', 86, { ctrlKey: true }));
    left(press('V', 'KeyV', 86, { ctrlKey: true, shiftKey: true }));
    left(press('v', 'KeyV', 86, { metaKey: true }), true);
    left(press('Insert', 'Insert', 45, { shiftKey: true }));
    // Ctrl+V on a Mac is not a paste.
    expect(keyAnswer(press('v', 'KeyV', 86, { ctrlKey: true }), 'down', true).to).toBe('page');
  });

  it('is this page’s own zoom, full screen or developer tools', () => {
    left(press('=', 'Equal', 187, { ctrlKey: true }));
    left(press('-', 'Minus', 189, { metaKey: true }), true);
    left(press('0', 'Digit0', 48, { ctrlKey: true }));
    left(press('F11', 'F11', 122));
    left(press('F12', 'F12', 123));
  });
});

describe('a key the window takes itself', () => {
  const action = (event: KeyLike, mac = false) => {
    const answer = keyAnswer(event, 'down', mac);
    return answer.to === 'window' ? answer.action : `to the ${answer.to}`;
  };

  it('copies and cuts across to this computer’s clipboard', () => {
    expect(action(press('c', 'KeyC', 67, { ctrlKey: true }))).toBe('copy');
    expect(action(press('x', 'KeyX', 88, { ctrlKey: true }))).toBe('cut');
    expect(action(press('c', 'KeyC', 67, { metaKey: true }), true)).toBe('copy');
    // With Shift it is the page's: a terminal's own copy, the developer tools' picker.
    expect(action(press('C', 'KeyC', 67, { ctrlKey: true, shiftKey: true }))).toBe('to the page');
  });

  it('acts once: not again while the key repeats, nor when it comes up', () => {
    expect(keyAnswer(press('c', 'KeyC', 67, { ctrlKey: true, repeat: true }), 'down', false)).toEqual({ to: 'window' });
    expect(keyAnswer(press('c', 'KeyC', 67, { ctrlKey: true }), 'up', false)).toEqual({ to: 'window' });
  });

  it('reloads, goes back and forward, and goes to the address, by the keys a browser has for them', () => {
    expect(action(press('r', 'KeyR', 82, { ctrlKey: true }))).toBe('reload');
    expect(action(press('R', 'KeyR', 82, { ctrlKey: true, shiftKey: true }))).toBe('reload');
    expect(action(press('F5', 'F5', 116))).toBe('reload');
    expect(action(press('r', 'KeyR', 82, { metaKey: true }), true)).toBe('reload');
    expect(action(LEFT({ altKey: true }))).toBe('back');
    expect(action(press('ArrowRight', 'ArrowRight', 39, { altKey: true }))).toBe('forward');
    expect(action(press('[', 'BracketLeft', 219, { metaKey: true }), true)).toBe('back');
    expect(action(press(']', 'BracketRight', 221, { metaKey: true }), true)).toBe('forward');
    expect(action(press('BrowserBack', 'BrowserBack', 166))).toBe('back');
    expect(action(press('l', 'KeyL', 76, { ctrlKey: true }))).toBe('address');
    expect(action(press('d', 'KeyD', 68, { altKey: true }))).toBe('address');
    expect(action(press('F6', 'F6', 117))).toBe('address');
    expect(action(press('l', 'KeyL', 76, { metaKey: true }), true)).toBe('address');
  });
});

describe('what else the keyboard code gives', () => {
  it('counts the modifiers of any event as the page does', () => {
    const held = { altKey: true, ctrlKey: false, metaKey: true, shiftKey: true };
    expect(modsOf(held, false)).toBe(ALT | META | SHIFT);
    expect(modsOf(held, true)).toBe(ALT | CTRL | SHIFT);
  });

  it('gives a key as the page gets it, for a shortcut the window found no use for', () => {
    const interrupt = press('c', 'KeyC', 67, { ctrlKey: true });
    expect([...pageKeys(interrupt, 'down', false), ...pageKeys(interrupt, 'up', false)].map(brief)).toEqual([
      { kind: 'down', key: 'c', mods: CTRL }, { kind: 'up', key: 'c', mods: CTRL },
    ]);
  });

  it('makes a key press of an edit an on-screen keyboard made', () => {
    expect(INPUT_KEYS.deleteContentBackward.map(brief)).toEqual([{ kind: 'down', key: 'Backspace', mods: 0 }, { kind: 'up', key: 'Backspace', mods: 0 }]);
    expect(INPUT_KEYS.deleteWordBackward[0]).toMatchObject({ key: 'Backspace', mods: CTRL });
    expect(INPUT_KEYS.insertLineBreak[0]).toMatchObject({ key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(INPUT_KEYS.insertText).toBeUndefined();
  });
});
