import { beforeEach, describe, expect, it } from 'vitest';

import { cardModel, cardsOf, childrenOf, descendantsOf, progressOf, typeOf, type CardContext } from '../model';
import { shareIds } from '../board/lanes';
import { ATLAS, ME, NOW, PRIYA, boardFrom, item, reset, updated, withUpdate } from './fixtures';

const names: Record<string, string> = { [ME]: 'you', [PRIYA]: 'Priya', [ATLAS]: 'Atlas' };
const name = (id: string | null) => (id ? names[id] ?? 'someone' : 'no one');
const context: CardContext = { now: NOW, name, scope: null };

beforeEach(reset);

describe('the children index', () => {
  it('gives each item its children in board order, and none for an item with nothing under it', () => {
    const a = item(); const b = item({ parent_item: a.entity_id }); const c = item({ parent_item: a.entity_id }); const d = item();
    const board = boardFrom([d, c, b, a]);
    expect(childrenOf(board, a.entity_id).map((each) => each.number)).toEqual([2, 3]);
    expect(childrenOf(board, d.entity_id)).toEqual([]);
    expect(childrenOf(board, 'gc://b/nothing')).toEqual([]);
  });
  it('is the same answer as scanning every item, for descendants and progress too', () => {
    const items = [item(), item(), item(), item(), item(), item()];
    items[1] = { ...items[1], parent_item: items[0].entity_id }; items[2] = { ...items[2], parent_item: items[1].entity_id, done_at: '2026-12-14T00:00:00Z' };
    items[3] = { ...items[3], parent_item: items[1].entity_id }; items[4] = { ...items[4], parent_item: items[0].entity_id, done_at: '2026-12-14T00:00:00Z' };
    const board = boardFrom(items);
    for (const each of items) expect(childrenOf(board, each.entity_id)).toEqual(board.items.filter((other) => other.parent_item === each.entity_id));
    expect(descendantsOf(board, items[0].entity_id).map((each) => each.number)).toEqual([2, 3, 4, 5]);
    expect(progressOf(board, items[0].entity_id)).toEqual({ done: 2, total: 3 });
  });
  it('is built again for a new board, so a changed parent shows', () => {
    const a = item(); const b = item();
    expect(childrenOf(boardFrom([a, b]), a.entity_id)).toEqual([]);
    expect(childrenOf(boardFrom([a, updated(b, { parent_item: a.entity_id })]), a.entity_id)).toHaveLength(1);
  });
  it('stands in one object for a type the project no longer has', () => {
    const board = boardFrom([]);
    expect(typeOf(board, 'gone')).toBe(typeOf(board, 'gone'));
    expect(typeOf(board, 'gone').name).toBe('Gone');
  });
});

describe('a card model', () => {
  it('holds what the card says in words', () => {
    const blocker = item({ title: 'First' });
    const waiting = item({ title: 'Second', waits_for: [blocker.entity_id] });
    const board = boardFrom([blocker, waiting]);
    const model = cardModel(board, waiting, context);
    expect(model.label).toBe('BILL-2');
    expect(model.kind).toBe('blocked');
    expect(model.text).toBe('Waits for BILL-1');
    expect(model.aria).toBe('BILL-2, Second. Task. Waits for BILL-1.');
  });
  it('says "Not started" for a card with nothing to say, and names a done card’s age', () => {
    const plain = item({ title: 'Plain' });
    const done = item({ title: 'Done one', done_at: new Date(NOW - 3 * 60_000).toISOString() });
    const board = boardFrom([plain, done]);
    expect(cardModel(board, plain, context).aria).toBe('BILL-1, Plain. Task. Not started.');
    expect(cardModel(board, done, context).doneAgo).toBe('3m ago');
    expect(cardModel(board, plain, context).doneAgo).toBe('');
  });
  it('counts what is under a parent, and names the parent on a child unless the board is scoped to it', () => {
    const parent = item({ title: 'Parent' });
    const kid = item({ title: 'Kid', parent_item: parent.entity_id });
    const other = item({ title: 'Other kid', parent_item: parent.entity_id, done_at: '2026-12-14T00:00:00Z' });
    const board = boardFrom([parent, kid, other]);
    expect(cardModel(board, parent, context)).toMatchObject({ isParent: true, progressDone: 1, progressTotal: 2 });
    expect(cardModel(board, kid, context)).toMatchObject({ parentId: parent.entity_id, parentTitle: 'Parent', isParent: false, progressTotal: 0 });
    expect(cardModel(board, kid, { ...context, scope: parent.entity_id })).toMatchObject({ parentId: null, parentTitle: '' });
  });
});

