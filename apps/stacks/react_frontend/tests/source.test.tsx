import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { codePointOffset, resolve } from '../anchors';
import { rehypeThreadMarks, withMarks, type Range as Marked } from '../marks';
import { align, bodySpan } from '../source';
import { plain } from '../DocumentView';

/** The reading view's rendering of `body`, with `ranges` highlighted. */
function rendered(body: string, ranges: Marked[] = []) {
  const { source, ids } = withMarks(body, ranges);
  const { container } = render(
    <div className="stacks-prose"><Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeThreadMarks(ids, source)]}>{source}</Markdown></div>,
  );
  return container.querySelector('.stacks-prose')!;
}

/** A DOM range over the rendered text, from the start of `from` to the end of `to`, as a mouse selects it. */
function select(root: Element, from: string, to: string, n = 0): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: [Text, number][] = [];
  let all = '';
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) { nodes.push([t, all.length]); all += t.data; }
  let start = -1;
  for (let i = 0; i <= n; i += 1) start = all.indexOf(from, start + 1);
  const end = all.indexOf(to, start) + to.length;
  if (start < 0 || end < to.length) throw new Error(`not rendered: ${from} … ${to}`);
  const point = (offset: number, after: boolean): [Text, number] => {
    for (const [node, at] of nodes) {
      if (offset < at + node.data.length || (after && offset === at + node.data.length)) return [node, offset - at];
    }
    const [last] = nodes[nodes.length - 1];
    return [last, last.data.length];
  };
  const range = document.createRange();
  range.setStart(...point(start, false));
  range.setEnd(...point(end, true));
  return range;
}

/** The quote a selection makes, and checks that the server's matcher would place it where it was selected. */
function quoteOf(body: string, from: string, to: string, n = 0) {
  const root = rendered(body);
  const span = bodySpan(select(root, from, to, n), root, body);
  expect(span).not.toBeNull();
  const [start, end] = span!;
  const quote = body.slice(start, end);
  // `make_anchor` takes the occurrence nearest `start`: the selected one.
  const placed = resolve({ quote, start: codePointOffset(body, start) }, body);
  expect(placed && [placed.start, placed.end]).toEqual([codePointOffset(body, start), codePointOffset(body, end)]);
  return quote;
}

