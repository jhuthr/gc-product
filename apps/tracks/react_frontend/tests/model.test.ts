import { describe, expect, it } from 'vitest';

import {
  DONE, ancestorsOf, stageSentence, withArticle, blocking, boardOf, descendantsOf, doerOf, isLink, keyFrom, labelOf, reviewed, layout, layoutOf, matches, tabId, tabName, openCount, parentTree, progressOf, sameFilter, slugify,
  stageLabel, stateOf, stateText,
  type Board, type ProjectEntity, type StageDef, type WorkItemEntity, type WorkItemTypeEntity,
} from '../model';
import { idFromLink } from '../model';

const NOW = Date.parse('2026-12-15T10:00:00Z');
const ME = 'gc://b/me';
const PRIYA = 'gc://b/priya';
const ATLAS = 'gc://b/atlas';

const stage = (id: string, patch: Partial<StageDef> = {}): StageDef => ({ id, name: id[0].toUpperCase() + id.slice(1), kind: 'work', doer: 'agent', hands_over: null, ...patch });
const review = (id: string) => stage(id, { kind: 'review', doer: 'owner' });
const CODE = [stage('plan', { hands_over: 'document' }), review('check'), stage('implement'), stage('pr', { hands_over: 'pull_request' }), review('approve')];
const project = { entity_id: 'gc://b/p', prefix: 'BILL', horizons: [{ id: 'now', name: 'Now' }, { id: 'next', name: 'Next' }, { id: 'later', name: 'Later' }] } as ProjectEntity;
const type = (slug: string, stages: StageDef[], position: number): WorkItemTypeEntity =>
  ({ entity_id: `gc://b/t${slug}`, slug, name: slug, icon: '', color: 'none', stages, start_in: stages.length ? 'now' : null, sibling_position: position }) as WorkItemTypeEntity;

let n = 0;
function item(patch: Partial<WorkItemEntity> = {}): WorkItemEntity {
  n += 1;
  return {
    entity_id: `gc://b/i${n}`, number: n, title: `Item ${n}`, description: '', type: 'code', parent_item: null, horizon: 'now', owned_by: ME, agent: ATLAS,
    labels: [], waits_for: [], start_in: 'now', not_before: null, stage: null, run: null, opened_at: null, done_at: null, version: 1,
    sibling_position: n, ...patch,
  } as WorkItemEntity;
}
const board = (items: WorkItemEntity[], me: string | null = ME): Board => boardOf(project, items, [type('code', CODE, 2), type('task', [], 1)], me);
const name = (id: string | null) => (id === ME ? 'you' : id === ATLAS ? 'Atlas' : id === PRIYA ? 'Priya' : 'someone');
const text = (b: Board, it: WorkItemEntity) => stateText(b, it, stateOf(b, it, NOW), name, NOW);

