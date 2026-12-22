import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// A fake entity store standing in for the kernel's, as in canvas.test.tsx.
const kernel = vi.hoisted(() => {
  const entities = new Map<string, any>();
  const listeners = new Set<() => void>();
  const sent: any[] = [];
  let version = 0;
  return {
    entities, listeners, sent,
    get version() { return version; },
    put(entity: any) {
      entities.set(entity.entity_id, entity);
      version += 1;
      listeners.forEach((l) => l());
    },
    reset() {
      entities.clear();
      sent.length = 0;
      version += 1;
    },
  };
});

vi.mock('@graphcore/react-kernel', () => {
  const subscribe = (listener: () => void) => {
    kernel.listeners.add(listener);
    return () => kernel.listeners.delete(listener);
  };
  const catalog = {
    deployments: [{ backend_id: 'home000001', handle: 'gc', web_url: 'http://gc.test', home: true, available: true }],
    entries: [
      { address: '/tracks', label: 'Tracks', icon: null, backend_id: 'home000001', handle: 'gc', app_id: 'tracks', route: '/tracks' },
      { address: '/stacks', label: 'Stacks', icon: null, backend_id: 'home000001', handle: 'gc', app_id: 'stacks', route: '/stacks' },
    ],
  };
  // The kernel's Host and useHost, down to what an assistant needs: the nearest open.
  const Intents = createContext<{ open?: (address: string) => Promise<void> }>({});
  const send = async (payload: any) => {
    kernel.sent.push(payload);
    return { ret_val: { window_id: 'gc://home000001/made' } };
  };
  let cache: { version: number; ids: string[] } = { version: -1, ids: [] };
  const lists = new Map<string, { version: number; list: any[] }>();
  return {
    Host: ({ open, children }: { open: (address: string) => Promise<void>; children: ReactNode }) => <Intents.Provider value={{ open }}>{children}</Intents.Provider>,
    useHost: () => ({ hosted: false, open: useContext(Intents).open }),
    StrategyRequests: { deleteEntity: (id: string) => ({ strategy_name: 'DeleteEntity', target_entity_id: id, param_config: {} }) },
    useCatalog: () => catalog,
    entityIdFromPath: () => null,
    useWebSocketConsumer: () => ({ sendStrategyRequest: send }),
    useEntity: (id: string) => useSyncExternalStore(subscribe, () => kernel.entities.get(id) ?? null),
    useEntityQuery: ({ parentId }: { parentId: string }) => {
      const ids = useSyncExternalStore(subscribe, () => {
        const now = [...kernel.entities.values()].filter((e) => e.parent_id === parentId).map((e) => e.entity_id);
        if (cache.version !== kernel.version && now.join() !== cache.ids.join()) cache = { version: kernel.version, ids: now };
        return cache.ids;
      });
      return { ids, loading: false };
    },
    useEntities: (ids: string[]) => useSyncExternalStore(subscribe, () => {
      const key = ids.join();
      const cached = lists.get(key);
      if (cached && cached.version === kernel.version) return cached.list;
      const list = ids.map((id) => kernel.entities.get(id));
      if (cached && cached.list.length === list.length && cached.list.every((e, i) => e === list[i])) {
        cached.version = kernel.version;
        return cached.list;
      }
      lists.set(key, { version: kernel.version, list });
      return list;
    }),
  };
});

// A window's frame is the page it shows: here, its id.
vi.mock('../WindowFrame', () => ({ WindowFrame: ({ windowId }: { windowId: string }) => <p>frame of {windowId}</p> }));

import { historyLabel } from '../HistoryButtons';
import { useHost } from '@graphcore/react-kernel';
import { MobileShell, useMobileShell } from '../MobileShell';
import { ShellProvider, type WorkspaceEntity } from '../shared';

const WORKSPACE = 'gc://home000001/workspace001';
const workspace = { entity_id: WORKSPACE, name: 'My workspace', apps: null, shortcuts: [] } as unknown as WorkspaceEntity;
let version = 0;
const put = (id: string, fields: object = {}) => kernel.put({
  entity_id: id, entity_type_id: 'workspace.Window', parent_id: WORKSPACE, version: ++version,
  backend_id: 'home000001', path: '/tracks', x: 0, y: 0, width: 400, height: 300, z: 1, ...fields,
});

function Assistant() {
  const { open } = useHost();
  return <><p>Kai here</p><button type="button" onClick={() => void open('/stacks')}>Open the plan</button></>;
}

