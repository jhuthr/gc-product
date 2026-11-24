import { useEffect } from 'react';

import type { CanvasController } from './controller';
import type { Direction } from './layout';

/**
 * The one key that changes mode. macOS takes ⌃Space for "Select the previous
 * input source" when several input sources are on; that shortcut has to be
 * turned off in System Settings for this one to arrive.
 */
export const LEADER = { ctrlKey: true, code: 'Space' };

const ARROWS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' };

export function isLeader(event: KeyboardEvent): boolean {
  return event.ctrlKey === LEADER.ctrlKey && event.code === LEADER.code && !event.metaKey && !event.altKey && !event.shiftKey;
}

/** The leader as the bridge names it: a framed app sends it to the host (`gc/notifications/key`) instead of keeping it. */
export const HOST_KEYS = [{ code: LEADER.code, ctrl: true, meta: false, alt: false, shift: false }];

/**
 * ⌃Space moves between modes from anywhere on the page; inside a window, the
 * framed app forwards it over the bridge. In navigate the canvas owns the
 * arrows, Enter, Esc, + and −; in every other mode no other key is touched.
 */
export function useCanvasKeyboard(canvas: CanvasController): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const consume = (act: () => void) => {
        event.preventDefault();
        event.stopPropagation();
        act();
      };
      if (isLeader(event)) return consume(() => event.repeat || canvas.toggleNavigate());
      if (canvas.state.mode !== 'navigate' || event.ctrlKey || event.metaKey || event.altKey) return undefined;
      const dir = ARROWS[event.key];
      if (dir) return consume(() => canvas.move(dir));
      if (event.key === 'Enter') return consume(canvas.openSelected);
      if (event.key === 'Escape') return consume(canvas.leaveNavigate);
      if (event.key === '+' || event.key === '=') return consume(() => canvas.zoomBy(1, true));
      if (event.key === '-' || event.key === '_') return consume(() => canvas.zoomBy(-1, true));
      return undefined;
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [canvas]);
}
