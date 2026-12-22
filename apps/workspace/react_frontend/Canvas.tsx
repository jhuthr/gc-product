import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  experimental_useOnNodesChangeMiddleware as useNodeChanges,
  useReactFlow,
  type NodeChange,
  type Viewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useEntities, useEntityQuery, useEntity } from '@graphcore/react-kernel';

import { addressOn } from './addresses';
import { CanvasState, modeOf, useCanvasState } from './canvasState';
import { CanvasContext, FOCUS_INSET, MAX_ZOOM, MIN_ZOOM, createController, type CanvasController, type WindowNode } from './controller';
import { WindowHistory } from './history';
import { useCanvasKeyboard } from './keyboard';
import { computeSnap } from './layout';
import { LiveWindows } from './live';
import { CanvasBackground, CanvasMarks, ModeIndicator, ZoomControl } from './Overlays';
import { WINDOW, useShell, type Run, type WindowEntity, type WorkspaceEntity } from './shared';
import { WindowNodeView } from './WindowNode';

export { useCanvas } from './controller';

// Clear of the workspace's name, so a first window at the origin shows its title bar.
const START: Viewport = { x: 24, y: 72, zoom: 1 };
const NODE_TYPES = { window: WindowNodeView };
// A click with either held adds a window to the selection or takes it out.
const MULTI_SELECT = ['Meta', 'Control'];

function nodeOf(win: WindowEntity): WindowNode {
  return {
    id: win.entity_id,
    type: 'window',
    position: { x: win.x, y: win.y },
    width: win.width,
    height: win.height,
    zIndex: win.z,
    data: { windowId: win.entity_id },
  };
}

/** Puts each window's stored geometry into React Flow's own store when the window's version changes. */
function SyncWindows({ canvas }: { canvas: CanvasController }) {
  const { setNodes } = useReactFlow<WindowNode>();
  const { ids, loading } = useEntityQuery({ typeIds: [WINDOW], parentId: canvas.workspaceId, all: true });
  const windows = useEntities(ids) as WindowEntity[];
  const versions = useRef(new Map<string, number | undefined>());

  const workspace = useEntity(canvas.workspaceId) as WorkspaceEntity | null;
  const seenFocusedId = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!workspace) return;
    const next = workspace.focused_window_id ?? null;
    if (seenFocusedId.current === undefined) {
      seenFocusedId.current = next;
      return;
    }
    if (next !== seenFocusedId.current) {
      seenFocusedId.current = next;
      if (next !== null) {
        canvas.focusedFromServer(next);
      }
    }
  }, [workspace, workspace?.focused_window_id, canvas]);

  useEffect(() => {
    const shown = windows.filter((w) => w && !w.deleted && !w.forbidden && w.entity_type_id === WINDOW);
    canvas.live.update(shown);
    // A window still loading may be open; one known to be gone is not.
    const open = loading ? undefined : ids.filter((id, i) => !windows[i] || (!windows[i].deleted && !windows[i].forbidden));
    canvas.windowsChanged(shown.map((w) => ({ id: w.entity_id, address: addressOn(w.backend_id, w.path), z: w.z })), open);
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
  }, [windows, ids, loading, setNodes, canvas]);

  return loading ? null : <span hidden data-testid="windows-loaded" />;
}

/**
 * A dragged window lands on a neighbour's edge, centre or gap, else on the
 * grid; ⌥ turns that off. The drag stays in React Flow's store: this rewrites
 * the position it is about to apply.
 */
