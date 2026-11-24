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
});