describe('what a card says', () => {
  it('says nothing for an item that has not started and that nothing holds', () => {
    const it0 = item({ horizon: 'later' });
    expect(stateOf(board([it0]), it0, NOW).kind).toBe('todo');
    expect(text(board([it0]), it0)).toBe('');
  });

  it('names the open items it waits for, and stops once they are done', () => {
    const first = item(); const second = item();
    const waiting = item({ waits_for: [first.entity_id, second.entity_id] });
    expect(text(board([first, second, waiting]), waiting)).toBe(`Waits for ${labelOf(project, first)} +1`);
    const done = { ...first, done_at: '2026-12-14T10:00:00Z' };
    expect(text(board([done, second, waiting]), waiting)).toBe(`Waits for ${labelOf(project, second)}`);
  });

  it('says when a held item starts, and that a hand-started item in the first horizon is ready', () => {
    const held = item({ not_before: '2026-12-16T09:00:00Z' });
    expect(stateOf(board([held]), held, NOW).kind).toBe('scheduled');
    const byHand = item({ start_in: null });
    expect(stateOf(board([byHand]), byHand, NOW)).toMatchObject({ kind: 'ready', mine: true });
    const elsewhere = item({ start_in: null, horizon: 'next' });
    expect(stateOf(board([elsewhere]), elsewhere, NOW).kind).toBe('todo');
  });

  it('reads the stage and whose move it is', () => {
    const working = item({ stage: 'implement' });
    expect(text(board([working]), working)).toBe('Implement · Atlas is doing it');
    const inReview = item({ stage: 'check' });
    expect(stateOf(board([inReview]), inReview, NOW)).toMatchObject({ kind: 'review', mine: true, at: 1 });
    expect(text(board([inReview]), inReview)).toBe('Check · yours to review');
    const theirs = item({ stage: 'approve', owned_by: PRIYA });
    expect(text(board([theirs]), theirs)).toBe('Approve · Priya to review');
  });

  it('gives a work stage to the owner when the item has no agent; the review after it is the same', () => {
    const alone = item({ agent: null, stage: 'plan' });
    expect(doerOf(alone, CODE[0])).toBe(ME);
    expect(text(board([alone]), alone)).toBe('Plan · no agent assigned');
    const byOwner = item({ agent: null, stage: 'plan', type: 'mine' });
    const own = boardOf(project, [byOwner], [type('mine', [stage('plan', { doer: 'owner' })], 1)], ME);
    expect(text(own, byOwner)).toBe('Plan · yours to do');
    expect(reviewed(CODE, 1)).toBe(CODE[0]);
    expect(reviewed(CODE, 4)).toBe(CODE[3]);
    expect(reviewed(CODE, 0)).toBeNull();
  });

  it('takes any text as what is handed over, and links only what is a web address', () => {
    expect(isLink('https://github.com/acme/billing/pull/4')).toBe(true);
    expect(isLink('PR #4')).toBe(false);
  });

  it('is done whatever stage it kept', () => {
    const done = item({ stage: 'implement', done_at: '2026-12-14T10:00:00Z' });
    expect(stateOf(board([done]), done, NOW).kind).toBe('done');
  });
});

describe('the board', () => {
  it('puts each item in its horizon in the project order, and done items under done, newest first', () => {
    const a = item({ sibling_position: 3 }); const b = item({ sibling_position: 1 }); const c = item({ horizon: 'next' });
    const old = item({ done_at: '2026-12-10T10:00:00Z' }); const recent = item({ done_at: '2026-12-14T10:00:00Z' });
    const lanes = layout(board([a, b, c, old, recent]), {}, '', NOW);
    expect(lanes.now.map((i) => i.entity_id)).toEqual([b.entity_id, a.entity_id]);
    expect(lanes.next).toEqual([c]);
    expect(lanes[DONE].map((i) => i.entity_id)).toEqual([recent.entity_id, old.entity_id]);
  });

  it('shows an item whose horizon was removed in the last one', () => {
    const lost = item({ horizon: 'gone' });
    expect(layout(board([lost]), {}, '', NOW).later).toEqual([lost]);
  });

  it('filters by type, owner (me is whoever looks), agent, label, state and text', () => {
    const mine = item({ labels: ['billing'], stage: 'check' });
    const hers = item({ owned_by: PRIYA, agent: null, type: 'task' });
    const b = board([mine, hers]);
    const shown = (f: Parameters<typeof matches>[2], q = '') => [mine, hers].filter((i) => matches(b, i, f, q, NOW));
    expect(shown({ types: ['task'] })).toEqual([hers]);
    expect(shown({ owners: ['me'] })).toEqual([mine]);
    expect(shown({ owners: [PRIYA] })).toEqual([hers]);
    expect(shown({ agents: ['none'] })).toEqual([hers]);
    expect(shown({ labels: ['billing'] })).toEqual([mine]);
    expect(shown({ states: ['in_review'] })).toEqual([mine]);
    expect(shown({}, `bill-${mine.number}`)).toEqual([mine]);
    expect(openCount(b, { owners: ['me'], states: ['in_review'] }, NOW)).toBe(1);
    expect(openCount(board([mine, hers], PRIYA), { owners: ['me'] }, NOW)).toBe(1);
  });

  it('scopes to everything under an item, at any depth', () => {
    const epic = item({ type: 'task' }); const feature = item({ parent_item: epic.entity_id, type: 'task' });
    const leaf = item({ parent_item: feature.entity_id }); const done = item({ parent_item: feature.entity_id, done_at: '2026-12-14T10:00:00Z' });
    const other = item();
    const b = board([epic, feature, leaf, done, other]);
    expect(descendantsOf(b, epic.entity_id).map((i) => i.entity_id).sort()).toEqual([feature, leaf, done].map((i) => i.entity_id).sort());
    expect(ancestorsOf(b, leaf.entity_id)).toEqual([epic, feature]);
    expect(parentTree(b).map((row) => [row.item.entity_id, row.depth])).toEqual([[epic.entity_id, 0], [feature.entity_id, 1]]);
    expect(progressOf(b, epic.entity_id)).toEqual({ done: 1, total: 2 });
    expect(layout(b, { scope: epic.entity_id }, '', NOW).now.map((i) => i.entity_id)).toEqual([feature.entity_id, leaf.entity_id]);
    expect(blocking(board([other, item({ waits_for: [other.entity_id] })]), other.entity_id)).toHaveLength(1);
  });

  it('does not loop on a parent cycle', () => {
    const a = item(); const b = item({ parent_item: a.entity_id });
    const looped = { ...a, parent_item: b.entity_id };
    expect(descendantsOf(board([looped, b]), looped.entity_id)).toEqual([b]);
  });
});