describe('a selection maps to the body it was rendered from', () => {
  it('within plain text, the quote is the text', () => {
    expect(quoteOf('Travel expenses are reimbursed within 30 days.', 'reimbursed', '30 days')).toBe('reimbursed within 30 days');
  });

  it('across bold then plain text in one paragraph', () => {
    const body = 'This guide covers the **whole loop**, from the car park to the summit.';
    const quote = quoteOf(body, 'whole loop', 'car park');
    expect(quote).toBe('whole loop**, from the car park');
    expect(plain(quote)).toBe('whole loop, from the car park');
  });

  it('across plain then italic then plain, and starting inside a bold word', () => {
    const body = 'Allow about *forty minutes* for **this stretch** at a steady pace.';
    expect(quoteOf(body, 'about', 'for th')).toBe('about *forty minutes* for **th');
    expect(quoteOf(body, 'retch', 'steady')).toBe('retch** at a steady');
  });

  it('across paragraphs, a heading and list items', () => {
    const body = '# Guide\n\nFirst paragraph ends here.\n\n## Section 1\n\n- Water: yes\n- Footing: **good**\n\nLast paragraph.';
    const quote = quoteOf(body, 'ends here', 'Footing: good');
    expect(quote).toBe('ends here.\n\n## Section 1\n\n- Water: yes\n- Footing: **good');
  });

  it('across a blockquote whose later lines start with >', () => {
    const body = '> Note: phone signal\n> is patchy here.\n\nAfter.';
    expect(quoteOf(body, 'signal', 'patchy')).toBe('signal\n> is patchy');
  });

  it('over escaped characters, entities, links and inline code', () => {
    expect(quoteOf('Use 2 \\* 3 and AT&amp;T today.', '2 * 3', 'AT&T')).toBe('2 \\* 3 and AT&amp;T');
    expect(quoteOf('See [the map](https://example.com/map) and `npm ci` first.', 'the map', 'npm ci')).toBe('the map](https://example.com/map) and `npm ci');
  });

  it('in a fenced code block, past its opening line', () => {
    const body = 'Before.\n\n```js\nconst javascript = 1;\n```\n';
    expect(quoteOf(body, 'javascript', '= 1')).toBe('javascript = 1');
  });

  it('a large chunk: every section of a long document', () => {
    const sections = Array.from({ length: 12 }, (_, i) => `## Section ${i}\n\nSection ${i} is **well marked** but *easy* to lose.\n\n- Water: ${i}\n- Footing: good\n`);
    const body = `# Long\n\n${sections.join('\n')}\nThe end.`;
    const quote = quoteOf(body, 'Section 0 is', 'The end.');
    expect(quote).toBe(body.slice(body.indexOf('Section 0 is')));
  });

  it('the occurrence selected, when the same words appear twice', () => {
    const body = 'Close the gate.\n\nClose the gate.';
    const root = rendered(body);
    expect(bodySpan(select(root, 'Close', 'gate', 1), root, body)).toEqual([17, 31]);
  });

  it('ends moved in past white space, as a triple click selects', () => {
    const body = 'One.\n\nTwo **three**.\n\nFour.';
    const root = rendered(body);
    const range = document.createRange();
    const p = root.querySelectorAll('p')[1];
    range.setStart(p, 0);
    range.setEnd(root.querySelectorAll('p')[2], 0);
    expect(body.slice(...bodySpan(range, root, body)!)).toBe('Two **three**.');
  });

  it('counts emoji as one code point in the offset it sends', () => {
    const body = '🚀 ship the **beta** now';
    const root = rendered(body);
    const [start] = bodySpan(select(root, 'ship', 'beta'), root, body)!;
    expect(codePointOffset(body, start)).toBe(2);
  });

  it('nothing for a selection with no text of the document', () => {
    const body = 'One.\n\nTwo.';
    const root = rendered(body);
    const range = document.createRange();
    range.setStart(root, 0);
    range.setEnd(root, 0);
    expect(bodySpan(range, root, body)).toBeNull();
  });
});

describe('a passage across blocks is highlighted whole', () => {
  it('every rendered piece of it is in a mark, and nothing outside it', () => {
    const body = '# Guide\n\nFirst **bold** then plain.\n\n## Section\n\n- one\n- two\n\nAfter.';
    const start = body.indexOf('bold'), end = body.indexOf('two') + 3;
    const root = rendered(body, [{ id: 't1', start, end }]);
    const marked = [...root.querySelectorAll('mark[data-threads="t1"]')].map((m) => m.textContent).join('');
    expect(marked).toBe('bold then plain.Sectiononetwo');
    // Marks stay inside blocks: no mark is a child of the list or of the page.
    for (const mark of root.querySelectorAll('mark')) expect(['UL', 'OL', 'DIV'].includes(mark.parentElement!.tagName)).toBe(false);
    expect(root.querySelectorAll('h2, li').length).toBe(3);
  });

  it('a heading stays a heading and a list a list with marks at their ends', () => {
    const body = 'Intro.\n\n## Heading\n\n- item one\n- item two';
    const root = rendered(body, [{ id: 't', start: body.indexOf('Heading'), end: body.indexOf('item one') + 8 }]);
    expect(root.querySelector('h2')?.textContent).toBe('Heading');
    expect(root.querySelectorAll('li').length).toBe(2);
  });

  it('a mark across _emphasis_ keeps it emphasis', () => {
    const body = 'Plain _emphasis_ plain.';
    const root = rendered(body, [{ id: 't', start: body.indexOf('emphasis'), end: body.indexOf(' plain.') }]);
    expect(root.querySelector('em')?.textContent).toBe('emphasis');
  });
});

describe('align', () => {
  it('skips Markdown the text does not show', () => {
    const source = 'a **b** \\* c';
    expect(align('a b * c', source, 0, source.length)).toEqual([0, 1, 4, 7, 9, 10, 11]);
  });
  it('marks a character it cannot find', () => {
    expect(align('xz', 'xy', 0, 2)).toEqual([0, -1]);
  });
});
