/**
 * From rendered text back to the Markdown it came from. The reading view
 * renders each run of text inside an element carrying `data-src="start:end"`,
 * the run's span of the body (UTF-16 indices; `marks.ts` writes them). Within
 * a run, `align` finds each rendered character in that span: Markdown only
 * ever drops characters on the way to the screen (`**`, `\` before an escaped
 * character, a list item's indent, `> ` on a quote's later lines) or turns an
 * entity such as `&amp;` into one, so the rendered characters occur in order.
 *
 * A selection's ends map to body offsets, and the quote is the body between
 * them, exactly as the body has it: Markdown included, across formatting,
 * paragraphs, list items and headings. The server finds such a quote with the
 * same exact match it uses for any quote (`anchors.py`).
 */

const ENTITY = /^&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/;

/**
 * Where each UTF-16 unit of `text` sits in `source[from:to]`, or -1 for one
 * not found there. Greedy and forward-only.
 */
export function align(text: string, source: string, from: number, to: number): number[] {
  const at: number[] = new Array(text.length).fill(-1);
  let p = from;
  for (let k = 0; k < text.length; k += 1) {
    const c = text[k];
    for (let q = p; q < to; q += 1) {
      const s = source[q];
      if (s === '&') {
        const entity = ENTITY.exec(source.slice(q, Math.min(to, q + 40)))?.[0];
        if (entity && text.slice(k, k + entity.length) !== entity) {
          // An entity the text shows as one character (two UTF-16 units past the BMP).
          const units = (text.codePointAt(k) ?? 0) > 0xffff ? 2 : 1;
          for (let u = 0; u < units; u += 1) at[k + u] = q;
          k += units - 1;
          p = q + entity.length;
          break;
        }
      }
      if (s === c) { at[k] = q; p = q + 1; break; }
      if (s === '\\' && source[q + 1] === c && q + 1 < to) { at[k] = q + 1; p = q + 2; break; }
    }
  }
  return at;
}

/** A run's span of the body, from its element's `data-src`. */
export function spanOf(element: Element | null): [number, number] | null {
  const value = element?.getAttribute('data-src');
  const found = value ? /^(\d+):(\d+)$/.exec(value) : null;
  return found ? [Number(found[1]), Number(found[2])] : null;
}

/** The text nodes of `root` that map to the body, in document order: never an embedded entity's. */
export function mappedTexts(root: Element): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      const parent = node.parentElement;
      return parent && spanOf(parent) && !parent.closest('.stacks-embed') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
    },
  });
  const found: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) found.push(node as Text);
  return found;
}

const blank = (ch: string) => /\s/.test(ch);

/** -1, 0 or 1: where (node, offset) is relative to the boundary point (at, atOffset). */
function compare(node: Node, offset: number, at: Node, atOffset: number): number {
  const probe = node.ownerDocument!.createRange();
  probe.setStart(at, atOffset);
  return probe.comparePoint(node, offset);
}

/**
 * The body offsets (UTF-16) a DOM range covers in `root`, its ends moved in
 * past white space, or null when it covers no mapped text.
 */
export function bodySpan(range: Range, root: Element, body: string): [number, number] | null {
  const texts = mappedTexts(root);
  // The first character at or after the range's start that is not white space.
  let start: number | null = null;
  for (const text of texts) {
    if (compare(text, text.data.length, range.startContainer, range.startOffset) <= 0) continue;
    if (compare(text, 0, range.endContainer, range.endOffset) >= 0) break;
    let k = compare(text, 0, range.startContainer, range.startOffset) >= 0 ? 0 : range.startOffset;
    if (text === range.endContainer) {
      while (k < range.endOffset && blank(text.data[k])) k += 1;
      if (k >= range.endOffset) continue;
    } else {
      while (k < text.data.length && blank(text.data[k])) k += 1;
      if (k >= text.data.length) continue;
    }
    start = offsetIn(text, k, body, 'at');
    if (start !== null) break;
  }
  if (start === null) return null;
  // The last character before the range's end that is not white space.
  let end: number | null = null;
  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const text = texts[i];
    if (compare(text, 0, range.endContainer, range.endOffset) >= 0) continue;
    if (compare(text, text.data.length, range.startContainer, range.startOffset) <= 0) break;
    let k = compare(text, text.data.length, range.endContainer, range.endOffset) <= 0 ? text.data.length : range.endOffset;
    const floor = text === range.startContainer ? range.startOffset : 0;
    while (k > floor && blank(text.data[k - 1])) k -= 1;
    if (k <= floor) continue;
    end = offsetIn(text, k, body, 'after');
    if (end !== null) break;
  }
  return end !== null && end > start ? [start, end] : null;
}

/** The body offset of the character at `k` in a mapped text node, or of the end of the character before `k`. */
function offsetIn(text: Text, k: number, body: string, side: 'at' | 'after'): number | null {
  const span = spanOf(text.parentElement);
  if (!span) return null;
  const at = align(text.data, body, span[0], span[1]);
  if (side === 'at') {
    for (let i = k; i < at.length; i += 1) if (at[i] >= 0) return at[i];
    return null;
  }
  for (let i = k - 1; i >= 0; i -= 1) {
    if (at[i] < 0) continue;
    // A character an entity stands for ends where the entity does.
    const entity = body[at[i]] === '&' && text.data[i] !== '&' ? ENTITY.exec(body.slice(at[i], at[i] + 40))?.[0] : undefined;
    return at[i] + (entity ? entity.length : 1);
  }
  return null;
}