function show() {
  return render(
    <ShellProvider>
      <MobileShell workspace={workspace} name={<span>My workspace</span>} settings={null} assistant={<Assistant />} onSettings={() => {}} />
    </ShellProvider>,
  );
}

const sent = (name: string) => kernel.sent.filter((p) => p.strategy?.[0]?.strategy_name === name || p.strategy_name === name);
const nameOf = (payload: any) => payload.strategy?.[0]?.strategy_name ?? payload.strategy_name;
const targetOf = (payload: any) => payload.strategy?.[0]?.target_entity_id ?? payload.target_entity_id;

afterEach(() => {
  cleanup();
  kernel.reset();
});

describe('the workspace on a phone', () => {
  it('shows one window, the workspace’s focused one, filling the screen', () => {
    put('w1', { z: 1, path: '/tracks/board' });
    put('w2', { z: 3, path: '/stacks/launch-plan' });
    show();
    expect(screen.getByText('frame of w2')).toBeTruthy();
    expect(screen.queryByText('frame of w1')).toBeNull();
    expect(screen.getByTestId('window-titlebar').textContent).toContain('/stacks/launch-plan');
    expect(screen.getByRole('button', { name: 'Windows, 2 open' })).toBeTruthy();
  });

  it('moves to another window from the switcher, and makes it the focused one', async () => {
    put('w1', { z: 1, path: '/tracks/board' });
    put('w2', { z: 3, path: '/stacks/launch-plan' });
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Windows, 2 open' }));
    const list = screen.getByRole('list', { name: 'Open windows' });
    await act(async () => { fireEvent.click(within(list).getByText('/tracks/board')); });
    expect(screen.queryByRole('dialog', { name: 'Windows' })).toBeNull();
    expect(screen.getByText('frame of w1').closest('[hidden]')).toBeNull();
    // The one shown before keeps its frame, out of sight, so it comes back as it was.
    expect(screen.getByText('frame of w2').closest('[hidden]')).not.toBeNull();
    expect(sent('FocusWindow').map(targetOf)).toEqual(['w1']);
  });

  it('closes the shown window and shows the next', async () => {
    put('w1', { z: 1, path: '/tracks/board' });
    put('w2', { z: 3, path: '/stacks/launch-plan' });
    show();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close window' })); });
    expect(kernel.sent.map(nameOf)).toEqual(['DeleteEntity']);
    expect(kernel.sent.map(targetOf)).toEqual(['w2']);
    expect(screen.getByText('frame of w1').closest('[hidden]')).toBeNull();
  });

  it('opens an app from the dock as a new window, or shows the window already at its address', async () => {
    put('w1', { z: 1, path: '/tracks' });
    show();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Tracks' })); });
    expect(kernel.sent).toEqual([]);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Stacks' })); });
    expect(kernel.sent.map(nameOf)).toEqual(['OpenWindow']);
  });

  it('says what to do with no window open, and opens the assistant as a sheet', () => {
    show();
    expect(screen.getByText('No windows open')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ask Kai' }));
    expect(within(screen.getByRole('dialog', { name: 'Kai' })).getByText('Kai here')).toBeTruthy();
  });

  it('opens what the assistant opens as a window, and puts the assistant away to show it', async () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: 'Ask Kai' }));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open the plan' })); });
    expect(kernel.sent.map(nameOf)).toEqual(['OpenWindow']);
    expect(screen.queryByRole('dialog', { name: 'Kai' })).toBeNull();
  });
});


  it('switches to a window focused by the server after picking from the switcher', async () => {
    put('w1', { z: 1, path: '/tracks/roadmap' });
    put('w2', { z: 3, path: '/tracks/board' });
    const view = render(
      <ShellProvider>
        <MobileShell workspace={workspace} name={<span>My workspace</span>} settings={null} assistant={null} onSettings={() => {}} />
      </ShellProvider>
    );

    // Switch to w1
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Windows, \d+ open$/ })); });
    await act(async () => { fireEvent.click(within(screen.getByRole('list', { name: 'Open windows' })).getByText('/tracks/roadmap')); });
    
    expect(screen.getByTestId('window-titlebar').textContent).toContain('/tracks/roadmap');

    // Server focuses w2
    const nextWorkspace = { ...workspace, focused_window_id: 'w2' } as unknown as WorkspaceEntity;
    view.rerender(
      <ShellProvider>
        <MobileShell workspace={nextWorkspace} name={<span>My workspace</span>} settings={null} assistant={null} onSettings={() => {}} />
      </ShellProvider>
    );

    expect(screen.getByTestId('window-titlebar').textContent).toContain('/tracks/board');
  });
