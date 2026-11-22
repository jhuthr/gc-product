import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  Background,
  NodeResizer,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Node,
  type NodeProps,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { StrategyRequests, useEntities, useEntity, useEntityQuery } from '@graphcore/react-kernel';

import { placeOf } from './addresses';
import { WorkspaceStrategies } from './generated/strategies';
import { WINDOW, useShell, type Run, type WindowEntity } from './shared';
import { WindowFrame } from './WindowFrame';
import { LiveWindows, useIsLive } from './live';

type WindowNode = Node<{ windowId: string }, 'window'>;

interface Gesture {
  start: () => void;
  end: () => void;
}

/** What every window node shares; created once per canvas, so it never re-renders a node. */
interface CanvasActions {
  workspaceId: string;
  /** While a gesture runs, frames stop taking pointer events, so the canvas keeps them. Set on the DOM, not in state. */
  gesture: Gesture;
  /** Raise a window to the top and focus it, unless it already is. */
  focus: (id: string) => void;
  live: LiveWindows;
}

const ActionsContext = createContext<CanvasActions | null>(null);

const MIN_SIZE = 120;
// Clear of the app bar, so a first window at the origin shows its title bar.
const START: Viewport = { x: 24, y: 72, zoom: 1 };

const WindowNodeView = memo(function WindowNodeView({ id }: NodeProps<WindowNode>) {
  const win = useEntity(id) as WindowEntity | null;
  const actions = useContext(ActionsContext)!;
  const { gesture, workspaceId } = actions;
  const live = useIsLive(actions.live, id);
  const { run, catalog, home } = useShell();
  const backendId = win?.address ? placeOf(win.address)?.backendId : null;
  const handle = backendId && backendId !== home
    ? catalog?.deployments.find((d) => d.backend_id === backendId)?.handle ?? null
    : null;

  const onResizeEnd = useCallback(
    (_: unknown, size: { x: number; y: number; width: number; height: number }) => {
      gesture.end();
      run(WorkspaceStrategies.moveWindow(id, size)).catch(() => undefined);
    },
    [gesture, run, id],
  );
  const close = useCallback(() => {
    run(StrategyRequests.deleteEntity(id)).catch(() => undefined);
  }, [run, id]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden rounded-lg border border-gray-300 bg-white shadow-lg" data-testid="window" data-window={id} data-address={win?.address ?? ''}>
      <NodeResizer minWidth={MIN_SIZE} minHeight={MIN_SIZE} onResizeStart={gesture.start} onResizeEnd={onResizeEnd} lineClassName="!border-transparent" handleClassName="!h-3 !w-3 !border-0 !bg-transparent" />
      <div onPointerDown={() => actions.focus(id)} className="gc-window-titlebar flex h-8 shrink-0 cursor-grab items-center gap-2 border-b border-gray-200 bg-gray-50 px-3 text-sm active:cursor-grabbing">
        <span data-testid="window-title" className="min-w-0 flex-1 truncate font-medium text-gray-700">{win?.title || win?.address}</span>
        {handle && <span className="shrink-0 rounded bg-gray-200 px-1.5 text-xs text-gray-600">{handle}</span>}
        <button type="button" aria-label="Close window" data-testid="close-window" onClick={close} className="nodrag shrink-0 rounded px-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700">×</button>
      </div>
      <div className="nodrag nowheel min-h-0 flex-1">
        {live ? (
          <WindowFrame windowId={id} workspaceId={workspaceId} />
        ) : (
          <button type="button" data-testid="window-card" onClick={() => actions.focus(id)}
            className="flex h-full w-full flex-col items-center justify-center gap-1 bg-gray-50 p-4 text-center text-sm text-gray-500 hover:bg-gray-100">
            <span className="font-medium text-gray-700">{win?.title || win?.address}</span>
            <span className="truncate text-xs">{win?.address}</span>
            <span className="text-xs">Click to load</span>
          </button>
        )}
      </div>
    </div>
  );
});

const NODE_TYPES = { window: WindowNodeView };

function nodeOf(win: WindowEntity): WindowNode {
  return {
    id: win.entity_id,
    type: 'window',
    position: { x: win.x, y: win.y },
    width: win.width,
    height: win.height,
    zIndex: win.z,
    dragHandle: '.gc-window-titlebar',
    data: { windowId: win.entity_id },
  };
}

