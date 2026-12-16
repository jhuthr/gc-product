/**
 * Comment anchors (STACKS_TDD.md, Comments and anchors): where a thread's
 * passage sits in the current body. The same algorithm as
 * `backend/stacks/anchors.py`, held equal by `anchor_fixtures.json`; change
 * them together. Offsets count code points, as the server stores them, so a
 * body is handled as an array of code points, never by UTF-16 index.
 */

export interface Anchor {
  quote: string;
  prefix?: string;
  suffix?: string;
  start: number;
  version?: number;
}

export interface Placed {
  start: number;
  end: number;
  match: 'exact' | 'quote' | 'fuzzy';
}

const WINDOW = 256;
const CONTEXT = 32;
/** Anchors up to this long resolve as they always have; longer ones by their ends (`byEnds`). */
export const LONG = 2000;
/** The longest quote a thread takes, as the server's `MAX_QUOTE`. */
export const MAX_QUOTE = 10_000;
const ENDS = 200;

const points = (text: string): string[] => Array.from(text);

function occurrences(text: string[], part: string[]): number[] {
  const found: number[] = [];
  if (part.length === 0) return found;
  outer: for (let at = 0; at + part.length <= text.length; at += 1) {
    for (let k = 0; k < part.length; k += 1) if (text[at + k] !== part[k]) continue outer;
    found.push(at);
  }
  return found;
}

function nearest(offsets: number[], target: number): number {
  let best = offsets[0];
  for (const at of offsets) {
    const d = Math.abs(at - target), bd = Math.abs(best - target);
    if (d < bd || (d === bd && at < best)) best = at;
  }
  return best;
}

export const fuzzyBound = (quoteLength: number): number => Math.max(1, Math.floor((2 * quoteLength) / 5));

const WORD = /[\p{L}\p{N}_]/u;
const isWord = (ch: string | undefined): boolean => ch !== undefined && WORD.test(ch);

function wholeWords(body: string[], start: number, end: number): [number, number] {
  while (start > 0 && start < body.length && isWord(body[start - 1]) && isWord(body[start])) start -= 1;
  while (end > 0 && end < body.length && isWord(body[end - 1]) && isWord(body[end])) end += 1;
  return [start, end];
}

