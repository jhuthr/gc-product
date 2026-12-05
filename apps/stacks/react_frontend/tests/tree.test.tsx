import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STACK_ID = 'gc://b1/stack1';

const kernel = vi.hoisted(() => ({
  entities: new Map<string, any>(),
  view: { expanded: [] as string[], selected: null as string | null },
  listeners: new Set<() => void>(),
  reads: new Map<string, number>(),
  subscribe: null as unknown as (listener: () => void) => () => void,
}));
kernel.subscribe = (listener) => {
  kernel.listeners.add(listener);
  return () => { kernel.listeners.delete(listener); };
};
const changed = () => kernel.listeners.forEach((listener) => listener());

vi.mock('@graphcore/react-kernel', async (importOriginal) => {
  const real = await importOriginal<typeof import('@graphcore/react-kernel')>();
  const lists = new Map<string, any[]>();
  return {
    ...real,
    defineView: (_name: string, Component: any) => Component,
    UserMenu: () => null,
    EntityView: () => null,
    useHost: () => ({ hosted: false, open: () => undefined }),
    useStrategy: () => ({ run: async () => ({}), busy: false, error: null }),
    useEntity: (id: string | null | undefined) => {
      if (id) kernel.reads.set(id, (kernel.reads.get(id) ?? 0) + 1);
      return useSyncExternalStore(kernel.subscribe, () => (id ? kernel.entities.get(id) ?? null : null));
    },
    useEntityQuery: ({ parentId }: { parentId: string }) => {
      const ids = useSyncExternalStore(kernel.subscribe, () => {
        const now = [...kernel.entities.values()].filter((e) => e.parent_id === parentId).map((e) => e.entity_id).sort();
        const held = lists.get(parentId);
        if (held && held.join() === now.join()) return held;
        lists.set(parentId, now);
        return now;
      });
      return { ids, hasMore: false, loading: false, refreshing: false };
    },
    useEntities: (ids: string[]) => {
      const key = ids.join();
      return useSyncExternalStore(kernel.subscribe, () => {
        const list = ids.map((id) => kernel.entities.get(id)).filter(Boolean);
        const held = lists.get(`entities:${key}`);
        if (held && held.length === list.length && held.every((e, i) => e === list[i])) return held;
        lists.set(`entities:${key}`, list);
        return list;
      });
    },
    useViewState: () => [
      useSyncExternalStore(kernel.subscribe, () => kernel.view),
      async (change: Partial<typeof kernel.view>) => {
        kernel.view = { ...kernel.view, ...change };
        changed();
      },
    ],
  };
});

vi.mock('../DocumentView', () => ({ DocumentPane: () => null }));

import { StackView } from '../StackView';

const add = (entity_id: string, entity_type_id: string, name: string, parent_id = STACK_ID) =>
  kernel.entities.set(entity_id, { entity_id, entity_type_id, name, title: name, parent_id });

const rowNames = () => screen.getAllByRole('treeitem').map((item) => item.textContent?.trim());

class FakeObserver {
  static made: FakeObserver[] = [];
  watched = new Set<Element>();
  constructor(public callback: IntersectionObserverCallback) {
    FakeObserver.made.push(this);
  }
  observe(element: Element) { this.watched.add(element); }
  unobserve(element: Element) { this.watched.delete(element); }
  disconnect() { this.watched.clear(); }
  /** Brings every watched row on screen. */
  scrollIn() {
    const entries = [...this.watched].map((target) => ({ target, isIntersecting: true }) as IntersectionObserverEntry);
    this.callback(entries, this as unknown as IntersectionObserver);
  }
}

describe('the stack tree', () => {
  beforeEach(() => {
    kernel.entities.clear();
    kernel.reads.clear();
    kernel.view = { expanded: [], selected: null };
    kernel.entities.set(STACK_ID, { entity_id: STACK_ID, entity_type_id: 'stacks.Stack', name: 'Notes' });
    add('gc://b1/d2', 'stacks.Document', 'Beta');
    add('gc://b1/d1', 'stacks.Document', 'Alpha');
    add('gc://b1/g1', 'diagrams.Diagram', 'Flow');
    add('gc://b1/f1', 'stacks.Folder', 'Zeta folder');
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    FakeObserver.made = [];
  });

  const show = () => render(<MemoryRouter><StackView entityId={STACK_ID} /></MemoryRouter>);

  it('lists folders, then documents, then diagrams, each by name', () => {
    show();
    expect(rowNames()).toEqual(['Zeta folder', 'Alpha', 'Beta', 'Flow']);
  });

  it('re-renders only the rows whose selection changed', () => {
    show();
    kernel.reads.clear();

    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));

    expect([...kernel.reads.keys()].filter((id) => id !== STACK_ID).sort()).toEqual(['gc://b1/d1']);
    kernel.reads.clear();
    fireEvent.click(screen.getByRole('button', { name: 'Beta' }));
    expect([...kernel.reads.keys()].filter((id) => id !== STACK_ID).sort()).toEqual(['gc://b1/d1', 'gc://b1/d2']);
  });

  it('draws a row off screen as its name alone, and in full once it comes near', () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    show();
    const alpha = screen.getAllByRole('treeitem')[1];
    expect(alpha.textContent).toContain('Alpha');
    expect(within(alpha).queryByRole('button')).toBeNull();

    act(() => FakeObserver.made[0].scrollIn());

    expect(within(alpha).getByRole('button', { name: 'Alpha' })).toBeTruthy();
    expect(within(alpha).getByRole('button', { name: 'Delete Alpha' })).toBeTruthy();
  });

  it('draws the selected row in full, on screen or not', () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    kernel.view = { expanded: [], selected: 'gc://b1/d2' };
    show();
    const beta = screen.getAllByRole('treeitem')[2];
    expect(within(beta).getByRole('button', { name: 'Delete Beta' })).toBeTruthy();
  });
});