/** Puts each window's stored geometry into React Flow's own store when the window's version changes. */
function SyncWindows({ workspaceId, live }: { workspaceId: string; live: LiveWindows }) {
  const { setNodes } = useReactFlow<WindowNode>();
  const { ids, loading } = useEntityQuery({ typeIds: [WINDOW], parentId: workspaceId, all: true });
  const windows = useEntities(ids) as WindowEntity[];
  const versions = useRef(new Map<string, number | undefined>());

  useEffect(() => {
    const shown = windows.filter((w) => w && !w.deleted && !w.forbidden && w.entity_type_id === WINDOW);
    live.update(shown);
    setNodes((nodes) => {
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const seen = versions.current;
      const next = shown.map((w) => {
        const existing = byId.get(w.entity_id);
        if (existing && seen.get(w.entity_id) === w.version) return existing;
        seen.set(w.entity_id, w.version);
        return existing ? { ...existing, ...nodeOf(w), selected: existing.selected } : nodeOf(w);
      });
      [...seen.keys()].forEach((id) => shown.some((w) => w.entity_id === id) || seen.delete(id));
      return next;
    });
  }, [windows, setNodes, live]);

  return loading ? null : <span hidden data-testid="windows-loaded" />;
}

export interface CanvasProps {
  workspaceId: string;
  viewport: Viewport | null;
  onViewport: (viewport: Viewport) => void;
  children?: ReactNode;
}

function Surface({ workspaceId, viewport, onViewport, children }: CanvasProps) {
  const { run } = useShell();
  const flow = useReactFlow<WindowNode>();
  const container = useRef<HTMLDivElement>(null);
  const runRef = useRef<Run>(run);
  runRef.current = run;
  const onViewportRef = useRef(onViewport);
  onViewportRef.current = onViewport;

  const gesture = useMemo<Gesture>(() => ({
    start: () => container.current?.classList.add('gc-gesture'),
    end: () => container.current?.classList.remove('gc-gesture'),
  }), []);

  const live = useMemo(() => new LiveWindows(), []);
  const actions = useMemo<CanvasActions>(() => ({
    workspaceId,
    gesture,
    live,
    focus: (id) => {
      const nodes = flow.getNodes();
      const top = Math.max(0, ...nodes.map((n) => n.zIndex ?? 0));
      const node = nodes.find((n) => n.id === id);
      if (node && ((node.zIndex ?? 0) < top || nodes.filter((n) => (n.zIndex ?? 0) === top).length > 1)) {
        runRef.current(WorkspaceStrategies.focusWindow(id)).catch(() => undefined);
      }
    },
  }), [workspaceId, gesture, flow, live]);

  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !viewport) return;
    restored.current = true;
    void flow.setViewport(viewport);
  }, [viewport, flow]);

  const handlers = useMemo(() => ({
    onMoveStart: () => gesture.start(),
    onMoveEnd: (_: unknown, next: Viewport) => {
      gesture.end();
      restored.current = true;
      onViewportRef.current(next);
    },
    onNodeDragStart: () => gesture.start(),
    onNodeDragStop: (_: unknown, node: WindowNode) => {
      gesture.end();
      runRef.current(WorkspaceStrategies.moveWindow(node.id, { x: node.position.x, y: node.position.y })).catch(() => undefined);
    },
  }), [gesture, flow]);

  return (
    <ActionsContext.Provider value={actions}>
      <div ref={container} className="gc-canvas relative h-full w-full">
        <ReactFlow<WindowNode>
          defaultNodes={[]}
          defaultViewport={START}
          nodeTypes={NODE_TYPES}
          minZoom={0.2}
          maxZoom={2}
          panOnScroll
          zoomOnDoubleClick={false}
          deleteKeyCode={null}
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          {...handlers}
        >
          <Background gap={24} />
          <SyncWindows workspaceId={workspaceId} live={live} />
        </ReactFlow>
        {children}
      </div>
    </ActionsContext.Provider>
  );
}

/** The workspace's canvas: each window a node, moved and resized in place, written when the gesture ends. */
export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Surface {...props} />
    </ReactFlowProvider>
  );
}