describe('filters and slugs', () => {
  it('treats an absent part and an empty one as the same filter', () => {
    expect(sameFilter({ types: [] }, {})).toBe(true);
    expect(sameFilter({ owners: ['me'], scope: null }, { owners: ['me'] })).toBe(true);
    expect(sameFilter({ owners: ['me'] }, { owners: [PRIYA] })).toBe(false);
  });

  it('makes a slug the backend accepts, unique among the taken ones', () => {
    expect(slugify('New type')).toBe('new_type');
    expect(slugify('New type', ['new_type'])).toBe('new_type_2');
    expect(slugify('2 fast')).toMatch(/^[a-z][a-z0-9_]*$/);
  });
});

describe('a stage in words', () => {
  const FIX = [stage('fix', { hands_over: 'pull_request' }), review('review'), stage('ship', { doer: 'owner' })];
  const withArtifacts = { ...project, artifacts: [{ id: 'pull_request', name: 'Pull request', form: 'text', entity_type: null }] } as ProjectEntity;
  const on = (it: WorkItemEntity, me: string | null = ME) => boardOf(withArtifacts, [it], [type('code', FIX, 1)], me);
  const say = (it: WorkItemEntity, index: number, now = true, me: string | null = ME) => stageSentence(on(it, me), it, FIX, index, name, now);

  it('names the agent doing a work stage, and what it hands over', () => {
    const it0 = item({ owned_by: PRIYA, agent: ATLAS });
    expect(say(it0, 0)).toBe('Atlas is doing Fix · hands over a Pull request');
    expect(say(it0, 0, false)).toBe('Atlas will do Fix · hands over a Pull request');
  });

  it('says a stage is waiting for an agent when the item has none, never a blank name', () => {
    const it0 = item({ owned_by: PRIYA, agent: null });
    expect(say(it0, 0)).toBe('Fix: waiting for an agent (no agent assigned) · hands over a Pull request');
    expect(say(it0, 0, false)).toBe('Fix: needs an agent (no agent assigned) · hands over a Pull request');
  });

  it('names the owner for a stage the owner does, and for a review', () => {
    const theirs = item({ owned_by: PRIYA, agent: ATLAS });
    expect(say(theirs, 2)).toBe('Priya is doing Ship');
    expect(say(theirs, 1)).toBe('Priya reviews the Pull request from Fix');
    expect(say(theirs, 1, false)).toBe('Priya will review the Pull request from Fix');
    const mine = item({ owned_by: ME, agent: ATLAS });
    expect(say(mine, 2)).toBe('You are doing Ship');
    expect(say(mine, 1)).toBe('You review the Pull request from Fix');
  });

  it('falls back to "Someone" when a name is not known yet', () => {
    const it0 = item({ owned_by: 'gc://b/unknown', agent: ATLAS });
    expect(stageSentence(on(it0), it0, FIX, 1, () => '', true)).toBe('Someone reviews the Pull request from Fix');
  });

  it('puts "an" before a vowel', () => {
    expect(withArticle('Estimate')).toBe('an Estimate');
    expect(withArticle('Document')).toBe('a Document');
  });
});