function useSnapping(canvas: CanvasController, zoom: () => number) {
  const free = useRef(false);
  useEffect(() => {
    // Pointer events carry ⌥ too: its keydown goes to a window's frame when that has focus.
    const onInput = (event: KeyboardEvent | PointerEvent) => { free.current = event.altKey; };
    const onBlur = () => { free.current = false; };
    const inputs = ['keydown', 'keyup', 'pointerdown', 'pointermove'] as const;
    inputs.forEach((type) => window.addEventListener(type, onInput, true));
    window.addEventListener('blur', onBlur);
    return () => {
      inputs.forEach((type) => window.removeEventListener(type, onInput, true));
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  useNodeChanges(useCallback((changes: NodeChange<WindowNode>[]) => {
    const drags = changes.filter((c) => c.type === 'position' && c.position && c.dragging !== undefined);
    const drag = drags.length === 1 ? drags[0] : null;
    if (!drag || drag.type !== 'position' || !drag.position || free.current) {
      canvas.state.set({ guides: [] });
      return changes;
    }
    const all = canvas.entries();
    const self = all.find((e) => e.id === drag.id);
    if (!self) return changes;
    const others = all.filter((e) => e !== self).map((e) => e.rect);
    const snapped = computeSnap({ ...self.rect, ...drag.position }, others, zoom());
    canvas.state.set({ guides: drag.dragging ? snapped.guides : [] });
    return changes.map((c) => (c === drag ? { ...drag, position: { x: snapped.x, y: snapped.y } } : c));
  }, [canvas, zoom]));
}

export interface CanvasProps {
  workspaceId: string;
  /** This tab's history of the workspace's windows; a canvas without one keeps its own. */
  history?: WindowHistory;
  viewport: Viewport | null;
  onViewport: (viewport: Viewport) => void;
  /** Set to the canvas's controller, for what opens windows from beside the canvas (the assistant panel). */
  controllerRef?: { current: CanvasController | null };
  children?: ReactNode;
}

function Surface({ workspaceId, history, viewport, onViewport, controllerRef, children }: CanvasProps) {
  const { run, home } = useShell();
  const flow = useReactFlow<WindowNode>();
  const container = useRef<HTMLDivElement>(null);
  const runRef = useRef<Run>(run);
  runRef.current = run;
  const onViewportRef = useRef(onViewport);
  onViewportRef.current = onViewport;
  const homeRef = useRef(home);
  homeRef.current = home;

  const canvas = useMemo(() => createController({
    workspaceId,
    flow,
    state: new CanvasState(),
    live: new LiveWindows(),
    history: history ?? new WindowHistory(),
    container: () => container.current,
    run: (payload) => runRef.current(payload),
    home: () => homeRef.current,
  }), [workspaceId, flow, history]);
  const mode = useCanvasState(canvas.state, modeOf);
  const focused = mode === 'focus';
  useEffect(() => {
    if (!controllerRef) return undefined;
    controllerRef.current = canvas;
    return () => { if (controllerRef.current === canvas) controllerRef.current = null; };
  }, [controllerRef, canvas]);

  useCanvasKeyboard(canvas);
  useSnapping(canvas, flow.getZoom);

  // A focused window fills the view: its size follows the container's, in CSS alone.
  useEffect(() => {
    const el = container.current;
    if (!el) return undefined;
    const measure = () => {
      el.style.setProperty('--gc-focus-width', `${Math.max(0, el.clientWidth - 2 * FOCUS_INSET)}px`);
      el.style.setProperty('--gc-focus-height', `${Math.max(0, el.clientHeight - 2 * FOCUS_INSET)}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Any click hands the canvas back to the mouse.
  useEffect(() => {
    if (mode !== 'navigate') return undefined;
    window.addEventListener('pointerdown', canvas.leaveNavigate, true);
    return () => window.removeEventListener('pointerdown', canvas.leaveNavigate, true);
  }, [mode, canvas]);

  // A camera saved before this render is where the canvas starts; one that arrives later is moved to once.
  const saved = useRef(viewport).current;
  const restored = useRef(saved !== null);
  useEffect(() => {
    if (restored.current || !viewport) return;
    restored.current = true;
    void flow.setViewport(viewport);
  }, [viewport, flow]);

  const handlers = useMemo(() => ({
    onMoveEnd: (_: unknown, next: Viewport) => {
      restored.current = true;
      // The camera of a focused window is not where the person left the canvas.
      if (!canvas.state.get().focusedId) onViewportRef.current(next);
    },
    onNodeClick: (_: unknown, node: WindowNode) => canvas.raise(node.id),
    // Every window that moved, when several were selected.
    onNodeDragStop: (_: unknown, node: WindowNode, dragged: WindowNode[]) => {
      canvas.state.set({ guides: [] });
      (dragged.length ? dragged : [node]).forEach((each) => {
        const at = flow.getNode(each.id)?.position ?? each.position;
        canvas.moved(each.id, { x: at.x, y: at.y });
      });
    },
  }), [canvas, flow]);

  return (
    <CanvasContext.Provider value={canvas}>
      <div ref={container} className="gc-canvas relative h-full w-full select-none" data-testid="canvas" data-mode={mode}>
        <ReactFlow<WindowNode>
          defaultNodes={[]}
          defaultViewport={saved ?? START}
          nodeTypes={NODE_TYPES}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          panOnDrag={!focused}
          zoomOnScroll={!focused}
          zoomOnPinch={!focused}
          nodesDraggable={!focused}
          zoomOnDoubleClick={false}
          deleteKeyCode={null}
          selectionKeyCode={focused ? null : 'Shift'}
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode={focused ? null : MULTI_SELECT}
          disableKeyboardA11y
          nodesConnectable={false}
          proOptions={{ hideAttribution: true }}
          {...handlers}
        >
          <CanvasBackground />
          <CanvasMarks state={canvas.state} />
          <SyncWindows canvas={canvas} />
        </ReactFlow>
        <ModeIndicator state={canvas.state} />
        <div className="gc-chrome">
          {children}
          <ZoomControl />
        </div>
      </div>
    </CanvasContext.Provider>
  );
}

/**
 * The workspace's canvas: each window a node, moved and resized in place and
 * written when the gesture ends. One window at a time can be focused, filling
 * the view, and the keyboard can move between windows.
 */
export function Canvas(props: CanvasProps) {
  return (
    <ReactFlowProvider>
      <Surface {...props} />
    </ReactFlowProvider>
  );
}
