import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CanvasState, modeOf } from '../canvasState';
import type { CanvasController } from '../controller';
import { useCanvasKeyboard } from '../keyboard';

describe('the canvas’s state', () => {
  it('is in one mode at a time, focus first', () => {
    const state = new CanvasState();
    expect(state.mode).toBe('canvas');
    state.set({ navigating: true });
    expect(state.mode).toBe('navigate');
    state.set({ focusedId: 'w1' });
    expect(modeOf(state.get())).toBe('focus');
  });

  it('tells its readers only when something changed', () => {
    const state = new CanvasState();
    const heard = vi.fn();
    state.subscribe(heard);

    state.set({ focusedId: null, guides: [] });
    expect(heard).not.toHaveBeenCalled();

    state.set({ focusedId: 'w1' });
    state.set({ focusedId: 'w1' });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('the keyboard', () => {
  afterEach(cleanup);

  function canvasIn(mode: 'canvas' | 'navigate' | 'focus') {
    const canvas = {
      state: { mode },
      toggleNavigate: vi.fn(), move: vi.fn(), openSelected: vi.fn(), leaveNavigate: vi.fn(), zoomBy: vi.fn(),
      closeSelected: vi.fn(() => true), goBack: vi.fn(), goForward: vi.fn(),
    };
    renderHook(() => useCanvasKeyboard(canvas as unknown as CanvasController));
    return canvas;
  }
  const press = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    document.body.dispatchEvent(event);
    return event;
  };

  it('⌃Space changes mode from anywhere, and the page never sees it', () => {
    for (const mode of ['canvas', 'navigate', 'focus'] as const) {
      const canvas = canvasIn(mode);
      const event = press({ ctrlKey: true, code: 'Space', key: ' ' });
      expect(canvas.toggleNavigate).toHaveBeenCalledTimes(1);
      expect(event.defaultPrevented).toBe(true);
      // Held down, it changes mode once.
      expect(press({ ctrlKey: true, code: 'Space', key: ' ', repeat: true }).defaultPrevented).toBe(true);
      expect(canvas.toggleNavigate).toHaveBeenCalledTimes(1);
      cleanup();
    }
  });

  it('owns the arrows, Enter, Esc, + and − in navigate', () => {
    const canvas = canvasIn('navigate');
    press({ key: 'ArrowLeft' });
    press({ key: 'ArrowDown' });
    press({ key: 'Enter' });
    press({ key: '=' });
    press({ key: '-' });
    press({ key: 'Escape' });
    expect(canvas.move.mock.calls).toEqual([['left'], ['down']]);
    expect(canvas.openSelected).toHaveBeenCalledTimes(1);
    expect(canvas.zoomBy.mock.calls).toEqual([[1, true], [-1, true]]);
    expect(canvas.leaveNavigate).toHaveBeenCalledTimes(1);
  });

  it('touches no other key outside navigate, so Esc and the arrows reach the app', () => {
    for (const mode of ['canvas', 'focus'] as const) {
      const canvas = canvasIn(mode);
      const events = [press({ key: 'Escape' }), press({ key: 'ArrowLeft' }), press({ key: 'Enter' }), press({ code: 'Space', key: ' ' })];
      expect(events.some((e) => e.defaultPrevented)).toBe(false);
      expect(canvas.move).not.toHaveBeenCalled();
      expect(canvas.leaveNavigate).not.toHaveBeenCalled();
      expect(canvas.toggleNavigate).not.toHaveBeenCalled();
      cleanup();
    }
  });

  it('goes Back and Forward on ⌥← / ⌥→ and ⌘[ / ⌘] on the canvas and in navigate, and the browser never sees them', () => {
    for (const mode of ['canvas', 'navigate'] as const) {
      const canvas = canvasIn(mode);
      const events = [
        press({ key: 'ArrowLeft', altKey: true }),
        press({ key: 'ArrowRight', altKey: true }),
        press({ key: '[', code: 'BracketLeft', metaKey: true }),
        press({ key: ']', code: 'BracketRight', metaKey: true }),
      ];
      expect(events.every((e) => e.defaultPrevented)).toBe(true);
      expect(canvas.goBack).toHaveBeenCalledTimes(2);
      expect(canvas.goForward).toHaveBeenCalledTimes(2);
      expect(canvas.move).not.toHaveBeenCalled();
      // With another modifier it is some other shortcut.
      expect(press({ key: 'ArrowLeft', altKey: true, shiftKey: true }).defaultPrevented).toBe(false);
      expect(press({ key: 'ArrowLeft', altKey: true, ctrlKey: true }).defaultPrevented).toBe(false);
      expect(canvas.goBack).toHaveBeenCalledTimes(2);
      cleanup();
    }
  });

  it('goes Back and Forward on [ and ] in navigate alone', () => {
    const navigating = canvasIn('navigate');
    expect(press({ key: '[', code: 'BracketLeft' }).defaultPrevented).toBe(true);
    expect(press({ key: ']', code: 'BracketRight' }).defaultPrevented).toBe(true);
    expect(navigating.goBack).toHaveBeenCalledTimes(1);
    expect(navigating.goForward).toHaveBeenCalledTimes(1);
    cleanup();
    const onCanvas = canvasIn('canvas');
    expect(press({ key: '[', code: 'BracketLeft' }).defaultPrevented).toBe(false);
    expect(onCanvas.goBack).not.toHaveBeenCalled();
  });

  it('leaves the history keys to the focused window’s app, and to a field', () => {
    const focused = canvasIn('focus');
    const inFocus = [press({ key: 'ArrowLeft', altKey: true }), press({ key: '[', code: 'BracketLeft', metaKey: true }), press({ key: '[', code: 'BracketLeft' })];
    expect(inFocus.some((e) => e.defaultPrevented)).toBe(false);
    expect(focused.goBack).not.toHaveBeenCalled();
    cleanup();

    const canvas = canvasIn('canvas');
    const field = document.body.appendChild(document.createElement('input'));
    const typed = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
    field.dispatchEvent(typed);
    field.remove();
    expect(typed.defaultPrevented).toBe(false);
    expect(canvas.goBack).not.toHaveBeenCalled();
  });

  it('closes the selected windows on Backspace or Delete, outside focus', () => {
    for (const mode of ['canvas', 'navigate'] as const) {
      const canvas = canvasIn(mode);
      expect(press({ key: 'Backspace' }).defaultPrevented).toBe(true);
      expect(press({ key: 'Delete' }).defaultPrevented).toBe(true);
      expect(canvas.closeSelected).toHaveBeenCalledTimes(2);
      // With a modifier it is some other shortcut, and held down it closes once.
      press({ key: 'Backspace', metaKey: true });
      press({ key: 'Backspace', repeat: true });
      expect(canvas.closeSelected).toHaveBeenCalledTimes(2);
      cleanup();
    }
    const focused = canvasIn('focus');
    expect(press({ key: 'Backspace' }).defaultPrevented).toBe(false);
    expect(focused.closeSelected).not.toHaveBeenCalled();
  });

  it('leaves Backspace to a field, and to a press with nothing selected', () => {
    const canvas = canvasIn('canvas');
    const field = document.body.appendChild(document.createElement('input'));
    const typed = new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true });
    field.dispatchEvent(typed);
    field.remove();
    expect(typed.defaultPrevented).toBe(false);
    expect(canvas.closeSelected).not.toHaveBeenCalled();

    canvas.closeSelected.mockReturnValue(false);
    expect(press({ key: 'Backspace' }).defaultPrevented).toBe(false);
  });

  it('takes the keyboard back from a window’s frame outside focus, and leaves it there in focus', () => {
    vi.useFakeTimers();
    try {
      const flow = document.body.appendChild(document.createElement('div'));
      flow.className = 'react-flow';
      const frame = flow.appendChild(document.createElement('iframe'));
      frame.tabIndex = 0;
      const blur = vi.spyOn(frame, 'blur');
      /** The frame takes the keyboard, which the page hears as its own window losing it; answers whether it was taken back. */
      const takenBack = () => {
        blur.mockClear();
        frame.focus();
        expect(document.activeElement).toBe(frame);
        window.dispatchEvent(new Event('blur'));
        vi.runAllTimers();
        return blur.mock.calls.length > 0;
      };

      const canvas = canvasIn('canvas');
      expect(takenBack()).toBe(true);
      canvas.state.mode = 'focus';
      expect(takenBack()).toBe(false);

      // A frame that is not a window's, such as one beside the canvas, keeps what it took.
      canvas.state.mode = 'canvas';
      document.body.appendChild(frame);
      expect(takenBack()).toBe(false);
      flow.remove();
      frame.remove();
    } finally {
      vi.useRealTimers();
    }
  });
});
