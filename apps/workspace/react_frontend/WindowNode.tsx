import { memo, useCallback, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useStoreApi, type NodeProps } from '@xyflow/react';
import { useEntity } from '@graphcore/react-kernel';

import { placeOf } from './addresses';
import { useCanvasState } from './canvasState';
import { rectOf, useCanvas, type WindowNode } from './controller';
import { resizeRect, type Rect, type ResizeDirection } from './layout';
import { useIsLive } from './live';
import { useShell, type WindowEntity } from './shared';
import { WindowFrame } from './WindowFrame';

const HANDLES: Array<{ name: string; dir: ResizeDirection; className: string }> = [
  { name: 'top', dir: { x: 0, y: -1 }, className: '-top-1 left-3 right-3 h-2 cursor-ns-resize' },
  { name: 'bottom', dir: { x: 0, y: 1 }, className: '-bottom-1 left-3 right-3 h-2 cursor-ns-resize' },
  { name: 'left', dir: { x: -1, y: 0 }, className: '-left-1 bottom-3 top-3 w-2 cursor-ew-resize' },
  { name: 'right', dir: { x: 1, y: 0 }, className: '-right-1 bottom-3 top-3 w-2 cursor-ew-resize' },
  { name: 'top-left', dir: { x: -1, y: -1 }, className: '-left-1 -top-1 h-4 w-4 cursor-nwse-resize' },
  { name: 'top-right', dir: { x: 1, y: -1 }, className: '-right-1 -top-1 h-4 w-4 cursor-nesw-resize' },
  { name: 'bottom-left', dir: { x: -1, y: 1 }, className: '-bottom-1 -left-1 h-4 w-4 cursor-nesw-resize' },
  { name: 'bottom-right', dir: { x: 1, y: 1 }, className: '-bottom-1 -right-1 h-4 w-4 cursor-nwse-resize' },
];

/**
 * Resizing from any edge or corner. The moved edges land on the grid (⌥ turns
 * that off); the size lives in React Flow's store until the pointer lifts,
 * then it is written once.
 */
