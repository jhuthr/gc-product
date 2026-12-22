// Where an item is and whose move it is, read from its stage and its run, and how that is said in words.

import { artifactOf, blockersOf, labelOf, soonest, typeOf, type Board, type TypeLike } from './board';
import { type StageDef, type StateGroup, type WorkItemEntity, type WorkItemTypeEntity } from './entities';
import { capitalName, momentText, orSomeone } from './format';

const stageIndex = (type: TypeLike, stage: string | null): number => type.stages.findIndex((each) => each.id === stage);
/** Who a stage's work falls to: the item's agent when the stage is the agent's and the item has one, else its owner. */
export const doerOf = (item: Pick<WorkItemEntity, 'agent' | 'owned_by'>, stage: Pick<StageDef, 'doer'>): string =>
  (stage.doer === 'agent' && item.agent ? item.agent : item.owned_by);
/** The work stage a review stage reviews: the nearest one before it. */
export function reviewed(stages: StageDef[], at: number): StageDef | null {
  for (let i = at - 1; i >= 0; i--) if (stages[i].kind === 'work') return stages[i];
  return null;
}

type StateKind = 'todo' | 'blocked' | 'scheduled' | 'ready' | 'working' | 'review' | 'done';
export interface State {
  kind: StateKind;
  /** The stage the item is in, when it is in one. */
  stage: StageDef | null;
  /** Its place among the type's stages; -1 before the first. */
  at: number;
  /** Who acts next: an identifier, or null when nobody has to. */
  actor: string | null;
  /** The reader has to do something: review a stage, do one that falls to them, or start the item. */
  mine: boolean;
  /** The items it waits for, when that is what holds it. */
  blockers: WorkItemEntity[];
}

/**
 * What an item is doing, read from its stage. Before its first stage it is not started, and says why when
 * something holds it: an open item it waits for, a moment it must not start before, or nothing but a person
 * to start it.
 */
export function stateOf(board: Board, item: WorkItemEntity, now: number = Date.now()): State {
  const type = typeOf(board, item.type);
  const base = { stage: null, at: -1, actor: null, mine: false, blockers: [] as WorkItemEntity[] };
  if (item.done_at) return { ...base, kind: 'done', at: stageIndex(type, item.stage) };
  const at = stageIndex(type, item.stage);
  if (item.stage === null || at < 0) {
    const blockers = blockersOf(board, item);
    if (blockers.length) return { ...base, kind: 'blocked', blockers };
    if (!type.stages.length) return { ...base, kind: 'todo' };
    if (item.not_before && Date.parse(item.not_before) > now && item.start_in) return { ...base, kind: 'scheduled' };
    // Nothing will start it where it sits, and it sits in the soonest horizon: it waits for a person.
    if (item.start_in === null && item.horizon === soonest(board.project)) {
      return { ...base, kind: 'ready', actor: item.owned_by, mine: item.owned_by === board.me };
    }
    return { ...base, kind: 'todo' };
  }
  const stage = type.stages[at];
  if (stage.kind === 'review') return { ...base, kind: 'review', stage, at, actor: item.owned_by, mine: item.owned_by === board.me };
  const doer = doerOf(item, stage);
  return { ...base, kind: 'working', stage, at, actor: doer, mine: doer === board.me };
}

export const groupOf = (kind: StateKind): StateGroup | 'done' =>
  kind === 'done' ? 'done' : kind === 'blocked' ? 'blocked' : kind === 'review' ? 'in_review' : kind === 'working' ? 'in_progress' : 'not_started';

/** A card's one line, in words. `name` turns an identifier into what to call them ("you", "Atlas"). */
export function stateText(board: Board, item: WorkItemEntity, state: State, name: (id: string | null) => string, now: number = Date.now()): string {
  switch (state.kind) {
    case 'done': return 'Done';
    case 'todo': return '';
    case 'blocked': {
      const [first, ...rest] = state.blockers;
      return `Waits for ${labelOf(board.project, first)}${rest.length ? ` +${rest.length}` : ''}`;
    }
    case 'scheduled': return `Starts ${momentText(item.not_before!, now)}`;
    case 'ready': return 'Ready to start';
    case 'review': return state.mine ? `${state.stage!.name} · yours to review` : `${state.stage!.name} · ${orSomeone(name(state.actor))} to review`;
    case 'working':
      // The stage is an agent's and the item has none: say so, rather than name whoever it fell back to.
      if (state.stage!.doer === 'agent' && !item.agent) return `${state.stage!.name} · no agent assigned`;
      return state.mine ? `${state.stage!.name} · yours to do` : `${state.stage!.name} · ${orSomeone(name(state.actor))} is doing it`;
  }
}

/** A noun with "a" or "an" in front: "a Pull request", "an Estimate". */
export const withArticle = (noun: string): string => `${/^[aeiou]/i.test(noun) ? 'an' : 'a'} ${noun}`;

/**
 * One stage of an item in a sentence that says who does what, for the item's lifecycle. `now` is the stage the
 * item is in; otherwise the stage is to come. A name is never left blank:
 * - "Atlas is doing Fix · hands over a Pull request", "You are doing Fix", "Priya will do Fix";
 * - "Fix: waiting for an agent (no agent assigned) · hands over a Pull request", when the stage is an agent's and the item has none;
 * - "Priya reviews the Pull request from Fix", "You review the work from Fix".
 */
export function stageSentence(board: Board, item: Pick<WorkItemEntity, 'agent' | 'owned_by'>, stages: StageDef[], index: number,
  name: (id: string | null) => string, now: boolean = true): string {
  const stage = stages[index];
  const who = (id: string | null) => capitalName(name(id));
  if (stage.kind === 'review') {
    const work = reviewed(stages, index);
    const what = work ? `the ${artifactOf(board.project, work.hands_over)?.name ?? 'work'} from ${work.name}` : 'the work';
    return `${who(item.owned_by)} ${now ? (item.owned_by === board.me ? 'review' : 'reviews') : 'will review'} ${what}`;
  }
  const gives = artifactOf(board.project, stage.hands_over);
  const tail = gives ? ` · hands over ${withArticle(gives.name)}` : '';
  if (stage.doer === 'agent' && !item.agent) return `${stage.name}: ${now ? 'waiting for an agent' : 'needs an agent'} (no agent assigned)${tail}`;
  const doer = doerOf(item, stage);
  return `${who(doer)} ${now ? (doer === board.me ? 'are doing' : 'is doing') : 'will do'} ${stage.name}${tail}`;
}

/** Where an item is, in a word or two, from its project's types alone: Done, its stage's name, or null before its first stage. */
export function stageLabel(types: Pick<WorkItemTypeEntity, 'slug' | 'stages'>[], item: Pick<WorkItemEntity, 'type' | 'stage' | 'done_at'>): string | null {
  if (item.done_at) return 'Done';
  return types.find((type) => type.slug === item.type)?.stages.find((stage) => stage.id === item.stage)?.name ?? null;
}
