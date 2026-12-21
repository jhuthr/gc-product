// What a card on the board shows, as plain values. A card is drawn from its own item and from a few things that
// live elsewhere: its type, the project's horizons, the items it waits for, the items under it, its parent, and the
// names of the people it names. `cardModel` reads all of those once and hands the card only the result, so a card
// whose result did not change need not be drawn again. `cardsOf` keeps the previous model of a card when the new one
// holds the same values, which is what lets the board skip the cards an update did not touch.

import { childrenOf, labelOf, progressOf, typeOf, type Board, type TypeLike } from './board';
import { type Horizon, type StageDef, type WorkItemEntity } from './entities';
import { ago } from './format';
import { stateOf, stateText, type State } from './state';

/** What the board needs to know to draw one card. Every field is a string, a number, or an object that only changes when it does. */
export interface CardModel {
  item: WorkItemEntity;
  type: TypeLike;
  stages: StageDef[];
  horizons: Horizon[];
  /** The project's intake: an item in it offers each other horizon on its card. */
  intake: string | null;
  label: string;
  kind: State['kind'];
  mine: boolean;
  /** The stage's place among the type's, for the stage track; -1 before the first. */
  at: number;
  stageName: string | null;
  /** The card's one line about where the item is, in words. */
  text: string;
  /** "3m ago", for a done card. */
  doneAgo: string;
  /** What a screen reader says for the card. */
  aria: string;
  isParent: boolean;
  /** Of what is under it; the bar is drawn when `progressTotal` is above 0. */
  progressDone: number;
  progressTotal: number;
  /** The item it is under, unless the board is already showing what is under that item. */
  parentId: string | null;
  parentTitle: string;
}

/** What a model is read against besides the board: the clock, how people are named, and the item the board is scoped to. */
export interface CardContext { now: number; name: (id: string | null) => string; scope: string | null }

export function cardModel(board: Board, item: WorkItemEntity, { now, name, scope }: CardContext): CardModel {
  const type = typeOf(board, item.type);
  const state = stateOf(board, item, now);
  const text = stateText(board, item, state, name, now);
  const label = labelOf(board.project, item);
  const parent = item.parent_item && item.parent_item !== scope ? board.byId.get(item.parent_item) : null;
  const isParent = childrenOf(board, item.entity_id).length > 0;
  const progress = isParent ? progressOf(board, item.entity_id) : null;
  return {
    item, type, stages: type.stages, horizons: board.project.horizons, intake: board.project.intake, label,
    kind: state.kind, mine: state.mine, at: state.at, stageName: state.stage?.name ?? null,
    text, doneAgo: state.kind === 'done' ? ago(item.done_at, now) : '',
    aria: `${label}, ${item.title}. ${type.name}. ${text || 'Not started'}.`,
    isParent, progressDone: progress?.done ?? 0, progressTotal: progress?.total ?? 0,
    parentId: parent?.entity_id ?? null, parentTitle: parent?.title ?? '',
  };
}

/** Horizons are compared by what they say: the project entity can arrive again as a new object, with the same horizons in it. */
const sameHorizons = (a: Horizon[], b: Horizon[]) => a === b || (a.length === b.length && a.every((each, at) => each.id === b[at].id && each.name === b[at].name));
const same = (a: CardModel, b: CardModel): boolean =>
  (Object.keys(a) as (keyof CardModel)[]).every((key) => (key === 'horizons' ? sameHorizons(a.horizons, b.horizons) : Object.is(a[key], b[key])));

/**
 * The models of these items, each the very object it was last time when nothing it shows changed. `previous`
 * is what this returned before.
 */
export function cardsOf(board: Board, items: WorkItemEntity[], context: CardContext, previous?: ReadonlyMap<string, CardModel>): Map<string, CardModel> {
  const models = new Map<string, CardModel>();
  for (const item of items) {
    const model = cardModel(board, item, context);
    const before = previous?.get(item.entity_id);
    models.set(item.entity_id, before && same(before, model) ? before : model);
  }
  return models;
}
