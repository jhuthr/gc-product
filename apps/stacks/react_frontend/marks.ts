/**
 * Highlighting threads' passages in rendered Markdown. Each passage's ends are
 * marked in the source with private-use characters, the source is parsed, and
 * a rehype step turns the marked text into `<mark data-threads>` elements in
 * the tree React renders. Nothing touches the DOM after React.
 */
import { utf16Index } from './anchors';
import { align } from './source';

const OPEN = 0xe000;
const CLOSE = 0xe800;
const MAX = 0x800;
const SENTINEL = /[\uE000-\uEFFF]/g;

export interface Range { id: string; start: number; end: number }

const BLOCK_PREFIX = /^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d{1,9}[.)][ \t]+)+/;

/** A mark that would land inside a line's block syntax (`## `, `> `, `- `) moves past it, so the block still parses. */
function pastBlockSyntax(text: string, at: number): number {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1;
  const prefix = BLOCK_PREFIX.exec(text.slice(lineStart));
  return prefix && at < lineStart + prefix[0].length ? lineStart + prefix[0].length : at;
}

const DELIMITER = /[*_~]/;

/**
 * A mark beside an emphasis delimiter (`*`, `_`, `~`) moves to the delimiter's
 * inner side: a marker character between `_` and the text would change whether
 * the `_` opens or closes, and the emphasis would show as underscores.
 */
function insideDelimiters(text: string, at: number, side: 'open' | 'close'): number {
  if (side === 'open') {
    let to = at;
    while (to < text.length && DELIMITER.test(text[to])) to += 1;
    return to > at && to < text.length && !/\s/.test(text[to]) ? to : at;
  }
  let from = at;
  while (from > 0 && DELIMITER.test(text[from - 1])) from -= 1;
  return from < at && from > 0 && !/\s/.test(text[from - 1]) ? from : at;
}

/** `body` with each range's ends marked; ranges are in code points. */
export function withMarks(body: string, ranges: Range[]): { source: string; ids: string[] } {
  const ids = ranges.slice(0, MAX).map((r) => r.id);
  const at = new Map<number, { opens: number[]; closes: number[] }>();
  const slot = (i: number) => at.get(i) ?? at.set(i, { opens: [], closes: [] }).get(i)!;
  ranges.slice(0, MAX).forEach((range, n) => {
    const start = insideDelimiters(body, pastBlockSyntax(body, utf16Index(body, range.start)), 'open');
    const end = Math.max(start, insideDelimiters(body, utf16Index(body, range.end), 'close'));
    slot(start).opens.push(n);
    slot(end).closes.push(n);
  });
  let source = '';
  for (let i = 0; i <= body.length; i += 1) {
    const here = at.get(i);
    if (here) {
      source += here.closes.map((n) => String.fromCharCode(CLOSE + n)).join('');
      source += here.opens.map((n) => String.fromCharCode(OPEN + n)).join('');
    }
    if (i < body.length) source += body[i];
  }
  return { source, ids };
}

type Position = { start: { offset?: number }; end: { offset?: number } };
type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[]; position?: Position };

const isSentinel = (code: number) => code >= OPEN && code < CLOSE + MAX;

/** Maps an index into the marked source back to the body, by counting the markers before it. */
function bodyIndex(source: string): (at: number) => number {
  const markers: number[] = [];
  for (let i = 0; i < source.length; i += 1) if (isSentinel(source.charCodeAt(i))) markers.push(i);
  return (at) => {
    let lo = 0, hi = markers.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (markers[mid] < at) lo = mid + 1; else hi = mid; }
    return at - lo;
  };
}

