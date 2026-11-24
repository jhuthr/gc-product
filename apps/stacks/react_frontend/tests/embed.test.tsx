import { cleanup, render, screen } from '@testing-library/react';
import Markdown from 'react-markdown';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  EntityView: ({ entityId, context }: { entityId: string; context?: string[] }) => (
    <div data-testid="embedded" data-id={entityId} data-context={(context ?? []).join(',')} />
  ),
}));

import { embeddedId, paragraph } from '../embed';

afterEach(cleanup);

const DOC = 'gc://b1/doc1';
function shown(body: string, embedIn: string | null = DOC) {
  render(<MemoryRouter><Markdown components={{ p: paragraph(embedIn) }}>{body}</Markdown></MemoryRouter>);
}

describe('embedding by id', () => {
  it('reads an id or its address alone on a paragraph', () => {
    expect(embeddedId('gc://b1/x9')).toEqual({ id: 'gc://b1/x9', backend: 'b1' });
    expect(embeddedId(' /e/b1/x9 ')).toEqual({ id: 'gc://b1/x9', backend: 'b1' });
    expect(embeddedId('see gc://b1/x9')).toBeNull();
  });

  it('places a paragraph that is only an id, with the document as its context', () => {
    shown('Before.\n\ngc://b1/diagram7\n\nAfter.');
    const embed = screen.getByTestId('embedded');
    expect(embed.dataset.id).toBe('gc://b1/diagram7');
    expect(embed.dataset.context).toBe(DOC);
    expect(screen.getByText('Before.')).toBeTruthy();
  });

  it('leaves an id inside a sentence as text', () => {
    shown('The flow is gc://b1/diagram7 here.');
    expect(screen.queryByTestId('embedded')).toBeNull();
  });

  it('links instead of embedding: another deployment, the document itself, and inside an embed', () => {
    shown('gc://other/diagram7\n\ngc://b1/doc1');
    expect(screen.queryByTestId('embedded')).toBeNull();
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/e/other/diagram7', '/e/b1/doc1']);
    cleanup();
    shown('gc://b1/diagram7', null);
    expect(screen.queryByTestId('embedded')).toBeNull();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/e/b1/diagram7');
  });
});