describe('cardsOf keeps a card’s model while what it shows is the same', () => {
  const build = () => {
    const parent = item({ title: 'Parent' });
    const kid = item({ title: 'Kid', parent_item: parent.entity_id });
    const blocker = item({ title: 'Blocker' });
    const waiting = item({ title: 'Waiting', waits_for: [blocker.entity_id] });
    const bug = item({ title: 'Bug', type: 'bug', stage: 'fix', owned_by: PRIYA, agent: ATLAS });
    const lone = item({ title: 'Lone' });
    return { all: [parent, kid, blocker, waiting, bug, lone], parent, kid, blocker, waiting, bug, lone };
  };
  const changed = (before: Map<string, unknown>, after: Map<string, unknown>) => [...after.keys()].filter((id) => before.get(id) !== after.get(id)).sort();

  it('returns the very same models for the same board', () => {
    const { all } = build();
    const board = boardFrom(all);
    const first = cardsOf(board, board.items, context);
    expect(changed(first, cardsOf(board, board.items, context, first))).toEqual([]);
  });
  it('after an update of one item, a rebuilt board changes that card and no other', () => {
    const { all, lone } = build();
    const first = cardsOf(boardFrom(all), all, context);
    const next = withUpdate(all, lone.entity_id, { title: 'Lone, edited' });
    const second = cardsOf(boardFrom(next), next, context, first);
    expect(changed(first, second)).toEqual([lone.entity_id]);
    expect(second.get(lone.entity_id)!.item.title).toBe('Lone, edited');
  });
  it('a blocker that is finished changes its own card and the card that waited for it', () => {
    const { all, blocker, waiting } = build();
    const first = cardsOf(boardFrom(all), all, context);
    const next = withUpdate(all, blocker.entity_id, { done_at: '2026-12-15T09:59:00Z' });
    const second = cardsOf(boardFrom(next), next, context, first);
    expect(changed(first, second)).toEqual([blocker.entity_id, waiting.entity_id].sort());
    expect(first.get(waiting.entity_id)!.text).toBe('Waits for BILL-3');
    expect(second.get(waiting.entity_id)).toMatchObject({ kind: 'todo', text: '' });
  });
  it('a finished child changes the child and its parent’s progress', () => {
    const { all, parent, kid } = build();
    const first = cardsOf(boardFrom(all), all, context);
    const next = withUpdate(all, kid.entity_id, { done_at: '2026-12-15T09:59:00Z' });
    const second = cardsOf(boardFrom(next), next, context, first);
    expect(changed(first, second)).toEqual([parent.entity_id, kid.entity_id].sort());
    expect(second.get(parent.entity_id)).toMatchObject({ progressDone: 1, progressTotal: 1 });
  });
  it('a renamed parent changes the parent and what its children say about it', () => {
    const { all, parent, kid } = build();
    const first = cardsOf(boardFrom(all), all, context);
    const next = withUpdate(all, parent.entity_id, { title: 'Parent, renamed' });
    const second = cardsOf(boardFrom(next), next, context, first);
    expect(changed(first, second)).toEqual([parent.entity_id, kid.entity_id].sort());
    expect(second.get(kid.entity_id)!.parentTitle).toBe('Parent, renamed');
  });
  it('a person’s new name changes the cards that say it, and only those', () => {
    const { all, bug } = build();
    const board = boardFrom(all);
    const first = cardsOf(board, all, context);
    const renamed = (id: string | null) => (id === PRIYA ? 'Pri' : name(id));
    const second = cardsOf(board, all, { ...context, name: renamed }, first);
    // The agent does the Fix stage; Priya is the owner, so her name is not in the line; Atlas’s is.
    expect(first.get(bug.entity_id)!.text).toBe('Fix · Atlas is doing it');
    expect(changed(first, second)).toEqual([]);
    const second2 = cardsOf(board, all, { ...context, name: (id) => (id === ATLAS ? 'Atlas 2' : name(id)) }, first);
    expect(changed(first, second2)).toEqual([bug.entity_id]);
  });
  it('a later clock changes only the cards whose words depend on it', () => {
    const { all, lone } = build();
    const done = item({ title: 'Done', done_at: new Date(NOW - 10 * 60_000).toISOString() });
    const items = [...all, done];
    const board = boardFrom(items);
    const first = cardsOf(board, items, context);
    const second = cardsOf(board, items, { ...context, now: NOW + 20_000 }, first);
    expect(changed(first, second)).toEqual([]);
    const third = cardsOf(board, items, { ...context, now: NOW + 5 * 60_000 }, first);
    expect(changed(first, third)).toEqual([done.entity_id]);
    expect(third.get(done.entity_id)!.doneAgo).toBe('15m ago');
    expect(third.get(lone.entity_id)).toBe(first.get(lone.entity_id));
  });
  it('a project that arrives again as a new object with the same horizons changes no card', () => {
    const { all } = build();
    const board = boardFrom(all);
    const first = cardsOf(board, all, context);
    const again = { ...board, project: { ...board.project, horizons: board.project.horizons.map((each) => ({ ...each })) } };
    expect(changed(first, cardsOf(again, all, context, first))).toEqual([]);
    const renamed = { ...board, project: { ...board.project, horizons: board.project.horizons.map((each) => (each.id === 'now' ? { ...each, name: 'Doing' } : each)) } };
    expect(changed(first, cardsOf(renamed, all, context, first))).toHaveLength(all.length);
  });
  it('a type edit changes the cards of that type; a project edit changes every card', () => {
    const { all, bug } = build();
    const board = boardFrom(all);
    const first = cardsOf(board, all, context);
    const renamedProject = { ...board, project: { ...board.project, prefix: 'BIL', horizons: [...board.project.horizons] } };
    const second = cardsOf(renamedProject, all, context, first);
    expect(changed(first, second)).toHaveLength(all.length);
    expect(second.get(bug.entity_id)!.label).toBe('BIL-5');
  });
});

