import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const EMPTY = 'gc://b1/empty';
const DISCUSSED = 'gc://b1/discussed';
const BODY = 'Intro.\n\nThe passage to discuss is here.';

const kernel = vi.hoisted(() => ({
  entities: new Map<string, any>(),
  listeners: new Set<() => void>(),
  lists: new Map<string, string[]>(),
  /** Thread entities not loaded yet, as when `useEntities` has the ids before the entities. */
  unloaded: new Set<string>(),
  view: { mode: 'preview', showResolved: false } as Record<string, unknown>,
  created: [] as any[],
}));
const changed = () => kernel.listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { kernel.listeners.add(listener); return () => { kernel.listeners.delete(listener); }; };

vi.mock('@graphcore/react-kernel', async (importOriginal) => {
  const real = await importOriginal<typeof import('@graphcore/react-kernel')>();
  return {
    ...real,
    UserMenu: () => null,
    EntityView: () => null,
    useAuth: () => ({ principalEntityId: 'gc://local/alice' }),
    useWebSocketConsumer: () => ({ sendStrategyRequest: vi.fn() }),
    useStrategy: () => ({
      run: async (request: any) => {
        kernel.created.push(request);
        if (request.strategy_name === 'CreateComment') {
          const id = `gc://b1/c${kernel.created.length}`;
          kernel.entities.set(id, {
            entity_id: id, entity_type_id: 'stacks.Comment', parent_id: request.target_entity_id, body: request.param_config.body,
            anchor: { quote: request.param_config.quote, start: request.param_config.start }, resolved: false,
          });
          changed();
        }
        return {};
      },
      busy: false, error: null,
    }),
    useChildren: () => [],
    useEntity: (id: string | null | undefined) => useSyncExternalStore(subscribe, () => (id ? kernel.entities.get(id) ?? null : null)),
    useEntityQuery: ({ parentId }: { parentId: string }) => {
      const ids = useSyncExternalStore(subscribe, () => {
        const now = [...kernel.entities.values()].filter((e) => e.parent_id === parentId).map((e) => e.entity_id).sort();
        const held = kernel.lists.get(parentId);
        if (held && held.join() === now.join()) return held;
        kernel.lists.set(parentId, now);
        return now;
      });
      return { ids, hasMore: false, loading: false, refreshing: false };
    },
    useEntities: (ids: string[]) => {
      const key = `entities:${ids.join()}`;
      const loaded = useSyncExternalStore(subscribe, () => {
        const list = ids.filter((id) => !kernel.unloaded.has(id)).map((id) => kernel.entities.get(id)).filter(Boolean);
        const held = kernel.lists.get(key) as unknown as any[] | undefined;
        if (held && held.length === list.length && held.every((e, i) => e === list[i])) return held;
        kernel.lists.set(key, list as unknown as string[]);
        return list;
      });
      return loaded;
    },
    useViewState: (initial: Record<string, unknown>) => [
      useSyncExternalStore(subscribe, () => kernel.view ?? initial),
      async (change: Record<string, unknown>) => { kernel.view = { ...kernel.view, ...change }; changed(); },
    ],
  };
});

import { DocumentPane, commentsColumnOpen } from '../DocumentView';
import { layoutKey, resetLayoutCache } from '../layout';

const doc = (entity_id: string, title: string) =>
  kernel.entities.set(entity_id, { entity_id, entity_type_id: 'stacks.Document', title, body: BODY, version: 1, parent_id: 'gc://b1/stack' });
let threads = 0;
const thread = (parent: string) => {
  const id = `gc://b1/t${++threads}`;
  kernel.entities.set(id, {
    entity_id: id, entity_type_id: 'stacks.Comment', parent_id: parent, body: 'Why here?',
    anchor: { quote: 'passage', start: 12 }, resolved: false,
  });
  return id;
};

const column = () => screen.queryByRole('complementary', { name: 'Comments' });
const toggle = () => screen.getByRole('button', { name: /^Comments, / });
const stored = () => JSON.parse(localStorage.getItem(layoutKey('gc://local/alice')) ?? 'null');

const view = (entityId: string) => <MemoryRouter><DocumentPane entityId={entityId} /></MemoryRouter>;

