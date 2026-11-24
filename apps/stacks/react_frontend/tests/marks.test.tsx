import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import Markdown from 'react-markdown';

import { rehypeThreadMarks, withMarks } from '../marks';

function rendered(body: string, ranges: { id: string; start: number; end: number }[]) {
  const { source, ids } = withMarks(body, ranges);
  return render(<Markdown rehypePlugins={[rehypeThreadMarks(ids)]}>{source}</Markdown>).container;
}

describe('thread marks', () => {
  it('highlight a passage and leave no trace of the markers', () => {
    const body = 'Travel expenses are reimbursed within 30 days of submission.';
    const start = body.indexOf('reimbursed');
    const html = rendered(body, [{ id: 't1', start, end: start + 'reimbursed within 30 days'.length }]);
    const mark = html.querySelector('mark[data-threads="t1"]');
    expect(mark?.textContent).toBe('reimbursed within 30 days');
    expect(html.textContent).toBe(body);
  });

  it('keep a heading a heading when its passage starts at the hashes', () => {
    const body = '## Travel\n\nBook early.';
    const html = rendered(body, [{ id: 't1', start: 0, end: 9 }]);
    expect(html.querySelector('h2 mark')?.textContent).toBe('Travel');
  });

  it('carry a passage across bold text and mark overlapping passages for both threads', () => {
    const body = 'one **two** three';
    const html = rendered(body, [{ id: 'a', start: 0, end: 17 }, { id: 'b', start: 6, end: 9 }]);
    const marks = [...html.querySelectorAll('mark')].map((m) => [m.textContent, m.getAttribute('data-threads')]);
    expect(marks).toEqual([['one ', 'a'], ['two', 'a b'], [' three', 'a']]);
  });

  it('count offsets in code points, as the server does', () => {
    const body = '🚀 ship the beta';
    const html = rendered(body, [{ id: 't1', start: 2, end: 6 }]);
    expect(html.querySelector('mark')?.textContent).toBe('ship');
  });
});
