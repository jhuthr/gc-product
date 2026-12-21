import { useEffect } from 'react';

import type { CanvasController } from './controller';
import type { Direction } from './layout';

/**
 * The one key that changes mode. macOS takes ⌃Space for "Select the previous
 * input source" when several input sources are on; that shortcut has to be
 * turned off in System Settings for this one to arrive.
 */
export const LEADER = { ctrlKey: true, code: 'Space' };

const ARROWS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

export function isLeader(event: KeyboardEvent): boolean {
  return event.ctrlKey === LEADER.ctrlKey && event.code === LEADER.code && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** The leader as the bridge names it: a framed app sends it to the host (`gc/notifications/key`) instead of keeping it. */
export const HOST_KEYS = [{ code: LEADER.code, ctrl: true, meta: false, alt: false, shift: false }];

const isDelete = (event: KeyboardEvent) =>
  (event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat;

/**
 * Back or Forward through the window history: ⌥← / ⌥→ (Alt on Windows and
 * Linux), or ⌘[ / ⌘] on a Mac, as a browser's own keys.
 */
export function historyKey(event: KeyboardEvent): 'back' | 'forward' | null {
  if (event.shiftKey || event.ctrlKey) return null;
  if (event.altKey && !event.metaKey) return event.key === 'ArrowLeft' ? 'back' : event.key === 'ArrowRight' ? 'forward' : null;
  if (event.metaKey && !event.altKey) return event.code === 'BracketLeft' ? 'back' : event.code === 'BracketRight' ? 'forward' : null;
  return null;
}

/** Whether a key pressed at `target` is the workspace page's, not a field's: nothing has focus, or the canvas or its chrome does. */
function onPage(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.matches('input, textarea, select')) return false;
  return target === document.body || !!target.closest('.gc-canvas');
}

/** Whether a key pressed at `target` is the canvas's: nothing has focus, or the canvas itself does, and it is no field. */
function onCanvas(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.matches('input, textarea, select')) return false;
  return target === document.body || !!target.closest('.react-flow');
}

/**
 * ⌃Space moves between modes from anywhere on the page; inside a window, the
 * framed app forwards it over the bridge. Outside focus, Backspace or Delete
 * closes the selected windows, ⌥← / ⌥→ (⌘[ / ⌘]) go Back and Forward
 * between windows, and a window's frame is never left holding the keyboard.
 * In navigate the canvas also owns the arrows, Enter, Esc, + and −, and [ and ]
 * for Back and Forward; in every other mode no other key is touched. In focus
 * the history keys stay the app's: a browser window in the Sandbox uses them
 * for its own pages, and a Mac's text fields for moving by word.
 */
export function useCanvasKeyboard(canvas: CanvasController): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const consume = (act: () => void) => {
        event.preventDefault();
        event.stopPropagation();
        act();
      };
      if (isLeader(event)) return consume(() => event.repeat || canvas.toggleNavigate());
      if (isDelete(event) && canvas.state.mode !== 'focus' && onCanvas(event.target)) {
        if (canvas.closeSelected()) consume(() => undefined);
        return undefined;
      }
      const step = historyKey(event);
      if (step && canvas.state.mode !== 'focus' && onPage(event.target)) {
        return consume(() => (step === 'back' ? canvas.goBack() : canvas.goForward()));
      }
      if (canvas.state.mode !== 'navigate' || event.ctrlKey || event.metaKey || event.altKey) return undefined;
      if (event.key === '[') return consume(canvas.goBack);
      if (event.key === ']') return consume(canvas.goForward);
      const dir = ARROWS[event.key];
      if (dir) return consume(() => canvas.move(dir));
      if (event.key === 'Enter') return consume(canvas.openSelected);
      if (event.key === 'Escape') return consume(canvas.leaveNavigate);
      if (event.key === '+' || event.key === '=') return consume(() => canvas.zoomBy(1, true));
      if (event.key === '-' || event.key === '_') return consume(() => canvas.zoomBy(-1, true));
      return undefined;
    };
    // Outside focus the canvas owns the keyboard. An app that takes it for its frame, as a page does when it loads,
    // gives it back; otherwise Shift, ⌘ and Delete go to that app and the canvas never hears them.
    let reclaiming: ReturnType<typeof setTimeout> | undefined;
    const onBlur = () => {
      clearTimeout(reclaiming);
      // The frame is the active element only once the window's blur has been handled.
      reclaiming = setTimeout(() => {
        const active = document.activeElement;
        if (canvas.state.mode !== 'focus' && active instanceof HTMLIFrameElement && active.closest('.react-flow')) active.blur();
      });
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      clearTimeout(reclaiming);
    };
  }, [canvas]);
}
