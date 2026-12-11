// A browser window's screen: the frames the sandbox's browser sends, and the wheel that scrolls them
// (apps/sandbox/image/PROTOCOL.md, Browser WebSocket; tests/screen.test.ts).

/** A binary frame's header: twelve bytes, big-endian, and the JPEG after them. */
export const FRAME_HEADER = 12;
const FRAME_KIND = 1;

export interface PageSize {
  /** The page's size in CSS px: what `mouse` coordinates are in, however many pixels the picture has. */
  width: number;
  height: number;
}

export interface FrameHead extends PageSize {
  /** Rises by one with every frame of a window. */
  seq: number;
}

/** The header of a binary message, or null when it is not a frame this window knows. */
export function frameHead(data: ArrayBuffer): FrameHead | null {
  if (data.byteLength <= FRAME_HEADER) return null;
  const view = new DataView(data);
  if (view.getUint8(0) !== FRAME_KIND) return null;
  return { width: view.getUint16(4), height: view.getUint16(6), seq: view.getUint32(8) };
}

/** A frame's JPEG as something a canvas draws, decoded off the main thread where the browser can. */
export async function decodeJpeg(bytes: BlobPart): Promise<ImageBitmap | HTMLImageElement> {
  const blob = new Blob([bytes], { type: 'image/jpeg' });
  if (typeof createImageBitmap === 'function') return createImageBitmap(blob);
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A frame as a sandbox from before binary frames sends it: base64 in JSON. */
export const base64Bytes = (data: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));

/** How sharp the page is drawn: this screen's density, in quarter steps, from 1 to 2. */
export const density = (ratio: number = typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1): number =>
  Math.min(Math.max(Math.round(ratio * 4) / 4, 1), 2);

/**
 * A point of this page as a point of the sandbox's page; outside the picture, its nearest edge. The picture
 * keeps its shape, from the top left corner of its place.
 */
export function pagePoint(
  event: { clientX: number; clientY: number },
  box: { left: number; top: number; width: number; height: number },
  page: PageSize,
): { x: number; y: number } {
  const scale = Math.min(box.width / page.width, box.height / page.height) || 1;
  const clamp = (value: number, most: number) => Math.min(Math.max(value, 0), most);
  return {
    x: Math.round(clamp((event.clientX - box.left) / scale, page.width) * 10) / 10,
    y: Math.round(clamp((event.clientY - box.top) / scale, page.height) * 10) / 10,
  };
}

/** Where a point of the sandbox's page is on this page: `pagePoint` the other way round. */
export function shownPoint(
  point: { x: number; y: number },
  box: { left: number; top: number; width: number; height: number },
  page: PageSize,
): { clientX: number; clientY: number } {
  const scale = Math.min(box.width / page.width, box.height / page.height) || 1;
  return { clientX: box.left + point.x * scale, clientY: box.top + point.y * scale };
}

/** What is read of a `WheelEvent`. */
export interface WheelLike { deltaX: number; deltaY: number; deltaMode: number }

/** How long one notch of a mouse wheel takes to arrive, in ms: about what a browser's own smooth scroll takes. */
export const GLIDE = 120;
/** A turn this large, by itself, is a notch of a wheel and not a finger on a trackpad. */
const NOTCH = 50;
/** Wheel events closer together than this are one gesture. */
const GESTURE = 40;
const LINE = 16;
/** How a page let go of by a finger slows down: its speed falls to about a third in this long, in ms. */
export const COAST = 325;
/** Slower than this, in px a ms, a page let go of has stopped. */
const STILL = 0.02;

interface Glide { dx: number; dy: number; start: number; done: number }

const eased = (progress: number): number => 1 - (1 - Math.min(Math.max(progress, 0), 1)) ** 3;

/**
 * A wheel's turns, as the page should get them, a frame at a time.
 *
 * The sandbox's browser scrolls by exactly what it is told, at once. That is right for a trackpad, whose many
 * small turns are already a smooth motion. A mouse wheel turns a notch at a time, a hundred pixels in one
 * event, which a browser on this computer would ease into; here it is eased the same way, over a few frames.
 * A finger that flicks a touch screen leaves the page moving, as it would there.
 */
