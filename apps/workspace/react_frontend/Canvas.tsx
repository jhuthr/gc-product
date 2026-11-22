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

type WindowNode = Node<{ windowId: string }, 'window'>;

interface Gesture {
  start: () => void;
  end: () => void;
}

/** While a gesture runs, frames stop taking pointer events, so the canvas keeps them. Set on the DOM, not in state. */
const GestureContext = createContext<Gesture>({ start: () => undefined, end: () => undefined });
const WorkspaceIdContext = createContext<string | null>(null);

const MIN_SIZE = 120;
// Clear of the app bar, so a first window at the origin shows its title bar.
const START: Viewport = { x: 24, y: 72, zoom: 1 };

const WindowNodeView = memo(function WindowNodeView({ id }: NodeProps<WindowNode>) {
  const win = useEntity(id) as WindowEntity | null;
  const workspaceId = useContext(WorkspaceIdContext);
  const gesture = useContext(GestureContext);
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
      <div className="gc-window-titlebar flex h-8 shrink-0 cursor-grab items-center gap-2 border-b border-gray-200 bg-gray-50 px-3 text-sm active:cursor-grabbing">
        <span data-testid="window-title" className="min-w-0 flex-1 truncate font-medium text-gray-700">{win?.title || win?.address}</span>
        {handle && <span className="shrink-0 rounded bg-gray-200 px-1.5 text-xs text-gray-600">{handle}</span>}
        <button type="button" aria-label="Close window" data-testid="close-window" onClick={close} className="nodrag shrink-0 rounded px-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700">×</button>
      </div>
      <div className="nodrag nowheel min-h-0 flex-1">
        <WindowFrame windowId={id} workspaceId={workspaceId} />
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
function SyncWindows({ workspaceId }: { workspaceId: string }) {
  const { setNodes } = useReactFlow<WindowNode>();
  const { ids, loading } = useEntityQuery({ typeIds: [WINDOW], parentId: workspaceId, all: true });
  const windows = useEntities(ids) as WindowEntity[];
  const versions = useRef(new Map<string, number | undefined>());

  useEffect(() => {
    const live = windows.filter((w) => w && !w.deleted && !w.forbidden && w.entity_type_id === WINDOW);
    setNodes((nodes) => {
      const byId = new Map(nodes.map((n) => [n.id, n]));
      const seen = versions.current;
      const next = live.map((w) => {
        const existing = byId.get(w.entity_id);
        if (existing && seen.get(w.entity_id) === w.version) return existing;
        seen.set(w.entity_id, w.version);
        return existing ? { ...existing, ...nodeOf(w), selected: existing.selected } : nodeOf(w);
      });
      [...seen.keys()].forEach((id) => live.some((w) => w.entity_id === id) || seen.delete(id));
      return next;
    });
  }, [windows, setNodes]);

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
    onNodeDragStart: (_: unknown, node: WindowNode) => {
      gesture.start();
      const top = Math.max(0, ...flow.getNodes().map((n) => n.zIndex ?? 0));
      if ((node.zIndex ?? 0) < top) runRef.current(WorkspaceStrategies.focusWindow(node.id)).catch(() => undefined);
    },
    onNodeDragStop: (_: unknown, node: WindowNode) => {
      gesture.end();
      runRef.current(WorkspaceStrategies.moveWindow(node.id, { x: node.position.x, y: node.position.y })).catch(() => undefined);
    },
  }), [gesture, flow]);

  return (
    <GestureContext.Provider value={gesture}>
      <WorkspaceIdContext.Provider value={workspaceId}>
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
            <SyncWindows workspaceId={workspaceId} />
          </ReactFlow>
          {children}
        </div>
      </WorkspaceIdContext.Provider>
    </GestureContext.Provider>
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
