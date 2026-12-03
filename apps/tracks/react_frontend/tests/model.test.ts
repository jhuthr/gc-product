import { describe, expect, it } from 'vitest';

import {
  ago, buildInbox, flatOrder, humanize, initials, isEntityId, isHttpsUrl, isInside, layoutBoard, linkKind, matchesText, offered,
  outlineRows, pathOf, plural, prettyUrl, projectIdOf, reviewStatus, slugify, suggestedTypes, tintOf, usable,
  type ArtifactEntity, type ReviewEntity, type StatusEntity, type WorkItemEntity, type WorkItemTypeEntity,
} from '../model';

const P = 'gc://b1/project';
const id = (name: string) => `gc://b1/${name}`;

function item(name: string, parent: string | null, position: number, more: Partial<WorkItemEntity> = {}): WorkItemEntity {
  return {
    entity_id: id(name), parent_id: parent ? (parent === 'P' ? P : id(parent)) : null, sibling_position: position, title: name,
    type: 'task', status: 'not_started', ...more,
  } as unknown as WorkItemEntity;
}

// checkout > (guest, cards > chip), accounts; siblings given out of order on purpose.
const ITEMS = [
  item('accounts', 'P', 2, { type: 'epic', status: 'done' }),
  item('cards', 'checkout', 2, { status: 'blocked' }),
  item('checkout', 'P', 1, { type: 'epic', status: 'started' }),
  item('chip', 'cards', 1, { status: 'retired' }),
  item('guest', 'checkout', 1, { status: 'started' }),
];
const titles = (rows: { title: string }[]) => rows.map((row) => row.title);

describe('entities a view can show', () => {
  it('leaves out the missing, the deleted and the forbidden', () => {
    expect(usable(null)).toBe(false);
    expect(usable({ entity_id: 'a', deleted: true } as never)).toBe(false);
    expect(usable({ entity_id: 'a', forbidden: true } as never)).toBe(false);
    expect(usable({ entity_id: 'a' } as never)).toBe(true);
  });
});

describe('types and statuses', () => {
  const slugged = (slug: string, position: number, name = slug) => ({ entity_id: `${name}-${slug}`, slug, name, sibling_position: position }) as never;

  it('lists the built-in ones in order, then the project’s own', () => {
    const listed = offered<StatusEntity>([slugged('done', 2), slugged('started', 1)], [slugged('qa', 1)]);
    expect(listed.map((s) => s.slug)).toEqual(['started', 'done', 'qa']);
  });

  it('puts a project’s own entry in place of the built-in one of the same slug', () => {
    const listed = offered<StatusEntity>([slugged('started', 1), slugged('done', 2)], [slugged('started', 5, 'Doing')]);
    expect(listed.map((s) => s.name)).toEqual(['Doing', 'done']);
  });

  it('reads a slug that no longer resolves as words', () => {
    expect(humanize('in_review')).toBe('In review');
    expect(humanize('')).toBe('Unknown');
  });

  it('suggests the next level down for a new child, else the same level', () => {
    const type = (slug: string, level: number) => ({ slug, level }) as WorkItemTypeEntity;
    const types = [type('epic', 0), type('story', 1), type('bug', 1), type('task', 2)];
    expect(suggestedTypes(types, null).map((t) => t.slug)).toEqual(['story', 'bug']);
    expect(suggestedTypes(types, types[1]).map((t) => t.slug)).toEqual(['task']);
    expect(suggestedTypes(types, types[3]).map((t) => t.slug)).toEqual(['task']);
    expect(suggestedTypes([], null)).toEqual([]);
  });

  it('makes a slug the server accepts from a name', () => {
    expect(slugify('In QA review!')).toBe('in_qa_review');
    expect(slugify('2nd pass')).toBe('nd_pass');
    expect(slugify('Été')).toBe('e_te');
    expect(slugify('x'.repeat(50))).toHaveLength(32);
    expect(slugify('!!!')).toBe('');
  });
});

describe('review status', () => {
  it('is a draft with no review or with changes requested', () => {
    expect(reviewStatus(null)).toBe('draft');
    expect(reviewStatus({ decision: 'changes_requested' })).toBe('draft');
    expect(reviewStatus({ decision: null })).toBe('in_review');
    expect(reviewStatus({ decision: 'approved' })).toBe('approved');
  });
});

