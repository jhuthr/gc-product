/** Where selected text sits on screen, so a "Comment" button can sit just above it. */

export interface Spot { left: number; top: number }

/** Room the toolbar takes above the spot it sits on. */
const TOOLBAR_HEIGHT = 40;

/**
 * Where the selection's toolbar sits: above the selection's first line, kept
 * within the container's edges; when that line is scrolled out of view, as it
 * is for a long selection, below its last line instead, on screen.
 */
export function spotOfRange(range: Range, container: HTMLElement): Spot {
  const rects = range.getClientRects();
  const first = rects[0] ?? range.getBoundingClientRect();
  if (first.top >= TOOLBAR_HEIGHT) return clamp({ left: first.left, top: first.top }, container.getBoundingClientRect());
  const last = rects[rects.length - 1] ?? first;
  const spot = clamp({ left: last.left, top: last.bottom + TOOLBAR_HEIGHT }, container.getBoundingClientRect());
  return { left: spot.left, top: Math.min(Math.max(spot.top, TOOLBAR_HEIGHT), window.innerHeight - 8) };
}

/** The top of the selection's first line on screen, wherever it is: where its composer card lines up. */
export function topOfRange(range: Range): number {
  return (range.getClientRects()[0] ?? range.getBoundingClientRect()).top;
}

const COPIED = [
  'boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth',
  'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle',
  'letterSpacing', 'lineHeight', 'textTransform', 'wordSpacing', 'tabSize', 'textIndent',
] as const;

/**
 * Where `start` falls in a textarea, measured on a hidden copy laid out the
 * same way: a textarea has no ranges of its own to measure.
 */
export function spotInTextarea(area: HTMLTextAreaElement, start: number): Spot {
  const box = area.getBoundingClientRect();
  const style = getComputedStyle(area);
  const mirror = document.createElement('div');
  for (const key of COPIED) mirror.style[key] = style[key];
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', left: `${box.left}px`, top: `${box.top}px`,
    whiteSpace: 'pre-wrap', overflowWrap: 'break-word', overflow: 'hidden', borderStyle: 'solid',
  });
  mirror.textContent = area.value.slice(0, start);
  const marker = document.createElement('span');
  marker.textContent = area.value.slice(start, start + 1) || '​';
  mirror.appendChild(marker);
  document.body.appendChild(mirror);
  const at = marker.getBoundingClientRect();
  document.body.removeChild(mirror);
  return clamp({ left: at.left, top: at.top - area.scrollTop }, box);
}

// The toolbar's width: Comment, and Read and From here beside it.
const BUTTON_WIDTH = 290;

function clamp(spot: Spot, bounds: DOMRect): Spot {
  return {
    left: Math.min(Math.max(spot.left, bounds.left + 8), bounds.right - BUTTON_WIDTH - 8),
    top: Math.max(spot.top, bounds.top + 8),
  };
}
