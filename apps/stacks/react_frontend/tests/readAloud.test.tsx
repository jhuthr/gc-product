import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const send = vi.fn();
vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  useWebSocketConsumer: () => ({ sendStrategyRequest: send }),
}));

import { offsetOf, rangeOf, readableText, useReadAloud } from '../readAloud';

afterEach(() => { cleanup(); send.mockReset(); });

const PAGE = `
  <h2>Plan</h2>
  <p>Book the <mark>venue</mark>. Call the florist.</p>
  <pre><code>npm run build</code></pre>
  <div class="stacks-embed"><svg><text>Diagram label</text></svg></div>
  <ul><li>Invitations</li><li>Cake</li></ul>`;

function page(): HTMLElement {
  const root = document.createElement('div');
  root.innerHTML = PAGE;
  document.body.appendChild(root);
  return root;
}

describe('the text read aloud', () => {
  it('is the prose a line per block, without code or embedded entities', () => {
    expect(readableText(page()).text).toBe('Plan\nBook the venue. Call the florist.\nInvitations\nCake');
  });

  it('maps a sentence back to the DOM across inline marks', () => {
    const readable = readableText(page());
    const start = readable.text.indexOf('Book');
    expect(rangeOf(readable, start, start + 'Book the venue.'.length)!.toString()).toBe('Book the venue.');
  });

  it('turns a selection into offsets, a point in skipped text counting from the next text read', () => {
    const root = page();
    const readable = readableText(root);
    const florist = root.querySelector('p')!.lastChild as Text;
    expect(readable.text.slice(offsetOf(readable, florist, 2))).toMatch(/^Call the florist/);
    expect(readable.text.slice(offsetOf(readable, root.querySelector('code')!.firstChild!, 3))).toBe('Invitations\nCake');
  });
});

function Harness({ onReady }: { onReady: (aloud: ReturnType<typeof useReadAloud>, root: HTMLElement) => void }) {
  const prose = useRef<HTMLDivElement>(null);
  const aloud = useReadAloud(prose);
  return <div ref={(el) => { prose.current = el; if (el) onReady(aloud, el); }} dangerouslySetInnerHTML={{ __html: PAGE }} />;
}

async function opened(span: (root: HTMLElement) => Parameters<ReturnType<typeof useReadAloud>['read']>[0]) {
  send.mockResolvedValue({ speech_id: 'gc://b/speech' });
  let aloud!: ReturnType<typeof useReadAloud>;
  let root!: HTMLElement;
  render(<Harness onReady={(a, r) => { aloud = a; root = r; }} />);
  await act(async () => aloud.read(span(root)));
  return send.mock.calls[0][0];
}

function selecting(root: HTMLElement, from: string, to: string): Range {
  const text = root.querySelector('p')!.lastChild as Text;
  const range = document.createRange();
  range.setStart(text, text.data.indexOf(from));
  range.setEnd(text, text.data.indexOf(to) + to.length);
  return range;
}

describe('reading aloud opens a speech of', () => {
  it('the whole document', async () => {
    expect(await opened(() => ({}))).toEqual({
      strategy_name: 'OpenSpeech', target_entity_id: null,
      param_config: { text: 'Plan\nBook the venue. Call the florist.\nInvitations\nCake' },
    });
  });

  it('just the selection', async () => {
    expect((await opened((root) => ({ range: selecting(root, 'Call', 'florist.') }))).param_config.text).toBe('Call the florist.');
  });

  it('the selection to the end', async () => {
    expect((await opened((root) => ({ range: selecting(root, 'Call', 'florist.'), toEnd: true }))).param_config.text)
      .toBe('Call the florist.\nInvitations\nCake');
  });
});