export class WheelFeed {
  private dx = 0;
  private dy = 0;
  private glides: Glide[] = [];
  private coast: { vx: number; vy: number; start: number; done: number } | null = null;
  private lastAt = -Infinity;
  private lastNotch = false;

  /** Take in one wheel event. `smooth` false leaves a notch as it is (a pinch, whose steps are a zoom's). */
  add(event: WheelLike, now: number, pageHeight: number, smooth = true): void {
    const unit = event.deltaMode === 1 ? LINE : event.deltaMode === 2 ? pageHeight : 1;
    const dx = event.deltaX * unit;
    const dy = event.deltaY * unit;
    const large = Math.abs(dx) >= NOTCH || Math.abs(dy) >= NOTCH;
    const notch = smooth && (event.deltaMode !== 0 || (large && (now - this.lastAt > GESTURE || this.lastNotch)));
    this.lastAt = now;
    this.lastNotch = notch;
    this.coast = null;
    if (notch) {
      // As if begun a frame ago, so its first part goes out now and not a frame late.
      this.glides.push({ dx, dy, start: now - 16, done: 0 });
    } else {
      this.dx += dx;
      this.dy += dy;
    }
  }

  /** A finger let go while moving the page this fast, in px a ms: the page goes on, and slows. */
  fling(vx: number, vy: number, now: number): void {
    this.coast = Math.hypot(vx, vy) > STILL ? { vx, vy, start: now, done: 0 } : null;
  }

  /** A finger came down: the page stops where it is. */
  halt(): void {
    this.coast = null;
  }

  /** What to send now; null when there is nothing. */
  take(now: number): { dx: number; dy: number } | null {
    let { dx, dy } = this;
    this.dx = 0;
    this.dy = 0;
    for (const glide of this.glides) {
      const reached = eased((now - glide.start) / GLIDE);
      dx += glide.dx * (reached - glide.done);
      dy += glide.dy * (reached - glide.done);
      glide.done = reached;
    }
    this.glides = this.glides.filter((glide) => glide.done < 1);
    const coast = this.coast;
    if (coast) {
      // A speed that falls by e every COAST covers COAST times itself in all.
      const reached = 1 - Math.exp(-Math.max(now - coast.start, 0) / COAST);
      dx += coast.vx * COAST * (reached - coast.done);
      dy += coast.vy * COAST * (reached - coast.done);
      coast.done = reached;
      if (Math.hypot(coast.vx, coast.vy) * (1 - reached) < STILL) this.coast = null;
    }
    return dx || dy ? { dx: Math.round(dx * 100) / 100, dy: Math.round(dy * 100) / 100 } : null;
  }

  /** Whether more is to come by itself. */
  get moving(): boolean {
    return this.glides.length > 0 || this.coast !== null;
  }

  /** Everything a wheel is still owed, at once: the gesture changed, or the window is going. */
  flush(): { dx: number; dy: number } | null {
    this.coast = null;
    return this.take(Infinity);
  }
}

/** The mouse cursors a page may ask for (the CSS keywords): anything else is the arrow. */
const CURSORS = new Set([
  'default', 'none', 'context-menu', 'help', 'pointer', 'progress', 'wait', 'cell', 'crosshair', 'text',
  'vertical-text', 'alias', 'copy', 'move', 'no-drop', 'not-allowed', 'grab', 'grabbing', 'all-scroll',
  'col-resize', 'row-resize', 'n-resize', 'e-resize', 's-resize', 'w-resize', 'ne-resize', 'nw-resize',
  'se-resize', 'sw-resize', 'ew-resize', 'ns-resize', 'nesw-resize', 'nwse-resize', 'zoom-in', 'zoom-out',
]);

export const cursorOf = (value: unknown): string => (typeof value === 'string' && CURSORS.has(value) ? value : 'default');