describe('shareIds', () => {
  const ids = (now: string[], next: string[]) => ({ now, next });
  it('keeps the previous arrays, and the previous object, when no lane changed', () => {
    const before = ids(['a', 'b'], ['c']);
    expect(shareIds(before, ids(['a', 'b'], ['c']))).toBe(before);
  });
  it('keeps the arrays of the lanes that did not change, and takes the new ones for those that did', () => {
    const before = ids(['a', 'b'], ['c']);
    const after = shareIds(before, ids(['a', 'b'], ['c', 'd']));
    expect(after).not.toBe(before);
    expect(after.now).toBe(before.now);
    expect(after.next).toEqual(['c', 'd']);
  });
  it('a reorder is a change', () => {
    const before = ids(['a', 'b'], []);
    expect(shareIds(before, ids(['b', 'a'], [])).now).toEqual(['b', 'a']);
  });
  it('a lane that appears or goes is a change', () => {
    const before = ids(['a'], []);
    expect(shareIds(before, { now: ['a'] })).not.toBe(before);
    expect(shareIds(before, { now: ['a'], next: [], later: [] })).not.toBe(before);
  });
  it('takes the first value as it is', () => {
    const first = ids(['a'], []);
    expect(shareIds(undefined, first)).toBe(first);
  });
});