let width = 1280;
beforeEach(() => {
  kernel.entities.clear();
  kernel.lists.clear();
  kernel.unloaded.clear();
  kernel.created = [];
  kernel.view = { mode: 'preview', showResolved: false };
  localStorage.clear();
  resetLayoutCache();
  width = 1280;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(window, 'innerWidth', 'get').mockImplementation(() => width);
  doc(EMPTY, 'Empty');
  doc(DISCUSSED, 'Discussed');
  thread(DISCUSSED);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe('the comments column on a wide screen', () => {
  it('is hidden for a document with no threads, without changing the stored layout', () => {
    render(view(EMPTY));
    expect(column()).toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('false');
    expect(stored()).toBeNull();
  });

  it('shows for a document with threads', () => {
    render(view(DISCUSSED));
    expect(column()).not.toBeNull();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
  });

  it('stays hidden for a document with threads when the reader keeps it hidden', () => {
    localStorage.setItem(layoutKey('gc://local/alice'), JSON.stringify({ comments: { open: false, width: 320 } }));
    render(view(DISCUSSED));
    expect(column()).toBeNull();
  });

  it('decides on the threads it knows of, before their entities load, so it does not flicker', () => {
    kernel.unloaded.add('gc://b1/t1');
    render(view(DISCUSSED));
    expect(column()).not.toBeNull();
  });

  it('opens by hand on an empty document and stays open as threads arrive', () => {
    render(view(EMPTY));
    fireEvent.click(toggle());
    expect(column()).not.toBeNull();
    expect(screen.getByText('Select any passage to start a discussion about it.')).toBeTruthy();
    expect(stored().comments.open).toBe(true);
    act(() => { thread(EMPTY); changed(); });
    expect(column()).not.toBeNull();
  });

  it('opens by hand with the shortcut too', () => {
    render(view(EMPTY));
    fireEvent.keyDown(window, { code: 'BracketRight', ctrlKey: true, altKey: true });
    expect(column()).not.toBeNull();
  });

  it('stays closed when the reader closed it and another thread arrives', () => {
    render(view(DISCUSSED));
    fireEvent.click(toggle());
    expect(column()).toBeNull();
    act(() => { thread(DISCUSSED); changed(); });
    expect(column()).toBeNull();
  });

  it('does not open by itself when the first thread arrives on an empty document', () => {
    render(view(EMPTY));
    act(() => { thread(EMPTY); changed(); });
    expect(column()).toBeNull();
    expect(screen.getByTestId('comment-count').textContent).toBe('1');
  });

  it('opens with the composer when the reader comments on a selection, and stays open once posted', async () => {
    vi.useFakeTimers();
    // jsdom lays nothing out: a selection measures as an empty box.
    const box = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
    const proto = Range.prototype as unknown as Record<string, unknown>;
    proto.getClientRects = () => [box];
    proto.getBoundingClientRect = () => box;
    onTestFinished(() => { delete proto.getClientRects; delete proto.getBoundingClientRect; });
    render(view(EMPTY));
    const text = screen.getByText('The passage to discuss is here.').firstChild!;
    const range = document.createRange();
    range.setStart(text, 4);
    range.setEnd(text, 11);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    fireEvent.mouseUp(text.parentElement!);
    act(() => { vi.runOnlyPendingTimers(); });
    fireEvent.click(screen.getByRole('button', { name: 'Comment' }));

    expect(column()).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Comment'), { target: { value: 'First!' } });
    await act(async () => { fireEvent.click(within(column()!).getByRole('button', { name: 'Comment' })); });
    expect(kernel.created[0]).toMatchObject({ strategy_name: 'CreateComment', param_config: { body: 'First!', quote: 'passage' } });
    expect(column()).not.toBeNull();
    expect(screen.getByText('First!')).toBeTruthy();
  });

  it('starts a new visit when the pane moves to another document', () => {
    const { rerender } = render(view(DISCUSSED));
    fireEvent.click(toggle());
    expect(column()).toBeNull();
    rerender(view(EMPTY));
    expect(column()).toBeNull();
    // Hidden by hand on the last document, so the stored layout says hidden; an empty document opens hidden anyway.
    fireEvent.click(toggle());
    rerender(view(DISCUSSED));
    expect(column()).not.toBeNull();
  });
});

describe('the comments on a phone', () => {
  beforeEach(() => { width = 390; });

  it('opens a document with threads with the sheet closed, as before', () => {
    render(view(DISCUSSED));
    expect(screen.queryByRole('dialog', { name: 'Comments' })).toBeNull();
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog', { name: 'Comments' })).toBeTruthy();
  });

  it('opens an empty document with the sheet closed and opens it by hand', () => {
    render(view(EMPTY));
    expect(screen.queryByRole('dialog', { name: 'Comments' })).toBeNull();
    fireEvent.click(toggle());
    expect(screen.getByRole('dialog', { name: 'Comments' })).toBeTruthy();
    expect(stored()).toBeNull();
  });
});

describe('whether the column shows', () => {
  it('follows the reader’s choice, else hides for a document that opened empty, else the stored layout', () => {
    expect(commentsColumnOpen({ startedEmpty: true, open: null }, true)).toBe(false);
    expect(commentsColumnOpen({ startedEmpty: false, open: null }, true)).toBe(true);
    expect(commentsColumnOpen({ startedEmpty: false, open: null }, false)).toBe(false);
    expect(commentsColumnOpen({ startedEmpty: true, open: true }, false)).toBe(true);
    expect(commentsColumnOpen({ startedEmpty: false, open: false }, true)).toBe(false);
  });
});
