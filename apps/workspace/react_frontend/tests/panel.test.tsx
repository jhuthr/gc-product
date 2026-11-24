import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AssistantPanel, PANEL_MIN, PANEL_WIDTH } from '../AssistantPanel';

beforeAll(() => {
  Object.defineProperty(window, 'innerWidth', { value: 1600, configurable: true });
  HTMLElement.prototype.setPointerCapture ??= () => undefined;
});
afterEach(cleanup);

function panel(width: number | null = null) {
  const onWidth = vi.fn();
  const onClose = vi.fn();
  render(<AssistantPanel width={width} onWidth={onWidth} onClose={onClose}><p>chat</p></AssistantPanel>);
  const edge = screen.getByTestId('assistant-resize');
  const drag = (from: number, ...to: number[]) => {
    fireEvent.pointerDown(edge, { button: 0, clientX: from, pointerId: 1 });
    to.forEach((x) => fireEvent.pointerMove(edge, { clientX: x, pointerId: 1 }));
    fireEvent.pointerUp(edge, { clientX: to.at(-1), pointerId: 1 });
  };
  return { onWidth, onClose, drag, width: () => parseInt(screen.getByTestId('assistant').style.width, 10) };
}

describe('the assistant panel', () => {
  it('opens at its usual width, or the one it was left at', () => {
    expect(panel().width()).toBe(PANEL_WIDTH);
    cleanup();
    expect(panel(600).width()).toBe(600);
  });

  it('widens when its edge is dragged left, follows the pointer, and keeps the width when let go', () => {
    const p = panel();
    fireEvent.pointerDown(screen.getByTestId('assistant-resize'), { button: 0, clientX: 1000, pointerId: 1 });
    fireEvent.pointerMove(screen.getByTestId('assistant-resize'), { clientX: 900, pointerId: 1 });
    expect(p.width()).toBe(PANEL_WIDTH + 100);
    expect(p.onWidth).not.toHaveBeenCalled();
    fireEvent.pointerUp(screen.getByTestId('assistant-resize'), { clientX: 900, pointerId: 1 });
    expect(p.onWidth).toHaveBeenCalledWith(PANEL_WIDTH + 100);
  });

  it('stops at its narrowest and at most of the window', () => {
    const p = panel();
    p.drag(1000, 1150);
    expect(p.onWidth).toHaveBeenLastCalledWith(PANEL_MIN);
    p.drag(1000, 0);
    expect(p.onWidth).toHaveBeenLastCalledWith(1600 * 0.7);
  });

  it('closes when dragged nearly shut', () => {
    const p = panel();
    p.drag(1000, 1150, 1300);
    expect(p.onClose).toHaveBeenCalledTimes(1);
    expect(p.onWidth).not.toHaveBeenCalled();
  });

  it('closes from its own button and from ⌘\\, and a double-click on the edge restores its usual width', () => {
    const p = panel(700);
    fireEvent.click(screen.getByTestId('close-assistant'));
    fireEvent.keyDown(window, { key: '\\', metaKey: true });
    expect(p.onClose).toHaveBeenCalledTimes(2);
    fireEvent.doubleClick(screen.getByTestId('assistant-resize'));
    expect(p.onWidth).toHaveBeenCalledWith(PANEL_WIDTH);
  });
});