describe('the review inbox', () => {
  const NOW = Date.parse('2026-06-10T12:00:00Z');
  const ME = id('me');
  const OTHER = id('other');
  const artifact = (name: string, latest: string | null): ArtifactEntity => ({ entity_id: id(name), title: name, latest_review: latest ? id(latest) : null }) as ArtifactEntity;
  const review = (name: string, on: string, more: Partial<ReviewEntity>): ReviewEntity => ({
    entity_id: id(name), parent_id: id(on), reviewer: OTHER, requested_by: OTHER, requested_at: '2026-06-09T00:00:00Z',
    decision: null, decided_by: null, decided_at: null, note: '', ...more,
  }) as ReviewEntity;
  const inbox = (reviews: ReviewEntity[], artifacts: ArtifactEntity[]) => {
    const built = buildInbox(reviews, new Map(artifacts.map((a) => [a.entity_id, a])), ME, NOW);
    const names = (rows: { review: ReviewEntity }[]) => rows.map(({ review: r }) => r.entity_id.split('/').pop());
    return { needs: names(built.needsMyReview), waiting: names(built.waitingOnOthers), decided: names(built.recentlyDecided) };
  };

  it('lists open reviews asking me, oldest request first', () => {
    const built = inbox(
      [review('r2', 'a2', { reviewer: ME, requested_at: '2026-06-09T00:00:00Z' }), review('r1', 'a1', { reviewer: ME, requested_at: '2026-06-01T00:00:00Z' })],
      [artifact('a1', 'r1'), artifact('a2', 'r2')],
    );
    expect(built).toEqual({ needs: ['r1', 'r2'], waiting: [], decided: [] });
  });

  it('lists my open requests and the changes I asked for as waiting on others', () => {
    const built = inbox(
      [review('r1', 'a1', { requested_by: ME }),
        review('r2', 'a2', { reviewer: ME, decision: 'changes_requested', decided_by: ME, decided_at: '2026-06-09T10:00:00Z' })],
      [artifact('a1', 'r1'), artifact('a2', 'r2')],
    );
    expect(built.waiting).toEqual(['r1', 'r2']);
    expect(built.decided).toEqual([]);
  });

  it('shows a review I asked of myself once, where I act on it', () => {
    const built = inbox([review('r1', 'a1', { reviewer: ME, requested_by: ME })], [artifact('a1', 'r1')]);
    expect(built).toEqual({ needs: ['r1'], waiting: [], decided: [] });
  });

  it('drops a review its artifact no longer names from the two open lists', () => {
    const built = inbox(
      [review('old', 'a1', { reviewer: ME }), review('new', 'a1', { reviewer: OTHER, requested_by: OTHER })],
      [artifact('a1', 'new')],
    );
    expect(built.needs).toEqual([]);
  });

  it('keeps decisions of the last seven days, newest first, and each review once', () => {
    const approved = review('r1', 'a1', { decision: 'approved', decided_by: OTHER, decided_at: '2026-06-09T00:00:00Z' });
    const built = inbox(
      [approved, approved,
        review('r2', 'a2', { decision: 'approved', decided_by: OTHER, decided_at: '2026-06-10T00:00:00Z' }),
        review('r3', 'a3', { decision: 'approved', decided_by: OTHER, decided_at: '2026-05-01T00:00:00Z' })],
      [artifact('a1', 'r1'), artifact('a2', 'r2'), artifact('a3', 'r3')],
    );
    expect(built.decided).toEqual(['r2', 'r1']);
  });

  it('lists an artifact once: a decision a later review replaced is not recently decided', () => {
    const before = review('r1', 'a1', { decision: 'approved', decided_by: OTHER, decided_at: '2026-06-09T00:00:00Z' });
    const reopened = inbox([before, review('r2', 'a1', { reviewer: ME, requested_by: OTHER })], [artifact('a1', 'r2')]);
    expect(reopened.decided).toEqual([]);
    expect(reopened.needs).toEqual(['r2']);

    const decidedAgain = inbox(
      [before, review('r2', 'a1', { decision: 'changes_requested', decided_by: OTHER, decided_at: '2026-06-10T00:00:00Z' })],
      [artifact('a1', 'r2')],
    );
    expect(decidedAgain.decided).toEqual(['r2']);

    // Changes I asked for wait on the author: that is where they are listed, and nowhere else.
    const mine = inbox(
      [review('r3', 'a1', { reviewer: ME, decision: 'changes_requested', decided_by: ME, decided_at: '2026-06-10T00:00:00Z' })],
      [artifact('a1', 'r3')],
    );
    expect(mine).toEqual({ needs: [], waiting: ['r3'], decided: [] });
  });

  it('leaves out a review whose artifact cannot be read', () => {
    expect(inbox([review('r1', 'gone', { reviewer: ME })], []).needs).toEqual([]);
  });
});

