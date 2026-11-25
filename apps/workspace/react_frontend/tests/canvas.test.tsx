import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// A fake entity store standing in for the kernel's: each window node reads its window with `useEntity`,
// so counting those reads per id counts the node's renders.
const kernel = vi.hoisted(() => {
  const entities = new Map<string, any>();
  const listeners = new Set<() => void>();
  const reads = new Map<string, number>();
  let version = 0;
  return {
    entities, listeners, reads,
    get version() { return version; },
    put(entity: any) {
      entities.set(entity.entity_id, entity);
      version += 1;
      listeners.forEach((l) => l());
    },
    reset() {
      entities.clear();
      reads.clear();
      version += 1;
    },
  };
});

vi.mock('@graphcore/react-kernel', () => {
  const subscribe = (listener: () => void) => {
    kernel.listeners.add(listener);
    return () => kernel.listeners.delete(listener);
  };
  const catalog = { deployments: [{ backend_id: 'home000001', handle: 'gc', web_url: 'http://gc.test', home: true, available: true }], entries: [] };
  const send = async () => ({});
  let childrenCache: { version: number; ids: string[] } = { version: -1, ids: [] };
  const listCache = new Map<string, { version: number; list: any[] }>();
  return {
    StrategyRequests: { deleteEntity: (id: string) => ({ strategy_name: 'DeleteEntity', target_entity_id: id, param_config: {} }) },
    useCatalog: () => catalog,
    entityIdFromPath: () => null,
    useWebSocketConsumer: () => ({ sendStrategyRequest: send }),
    useEntity: (id: string) => {
      kernel.reads.set(id, (kernel.reads.get(id) ?? 0) + 1);
      return useSyncExternalStore(subscribe, () => kernel.entities.get(id) ?? null);
    },
    useEntityQuery: ({ parentId }: { parentId: string }) => {
      const ids = useSyncExternalStore(subscribe, () => {
        const now = [...kernel.entities.values()].filter((e) => e.parent_id === parentId).map((e) => e.entity_id);
        if (childrenCache.version !== kernel.version && now.join() !== childrenCache.ids.join()) childrenCache = { version: kernel.version, ids: now };
        return childrenCache.ids;
      });
      return { ids, loading: false };
    },
    useEntities: (ids: string[]) => useSyncExternalStore(subscribe, () => {
      const key = ids.join();
      const cached = listCache.get(key);
      if (cached && cached.version === kernel.version) return cached.list;
      const list = ids.map((id) => kernel.entities.get(id));
      if (cached && cached.list.every((e, i) => e === list[i]) && cached.list.length === list.length) {
        cached.version = kernel.version;
        return cached.list;
      }
      listCache.set(key, { version: kernel.version, list });
      return list;
    }),
  };
});

vi.mock('../WindowFrame', () => ({ WindowFrame: () => null }));

import { Canvas } from '../Canvas';
import { ShellProvider } from '../shared';

const WORKSPACE = 'gc://home000001/workspace001';
let version = 0;
const windowAt = (id: string, fields: object = {}) => ({
  entity_id: id, entity_type_id: 'workspace.Window', parent_id: WORKSPACE, version: ++version,
  backend_id: 'home000001', path: '/agents', title: id, x: 0, y: 0, width: 400, height: 300, z: 1, ...fields,
});

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as any;
  globalThis.DOMMatrixReadOnly ??= class { m22 = 1; constructor() {} } as any;
});

afterEach(() => {
  cleanup();
  kernel.reset();
});

/** Which of the three windows rendered since the last check. */
function rendered() {
  return Object.fromEntries(['w1', 'w2', 'w3'].map((id) => [id, (kernel.reads.get(id) ?? 0) > 0]));
}

