import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

const { DIAGRAM_ID } = vi.hoisted(() => ({ DIAGRAM_ID: 'gc://b1/diagram1' }));

const kernel = vi.hoisted(() => ({ opened: [] as string[] }));

vi.mock('../MermaidDiagram', () => ({ MermaidDiagram: () => null }));
vi.mock('@graphcore/react-kernel', async (importOriginal) => {
  const real = await importOriginal<typeof import('@graphcore/react-kernel')>();
  const diagram = { entity_id: DIAGRAM_ID, entity_type_id: 'diagrams.Diagram', title: 'Checkout', source: 'graph TD; a-->b', version: 2, parent_id: null };
  return {
    ...real,
    defineView: (_name: string, Component: any) => Component,
    UserMenu: () => null,
    AccessPanel: () => null,
    useAuth: () => ({ principalEntityId: 'gc://local/alice' }),
    useHost: () => ({ hosted: true, open: (to: string) => { kernel.opened.push(to); } }),
    useStrategy: () => ({ run: async () => ({}), busy: false, error: null }),
    useWebSocketConsumer: () => ({ sendStrategyRequest: async () => ({}) }),
    usePlacementContext: () => [],
    useEntity: () => diagram,
    useEntityQuery: () => ({ ids: [DIAGRAM_ID], hasMore: false, loading: false, refreshing: false }),
    useEntities: () => [diagram],
  };
});

import { DiagramView } from '../DiagramView';
import { HomeView } from '../HomeView';

afterEach(() => { cleanup(); kernel.opened = []; });

describe('under a host that draws the chrome', () => {
  it('leaves out the app’s name and description, and keeps the diagrams', async () => {
    const { Host } = await import('@graphcore/react-kernel');
    render(<MemoryRouter><Host chrome="none"><HomeView /></Host></MemoryRouter>);
    expect(screen.queryByRole('heading', { name: 'Diagrams' })).toBeNull();
    expect(screen.getByText('Checkout')).toBeTruthy();
  });

  it('on its own page, names the app', () => {
    render(<MemoryRouter><HomeView /></MemoryRouter>);
    expect(screen.getByRole('heading', { name: 'Diagrams' })).toBeTruthy();
  });

  it('goes back to the diagrams through whoever hosts the page', () => {
    render(<MemoryRouter><DiagramView entityId={DIAGRAM_ID} /></MemoryRouter>);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(kernel.opened).toEqual(['/diagrams']);
  });
});