describe('the outline', () => {
  it('shows the top level in sibling order with counts when nothing is expanded', () => {
    const rows = outlineRows(ITEMS, P, new Set());
    expect(rows.map((row) => [row.item.title, row.depth, row.childCount, row.descendantCount]))
      .toEqual([['checkout', 0, 2, 3], ['accounts', 0, 0, 0]]);
  });

  it('shows the children of what is expanded, depth first', () => {
    const rows = outlineRows(ITEMS, P, new Set([id('checkout'), id('cards')]));
    expect(rows.map((row) => `${row.depth}:${row.item.title}`)).toEqual(['0:checkout', '1:guest', '1:cards', '2:chip', '0:accounts']);
  });

  it('shows what matches a filter with its ancestors, whatever is expanded', () => {
    const rows = outlineRows(ITEMS, P, new Set(), (it) => it.title === 'chip');
    expect(rows.map((row) => row.item.title)).toEqual(['checkout', 'cards', 'chip']);
  });

  it('can start at an item, for its children', () => {
    expect(outlineRows(ITEMS, id('checkout'), new Set()).map((row) => row.item.title)).toEqual(['guest', 'cards']);
  });

  it('puts every item in outline order', () => {
    expect(titles(flatOrder(ITEMS))).toEqual(['checkout', 'guest', 'cards', 'chip', 'accounts']);
  });

  it('knows an item’s path and what is inside it', () => {
    const byId = new Map(ITEMS.map((it) => [it.entity_id, it]));
    expect(titles(pathOf(byId.get(id('chip'))!, byId))).toEqual(['checkout', 'cards']);
    expect(isInside(id('chip'), id('checkout'), byId)).toBe(true);
    expect(isInside(id('checkout'), id('checkout'), byId)).toBe(true);
    expect(isInside(id('accounts'), id('checkout'), byId)).toBe(false);
    expect(isInside(id('checkout'), id('chip'), byId)).toBe(false);
  });

  it('finds the project among an entity’s ancestors', () => {
    const entity = { ancestor_ids: [id('root'), P, id('checkout')] } as never;
    expect(projectIdOf(entity, (at) => at === P)).toBe(P);
    expect(projectIdOf(entity, () => false)).toBeNull();
    expect(projectIdOf(null, () => true)).toBeNull();
  });
});

describe('a board', () => {
  const status = (slug: string, name: string) => ({ entity_id: id(slug), slug, name }) as StatusEntity;
  const STATUSES = [status('not_started', 'Not started'), status('started', 'Started'), status('blocked', 'Blocked'), status('done', 'Done')];

  it('puts its items in their status columns, in outline order', () => {
    const { columns } = layoutBoard({ types: [], statuses: ['not_started', 'started', 'done'] }, ITEMS, STATUSES);
    expect(columns.map((column) => [column.name, titles(column.cards)]))
      .toEqual([['Not started', []], ['Started', ['checkout', 'guest']], ['Done', ['accounts']]]);
  });

  it('says which statuses it leaves out that hold items, and how many', () => {
    const { leftOut } = layoutBoard({ types: [], statuses: ['started', 'done'] }, ITEMS, STATUSES);
    expect(leftOut.map(({ status: s, count }) => [s.slug, count])).toEqual([['blocked', 1]]);
  });

  it('counts items whose status no longer exists', () => {
    expect(layoutBoard({ types: [], statuses: ['started'] }, ITEMS, STATUSES).unknown).toBe(1);
  });

  it('keeps a column for a removed status it still names', () => {
    const { columns, unknown } = layoutBoard({ types: [], statuses: ['retired'] }, ITEMS, STATUSES);
    expect(columns[0]).toMatchObject({ name: 'Retired', known: false });
    expect(titles(columns[0].cards)).toEqual(['chip']);
    expect(unknown).toBe(0);
  });

  it('shows only its types, and counts only those as left out', () => {
    const { columns, leftOut, unknown } = layoutBoard({ types: ['epic'], statuses: ['started'] }, ITEMS, STATUSES);
    expect(titles(columns[0].cards)).toEqual(['checkout']);
    expect(leftOut.map(({ status: s }) => s.slug)).toEqual(['done']);
    expect(unknown).toBe(0);
  });

  it('filters cards without changing what is left out', () => {
    const { columns, leftOut } = layoutBoard({ types: [], statuses: ['started'] }, ITEMS, STATUSES, (it) => it.title === 'guest');
    expect(titles(columns[0].cards)).toEqual(['guest']);
    expect(leftOut).toHaveLength(2);
  });
});

