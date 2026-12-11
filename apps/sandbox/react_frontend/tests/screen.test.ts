import { describe, expect, it } from 'vitest';

import { COAST, GLIDE, WheelFeed, base64Bytes, cursorOf, density, frameHead, pagePoint, shownPoint } from '../windows/screen';

/** A binary frame as the sandbox sends it: kind, flags, reserved, width, height, sequence, then the JPEG. */
function frame(kind: number, width: number, height: number, seq: number, jpeg: number[] = [0xff, 0xd8]): ArrayBuffer {
  const bytes = new Uint8Array(12 + jpeg.length);
  const view = new DataView(bytes.buffer);
  view.setUint8(0, kind);
  view.setUint16(4, width);
  view.setUint16(6, height);
  view.setUint32(8, seq);
  bytes.set(jpeg, 12);
  return bytes.buffer;
}

describe('a frame', () => {
  it('says the page’s size and its place in the sequence ahead of its picture', () => {
    expect(frameHead(frame(1, 1280, 720, 7))).toEqual({ width: 1280, height: 720, seq: 7 });
    expect(frameHead(frame(1, 2560, 1440, 0xfffffffe))).toEqual({ width: 2560, height: 1440, seq: 0xfffffffe });
  });

  it('is not one when it is another kind of message, or has no picture', () => {
    expect(frameHead(frame(2, 1280, 720, 1))).toBeNull();
    expect(frameHead(frame(1, 1280, 720, 1, []))).toBeNull();
    expect(frameHead(new ArrayBuffer(4))).toBeNull();
  });

  it('is read from base64 when the sandbox is one from before binary frames', () => {
    expect([...base64Bytes(btoa('\xff\xd8\x00'))]).toEqual([0xff, 0xd8, 0]);
  });
});

describe('how sharp the page is asked for', () => {
  it('is this screen’s density in quarter steps, from 1 to 2', () => {
    expect(density(1)).toBe(1);
    expect(density(1.1)).toBe(1);
    expect(density(1.3)).toBe(1.25);
    expect(density(1.5)).toBe(1.5);
    expect(density(2)).toBe(2);
    expect(density(3)).toBe(2);
    expect(density(0.8)).toBe(1);
  });
});

describe('a point of this page as a point of the sandbox’s', () => {
  const box = { left: 100, top: 50, width: 640, height: 360 };
  const page = { width: 1280, height: 720 };

  it('follows the picture’s scale, from its top left corner', () => {
    expect(pagePoint({ clientX: 100, clientY: 50 }, box, page)).toEqual({ x: 0, y: 0 });
    expect(pagePoint({ clientX: 420, clientY: 230 }, box, page)).toEqual({ x: 640, y: 360 });
  });

  it('is the nearest edge when the pointer is off the picture', () => {
    expect(pagePoint({ clientX: 0, clientY: 0 }, box, page)).toEqual({ x: 0, y: 0 });
    expect(pagePoint({ clientX: 5000, clientY: 5000 }, box, page)).toEqual({ x: 1280, y: 720 });
  });

  it('takes the smaller scale where the picture does not fill its place', () => {
    // A place twice as wide as the picture needs: the picture is as tall as the place and half as wide.
    expect(pagePoint({ clientX: 740, clientY: 410 }, { left: 100, top: 50, width: 2560, height: 720 }, page)).toEqual({ x: 640, y: 360 });
  });

  it('is found again on this page from where it is on the sandbox’s', () => {
    for (const place of [box, { left: 100, top: 50, width: 2560, height: 720 }]) {
      const there = pagePoint({ clientX: 420, clientY: 230 }, place, page);
      expect(shownPoint(there, place, page)).toEqual({ clientX: 420, clientY: 230 });
    }
  });

  it('is the pointer’s own position while the picture has no size', () => {
    expect(pagePoint({ clientX: 30, clientY: 40 }, { left: 0, top: 0, width: 0, height: 0 }, page)).toEqual({ x: 30, y: 40 });
  });
});

