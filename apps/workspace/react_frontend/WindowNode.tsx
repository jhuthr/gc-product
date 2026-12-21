import { memo, useCallback, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { useStoreApi, type NodeProps } from '@xyflow/react';
import { useEntity } from '@graphcore/react-kernel';

import { addressOn } from './addresses';
import { useCanvasState } from './canvasState';
import { HistoryButtons } from './HistoryButtons';
import { CloseIcon, CollapseIcon, ExpandIcon } from './icons';
import { rectOf, useCanvas, type WindowNode } from './controller';
import { resizeRect, type Rect, type ResizeDirection } from './layout';
import { useIsLive } from './live';
import { hueColorOf, useShell, useWindowApp, type WindowEntity } from './shared';
import { useWindowTitle } from './titles';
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
      <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" className="pointer-events-none absolute bottom-1.5 right-1.5 z-10 text-muted">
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
const control = 'flex h-6 w-6 items-center justify-center rounded-control text-on-app/80 hover:bg-on-app/15 hover:text-on-app';

/**
 * A window on the canvas. Only the focused window's app takes input: every
 * other window sits under a transparent layer, so it drags from anywhere on
 * it, scrolling over it moves the canvas, and a double-click focuses it.
 */
export const WindowNodeView = memo(function WindowNodeView({ id }: NodeProps<WindowNode>) {
  const win = useEntity(id) as WindowEntity | null;
  const canvas = useCanvas();
  const live = useIsLive(canvas.live, id);
  const focused = useCanvasState(canvas.state, (s) => s.focusedId === id);
  const { catalog, home } = useShell();
  const backendId = win?.backend_id || null;
  const handle = backendId && backendId !== home
    ? catalog?.deployments.find((d) => d.backend_id === backendId)?.handle ?? null
    : null;
  const name = useWindowTitle(win);
  const app = useWindowApp(win);
  const hue = hueColorOf(app);

  const openFromHere = useCallback((address: string) => canvas.open(address, undefined, id), [canvas, id]);
  const toggleFocus = useCallback(() => canvas.toggleFocus(id), [canvas, id]);
  const raise = useCallback((event: ReactPointerEvent) => {
    if (!(event.target as HTMLElement).closest('button')) canvas.raise(id);
  }, [canvas, id]);

  return (
    <div className="relative h-full w-full" data-testid="window" data-window={id} data-address={win ? addressOn(win.backend_id, win.path) : ''} data-focused={focused ? '' : undefined}>
      {!focused && <ResizeHandles id={id} />}
      <div className="gc-window flex h-full w-full flex-col overflow-hidden rounded-window bg-surface">
        <div onPointerDown={raise} onDoubleClick={toggleFocus} data-testid="window-titlebar" data-app={app?.appId ?? undefined} style={{ backgroundColor: hue }}
          className={`gc-window-titlebar flex h-9 shrink-0 items-center gap-2 pr-1.5 text-on-app ${focused ? 'pl-1.5' : 'pl-2.5 cursor-grab active:cursor-grabbing'}`}>
          {focused && (
            <>
              <HistoryButtons history={canvas.history} place="window" onBack={canvas.goBack} onForward={canvas.goForward} />
              <span aria-hidden className="h-4 w-px shrink-0 bg-on-app/30" />
            </>
          )}
          {app && (
            <>
              <span aria-hidden style={{ color: hue }} className="flex size-4 shrink-0 items-center justify-center rounded-[3px] bg-on-app text-[10px] font-extrabold leading-none">
                {app.label.charAt(0).toUpperCase()}
              </span>
              <span data-testid="window-app" className="shrink-0 text-[11px] font-bold uppercase tracking-[0.06em]">{app.label}</span>
              <span aria-hidden className="text-on-app/55">/</span>
            </>
          )}
          <span data-testid="window-title" className={`min-w-0 truncate text-xs font-medium ${app ? 'text-on-app/85' : 'text-on-app'}`}>{name}</span>
          {handle && <span className="shrink-0 rounded-full border border-on-app/35 px-1.5 text-[11px] leading-[18px] text-on-app/85">{handle}</span>}
          <span className="flex-1" />
          {focused && (
            <button type="button" data-testid="leave-focus" onClick={quiet(toggleFocus)} onDoubleClick={swallow}
              className="nodrag flex h-6 shrink-0 items-center rounded-control bg-on-app px-2 text-[11px] font-semibold text-fg hover:bg-on-app/90">
              Done
            </button>
          )}
          <span className="flex shrink-0 items-center">
            <button type="button" aria-label={focused ? 'Leave focus' : 'Focus window'} title={focused ? 'Leave focus' : 'Focus (or double-click the window)'}
              data-testid="focus-window" onClick={quiet(toggleFocus)} onDoubleClick={swallow} className={`nodrag ${control}`}>
              {focused ? <CollapseIcon size={14} /> : <ExpandIcon size={14} />}
            </button>
            <button type="button" aria-label="Close window" title="Close" data-testid="close-window" onClick={quiet(() => canvas.close(id))} onDoubleClick={swallow}
              className={`nodrag ${control}`}>
              <CloseIcon size={14} />
            </button>
          </span>
        </div>
        <div className={`relative min-h-0 flex-1 ${focused ? 'nodrag nopan nowheel' : ''}`}>
          <div className="h-full w-full" inert={!focused} data-testid="window-content">
            {live ? (
              <WindowFrame windowId={id} workspaceId={canvas.workspaceId} open={openFromHere} onLeader={canvas.toggleNavigate} />
            ) : (
              <div data-testid="window-card" className="flex h-full w-full flex-col items-center justify-center gap-1 bg-surface p-4 text-center text-sm text-muted">
                <span className="font-medium text-fg">{name}</span>
                <span className="max-w-full truncate font-mono text-[11px]">{win?.path}</span>
                <span className="mt-2 rounded-control border border-line px-2 py-1 text-xs">Click to load</span>
              </div>
            )}
          </div>
          {!focused && <div className="absolute inset-0 cursor-grab active:cursor-grabbing" data-testid="window-shield" onDoubleClick={() => canvas.enterFocus(id)} />}
        </div>
      </div>
    </div>
  );
  // React Flow hands every node the canvas-wide flags (draggable, selected…); the window reads none of them.
}, (a, b) => a.id === b.id);