describe('Back and Forward on a phone', () => {
  const backButton = () => screen.getByTestId('history-back') as HTMLButtonElement;
  const forwardButton = () => screen.getByTestId('history-forward') as HTMLButtonElement;
  const shownFrame = () => [...document.querySelectorAll('[data-testid="window"]')].find((w) => !w.hasAttribute('hidden'))?.getAttribute('data-window');
  const fromSwitcher = async (title: string) => {
    fireEvent.click(screen.getByRole('button', { name: /^Windows, \d+ open$/ }));
    await act(async () => { fireEvent.click(within(screen.getByRole('list', { name: 'Open windows' })).getByText(title)); });
  };

  it('names a window by its app and title, and nothing with no window', () => {
    expect(historyLabel('Back', 'Roadmap', { label: 'Stacks' })).toBe('Back to STACKS / Roadmap');
    expect(historyLabel('Back', 'Roadmap', null)).toBe('Back to Roadmap');
    expect(historyLabel('Back', null, null)).toBe('Back');
  });

  it('starts at the shown window, with nowhere to go', () => {
    put('w1', { z: 1, path: '/tracks/board' });
    put('w2', { z: 3, path: '/stacks/launch-plan' });
    show();
    expect([backButton().disabled, forwardButton().disabled]).toEqual([true, true]);
    expect(backButton().getAttribute('aria-label')).toBe('Back');
  });

  it('shows the window before on Back and the one after on Forward, named as the bar names them', async () => {
    put('w1', { z: 1, path: '/tracks/board' });
    put('w2', { z: 2, path: '/stacks/launch-plan' });
    put('w3', { z: 3, path: '/tracks/roadmap' });
    show();
    await fromSwitcher('/tracks/board');
    await fromSwitcher('/stacks/launch-plan');
    expect(shownFrame()).toBe('w2');
    expect(backButton().title).toBe('Back to TRACKS / /tracks/board');

    kernel.sent.length = 0;
    await act(async () => { fireEvent.click(backButton()); });
    expect(shownFrame()).toBe('w1');
    expect(sent('FocusWindow').map(targetOf)).toEqual(['w1']);
    expect(forwardButton().getAttribute('aria-label')).toBe('Forward to STACKS / /stacks/launch-plan');
    expect(backButton().title).toBe('Back to TRACKS / /tracks/roadmap');

    await act(async () => { fireEvent.click(forwardButton()); });
    expect(shownFrame()).toBe('w2');
    expect(forwardButton().disabled).toBe(true);
  });

  it('forgets a closed window: closing the shown one shows the one before it, and Back skips it', async () => {
    put('w1', { z: 1, path: '/tracks/board' });
    put('w2', { z: 2, path: '/stacks/launch-plan' });
    put('w3', { z: 3, path: '/tracks/roadmap' });
    show();
    await fromSwitcher('/tracks/board');
    await fromSwitcher('/stacks/launch-plan');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close window' })); });
    await act(async () => kernel.put({ ...kernel.entities.get('w2'), deleted: true, version: ++version }));
    expect(shownFrame()).toBe('w1');
    expect(backButton().title).toBe('Back to TRACKS / /tracks/roadmap');
    expect(forwardButton().disabled).toBe(true);
  });
});

describe('when the workspace shows its mobile shell', () => {
  const answering = (matches: boolean) => vi.fn((query: string) => ({
    matches, media: query, addEventListener: () => {}, removeEventListener: () => {},
  }));

  afterEach(() => { delete (window as any).matchMedia; });

  it('follows the screen: a phone or a touch tablet, never where the browser cannot say', () => {
    expect(renderHook(() => useMobileShell()).result.current).toBe(false);
    (window as any).matchMedia = answering(true);
    expect(renderHook(() => useMobileShell()).result.current).toBe(true);
    expect((window as any).matchMedia).toHaveBeenCalledWith('(max-width: 767px), (max-width: 1023px) and (pointer: coarse)');
    (window as any).matchMedia = answering(false);
    expect(renderHook(() => useMobileShell()).result.current).toBe(false);
  });
});
