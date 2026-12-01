import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const entities = new Map<string, unknown>();
vi.mock('@graphcore/react-kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@graphcore/react-kernel')>()),
  useEntity: (id?: string) => (id ? entities.get(id) ?? null : null),
}));

import { ReviewPill } from '../data';
import { entityIn, linkFrom } from '../WorkItemView';

afterEach(() => { cleanup(); entities.clear(); });

describe('a pasted link', () => {
  it('reads an entity id', () => {
    expect(entityIn(' gc://4fkttb0d92/ecjtrkj2h4er ')).toBe('gc://4fkttb0d92/ecjtrkj2h4er');
  });

  it('reads the address of something in this deployment, as a path or with this origin', () => {
    expect(entityIn('/e/4fkttb0d92/ecjtrkj2h4er')).toBe('gc://4fkttb0d92/ecjtrkj2h4er');
    expect(entityIn(`${window.location.origin}/e/4fkttb0d92/ecjtrkj2h4er?tab=1`)).toBe('gc://4fkttb0d92/ecjtrkj2h4er');
  });

  it('keeps an address on another site as a URL', () => {
    expect(entityIn('https://elsewhere.example/e/4fkttb0d92/ecjtrkj2h4er')).toBeNull();
    expect(linkFrom('https://elsewhere.example/e/4fkttb0d92/ecjtrkj2h4er')).toBe('https://elsewhere.example/e/4fkttb0d92/ecjtrkj2h4er');
  });

  it('refuses what is neither', () => {
    expect(linkFrom('')).toBeNull();
    expect(linkFrom('http://example.com/x')).toBeNull();
    expect(linkFrom('some words')).toBeNull();
  });
});

describe('the review pill', () => {
  it('names the three statuses', () => {
    render(<><ReviewPill status="draft" /><ReviewPill status="in_review" /><ReviewPill status="approved" /></>);
    expect(screen.getByText('Draft')).toBeTruthy();
    expect(screen.getByText('In review')).toBeTruthy();
    expect(screen.getByText('Approved')).toBeTruthy();
  });

  it('says changes were requested when that is why it is a draft again', () => {
    entities.set('gc://b1/r1', { entity_id: 'gc://b1/r1', decision: 'changes_requested' });
    render(<ReviewPill status="draft" latestReview="gc://b1/r1" />);
    expect(screen.getByText('Changes requested')).toBeTruthy();
    expect(screen.queryByText('Draft')).toBeNull();
  });
});
