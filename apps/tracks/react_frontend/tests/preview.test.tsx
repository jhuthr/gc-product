import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const store = vi.hoisted(() => ({ entities: new Map<string, any>() }));

vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  useEntity: (id?: string) => (id ? store.entities.get(id) ?? null : null),
  useEntities: (ids: string[]) => ids.map((id) => store.entities.get(id)),
  useEntityQuery: ({ parentId }: { parentId?: string }) => ({
    ids: [...store.entities.values()].filter((e) => e.parent_id === parentId && e.entity_type_id === 'tracks.WorkItemType').map((e) => e.entity_id),
    loading: false,
  }),
}));

import { WorkItemPreview } from '../item/Preview';

const PROJECT = 'gc://b/project';
const put = (entity: any) => store.entities.set(entity.entity_id, entity);
const Preview = WorkItemPreview.Component;

afterEach(() => { cleanup(); store.entities.clear(); });

describe('the work item preview', () => {
  it('shows its number with the project prefix, its title and its stage, inline', () => {
    put({ entity_id: PROJECT, entity_type_id: 'tracks.Project', prefix: 'BILL' });
    put({ entity_id: 'gc://b/type', entity_type_id: 'tracks.WorkItemType', parent_id: PROJECT, slug: 'code', name: 'Code', icon: '', color: 'none', stages: [{ id: 'plan', name: 'Plan', kind: 'work', doer: 'agent', hands_over: null }] });
    put({ entity_id: 'gc://b/item', entity_type_id: 'tracks.WorkItem', parent_id: PROJECT, number: 12, title: 'Export invoices', type: 'code', stage: 'plan', done_at: null });
    const { container } = render(<p><Preview entityId="gc://b/item" /></p>);
    expect(container.textContent).toContain('BILL-12');
    expect(container.textContent).toContain('Export invoices');
    expect(screen.getByTestId('work-item-preview-stage').textContent).toBe('Plan');
    expect(container.querySelector('p div')).toBeNull();
  });

  it('says Done for a done item, and its bare number when the project cannot be read', () => {
    put({ entity_id: 'gc://b/item', entity_type_id: 'tracks.WorkItem', parent_id: PROJECT, number: 3, title: 'Ship', type: 'code', stage: null, done_at: '2026-12-01T00:00:00Z' });
    const { container } = render(<Preview entityId="gc://b/item" />);
    expect(screen.getByTestId('work-item-preview-stage').textContent).toBe('Done');
    expect(container.textContent).toContain('#3');
  });

  it('is the preview the registry claims for work items', () => {
    expect(WorkItemPreview.for).toEqual({ preview: ['tracks.WorkItem'] });
  });
});