describe('a wheel', () => {
  const trackpad = (deltaY: number, deltaX = 0) => ({ deltaX, deltaY, deltaMode: 0 });
  /** Everything a feed gives from `from`, a frame at a time, until it has no more. */
  const drain = (feed: WheelFeed, from: number, step = 16) => {
    const turns: number[] = [];
    for (let now = from; feed.moving || turns.length === 0; now += step) turns.push(feed.take(now)?.dy ?? 0);
    return turns;
  };
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

  it('passes a trackpad’s small turns on as they come, summed by the frame', () => {
    const feed = new WheelFeed();
    feed.add(trackpad(4, 1), 0, 720);
    feed.add(trackpad(6), 8, 720);
    expect(feed.take(16)).toEqual({ dx: 1, dy: 10 });
    expect(feed.moving).toBe(false);
    expect(feed.take(32)).toBeNull();
  });

  it('eases a mouse wheel’s notch in over a few frames, starting at once', () => {
    const feed = new WheelFeed();
    feed.add(trackpad(100), 1000, 720);
    const first = feed.take(1000)!;
    expect(first.dy).toBeGreaterThan(25);
    expect(first.dy).toBeLessThan(60);
    expect(feed.moving).toBe(true);
    const rest = drain(feed, 1016);
    expect(first.dy + sum(rest)).toBeCloseTo(100, 0);
    expect(rest.length).toBeLessThanOrEqual(Math.ceil(GLIDE / 16) + 1);
    // Slowing down: each step is no larger than the one before.
    expect(rest.every((turn, index) => index === 0 || turn <= rest[index - 1] + 0.01)).toBe(true);
  });

  it('adds up notches that come while the last is still arriving', () => {
    const feed = new WheelFeed();
    feed.add(trackpad(100), 0, 720);
    const first = feed.take(0)!.dy;
    feed.add(trackpad(100), 20, 720);
    expect(first + sum(drain(feed, 32))).toBeCloseTo(200, 0);
  });

  it('counts a wheel that turns by lines or pages in pixels', () => {
    const lines = new WheelFeed();
    lines.add({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 0, 720);
    expect(sum(drain(lines, 0))).toBeCloseTo(48, 0);
    const pages = new WheelFeed();
    pages.add({ deltaX: 0, deltaY: -1, deltaMode: 2 }, 0, 720);
    expect(sum(drain(pages, 0))).toBeCloseTo(-720, 0);
  });

  it('does not take a fast swipe on a trackpad for a notch', () => {
    const feed = new WheelFeed();
    feed.add(trackpad(12), 0, 720);
    feed.add(trackpad(70), 16, 720);
    expect(feed.take(16)).toEqual({ dx: 0, dy: 82 });
    expect(feed.moving).toBe(false);
  });

  it('leaves a pinch’s steps as they are', () => {
    const feed = new WheelFeed();
    feed.add(trackpad(-120), 0, 720, false);
    expect(feed.take(0)).toEqual({ dx: 0, dy: -120 });
    expect(feed.moving).toBe(false);
  });

  it('gives all it still owes at once when asked to', () => {
    const feed = new WheelFeed();
    feed.add(trackpad(100), 0, 720);
    const first = feed.take(0)!.dy;
    expect(first + feed.flush()!.dy).toBeCloseTo(100, 1);
    expect(feed.moving).toBe(false);
    expect(feed.flush()).toBeNull();
  });

  it('keeps a page moving after a finger flicks it, slowing to a stop', () => {
    const feed = new WheelFeed();
    feed.fling(0, 2, 0);
    expect(feed.moving).toBe(true);
    const turns = drain(feed, 16);
    // A speed that falls by e every COAST covers COAST times itself.
    expect(sum(turns)).toBeGreaterThan(2 * COAST * 0.95);
    expect(sum(turns)).toBeLessThanOrEqual(2 * COAST + 1);
    expect(turns[0]).toBeGreaterThan(turns[turns.length - 1]);
    expect(feed.take(100_000)).toBeNull();
  });

  it('stops a page that is still moving when a finger comes down, or a wheel turns', () => {
    const held = new WheelFeed();
    held.fling(0, 2, 0);
    held.halt();
    expect(held.moving).toBe(false);
    expect(held.take(16)).toBeNull();

    const turned = new WheelFeed();
    turned.fling(0, 2, 0);
    turned.add(trackpad(5), 10, 720);
    expect(turned.take(16)).toEqual({ dx: 0, dy: 5 });
    expect(turned.moving).toBe(false);
  });

  it('does not start a page moving for a finger that had all but stopped', () => {
    const feed = new WheelFeed();
    feed.fling(0.005, 0.005, 0);
    expect(feed.moving).toBe(false);
  });
});

describe('the mouse cursor a page asks for', () => {
  it('is one of the cursors a page can name, and the arrow for anything else', () => {
    expect(cursorOf('pointer')).toBe('pointer');
    expect(cursorOf('col-resize')).toBe('col-resize');
    expect(cursorOf('url(evil.png), auto')).toBe('default');
    expect(cursorOf(undefined)).toBe('default');
    expect(cursorOf(7)).toBe('default');
  });
});
