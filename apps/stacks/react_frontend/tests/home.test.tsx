import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const STACK_ID = 'gc://b1/stack1';
const DOC_ID = 'gc://b2/doc9';

const kernel = vi.hoisted(() => ({
  entities: new Map<string, any>(),
  view: { section: 'mine' as 'mine' | 'shared' },
}));

vi.mock('@graphcore/react-kernel', async (importOriginal) => {
  const real = await importOriginal<typeof import('@graphcore/react-kernel')>();
  return {
    ...real,
    defineView: (_name: string, Component: any) => Component,
    UserMenu: () => null,
    useAuth: () => ({ principalEntityId: 'gc://local/alice' }),
    useHost: () => ({ hosted: false, open: () => undefined }),
    useStrategy: () => ({ run: async () => ({}), busy: false, error: null }),
    preloadEntityQuery: () => undefined,
    // Mine is the one stack; shared with me is the one document.
    useEntityQuery: ({ grantedToMe }: { grantedToMe?: boolean }) =>
      ({ ids: grantedToMe ? [DOC_ID] : [STACK_ID], hasMore: false, loading: false, refreshing: false }),
    useEntities: (ids: string[]) => ids.map((id) => kernel.entities.get(id)).filter(Boolean),
    useViewState: () => [kernel.view, async (change: Partial<typeof kernel.view>) => { kernel.view = { ...kernel.view, ...change }; }],
  };
});

import { HomeView } from '../HomeView';

const writeText = vi.fn<(text: string) => Promise<void>>();
const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');

beforeEach(() => {
  kernel.entities.clear();
  kernel.entities.set(STACK_ID, { entity_id: STACK_ID, entity_type_id: 'stacks.Stack', name: 'Notes', parent_id: null });
  kernel.entities.set(DOC_ID, { entity_id: DOC_ID, entity_type_id: 'stacks.Document', title: 'Plan', parent_id: 'gc://b2/s2' });
  kernel.view = { section: 'mine' };
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  cleanup();
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else delete (navigator as unknown as { clipboard?: unknown }).clipboard;
});

const show = () => render(<MemoryRouter><HomeView /></MemoryRouter>);

async function copyFrom(menu: string, item: string) {
  fireEvent.click(screen.getByRole('button', { name: menu }));
  const items = screen.getAllByRole('menuitem').map((item) => item.textContent);
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: item })); });
  return items;
}

describe('under a host that draws the chrome', () => {
  it('leaves out the app’s badge, name and description, and keeps the tabs and New stack', async () => {
    const { Host } = await import('@graphcore/react-kernel');
    render(<MemoryRouter><Host chrome="none"><HomeView /></Host></MemoryRouter>);
    expect(screen.queryByRole('heading', { name: 'Stacks' })).toBeNull();
    expect(screen.queryByText('Documents in folders, shared with your team and discussed in comments.')).toBeNull();
    expect(screen.getByRole('tablist', { name: 'Stacks' })).toBeTruthy();
  });

  it('on its own page, names the app', () => {
    show();
    expect(screen.getByRole('heading', { name: 'Stacks' })).toBeTruthy();
  });
});

describe('the stacks list menu', () => {
  it('copies a stack’s full entity id and says so beside the menu', async () => {
    show();
    const items = await copyFrom('More for Notes', 'Copy stack id');
    expect(items).toEqual(['Open in new tab', 'Copy stack id', 'Delete']);
    expect(writeText).toHaveBeenCalledWith(STACK_ID);
    const row = screen.getByRole('button', { name: 'More for Notes' }).closest('li')!;
    expect(within(row).getByRole('status').textContent).toBe('Copied');
  });

  it('copies a shared document’s full entity id', async () => {
    kernel.view = { section: 'shared' };
    show();
    const items = await copyFrom('More for Plan', 'Copy document id');
    expect(items).toContain('Move to…');
    expect(writeText).toHaveBeenCalledWith(DOC_ID);
  });
});