const FENCE = /^[ \t]*(```|~~~)/;

/** A node's span of the source, past a fenced code block's opening line, whose text is not rendered. */
function windowOf(node: HastNode, source: string): [number, number] | null {
  const from = node.position?.start.offset, to = node.position?.end.offset;
  if (from === undefined || to === undefined) return null;
  if (node.tagName === 'pre' && FENCE.test(source.slice(from, to))) {
    const line = source.indexOf('\n', from);
    return line === -1 || line >= to ? [to, to] : [line + 1, to];
  }
  return [from, to];
}

/**
 * The rehype step: marked text becomes `<mark data-threads="id …">`, and every
 * element records where its source starts. Given the marked `source`, every
 * run of text also records its span of the body as `data-src="start:end"`
 * (`source.ts` reads it back), in a `<span>` when it is not in a mark.
 */
export function rehypeThreadMarks(ids: string[], source?: string) {
  return () => (tree: HastNode) => {
    const active: number[] = [];
    const toBody = source === undefined ? null : bodyIndex(source);
    const visit = (node: HastNode, window: [number, number] | null) => {
      if (!node.children) return;
      const next: HastNode[] = [];
      for (const child of node.children) {
        if (child.type === 'text' && child.value !== undefined) {
          // The new lines between blocks have no source and stay as they are: a mark is no child of a list or table.
          if (!child.position && !child.value.replace(SENTINEL, '').trim()) {
            next.push({ ...child, value: child.value.replace(SENTINEL, '') });
            continue;
          }
          const span = source !== undefined && toBody ? (windowOf(child, source) ?? window) : null;
          const at = span && source !== undefined ? align(child.value, source, span[0], span[1]) : null;
          next.push(...split(child.value, active, ids, at && source !== undefined && toBody ? { at, source, toBody } : null));
          continue;
        }
        if (child.type === 'element') {
          for (const [key, value] of Object.entries(child.properties ?? {})) {
            if (typeof value === 'string') child.properties![key] = value.replace(SENTINEL, '');
          }
          if (child.position?.start.offset !== undefined) child.properties = { ...child.properties, dataPos: child.position.start.offset };
        }
        visit(child, (source !== undefined ? windowOf(child, source) : null) ?? window);
        next.push(child);
      }
      node.children = next;
    };
    visit(tree, null);
  };
}

interface Mapping { at: number[]; source: string; toBody: (at: number) => number }

const ENTITY = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;

/** The body span of a run's characters `[from, to)` of its text node, or null when none was found in the source. */
function spanOfRun(map: Mapping, text: string, from: number, to: number): string | null {
  let first = -1, last = -1;
  for (let k = from; k < to; k += 1) if (map.at[k] >= 0) { if (first < 0) first = k; last = k; }
  if (first < 0) return null;
  const q = map.at[last];
  const entity = map.source[q] === '&' && text[last] !== '&' ? ENTITY.exec(map.source.slice(q, q + 40))?.[0] : undefined;
  return `${map.toBody(map.at[first])}:${map.toBody(q + (entity ? entity.length : 1))}`;
}

function split(text: string, active: number[], ids: string[], map: Mapping | null): HastNode[] {
  const out: HastNode[] = [];
  let run = '';
  let runStart = 0;
  const flush = (end: number) => {
    if (run) {
      const src = map ? spanOfRun(map, text, runStart, end) : null;
      const where = src ? { dataSrc: src } : {};
      const children = [{ type: 'text', value: run }];
      out.push(active.length
        ? { type: 'element', tagName: 'mark', properties: { dataThreads: active.map((n) => ids[n]).join(' '), ...where }, children }
        : src ? { type: 'element', tagName: 'span', properties: where, children } : { type: 'text', value: run });
    }
    run = '';
  };
  for (let k = 0; k < text.length; k += 1) {
    const code = text.charCodeAt(k);
    if (code >= OPEN && code < OPEN + MAX) { flush(k); runStart = k + 1; active.push(code - OPEN); continue; }
    if (code >= CLOSE && code < CLOSE + MAX) {
      flush(k);
      runStart = k + 1;
      const i = active.indexOf(code - CLOSE);
      if (i >= 0) active.splice(i, 1);
      continue;
    }
    run += text[k];
  }
  flush(text.length);
  return out;
}
