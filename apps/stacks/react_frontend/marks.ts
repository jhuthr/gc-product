/**
 * Highlighting threads' passages in rendered Markdown. Each passage's ends are
 * marked in the source with private-use characters, the source is parsed, and
 * a rehype step turns the marked text into `<mark data-threads>` elements in
 * the tree React renders. Nothing touches the DOM after React.
 */
import { utf16Index } from './anchors';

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

/** `body` with each range's ends marked; ranges are in code points. */
export function withMarks(body: string, ranges: Range[]): { source: string; ids: string[] } {
  const ids = ranges.slice(0, MAX).map((r) => r.id);
  const at = new Map<number, { opens: number[]; closes: number[] }>();
  const slot = (i: number) => at.get(i) ?? at.set(i, { opens: [], closes: [] }).get(i)!;
  ranges.slice(0, MAX).forEach((range, n) => {
    const start = pastBlockSyntax(body, utf16Index(body, range.start));
    const end = Math.max(start, utf16Index(body, range.end));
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

type HastNode = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: HastNode[]; position?: { start: { offset?: number } } };

/** The rehype step: marked text becomes `<mark data-threads="id …">`, and every element records where its source starts. */
export function rehypeThreadMarks(ids: string[]) {
  return () => (tree: HastNode) => {
    const active: number[] = [];
    const visit = (node: HastNode) => {
      if (!node.children) return;
      const next: HastNode[] = [];
      for (const child of node.children) {
        if (child.type === 'text' && child.value !== undefined) {
          next.push(...split(child.value, active, ids));
          continue;
        }
        if (child.type === 'element') {
          for (const [key, value] of Object.entries(child.properties ?? {})) {
            if (typeof value === 'string') child.properties![key] = value.replace(SENTINEL, '');
          }
          if (child.position?.start.offset !== undefined) child.properties = { ...child.properties, dataPos: child.position.start.offset };
        }
        visit(child);
        next.push(child);
      }
      node.children = next;
    };
    visit(tree);
  };
}

function split(text: string, active: number[], ids: string[]): HastNode[] {
  const out: HastNode[] = [];
  let run = '';
  const flush = () => {
    if (!run) return;
    out.push(active.length
      ? { type: 'element', tagName: 'mark', properties: { dataThreads: active.map((n) => ids[n]).join(' ') }, children: [{ type: 'text', value: run }] }
      : { type: 'text', value: run });
    run = '';
  };
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    if (code >= OPEN && code < OPEN + MAX) { flush(); active.push(code - OPEN); continue; }
    if (code >= CLOSE && code < CLOSE + MAX) {
      flush();
      const i = active.indexOf(code - CLOSE);
      if (i >= 0) active.splice(i, 1);
      continue;
    }
    run += ch;
  }
  flush();
  return out;
}
