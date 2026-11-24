import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import { ASSISTANT_NAME } from './shared';

export const PANEL_WIDTH = 440;
export const PANEL_MIN = 320;
/** Dragged narrower than this, the panel closes when the pointer lifts. */
export const PANEL_CLOSE_BELOW = 240;
const PANEL_MAX_SHARE = 0.7;

const clampWidth = (width: number) => Math.round(Math.min(Math.max(width, PANEL_MIN), window.innerWidth * PANEL_MAX_SHARE));

/**
 * The assistant beside the canvas, under the assistant's own header. Its left
 * edge drags to resize it, and a double-click there returns it to its usual
 * width; dragged nearly shut, or with the tab on its edge or ⌘\, it closes.
 */
export function AssistantPanel({ width, onWidth, onClose, children }: {
  width: number | null;
  onWidth: (width: number) => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? clampWidth(width ?? PANEL_WIDTH);
  const closing = dragging !== null && dragging < PANEL_CLOSE_BELOW;
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === '\\' && (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        event.preventDefault();
        closeRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const begin = (down: ReactPointerEvent<HTMLDivElement>) => {
    if (down.button !== 0) return;
    down.preventDefault();
    const handle = down.currentTarget;
    const start = shown;
    let last = start;
    const move = (event: PointerEvent) => {
      const raw = start + (down.clientX - event.clientX);
      last = raw < PANEL_CLOSE_BELOW ? Math.max(raw, 0) : clampWidth(raw);
      setDragging(last);
    };
    const end = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', end);
      handle.removeEventListener('pointercancel', end);
      setDragging(null);
      if (last < PANEL_CLOSE_BELOW) onClose();
      else if (last !== start) onWidth(last);
    };
    handle.setPointerCapture(down.pointerId);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  };

  return (
    <aside aria-label={ASSISTANT_NAME} data-testid="assistant" style={{ width: shown }}
      className={`relative flex shrink-0 flex-col border-l border-gray-200 bg-white ${closing ? 'opacity-40' : ''}`}>
      <div role="separator" aria-orientation="vertical" aria-label={`Resize ${ASSISTANT_NAME}`} aria-valuenow={shown} data-testid="assistant-resize"
        title="Drag to resize, double-click for the usual width" onPointerDown={begin} onDoubleClick={() => onWidth(PANEL_WIDTH)}
        className={`group/edge absolute -left-1.5 bottom-0 top-0 z-30 w-3 cursor-col-resize ${dragging !== null ? 'bg-blue-500/10' : ''}`}>
        <span className={`absolute bottom-0 left-1/2 top-0 w-0.5 -translate-x-1/2 transition-colors ${dragging !== null ? 'bg-blue-500' : 'group-hover/edge:bg-blue-400'}`} />
      </div>
      <button type="button" aria-label={`Hide ${ASSISTANT_NAME}`} title={`Hide ${ASSISTANT_NAME} (⌘\\)`} data-testid="close-assistant" onClick={onClose}
        className="absolute -left-5 top-1/2 z-40 flex h-12 w-5 -translate-y-1/2 items-center justify-center rounded-l-lg border border-r-0 border-gray-200 bg-white text-gray-400 shadow-sm hover:text-gray-800">
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 2l3 3-3 3" />
        </svg>
      </button>
      <div className={`min-h-0 flex-1 overflow-hidden ${dragging !== null ? 'pointer-events-none select-none' : ''}`}>{children}</div>
    </aside>
  );
}
