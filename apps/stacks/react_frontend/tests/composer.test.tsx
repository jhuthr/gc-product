import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  useStrategy: () => ({ run: vi.fn(), busy: false, error: null }),
  useChildren: () => [],
  useEntity: () => null,
  useAuth: () => ({ principalEntityId: 'gc://local/alice' }),
}));

import { Margin } from '../DocumentView';
import type { DocumentEntity } from '../shared';

const doc: DocumentEntity = {
  entity_id: 'gc://b/d1', entity_type_id: 'stacks.Document', title: 'Handbook', version: 2,
  body: 'Intro.\n\nMuch further down, the passage to discuss.',
} as DocumentEntity;

/** A box at `top` on screen, as `getBoundingClientRect` reports it. */
const at = (top: number) => ({ top, bottom: top + 20, left: 0, right: 100, width: 100, height: 20, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

let mark: HTMLElement;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  // The passage being commented on, as Reading marks it.
  mark = document.createElement('mark');
  mark.dataset.threads = 'composing';
  document.body.appendChild(mark);
});
afterEach(() => { cleanup(); mark.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('the new comment card', () => {
  it('opens beside its passage, wherever the page has scrolled or reflowed since the selection', () => {
    // The column's top is at 100 on screen and the passage is at 700. The selection was measured at 250 on
    // screen before the column opened and moved the text, so where it was is stale: only the mark is where it is.
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === mark) return at(700);
      if (this.getAttribute('aria-label') === 'Comments') return at(100);
      return at(0);
    });
    render(<Margin doc={doc} threads={[]} active={null} setActive={() => undefined} positioned
      composing={{ quote: 'the passage to discuss', start: 25, top: 250 }} closeComposer={() => undefined} />);

    const card = screen.getByLabelText('Comment').closest('[data-card]') as HTMLElement;
    expect(card.style.top).toBe('600px');
  });

  it('takes focus without scrolling the page to where it first mounts', async () => {
    const focus = vi.spyOn(HTMLTextAreaElement.prototype, 'focus');
    await act(async () => {
      render(<Margin doc={doc} threads={[]} active={null} setActive={() => undefined} positioned
        composing={{ quote: 'the passage to discuss', start: 25, top: 250 }} closeComposer={() => undefined} />);
    });

    expect(document.activeElement).toBe(screen.getByLabelText('Comment'));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(focus.mock.calls.every(([options]) => options?.preventScroll)).toBe(true);
  });
});
