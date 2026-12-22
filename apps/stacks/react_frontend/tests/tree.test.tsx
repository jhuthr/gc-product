import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STACK_ID = 'gc://b1/stack1';

const kernel = vi.hoisted(() => ({
  entities: new Map<string, any>(),
  view: { expanded: [] as string[], selected: null as string | null },
  listeners: new Set<() => void>(),
  reads: new Map<string, number>(),
  opened: [] as string[],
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
    useHost: () => ({ hosted: false, open: async (address: string) => { kernel.opened.push(address); } }),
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

import { StackView, shownIn } from '../StackView';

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
    kernel.opened = [];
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

  it('goes back to all stacks through whoever hosts the page, so a host decides where', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Back to all stacks' }));
    expect(kernel.opened).toEqual(['/stacks']);
  });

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

describe('copying an entity id from the tree and its header', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

  beforeEach(() => {
    kernel.entities.clear();
    kernel.view = { expanded: [], selected: null };
    kernel.entities.set(STACK_ID, { entity_id: STACK_ID, entity_type_id: 'stacks.Stack', name: 'Notes' });
    add('gc://b1/d1', 'stacks.Document', 'Alpha');
    add('gc://b1/g1', 'diagrams.Diagram', 'Flow');
    add('gc://b1/f1', 'stacks.Folder', 'Zeta folder');
    writeText.mockReset().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
  });

  const show = () => render(<MemoryRouter><StackView entityId={STACK_ID} /></MemoryRouter>);
  const copyFrom = async (menu: string, item: string) => {
    fireEvent.click(screen.getByRole('button', { name: menu }));
    await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })); });
  };

  it.each([
    ['More for Alpha', 'Copy document id', 'gc://b1/d1'],
    ['More for Zeta folder', 'Copy folder id', 'gc://b1/f1'],
    ['More for Flow', 'Copy diagram id', 'gc://b1/g1'],
    ['More for Notes', 'Copy stack id', STACK_ID],
  ])('%s: %s copies the full entity id', async (menu, item, id) => {
    show();
    await copyFrom(menu, item);
    expect(writeText).toHaveBeenCalledWith(id);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Copied');
  });

  it('says Copied beside the row for a moment after the menu closes', async () => {
    vi.useFakeTimers();
    show();
    await copyFrom('More for Alpha', 'Copy document id');
    const row = screen.getByRole('button', { name: 'Alpha' }).parentElement!;
    const status = within(row).getByRole('status');
    expect(status.textContent).toBe('Copied');
    // Outside the actions that fade when the pointer leaves the row.
    expect(status.closest('.opacity-0')).toBeNull();
    act(() => { vi.advanceTimersByTime(1500); });
    expect(status.textContent).toBe('');
  });

  it('says Couldn’t copy when the browser refuses', async () => {
    writeText.mockRejectedValue(new Error('NotAllowedError'));
    (document as unknown as { execCommand: () => boolean }).execCommand = () => false;
    show();
    await copyFrom('More for Notes', 'Copy stack id');
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Couldn’t copy');
  });
});

describe('the tree’s rows line up', () => {
  beforeEach(() => {
    kernel.entities.clear();
    kernel.view = { expanded: [], selected: null };
    kernel.entities.set(STACK_ID, { entity_id: STACK_ID, entity_type_id: 'stacks.Stack', name: 'Notes' });
    add('gc://b1/d1', 'stacks.Document', '2026-10-26 Weekly priorities and planning for the quarter, a title far too long for the tree');
    add('gc://b1/f1', 'stacks.Folder', 'Working Sessions');
  });
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); FakeObserver.made = []; });

  // jsdom lays nothing out, so this holds the cause: the chevron's slot (empty on a document) and the icon never
  // shrink, or a long title squeezes them by an amount that depends on its length and the row's start drifts.
  const leading = (item: HTMLElement) => {
    const name = [...item.querySelectorAll('.truncate')][0] as HTMLElement;
    return [...name.parentElement!.children].slice(0, 2) as HTMLElement[];
  };

  it('keeps the chevron slot and icon at a fixed width in a full row', () => {
    render(<MemoryRouter><StackView entityId={STACK_ID} /></MemoryRouter>);
    for (const item of screen.getAllByRole('treeitem')) {
      for (const span of leading(item)) expect(span.className).toContain('shrink-0');
    }
  });

  it('and in a row drawn as its name alone, off screen', () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    render(<MemoryRouter><StackView entityId={STACK_ID} /></MemoryRouter>);
    for (const item of screen.getAllByRole('treeitem')) {
      expect(within(item).queryByRole('button')).toBeNull();
      for (const span of leading(item)) expect(span.className).toContain('shrink-0');
    }
  });
});

describe('the selected document in the address (WAY-198)', () => {
  const STACK = 'gc://z9xs2xn2a7/abcdefghjkmn';
  const DOC_A = 'gc://z9xs2xn2a7/aaaaaaaaaaaa';
  const DOC_B = 'gc://z9xs2xn2a7/bbbbbbbbbbbb';
  let location = '';

  function Where() {
    const at = useLocation();
    location = `${at.pathname}${at.search}`;
    return null;
  }

  beforeEach(() => {
    kernel.entities.clear();
    kernel.view = { expanded: [], selected: null };
    kernel.entities.set(STACK, { entity_id: STACK, entity_type_id: 'stacks.Stack', name: 'Engineering' });
    kernel.entities.set(DOC_A, { entity_id: DOC_A, entity_type_id: 'stacks.Document', title: 'Alpha', name: 'Alpha', parent_id: STACK });
    kernel.entities.set(DOC_B, { entity_id: DOC_B, entity_type_id: 'stacks.Document', title: 'Beta', name: 'Beta', parent_id: STACK });
  });
  afterEach(cleanup);

  const show = (at: string) => render(
    <MemoryRouter initialEntries={[at]}>
      <Routes><Route path="*" element={<><StackView entityId={STACK} /><Where /></>} /></Routes>
    </MemoryRouter>,
  );

  it('names the document chosen in the tree', () => {
    show('/e/z9xs2xn2a7/abcdefghjkmn');
    expect(location).toBe('/e/z9xs2xn2a7/abcdefghjkmn');

    fireEvent.click(screen.getByRole('button', { name: 'Alpha' }));

    expect(location).toBe('/e/z9xs2xn2a7/abcdefghjkmn?shows=z9xs2xn2a7%2Faaaaaaaaaaaa');
    expect(shownIn(new URLSearchParams(location.split('?')[1]))).toBe(DOC_A);
  });

  it('opens the document an address names, over the one last selected', () => {
    kernel.view = { expanded: [], selected: DOC_A };
    show('/e/z9xs2xn2a7/abcdefghjkmn?shows=z9xs2xn2a7/bbbbbbbbbbbb');
    expect(kernel.view.selected).toBe(DOC_B);
  });

  it('puts the last selected document in an address that names none', () => {
    kernel.view = { expanded: [], selected: DOC_B };
    show('/e/z9xs2xn2a7/abcdefghjkmn');
    expect(location).toBe('/e/z9xs2xn2a7/abcdefghjkmn?shows=z9xs2xn2a7%2Fbbbbbbbbbbbb');
  });

  it('takes no entity from a malformed parameter', () => {
    expect(shownIn(new URLSearchParams('shows=gc://x'))).toBeNull();
    expect(shownIn(new URLSearchParams('shows=z9xs2xn2a7/AAAAAAAAAAAA'))).toBeNull();
    expect(shownIn(new URLSearchParams(''))).toBeNull();
  });
});