describe('how a type lays its items out', () => {
  const kinds = (given: ReturnType<typeof layoutOf>) => given.tabs.map((each) => tabId(each));

  it('derives the tabs from the stages and what the type makes, when nothing is saved', () => {
    const derived = layoutOf({ stages: CODE, attaches: ['sandbox'], layout: {} });
    expect(kinds(derived)).toEqual(['stages', 'overview', 'agent', 'artifacts', 'sandbox']);
    expect(derived.sections).toEqual(['description', 'items', 'comments']);
  });

  it('gives a type with no stages just the overview', () => {
    expect(kinds(layoutOf({ stages: [], attaches: [], layout: {} }))).toEqual(['overview']);
  });

  it('keeps a saved layout: its order, its names, and a linked tab per key', () => {
    const saved = layoutOf({ stages: CODE, attaches: [], layout: {
      tabs: [{ kind: 'linked', name: 'Design doc', key: 'design_doc', accepts: 'stacks.Document' }, { kind: 'overview', name: '' }, { kind: 'agent', name: '' }],
      sections: ['comments', 'description'],
    } });
    expect(kinds(saved)).toEqual(['linked:design_doc', 'overview', 'agent']);
    expect(tabName(saved.tabs[0])).toBe('Design doc');
    expect(saved.sections).toEqual(['comments', 'description']);
  });

  it('never loses the overview, and drops tabs it does not know, linked tabs without a key and repeats', () => {
    const odd = layoutOf({ stages: CODE, attaches: [], layout: { tabs: [
      { kind: 'agent', name: '' }, { kind: 'gone' as never, name: '' }, { kind: 'linked', name: 'No key' }, { kind: 'agent', name: 'Again' },
      { kind: 'linked', name: 'Spec', key: 'spec' }, { kind: 'linked', name: 'Spec again', key: 'spec' },
    ] } });
    expect(kinds(odd)).toEqual(['overview', 'agent', 'linked:spec']);
  });

  it('reads a layout saved with the old artifacts tab as today\'s', () => {
    const old = layoutOf({ stages: CODE, attaches: [], layout: { tabs: [{ kind: 'stages', name: '' }, { kind: 'overview', name: '' }, { kind: 'handed' as never, name: 'Handed over' }] } });
    expect(old.tabs).toEqual([{ kind: 'stages', name: '' }, { kind: 'overview', name: '' }, { kind: 'artifacts', name: '' }]);
  });

  it('names a tab by what it shows when it has no name of its own', () => {
    expect(tabName({ kind: 'artifacts', name: ' ' })).toBe('Artifacts');
    expect(tabName({ kind: 'linked', name: '', key: 'x', accepts: 'diagrams.Diagram' })).toBe('Diagram');
    expect(tabName({ kind: 'linked', name: '', key: 'x', accepts: null })).toBe('Anything');
  });

  it('makes a key for a new linked tab from its name, unlike the keys taken', () => {
    expect(keyFrom('Design doc', [])).toBe('design_doc');
    expect(keyFrom('Design doc', ['design_doc'])).toBe('design_doc_2');
    expect(keyFrom('', [])).toBe('link');
  });

  it('reads a pasted entity address or page address as an entity id', () => {
    expect(idFromLink('gc://abc123/xyz789')).toBe('gc://abc123/xyz789');
    expect(idFromLink('http://localhost:3042/e/abc123/xyz789')).toBe('gc://abc123/xyz789');
    expect(idFromLink('https://gc.example.com/e/abc123/xyz789/?tab=1')).toBe('gc://abc123/xyz789');
    expect(idFromLink('design doc')).toBeNull();
  });
});

describe('stageLabel', () => {
  const types = [type('code', CODE, 0)];
  const item = (patch: Partial<WorkItemEntity>) => ({ type: 'code', stage: null, done_at: null, ...patch });
  it('names the stage from the item’s type, says Done when it is done, and nothing before its first stage', () => {
    expect(stageLabel(types, item({ stage: 'check' }))).toBe('Check');
    expect(stageLabel(types, item({ stage: 'approve', done_at: '2026-12-01T00:00:00Z' }))).toBe('Done');
    expect(stageLabel(types, item({}))).toBeNull();
    expect(stageLabel([], item({ stage: 'check' }))).toBeNull();
  });
});
