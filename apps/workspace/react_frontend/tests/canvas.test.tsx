import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

// A fake entity store standing in for the kernel's: each window node reads its window with `useEntity`,
// so counting those reads per id counts the node's renders.
const kernel = vi.hoisted(() => {
  const entities = new Map<string, any>();
  const listeners = new Set<() => void>();
  const reads = new Map<string, number>();
  const sent: any[] = [];
  let version = 0;
  return {
    entities, listeners, reads, sent,
    get version() { return version; },
    put(entity: any) {
      entities.set(entity.entity_id, entity);
      version += 1;
      listeners.forEach((l) => l());
    },
    reset() {
      entities.clear();
      reads.clear();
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
  const catalog = { deployments: [{ backend_id: 'home000001', handle: 'gc', web_url: 'http://gc.test', home: true, available: true }], entries: [] };
  const send = async (payload: any) => {
    kernel.sent.push(payload);
    return { ret_val: { window_id: 'made' } };
  };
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

import { Canvas, useCanvas } from '../Canvas';
import { CanvasHistoryButtons } from '../HistoryButtons';
import type { CanvasController } from '../controller';
import { ShellProvider } from '../shared';

const WORKSPACE = 'gc://home000001/workspace001';
let version = 0;
const windowAt = (id: string, fields: object = {}) => ({
  entity_id: id, entity_type_id: 'workspace.Window', parent_id: WORKSPACE, version: ++version,
  backend_id: 'home000001', path: `/agents/${id}`, x: 0, y: 0, width: 400, height: 300, z: 1, ...fields,
});

const workspaceAt = (focused_window_id: string | null) => ({
  entity_id: WORKSPACE, entity_type_id: 'workspace.Workspace', version: ++version, focused_window_id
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

let canvas: CanvasController;
function Probe() {
  canvas = useCanvas();
  return null;
}

/** Three windows side by side, each at a page of its own, or all at `path`. */
async function canvasWithThreeWindows(path?: string) {
  const at = path ? { path } : {};
  kernel.put(workspaceAt(null));
  kernel.put(windowAt('w1', { x: 0, z: 1, ...at }));
  kernel.put(windowAt('w2', { x: 500, z: 2, ...at }));
  kernel.put(windowAt('w3', { x: 1000, z: 3, ...at }));
  render(
    <div style={{ width: 1600, height: 900 }}>
      <ShellProvider>
        <Canvas workspaceId={WORKSPACE} viewport={null} onViewport={() => undefined}><Probe /><CanvasHistoryButtons /></Canvas>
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

    await act(async () => kernel.put(windowAt('w1', { path: '/e/home000001/abcdefghjkmn', z: 1 })));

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

describe('selecting windows', () => {
  const windowNode = (id: string) => document.querySelector(`[data-window="${id}"]`)!;
  const selected = () => ['w1', 'w2', 'w3'].filter((id) => windowNode(id).closest('.react-flow__node')!.classList.contains('selected'));
  const closed = () => kernel.sent.filter((p) => p.strategy_name === 'DeleteEntity').map((p) => p.target_entity_id);
  const click = (id: string, init: MouseEventInit = {}) => act(async () => { fireEvent.click(windowNode(id).querySelector('[data-testid="window-shield"]')!, init); });

  it('takes one window on a click, and more with ⌘ held', async () => {
    await canvasWithThreeWindows();
    await click('w1');
    expect(selected()).toEqual(['w1']);
    await click('w3');
    expect(selected()).toEqual(['w3']);

    await act(async () => { fireEvent.keyDown(document.body, { key: 'Meta', code: 'MetaLeft', metaKey: true }); });
    await click('w1', { metaKey: true });
    expect(selected()).toEqual(['w1', 'w3']);
    await click('w3', { metaKey: true });
    expect(selected()).toEqual(['w1']);
  });

  it('closes every selected window on Backspace, and nothing when none is selected', async () => {
    await canvasWithThreeWindows();
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Backspace' }); });
    await act(async () => { fireEvent.keyUp(document.body, { key: 'Backspace' }); });
    expect(closed()).toEqual([]);

    await click('w2');
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Meta', code: 'MetaLeft', metaKey: true }); });
    await click('w3', { metaKey: true });
    await act(async () => { fireEvent.keyUp(document.body, { key: 'Meta', code: 'MetaLeft' }); });
    await act(async () => { fireEvent.keyDown(document.body, { key: 'Backspace' }); });
    expect(closed().sort()).toEqual(['w2', 'w3']);
  });

  it('drags from anywhere on a window, not from its title bar alone', async () => {
    await canvasWithThreeWindows();
    expect(windowNode('w1').closest('.react-flow__node')!.classList.contains('draggable')).toBe(true);
    expect(document.querySelector('.react-flow__node [class*="drag-handle"]')).toBeNull();
  });
});

describe('opening an address', () => {
  const windowNode = (id: string) => document.querySelector(`[data-window="${id}"]`)!;
  const opened = () => kernel.sent.filter((p) => p.strategy_name === 'OpenWindow');

  it('focuses the window that already shows it, the highest of several, and makes no second one', async () => {
    await canvasWithThreeWindows('/agents');
    let id = '';
    await act(async () => { id = await canvas.open('/c/home000001/agents/'); });
    expect(id).toBe('w3');
    expect(opened()).toEqual([]);
    expect(screen.getByTestId('canvas').getAttribute('data-mode')).toBe('focus');
    expect(windowNode('w3').hasAttribute('data-focused')).toBe(true);
  });

  it('opens one window for an address no window shows, however many times it is asked at once', async () => {
    await canvasWithThreeWindows();
    await act(async () => { await Promise.all([canvas.open('/tracks'), canvas.open('/c/home000001/tracks')]); });
    expect(opened()).toHaveLength(1);
    expect(opened()[0].param_config.address).toBe('/tracks');
  });
});

describe('going back and forward between windows', () => {
  const windowNode = (id: string) => document.querySelector(`[data-window="${id}"]`)!;
  const canvasMode = () => screen.getByTestId('canvas').getAttribute('data-mode');
  const focusedId = () => document.querySelector('[data-focused]')?.getAttribute('data-window') ?? null;
  const focusBar = () => within(screen.getByTestId('history-window'));
  const canvasPair = () => within(screen.getByTestId('history-canvas'));
  const focus = (id: string) => act(async () => { fireEvent.doubleClick(windowNode(id).querySelector('[data-testid="window-shield"]')!); });
  const done = () => act(async () => { fireEvent.click(screen.getByTestId('leave-focus')); });
  const press = (button: HTMLElement) => act(async () => { fireEvent.click(button); });
  const focusedOn = () => kernel.sent.filter((p) => p.strategy_name === 'FocusWindow').map((p) => p.target_entity_id);

  it('starts at the window on top, with nowhere to go either way', async () => {
    await canvasWithThreeWindows();
    await focus('w3');
    const back = focusBar().getByTestId('history-back') as HTMLButtonElement;
    const ahead = focusBar().getByTestId('history-forward') as HTMLButtonElement;
    expect([back.disabled, ahead.disabled]).toEqual([true, true]);
    expect(back.getAttribute('aria-label')).toBe('Back');
    expect(ahead.title).toBe('Forward');
  });

  it('focuses the window before on Back and the one after on Forward, in focus, naming each', async () => {
    await canvasWithThreeWindows();
    await focus('w1');
    await done();
    await focus('w2');
    expect(focusedId()).toBe('w2');
    const back = focusBar().getByTestId('history-back') as HTMLButtonElement;
    expect(back.disabled).toBe(false);
    expect(back.title).toBe('Back to /agents/w1');
    expect(back.getAttribute('aria-label')).toBe('Back to /agents/w1');
    expect((focusBar().getByTestId('history-forward') as HTMLButtonElement).disabled).toBe(true);

    kernel.reads.clear();
    await press(back);
    expect(canvasMode()).toBe('focus');
    expect(focusedId()).toBe('w1');
    // Only the two windows involved render; the history itself renders none.
    expect(rendered()).toEqual({ w1: true, w2: true, w3: false });
    expect(focusBar().getByTestId('history-forward').title).toBe('Forward to /agents/w2');
    // w3, on top when the workspace loaded, is where the history started.
    expect(focusBar().getByTestId('history-back').title).toBe('Back to /agents/w3');

    await press(focusBar().getByTestId('history-forward'));
    expect(focusedId()).toBe('w2');
    expect((focusBar().getByTestId('history-forward') as HTMLButtonElement).disabled).toBe(true);
    expect(focusedOn()).toEqual(['w1', 'w2', 'w1', 'w2']);
  });

  it('drops the windows ahead when another is focused after going back', async () => {
    await canvasWithThreeWindows();
    await focus('w1');
    await done();
    await focus('w2');
    await press(focusBar().getByTestId('history-back'));
    await done();
    await focus('w3');
    expect((focusBar().getByTestId('history-forward') as HTMLButtonElement).disabled).toBe(true);
    expect(focusBar().getByTestId('history-back').title).toBe('Back to /agents/w1');
  });

  it('skips a window that was closed', async () => {
    await canvasWithThreeWindows();
    await focus('w1');
    await done();
    await focus('w2');
    await done();
    await act(async () => kernel.put(windowAt('w3', { x: 1000, z: 9 })));
    await focus('w3');
    await act(async () => kernel.put({ ...windowAt('w2'), deleted: true }));
    expect(focusBar().getByTestId('history-back').title).toBe('Back to /agents/w1');
    await press(focusBar().getByTestId('history-back'));
    expect(focusedId()).toBe('w1');
  });

  it('on the canvas, puts the window on top and shows it without focusing it', async () => {
    await canvasWithThreeWindows();
    await act(async () => { fireEvent.click(windowNode('w1').querySelector('[data-testid="window-shield"]')!); });
    await act(async () => { fireEvent.click(windowNode('w2').querySelector('[data-testid="window-shield"]')!); });
    const back = canvasPair().getByTestId('history-back') as HTMLButtonElement;
    expect(back.title).toBe('Back to /agents/w1');

    kernel.sent.length = 0;
    kernel.reads.clear();
    await press(back);
    expect(canvasMode()).toBe('canvas');
    expect(focusedOn()).toEqual(['w1']);
    expect(windowNode('w1').closest('.react-flow__node')!.classList.contains('selected')).toBe(true);
    expect(rendered()).toEqual({ w1: false, w2: false, w3: false });
    expect(canvasPair().getByTestId('history-forward').title).toBe('Forward to /agents/w2');
  });

  it('goes back on ⌥← on the canvas, and leaves it to the app in focus', async () => {
    await canvasWithThreeWindows();
    await act(async () => { fireEvent.click(windowNode('w1').querySelector('[data-testid="window-shield"]')!); });
    await act(async () => { fireEvent.click(windowNode('w2').querySelector('[data-testid="window-shield"]')!); });
    kernel.sent.length = 0;
    const onCanvas = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
    await act(async () => { document.body.dispatchEvent(onCanvas); });
    expect(onCanvas.defaultPrevented).toBe(true);
    expect(focusedOn()).toEqual(['w1']);
    expect(canvasMode()).toBe('canvas');

    await focus('w3');
    kernel.sent.length = 0;
    const inFocus = new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
    await act(async () => { document.body.dispatchEvent(inFocus); });
    expect(inFocus.defaultPrevented).toBe(false);
    expect(focusedId()).toBe('w3');
  });
});
  const windowNode = (id: string) => document.querySelector(`[data-window="${id}"]`)!;
  const canvasMode = () => screen.getByTestId("canvas").getAttribute("data-mode");
  const focusedId = () => document.querySelector("[data-focused]")?.getAttribute("data-window") ?? null;
  const focus = (id: string) => act(async () => { fireEvent.doubleClick(windowNode(id).querySelector("[data-testid=\"window-shield\"]")!); });
  const focusedOn = () => kernel.sent.filter((p) => p.strategy_name === "FocusWindow").map((p) => p.target_entity_id);

describe('server focus updates', () => {
  it('in focus mode, shifts focus to an existing or newly created window', async () => {
    await canvasWithThreeWindows();
    await focus('w1');
    expect(focusedId()).toBe('w1');

    await act(async () => { kernel.put(workspaceAt('w2')); });
    expect(focusedId()).toBe('w2');
    expect(canvasMode()).toBe('focus');

    await act(async () => {
      kernel.put(workspaceAt('w4'));
      kernel.put(windowAt('w4', { x: 100, y: 100, z: 3 }));
    });
    // Wait for whenNode
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(focusedId()).toBe('w4');
    expect(canvasMode()).toBe('focus');
  });

  it('in canvas mode, selects a new off-screen window without entering focus mode', async () => {
    await canvasWithThreeWindows();
    expect(canvasMode()).toBe('canvas');

    await act(async () => {
      kernel.put(workspaceAt('w4'));
      kernel.put(windowAt('w4', { x: 2000, y: 2000, z: 3 }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    expect(windowNode('w4').closest('.react-flow__node')!.classList.contains('selected')).toBe(true);
    expect(canvasMode()).toBe('canvas');
  });

  it('ignores a server focus update that echoes a local click', async () => {
    await canvasWithThreeWindows();
    expect(canvasMode()).toBe('canvas');

    await act(async () => { fireEvent.click(windowNode('w1').querySelector('[data-testid="window-shield"]')!); });
    expect(focusedOn()).toEqual(['w1']);

    await act(async () => { kernel.put(workspaceAt('w1')); });
    expect(canvasMode()).toBe('canvas');
  });
});

describe('server focus updates', () => {
  it('in focus mode, shifts focus to an existing or newly created window', async () => {
    await canvasWithThreeWindows();
    await focus('w1');
    expect(focusedId()).toBe('w1');

    await act(async () => { kernel.put(workspaceAt('w2')); });
    expect(focusedId()).toBe('w2');
    expect(canvasMode()).toBe('focus');

    await act(async () => {
      kernel.put(workspaceAt('w4'));
      kernel.put(windowAt('w4', { x: 100, y: 100, z: 3 }));
    });
    // Wait for whenNode
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(focusedId()).toBe('w4');
    expect(canvasMode()).toBe('focus');
  });

  it('in canvas mode, selects a new off-screen window without entering focus mode', async () => {
    await canvasWithThreeWindows();
    expect(canvasMode()).toBe('canvas');

    await act(async () => {
      kernel.put(workspaceAt('w4'));
      kernel.put(windowAt('w4', { x: 2000, y: 2000, z: 3 }));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });

    expect(windowNode('w4').closest('.react-flow__node')!.classList.contains('selected')).toBe(true);
    expect(canvasMode()).toBe('canvas');
  });

  it('ignores a server focus update that echoes a local click', async () => {
    await canvasWithThreeWindows();
    expect(canvasMode()).toBe('canvas');

    await act(async () => { fireEvent.click(windowNode('w1').querySelector('[data-testid="window-shield"]')!); });
    expect(focusedOn()).toEqual(['w1']);

    await act(async () => { kernel.put(workspaceAt('w1')); });
    expect(canvasMode()).toBe('canvas');
  });
});