describe('links', () => {
  it('tells an entity here from one elsewhere and from a URL', () => {
    expect(linkKind('gc://b1/doc', P)).toBe('entity');
    expect(linkKind('gc://b2/doc', P)).toBe('remote');
    expect(linkKind('https://example.com/pull/1', P)).toBe('url');
    expect(linkKind('gc://b2/doc', null)).toBe('entity');
  });

  it('accepts only https URLs and whole entity ids', () => {
    expect(isHttpsUrl('https://example.com/a?b=1')).toBe(true);
    expect(isHttpsUrl('https://localhost:3000/x')).toBe(true);
    expect(isHttpsUrl('http://example.com')).toBe(false);
    expect(isHttpsUrl('https://example.com/a b')).toBe(false);
    expect(isHttpsUrl('javascript:alert(1)')).toBe(false);
    expect(isEntityId(' gc://b1/doc ')).toBe(true);
    expect(isEntityId('see gc://b1/doc')).toBe(false);
  });

  it('shows a URL as host and path', () => {
    expect(prettyUrl('https://example.com/org/repo/pull/12/')).toBe('example.com/org/repo/pull/12');
    expect(prettyUrl('not a url')).toBe('not a url');
  });
});

describe('time, people and words', () => {
  const NOW = Date.parse('2026-06-10T12:00:00Z');

  it('says how long ago in the fewest words', () => {
    expect(ago('2026-06-10T11:59:40Z', NOW)).toBe('just now');
    expect(ago('2026-06-10T11:55:00Z', NOW)).toBe('5m ago');
    expect(ago('2026-06-10T09:00:00Z', NOW)).toBe('3h ago');
    expect(ago('2026-06-08T12:00:00Z', NOW)).toBe('2d ago');
    expect(ago('2026-05-01T12:00:00Z', NOW)).toMatch(/May/);
    expect(ago('2025-05-01T12:00:00Z', NOW)).toMatch(/2025/);
    expect(ago('2026-06-10T13:00:00Z', NOW)).toBe('just now');
    expect(ago(null, NOW)).toBe('');
  });

  it('makes initials from a name or an email', () => {
    expect(initials('Ada Lovelace')).toBe('AL');
    expect(initials('ada.lovelace@example.com')).toBe('AL');
    expect(initials('ada')).toBe('A');
    expect(initials('')).toBe('?');
  });

  it('gives a person the same tint every time, never none', () => {
    expect(tintOf(id('me'))).toBe(tintOf(id('me')));
    for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g']) expect(tintOf(id(name))).not.toBe('none');
  });

  it('counts in words', () => {
    expect(plural(1, 'item')).toBe('1 item');
    expect(plural(0, 'item')).toBe('0 items');
    expect(plural(2, 'child', 'children')).toBe('2 children');
  });

  it('matches a filter when every word is in the title', () => {
    expect(matchesText('Guest checkout flow', 'CHECK guest')).toBe(true);
    expect(matchesText('Guest checkout flow', 'guest cards')).toBe(false);
    expect(matchesText('Anything', '  ')).toBe(true);
  });
});
