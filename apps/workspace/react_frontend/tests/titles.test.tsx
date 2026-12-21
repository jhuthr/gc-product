import { act, cleanup, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HOME = 'z9xs2xn2a7';
const DOC = `gc://${HOME}/abcdefghjkmn`;
const SANDBOX = `gc://${HOME}/n7n7n7n7n7n7`;

const store = vi.hoisted(() => ({
  entities: new Map<string, any>(),
  listeners: new Set<() => void>(),
}));

const put = (id: string, fields: object) => {
  store.entities.set(id, { entity_id: id, ...fields });
  store.listeners.forEach((listener) => listener());
};

vi.mock('@graphcore/react-kernel', () => ({
  entityIdFromPath: (path: string) => {
    const match = /^\/e\/([0-9a-z]{10})\/([0-9a-z]{12})$/.exec(path);
    return match ? `gc://${match[1]}/${match[2]}` : null;
  },
  useEntity: (id: string | null) => useSyncExternalStore(
    (listener) => { store.listeners.add(listener); return () => { store.listeners.delete(listener); }; },
    () => (id ? store.entities.get(id) ?? null : null),
  ),
}));

vi.mock('../shared', () => {
  const shell = {
    home: 'z9xs2xn2a7',
    catalog: {
      deployments: [{ backend_id: 'z9xs2xn2a7', home: true }],
      entries: [
        { address: '/c/z9xs2xn2a7/stacks', label: 'Stacks', backend_id: 'z9xs2xn2a7' },
        { address: '/c/z9xs2xn2a7/tracks', label: 'Tracks', backend_id: 'z9xs2xn2a7' },
        { address: '/c/m0ck000001/notes', label: 'Notes', backend_id: 'm0ck000001' },
      ],
    },
  };
  return { useShell: () => shell };
});

import { shownEntityId, tabTitle, useTabTitle, useWindowTitle, windowTitle } from '../titles';

const entries = [
  { address: `/c/${HOME}/stacks`, label: 'Stacks' },
  { address: '/c/m0ck000001/notes', label: 'Notes' },
];
const win = (path: string, backend_id = HOME) => ({ backend_id, path });

describe('what a window is called', () => {
  it("is the app's label at the app's home, on this deployment or a connection", () => {
    expect(windowTitle(win('/stacks'), entries, null)).toBe('Stacks');
    expect(windowTitle(win('/notes', 'm0ck000001'), entries, null)).toBe('Notes');
  });

  it('is the name of the entity it shows', () => {
    expect(windowTitle(win('/e/z9xs2xn2a7/abcdefghjkmn'), entries, 'Workspace canvas performance')).toBe('Workspace canvas performance');
  });

  it('is its path when nothing names what it shows', () => {
    expect(windowTitle(win('/stacks?tab=shared'), entries, null)).toBe('/stacks?tab=shared');
    expect(windowTitle(win('/e/z9xs2xn2a7/abcdefghjkmn'), entries, '')).toBe('/e/z9xs2xn2a7/abcdefghjkmn');
  });

  it('ignores a title stored on the window, such as the dev shell placeholder old windows recorded', () => {
    const old = { ...win('/e/z9xs2xn2a7/abcdefghjkmn'), title: 'GraphCore dev shell' };
    expect(windowTitle(old, entries, 'Roadmap')).toBe('Roadmap');
    expect(windowTitle({ ...win('/stacks?tab=shared'), title: 'GraphCore dev shell' }, entries, null)).toBe('/stacks?tab=shared');
  });
});

describe('the entity a page shows', () => {
  it("is the entity of an entity's own page, or of an app's page about one", () => {
    expect(shownEntityId('/e/z9xs2xn2a7/abcdefghjkmn')).toBe(DOC);
    expect(shownEntityId('/e/z9xs2xn2a7/abcdefghjkmn?w=terminal')).toBe(DOC);
    expect(shownEntityId('/sandbox/z9xs2xn2a7/n7n7n7n7n7n7/terminal')).toBe(SANDBOX);
    expect(shownEntityId('/sandbox/z9xs2xn2a7/n7n7n7n7n7n7/preview?port=3000')).toBe(SANDBOX);
  });

  it('is the entity a page names in its `shows` parameter, over its own', () => {
    expect(shownEntityId('/e/z9xs2xn2a7/stackstack00?shows=z9xs2xn2a7%2Fabcdefghjkmn')).toBe(DOC);
    expect(shownEntityId('/e/z9xs2xn2a7/stackstack00?shows=z9xs2xn2a7/abcdefghjkmn#top')).toBe(DOC);
    expect(shownEntityId('/e/z9xs2xn2a7/abcdefghjkmn?shows=nonsense')).toBe(DOC);
  });

  it('is none for any other page', () => {
    expect(shownEntityId('/stacks')).toBeNull();
    expect(shownEntityId('/sandbox/enter')).toBeNull();
    expect(shownEntityId('/a/b/c/d')).toBeNull();
  });
});

describe('the browser tab', () => {
  it("is the workspace's name and the product's", () => {
    expect(tabTitle('My workspace')).toBe('My workspace · Waylink');
    expect(tabTitle('')).toBe('Waylink');
  });

  it('follows the workspace being renamed', () => {
    const { rerender } = render(<Tab name="My workspace" />);
    expect(document.title).toBe('My workspace · Waylink');
    rerender(<Tab name="Research" />);
    expect(document.title).toBe('Research · Waylink');
    cleanup();
  });
});

function Tab({ name }: { name: string }) {
  useTabTitle(name);
  return null;
}

function Shown({ id }: { id: string }) {
  const window = useSyncExternalStore(
    (listener) => { store.listeners.add(listener); return () => { store.listeners.delete(listener); }; },
    () => store.entities.get(id) ?? null,
  );
  const name = useWindowTitle(window);
  return <span data-testid="window-title">{name}</span>;
}

describe('a window title as it is shown', () => {
  const WINDOW = `gc://${HOME}/window000001`;
  beforeEach(() => {
    store.entities.clear();
  });
  afterEach(cleanup);

  it('follows the entity it shows, a rename included', () => {
    put(DOC, { title: 'Draft', display_name: 'Draft' });
    put(WINDOW, win('/e/z9xs2xn2a7/abcdefghjkmn'));
    render(<Shown id={WINDOW} />);
    expect(screen.getByTestId('window-title').textContent).toBe('Draft');

    act(() => put(DOC, { title: 'Workspace canvas performance: findings and proposals', display_name: 'Workspace canvas performance: findings and proposals' }));

    expect(screen.getByTestId('window-title').textContent).toBe('Workspace canvas performance: findings and proposals');
  });

  it('follows the window to another address', () => {
    put(SANDBOX, { name: 'scratch', display_name: 'scratch' });
    put(WINDOW, win('/stacks'));
    render(<Shown id={WINDOW} />);
    expect(screen.getByTestId('window-title').textContent).toBe('Stacks');

    act(() => put(WINDOW, win('/sandbox/z9xs2xn2a7/n7n7n7n7n7n7/terminal')));

    expect(screen.getByTestId('window-title').textContent).toBe('scratch');
  });

  it('does not name a window after an entity that is gone', () => {
    put(DOC, { display_name: 'Old', deleted: true });
    put(WINDOW, win('/e/z9xs2xn2a7/abcdefghjkmn'));
    render(<Shown id={WINDOW} />);
    expect(screen.getByTestId('window-title').textContent).toBe('/e/z9xs2xn2a7/abcdefghjkmn');
  });

  it("reads no entity on a connection: the workspace's entity graph is this deployment's", () => {
    put('gc://m0ck000001/abcdefghjkmn', { display_name: 'Elsewhere' });
    put(WINDOW, win('/e/m0ck000001/abcdefghjkmn', 'm0ck000001'));
    render(<Shown id={WINDOW} />);
    expect(screen.getByTestId('window-title').textContent).toBe('/e/m0ck000001/abcdefghjkmn');
  });
});