function distance(a: string[], b: string[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur.push(Math.min(prev[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0), prev[j] + 1, cur[j - 1] + 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

function indexFrom(text: string[], part: string[], from: number): number {
  outer: for (let at = from; at + part.length <= text.length; at += 1) {
    for (let k = 0; k < part.length; k += 1) if (text[at + k] !== part[k]) continue outer;
    return at;
  }
  return -1;
}

/** The passage between the anchor's unchanged prefix and suffix, within the bound of the quote. */
function betweenContext(body: string[], quote: string[], prefix: string[], suffix: string[], near: number): [number, number] | null {
  if (!prefix.length && !suffix.length) return null;
  const bound = fuzzyBound(quote.length);
  const starts = prefix.length ? occurrences(body, prefix).map((p) => p + prefix.length) : [0];
  let best: [number, number] | null = null;
  for (const start of starts) {
    const end = suffix.length ? indexFrom(body, suffix, start) : body.length;
    if (end === -1) continue;
    if (end - start > quote.length + bound || distance(body.slice(start, end), quote) > bound) continue;
    if (best === null || Math.abs(start - near) < Math.abs(best[0] - near) || (Math.abs(start - near) === Math.abs(best[0] - near) && start < best[0])) {
      best = [start, end];
    }
  }
  return best;
}

function fuzzy(text: string[], quote: string[], offset: number, near: number): [number, number, number] | null {
  const m = quote.length, n = text.length, bound = fuzzyBound(m);
  let prevCost = new Array<number>(n + 1), prevStart = new Array<number>(n + 1);
  for (let j = 0; j <= n; j += 1) { prevCost[j] = 0; prevStart[j] = j; }
  for (let i = 1; i <= m; i += 1) {
    const cost = new Array<number>(n + 1), start = new Array<number>(n + 1);
    cost[0] = i; start[0] = 0;
    for (let j = 1; j <= n; j += 1) {
      let c = prevCost[j - 1] + (quote[i - 1] !== text[j - 1] ? 1 : 0), s = prevStart[j - 1];
      if (prevCost[j] + 1 < c) { c = prevCost[j] + 1; s = prevStart[j]; }
      if (cost[j - 1] + 1 < c) { c = cost[j - 1] + 1; s = start[j - 1]; }
      cost[j] = c; start[j] = s;
    }
    prevCost = cost; prevStart = start;
  }
  let best: [number, number, number] | null = null;
  for (let j = 0; j <= n; j += 1) {
    if (prevCost[j] > bound || j <= prevStart[j]) continue;
    const candidate: [number, number, number] = [prevCost[j], offset + prevStart[j], offset + j];
    if (best === null || better(candidate, best, near)) best = candidate;
  }
  return best;
}

function better(a: [number, number, number], b: [number, number, number], near: number): boolean {
  const ka = [a[0], Math.abs(a[1] - near), a[1], a[2]], kb = [b[0], Math.abs(b[1] - near), b[1], b[2]];
  for (let k = 0; k < ka.length; k += 1) if (ka[k] !== kb[k]) return ka[k] < kb[k];
  return false;
}

/** Where `anchor` sits in `body`, or null when its thread is detached. */
export function resolve(anchor: Anchor, bodyText: string): Placed | null {
  const body = points(bodyText), quote = points(anchor.quote);
  const prefix = points(anchor.prefix ?? ''), suffix = points(anchor.suffix ?? '');
  const near = anchor.start;
  let found = occurrences(body, [...prefix, ...quote, ...suffix]);
  if (found.length) {
    const at = nearest(found.map((f) => f + prefix.length), near);
    return { start: at, end: at + quote.length, match: 'exact' };
  }
  if (quote.length > LONG) return byEnds(body, quote, prefix, suffix, near);
  const between = betweenContext(body, quote, prefix, suffix, near);
  if (between) return { start: between[0], end: between[1], match: 'fuzzy' };
  found = occurrences(body, quote);
  if (found.length) {
    const at = nearest(found, near);
    return { start: at, end: at + quote.length, match: 'quote' };
  }
  const width = Math.max(WINDOW, 2 * quote.length);
  const center = Math.min(near, body.length);
  const lo = Math.max(0, center - width), hi = Math.min(body.length, center + quote.length + width);
  const best = fuzzy(body.slice(lo, hi), quote, lo, near);
  if (!best) return null;
  const [start, end] = wholeWords(body, best[1], best[2]);
  return { start, end, match: 'fuzzy' };
}

/**
 * A quote longer than `LONG` not in its context: the quote nearest its old
 * offset, else the passage from where its first `ENDS` code points resolve to
 * where its last `ENDS` resolve, when that is within the bound of its length.
 */
function byEnds(body: string[], quote: string[], prefix: string[], suffix: string[], near: number): Placed | null {
  const found = occurrences(body, quote);
  if (found.length) {
    const at = nearest(found, near);
    return { start: at, end: at + quote.length, match: 'quote' };
  }
  const text = body.join(''), join = (part: string[]) => part.join('');
  const head = resolve({
    quote: join(quote.slice(0, ENDS)), prefix: join(prefix), suffix: join(quote.slice(ENDS, ENDS + CONTEXT)), start: near,
  }, text);
  const tail = resolve({
    quote: join(quote.slice(-ENDS)), prefix: join(quote.slice(-ENDS - CONTEXT, -ENDS)), suffix: join(suffix),
    start: near + quote.length - ENDS,
  }, text);
  if (!head || !tail || tail.end <= head.start) return null;
  if (Math.abs(tail.end - head.start - quote.length) > fuzzyBound(quote.length)) return null;
  return { start: head.start, end: tail.end, match: 'fuzzy' };
}

/** A UTF-16 index into `text` for a code-point offset, for DOM and textarea work. */
export function utf16Index(text: string, codePointOffset: number): number {
  let index = 0, seen = 0;
  for (const ch of text) {
    if (seen === codePointOffset) return index;
    index += ch.length;
    seen += 1;
  }
  return index;
}

/** The code-point offset of a UTF-16 index into `text`. */
export function codePointOffset(text: string, utf16: number): number {
  return Array.from(text.slice(0, utf16)).length;
}