function ResizeHandles({ id }: { id: string }) {
  const store = useStoreApi();
  const canvas = useCanvas();

  const begin = (dir: ResizeDirection) => (down: ReactPointerEvent<HTMLDivElement>) => {
    const node = store.getState().nodeLookup.get(id);
    if (down.button !== 0 || !node) return;
    down.preventDefault();
    const handle = down.currentTarget;
    const start = rectOf(node);
    let last: Rect = start;
    const show = (rect: Rect, resizing: boolean) => store.getState().triggerNodeChanges([
      { id, type: 'position', position: { x: rect.x, y: rect.y } },
      { id, type: 'dimensions', resizing, setAttributes: true, dimensions: { width: rect.width, height: rect.height } },
    ]);
    const move = (event: PointerEvent) => {
      const zoom = store.getState().transform[2];
      last = resizeRect(start, dir, (event.clientX - down.clientX) / zoom, (event.clientY - down.clientY) / zoom, !event.altKey);
      show(last, true);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      show(last, false);
      if (last !== start) canvas.moved(id, last);
    };
    handle.setPointerCapture(down.pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  return (
    <>
      {HANDLES.map((h) => (
        <div key={h.name} data-testid={`resize-${h.name}`} onPointerDown={begin(h.dir)} className={`nodrag nopan absolute z-10 ${h.className}`} />
      ))}
      <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" className="pointer-events-none absolute bottom-1.5 right-1.5 z-10 text-gray-400">
        <circle cx="10" cy="10" r="1.2" fill="currentColor" />
        <circle cx="6" cy="10" r="1.2" fill="currentColor" />
        <circle cx="10" cy="6" r="1.2" fill="currentColor" />
      </svg>
    </>
  );
}

const quiet = (act: () => void) => (event: MouseEvent) => {
  event.stopPropagation();
  act();
};
const swallow = (event: MouseEvent) => event.stopPropagation();

/**
 * A window on the canvas. Only the focused window's app takes input: every
 * other window sits under a transparent layer, so dragging and scrolling over
 * it move the canvas, and a double-click focuses it.
 */
export const WindowNodeView = memo(function WindowNodeView({ id }: NodeProps<WindowNode>) {
  const win = useEntity(id) as WindowEntity | null;
  const canvas = useCanvas();
  const live = useIsLive(canvas.live, id);
  const focused = useCanvasState(canvas.state, (s) => s.focusedId === id);
  const { catalog, home } = useShell();
  const backendId = win?.address ? placeOf(win.address)?.backendId : null;
  const handle = backendId && backendId !== home
    ? catalog?.deployments.find((d) => d.backend_id === backendId)?.handle ?? null
    : null;
  const name = win?.title || win?.address;

  const openFromHere = useCallback((address: string) => canvas.open(address, undefined, id), [canvas, id]);
  const toggleFocus = useCallback(() => canvas.toggleFocus(id), [canvas, id]);
  const raise = useCallback((event: ReactPointerEvent) => {
    if (!(event.target as HTMLElement).closest('button')) canvas.raise(id);
  }, [canvas, id]);

  return (
    <div className="relative h-full w-full" data-testid="window" data-window={id} data-address={win?.address ?? ''} data-focused={focused ? '' : undefined}>
      {!focused && <ResizeHandles id={id} />}
      <div className="gc-window flex h-full w-full flex-col overflow-hidden rounded-xl bg-white">
        <div onPointerDown={raise} onDoubleClick={toggleFocus} data-testid="window-titlebar"
          className={`gc-window-titlebar flex h-8 shrink-0 items-center gap-2 border-b border-gray-200 bg-gray-50 px-3 ${focused ? '' : 'cursor-grab active:cursor-grabbing'}`}>
          <span className="flex shrink-0 items-center gap-1.5">
            <button type="button" aria-label="Close window" title="Close" data-testid="close-window" onClick={quiet(() => canvas.close(id))} onDoubleClick={swallow}
              className="nodrag h-3 w-3 rounded-full bg-red-500 hover:brightness-110" />
            <button type="button" aria-label={focused ? 'Leave focus' : 'Focus window'} title={focused ? 'Leave focus' : 'Focus (or double-click the window)'}
              data-testid="focus-window" onClick={quiet(toggleFocus)} onDoubleClick={swallow}
              className="nodrag h-3 w-3 rounded-full bg-green-500 hover:brightness-110" />
          </span>
          <span data-testid="window-title" className="min-w-0 flex-1 truncate text-center text-xs font-medium text-gray-600">{name}</span>
          {handle && <span className="shrink-0 rounded bg-gray-200 px-1.5 text-[11px] text-gray-600">{handle}</span>}
          {focused && (
            <button type="button" data-testid="leave-focus" onClick={quiet(toggleFocus)} onDoubleClick={swallow}
              className="nodrag shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium text-gray-500 hover:bg-gray-200 hover:text-gray-800">
              Done
            </button>
          )}
        </div>
        <div className={`relative min-h-0 flex-1 ${focused ? 'nodrag nopan nowheel' : ''}`}>
          <div className="h-full w-full" inert={!focused} data-testid="window-content">
            {live ? (
              <WindowFrame windowId={id} workspaceId={canvas.workspaceId} open={openFromHere} onLeader={canvas.toggleNavigate} />
            ) : (
              <div data-testid="window-card" className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gray-50 p-4 text-center text-sm text-gray-500">
                <span className="font-medium text-gray-700">{name}</span>
                <span className="truncate text-xs">{win?.address}</span>
                <span className="text-xs">Click to load</span>
              </div>
            )}
          </div>
          {!focused && <div className="absolute inset-0" data-testid="window-shield" onDoubleClick={() => canvas.enterFocus(id)} />}
        </div>
      </div>
    </div>
  );
  // React Flow hands every node the canvas-wide flags (draggable, selected…); the window reads none of them.
}, (a, b) => a.id === b.id);
