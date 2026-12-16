/**
 * Reading a document aloud with the built-in audio app: `OpenSpeech` cuts the
 * text into sentences, the app's player (placed by id) voices them, and the
 * `gc-read-aloud` event it sends up says which sentence to highlight.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { EntityView, useWebSocketConsumer } from '@graphcore/react-kernel';

import { Problem, errorText } from './shared';

/** The rendered text as it is read aloud, with a map back to the DOM. Offsets are UTF-16 code units, as the speech counts them. */
export interface Readable {
  text: string;
  segments: { node: Text; start: number }[];
}

const BLOCKS = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TR', 'TD', 'TH', 'DIV', 'UL', 'OL', 'TABLE']);
/** Code, embedded entities (a diagram's labels), and anything marked to skip are not read. */
const SKIPPED = 'pre, .stacks-embed, [data-read-aloud="skip"]';

const LAYOUT = new Set([...BLOCKS, 'PRE', 'HR', 'THEAD', 'TBODY', 'SECTION']);
const isLayout = (node: Node | null) => node?.nodeType === Node.ELEMENT_NODE && LAYOUT.has((node as Element).tagName);

/** Whitespace that only separates blocks, as Markdown renders between them; a space between inline words stays. */
function between(node: Text, root: Element): boolean {
  if (node.data.trim()) return false;
  const parent = node.parentElement;
  return parent === root || isLayout(node.previousSibling) || isLayout(node.nextSibling)
    || (!!parent && ['UL', 'OL', 'TABLE', 'THEAD', 'TBODY', 'TR'].includes(parent.tagName));
}

function blockOf(node: Node, root: Element): Element {
  for (let at = node.parentElement; at && at !== root; at = at.parentElement) {
    if (BLOCKS.has(at.tagName)) return at;
  }
  return root;
}

export function readableText(root: Element): Readable {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => (node.parentElement?.closest(SKIPPED) || between(node as Text, root)
      ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  let text = '';
  let block: Element | null = null;
  const segments: Readable['segments'] = [];
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const here = blockOf(node, root);
    if (block && here !== block && text && !text.endsWith('\n')) text += '\n';
    block = here;
    segments.push({ node, start: text.length });
    text += node.data;
  }
  return { text, segments };
}

/** The DOM range of `text[start:end]`. */
export function rangeOf(readable: Readable, start: number, end: number): Range | null {
  const at = (offset: number, preferNext: boolean): [Text, number] | null => {
    const { segments } = readable;
    for (let i = 0; i < segments.length; i++) {
      const { node, start: from } = segments[i];
      const to = from + node.data.length;
      if (offset < from) return [node, 0];
      if (offset < to || (offset === to && !(preferNext && segments[i + 1]?.start === to))) return [node, offset - from];
    }
    const last = segments[segments.length - 1];
    return last ? [last.node, last.node.data.length] : null;
  };
  const from = at(start, true);
  const to = at(end, false);
  if (!from || !to) return null;
  const range = from[0].ownerDocument.createRange();
  range.setStart(from[0], from[1]);
  range.setEnd(to[0], to[1]);
  return range;
}

/** The offset in `text` of a DOM position inside the root; a position in skipped text counts from the next text read. */
export function offsetOf(readable: Readable, node: Node, offset: number): number {
  const segment = readable.segments.find((s) => s.node === node);
  if (segment) return segment.start + Math.min(offset, segment.node.data.length);
  const probe = node.ownerDocument!.createRange();
  for (const { node: text, start } of readable.segments) {
    probe.selectNode(text);
    if (probe.comparePoint(node, offset) <= 0) return start;
  }
  return readable.text.length;
}

// --- highlighting -----------------------------------------------------------

const READ_ALOUD_EVENT = 'gc-read-aloud';
const HIGHLIGHT = 'stacks-read-aloud';

interface Highlights {
  set: (name: string, highlight: unknown) => void;
  delete: (name: string) => void;
}

function highlights(): { registry: Highlights; Highlight: new (range: Range) => unknown } | null {
  const registry = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights;
  const Highlight = (globalThis as unknown as { Highlight?: new (range: Range) => unknown }).Highlight;
  return registry && Highlight ? { registry, Highlight } : null;
}

const clearHighlight = () => highlights()?.registry.delete(HIGHLIGHT);

function scrollerOf(element: Element): HTMLElement | null {
  for (let at = element.parentElement; at; at = at.parentElement) {
    const overflow = getComputedStyle(at).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && at.scrollHeight > at.clientHeight) return at;
  }
  return null;
}

