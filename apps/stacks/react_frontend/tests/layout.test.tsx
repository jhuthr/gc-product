import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

const auth = vi.hoisted(() => ({ principalEntityId: 'gc://local/alice' as string | null }));
vi.mock('@graphcore/react-kernel', () => ({ useAuth: () => auth }));

import {
  DEFAULT_LAYOUT, LIMITS, ResizeHandle, isPanelKey, layoutKey, loadLayout, resetLayoutCache, saveLayout, shownWidth, useLayout,
} from '../layout';

function Probe() {
  const [layout, set] = useLayout();
  return (
    <div>
      <output data-testid="layout">{JSON.stringify(layout)}</output>
      <button type="button" onClick={() => set({ contents: { width: 280, open: false } })}>change</button>
      <button type="button" onClick={() => set({ comments: { width: 500 } }, { persist: false })}>drag</button>
    </div>
  );
}
const shown = () => JSON.parse(screen.getByTestId('layout').textContent!);

beforeEach(() => { localStorage.clear(); resetLayoutCache(); auth.principalEntityId = 'gc://local/alice'; });
afterEach(() => { cleanup(); localStorage.clear(); });

describe('the reading layout is kept per person', () => {
  it('starts from the default', () => {
    render(<Probe />);
    expect(shown()).toEqual(DEFAULT_LAYOUT);
  });

  it('is stored under the signed-in person and restored on load', () => {
    const first = render(<Probe />);
    fireEvent.click(screen.getByText('change'));
    expect(JSON.parse(localStorage.getItem(layoutKey('gc://local/alice'))!).contents).toEqual({ width: 280, open: false });
    first.unmount();
    resetLayoutCache(); // a reload
    render(<Probe />);
    expect(shown().contents).toEqual({ width: 280, open: false });
  });

  it('is not shared between people on one browser', () => {
    const first = render(<Probe />);
    fireEvent.click(screen.getByText('change'));
    first.unmount();
    auth.principalEntityId = 'gc://local/bob';
    resetLayoutCache();
    render(<Probe />);
    expect(shown()).toEqual(DEFAULT_LAYOUT);
    expect(localStorage.getItem(layoutKey('gc://local/bob'))).toBeNull();
  });

  it('changes on the page during a drag and is stored only when it ends', () => {
    render(<Probe />);
    fireEvent.click(screen.getByText('drag'));
    expect(shown().comments.width).toBe(500);
    expect(localStorage.getItem(layoutKey('gc://local/alice'))).toBeNull();
  });

  it('is not stored for nobody', () => {
    auth.principalEntityId = null;
    render(<Probe />);
    fireEvent.click(screen.getByText('change'));
    expect(localStorage.length).toBe(0);
  });

  it('ignores a broken or out-of-range stored value', () => {
    localStorage.setItem(layoutKey('a'), '{not json');
    expect(loadLayout(localStorage, 'a')).toEqual(DEFAULT_LAYOUT);
    saveLayout(localStorage, 'a', { contents: { width: 5000, open: false }, comments: { width: 10, open: true } });
    expect(loadLayout(localStorage, 'a')).toEqual({
      contents: { width: LIMITS.contents.max, open: false }, comments: { width: LIMITS.comments.min, open: true },
    });
  });
});

describe('panel widths', () => {
  it('give way so the document keeps its room', () => {
    expect(shownWidth('comments', 500, 2000)).toBe(500);
    expect(shownWidth('comments', 500, 760)).toBe(360);
    expect(shownWidth('comments', 500, 500)).toBe(LIMITS.comments.min);
  });

  it('follow a drag of the edge, within the limits', () => {
    const onResize = vi.fn();
    render(<ResizeHandle side="left" label="Resize contents" width={320} min={200} max={560} onResize={onResize} />);
    const handle = screen.getByRole('separator', { name: 'Resize contents' });
    handle.setPointerCapture = () => {};
    act(() => {
      fireEvent.pointerDown(handle, { button: 0, clientX: 320, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: 400, pointerId: 1 });
      fireEvent.pointerUp(handle, { clientX: 1000, pointerId: 1 });
    });
    expect(onResize.mock.calls).toEqual([[400, false], [560, true]]);
  });

  it('a right panel grows as its edge moves left; arrows move it too', () => {
    const onResize = vi.fn();
    render(<ResizeHandle side="right" label="Resize comments" width={320} min={240} max={560} onResize={onResize} />);
    const handle = screen.getByRole('separator');
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(onResize).toHaveBeenCalledWith(336, true);
  });
});

describe('shortcuts', () => {
  it('⌘⌥[ is the contents, ⌘⌥] the comments', () => {
    expect(isPanelKey(new KeyboardEvent('keydown', { metaKey: true, altKey: true, code: 'BracketLeft' }), 'contents')).toBe(true);
    expect(isPanelKey(new KeyboardEvent('keydown', { ctrlKey: true, altKey: true, code: 'BracketRight' }), 'comments')).toBe(true);
    expect(isPanelKey(new KeyboardEvent('keydown', { metaKey: true, code: 'BracketRight' }), 'comments')).toBe(false);
  });
});
