import { cleanup, render, screen } from '@testing-library/react';
import Markdown from 'react-markdown';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  EntityView: ({ entityId, context, view, fallback, slot }: { entityId: string; context?: string[]; view?: string | { viewName: string }; fallback?: string; slot?: string }) => (
    <div data-testid="embedded" data-id={entityId} data-context={(context ?? []).join(',')} data-slot={slot}
      data-view={typeof view === 'string' ? view : view?.viewName} data-fallback={fallback} />
  ),
  PreviewCard: ({ entityId, display = 'card' }: { entityId: string; display?: string }) => (
    <span data-testid={`preview-${display}`} data-id={entityId} />
  ),
}));

import { REMARK_PLUGINS, embeddedId, link, paragraph, urlTransform } from '../embed';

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

  it('asks for the document embed view, and the default view for anything else', () => {
    shown('gc://b1/diagram7');
    const embed = screen.getByTestId('embedded');
    expect(embed.dataset.view).toBe('stacks.document_embed');
    expect(embed.dataset.fallback).toBe('default');
  });

  it('shows an id of another deployment as a preview card, and links the document itself and ids inside an embed', () => {
    shown('gc://other/diagram7\n\ngc://b1/doc1');
    expect(screen.queryByTestId('embedded')).toBeNull();
    expect(screen.getByTestId('preview-card').dataset.id).toBe('gc://other/diagram7');
    expect(screen.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/e/b1/doc1']);
    cleanup();
    shown('gc://b1/diagram7', null);
    expect(screen.queryByTestId('embedded')).toBeNull();
    expect(screen.getByRole('link').getAttribute('href')).toBe('/e/b1/diagram7');
  });
});

describe('bare ids in a document', () => {
  const HERE = 'gc://bbbbbbbbbb/dc0000000001';
  const SAME = 'gc://bbbbbbbbbb/dgrm00000007';
  const OTHER = 'gc://xxxxxxxxxx/dgrm00000007';
  function read(body: string, embedIn: string | null = HERE) {
    render(<MemoryRouter><Markdown remarkPlugins={REMARK_PLUGINS} urlTransform={urlTransform} components={{ p: paragraph(embedIn), a: link(embedIn) }}>{body}</Markdown></MemoryRouter>);
  }

  it('shows an id inside a sentence as a chip, of any deployment', () => {
    read(`The flow is ${SAME}, drawn from ${OTHER}.`);
    expect(screen.getAllByTestId('preview-chip').map((each) => each.dataset.id)).toEqual([SAME, OTHER]);
    expect(screen.queryByTestId('embedded')).toBeNull();
  });

  it('embeds an id alone on its line where it starts in the source, and cards one of another deployment', () => {
    read(`Before.\n\n${SAME}\n\n${OTHER}`);
    expect(screen.getByTestId('embedded').dataset.slot).toBe('embed@9');
    expect(screen.getByTestId('preview-card').dataset.id).toBe(OTHER);
  });

  it('leaves named links and ids in code as they are', () => {
    read(`[the flow](${SAME}) and \`${SAME}\``);
    expect(screen.queryByTestId('preview-chip')).toBeNull();
    expect(screen.getByRole('link', { name: 'the flow' }).getAttribute('href')).toBe('/e/bbbbbbbbbb/dgrm00000007');
    expect(screen.getByText(SAME).tagName).toBe('CODE');
  });
});