// Room the player takes at the bottom of the reading pane.
const PLAYER_HEIGHT = 72;

function show(range: Range, prose: HTMLElement) {
  const api = highlights();
  api?.registry.set(HIGHLIGHT, new api.Highlight(range));
  const scroller = scrollerOf(prose);
  const box = range.getBoundingClientRect?.();
  if (!scroller || !box) return;
  const view = scroller.getBoundingClientRect();
  if (box.top < view.top || box.bottom > view.bottom - PLAYER_HEIGHT) {
    scroller.scrollBy({ top: box.top - view.top - view.height / 3, behavior: 'smooth' });
  }
}

// --- reading ---------------------------------------------------------------

export interface Reading {
  speechId: string;
  /** Where the text read starts in the document's readable text. */
  from: number;
}

/** Opening speeches for a document's rendered text in `prose`, one reading at a time. */
export function useReadAloud(prose: RefObject<HTMLElement | null>) {
  const { sendStrategyRequest } = useWebSocketConsumer();
  const [reading, setReading] = useState<Reading | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Reads the whole text, or a selected DOM range, or from that range's start to the end (`toEnd`). */
  const read = useCallback((span: { range?: Range; toEnd?: boolean } = {}) => {
    const root = prose.current;
    if (!root) return;
    const readable = readableText(root);
    const from = span.range ? offsetOf(readable, span.range.startContainer, span.range.startOffset) : 0;
    const to = span.range && !span.toEnd ? offsetOf(readable, span.range.endContainer, span.range.endOffset) : undefined;
    const text = readable.text.slice(from, to);
    if (!text.trim()) return;
    setOpening(true);
    setError(null);
    sendStrategyRequest({ strategy_name: 'OpenSpeech', target_entity_id: null, param_config: { text } }, { awaitResponse: true })
      .then((opened: { speech_id?: string } | null) => {
        if (opened?.speech_id) setReading({ speechId: opened.speech_id, from });
      })
      .catch((failure: unknown) => setError(errorText(failure) || 'This could not be read aloud.'))
      .finally(() => setOpening(false));
  }, [prose, sendStrategyRequest]);

  const stop = useCallback(() => {
    clearHighlight();
    setReading(null);
    setError(null);
  }, []);

  useEffect(() => clearHighlight, []);

  return { reading, opening, error, read, stop };
}

/** The audio app's player for a reading, kept in view at the bottom of the pane, highlighting each sentence as it is read. */
export function ReadAloudPlayer({ reading, error, prose, onClose }: {
  reading: Reading | null; error: string | null; prose: RefObject<HTMLElement | null>; onClose: () => void;
}) {
  const holder = useRef<HTMLDivElement>(null);
  const current = useRef(reading);
  current.current = reading;

  useEffect(() => {
    const element = holder.current;
    if (!element) return;
    const listen = (event: Event) => {
      const { speechId, status, start, end } = (event as CustomEvent).detail;
      const shown = current.current;
      if (!shown || shown.speechId !== speechId) return;
      if (status === 'closed') onClose();
      else if (status === 'ended') clearHighlight();
      else if (prose.current) {
        // Read afresh: the page may have re-rendered since the reading began.
        const range = rangeOf(readableText(prose.current), shown.from + start, shown.from + end);
        if (range) show(range, prose.current);
      }
    };
    element.addEventListener(READ_ALOUD_EVENT, listen);
    return () => element.removeEventListener(READ_ALOUD_EVENT, listen);
  }, [prose, onClose]);

  if (!reading && !error) return <div ref={holder} hidden />;
  return (
    // Sticky in the reading column: it stays at the bottom of the screen (above a phone's home indicator) while
    // the document scrolls, and at the end of the document it rests below the last line instead of over it.
    <div ref={holder} data-testid="read-aloud-bar" className="sticky bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-30 mt-3 flex min-w-0 flex-col gap-1">
      {error && <div className="bg-surface rounded-control shadow-xs"><Problem>{error}</Problem></div>}
      {reading && <EntityView key={reading.speechId} entityId={reading.speechId} slot="read-aloud" inline className="w-full" />}
    </div>
  );
}

export const SpeakerIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
    <path d="M2.5 6v4h2.5l3.5 3V3L5 6H2.5ZM11 5.5a3.5 3.5 0 0 1 0 5M12.8 3.5a6 6 0 0 1 0 9" />
  </svg>
);
