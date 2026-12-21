// The board's lanes as drag and drop sees them: a lane per horizon and Done, each holding card ids, and which
// lane or card a dragged card is over.

import { closestCenter, pointerWithin, rectIntersection, type CollisionDetection } from '@dnd-kit/core';

import { type WorkItemEntity } from '../model';

export type Item = WorkItemEntity;
/** A horizon's id, or `done`. */
export type Lane = string;
export type Ids = Record<Lane, string[]>;
/** Lanes are told from cards by this prefix, since both are droppable ids. */
export const LANE = 'lane:';
export const isLane = (id: unknown): id is string => typeof id === 'string' && id.startsWith(LANE);
export const laneIn = (ids: Ids, id: string): Lane | undefined => (isLane(id) ? id.slice(LANE.length) : Object.keys(ids).find((lane) => ids[lane].includes(id)));

/** Under the pointer first, a card before its column; in a column's gaps, the nearest card of that column. */
export const collide = (ids: () => Ids): CollisionDetection => (args) => {
  const hits = pointerWithin(args);
  const hit = hits.find((each) => !isLane(each.id)) ?? hits[0] ?? rectIntersection(args)[0];
  if (!hit) return [];
  if (isLane(hit.id)) {
    const inside = (ids()[String(hit.id).slice(LANE.length)] ?? []).filter((id) => id !== args.active.id);
    if (inside.length) {
      const nearest = closestCenter({ ...args, droppableContainers: args.droppableContainers.filter((each) => inside.includes(String(each.id))) })[0];
      if (nearest) return [nearest];
    }
  }
  return [hit];
};

const sameIds = (a: string[], b: string[]) => a.length === b.length && a.every((id, at) => id === b[at]);
/**
 * `next`, with each lane that holds the same cards in the same order being the very array `previous` had, and
 * the whole object being `previous` when no lane changed. Drag and drop's sortable lists rebuild themselves, and
 * every card in them, whenever they are handed a new array, so a lane that did not change must not be a new one.
 */
export function shareIds(previous: Ids | undefined, next: Ids): Ids {
  if (!previous) return next;
  const lanes = Object.keys(next);
  const shared: Ids = Object.fromEntries(lanes.map((lane) => [lane, previous[lane] && sameIds(previous[lane], next[lane]) ? previous[lane] : next[lane]]));
  return lanes.length === Object.keys(previous).length && lanes.every((lane) => shared[lane] === previous[lane]) ? previous : shared;
}