async function canvasWithThreeWindows() {
  kernel.put(windowAt('w1', { x: 0, z: 1 }));
  kernel.put(windowAt('w2', { x: 500, z: 2 }));
  kernel.put(windowAt('w3', { x: 1000, z: 3 }));
  render(
    <div style={{ width: 1600, height: 900 }}>
      <ShellProvider>
        <Canvas workspaceId={WORKSPACE} viewport={null} onViewport={() => undefined} />
      </ShellProvider>
    </div>,
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(Object.values(rendered()).every(Boolean)).toBe(true);
  kernel.reads.clear();
}

describe('one window changing', () => {
  it('renders that window and no other when it moves', async () => {
    await canvasWithThreeWindows();

    await act(async () => kernel.put(windowAt('w2', { x: 640, y: 80, z: 2 })));

    expect(rendered()).toEqual({ w1: false, w2: true, w3: false });
  });

  it('renders that window and no other when its page changes', async () => {
    await canvasWithThreeWindows();

    await act(async () => kernel.put(windowAt('w1', { path: '/e/home000001/abcdefghjkmn', title: 'A note', z: 1 })));

    expect(rendered()).toEqual({ w1: true, w2: false, w3: false });
  });

  it('renders only the new window when one opens', async () => {
    await canvasWithThreeWindows();

    await act(async () => kernel.put(windowAt('w4', { x: 1500, z: 4 })));

    expect(rendered()).toEqual({ w1: false, w2: false, w3: false });
    expect(kernel.reads.get('w4')).toBeGreaterThan(0);
  });
});

describe('focusing a window', () => {
  const windowNode = (id: string) => document.querySelector(`[data-window="${id}"]`)!;
  const canvasMode = () => screen.getByTestId('canvas').getAttribute('data-mode');

  it('gives that window the view and its app the input, and renders no other window', async () => {
    await canvasWithThreeWindows();
    expect(canvasMode()).toBe('canvas');
    expect(windowNode('w2').querySelector('[data-testid="window-content"]')!.hasAttribute('inert')).toBe(true);

    await act(async () => { fireEvent.doubleClick(windowNode('w2').querySelector('[data-testid="window-shield"]')!); });

    expect(canvasMode()).toBe('focus');
    expect(windowNode('w2').hasAttribute('data-focused')).toBe(true);
    expect(windowNode('w2').querySelector('[data-testid="window-shield"]')).toBeNull();
    expect(windowNode('w2').querySelector('[data-testid="window-content"]')!.hasAttribute('inert')).toBe(false);
    expect(windowNode('w1').hasAttribute('data-focused')).toBe(false);
    expect(rendered()).toEqual({ w1: false, w2: true, w3: false });
  });

  it('ends when the window’s own button is pressed, or when the window goes away', async () => {
    await canvasWithThreeWindows();
    await act(async () => { fireEvent.doubleClick(windowNode('w1').querySelector('[data-testid="window-titlebar"]')!); });
    expect(canvasMode()).toBe('focus');
    await act(async () => { fireEvent.click(screen.getByTestId('leave-focus')); });
    expect(canvasMode()).toBe('canvas');

    await act(async () => { fireEvent.click(windowNode('w3').querySelector('[data-testid="focus-window"]')!); });
    expect(windowNode('w3').hasAttribute('data-focused')).toBe(true);
    await act(async () => kernel.put({ ...windowAt('w3'), deleted: true }));
    expect(canvasMode()).toBe('canvas');
  });

  it('is where ⌃Space returns to after a look around', async () => {
    await canvasWithThreeWindows();
    await act(async () => { fireEvent.click(windowNode('w2').querySelector('[data-testid="focus-window"]')!); });

    await act(async () => { fireEvent.keyDown(document.body, { ctrlKey: true, code: 'Space' }); });
    expect(canvasMode()).toBe('navigate');
    expect(screen.getByTestId('mode-indicator')).toBeTruthy();

    await act(async () => { fireEvent.keyDown(document.body, { ctrlKey: true, code: 'Space' }); });
    expect(canvasMode()).toBe('focus');
    expect(windowNode('w2').hasAttribute('data-focused')).toBe(true);
  });
});
