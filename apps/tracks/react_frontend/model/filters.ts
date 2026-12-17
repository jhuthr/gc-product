// What a board shows: its filter, matched against items, and the lanes it lays out, one per horizon and Done.

import { descendantsOf, labelOf, type Board } from './board';
import { type Filter, type StateGroup, type WorkItemEntity } from './entities';
import { groupOf, stateOf } from './state';

export const STATE_GROUPS: { value: StateGroup; label: string }[] = [
  { value: 'not_started', label: 'Not started' }, { value: 'in_progress', label: 'In a stage' },
  { value: 'in_review', label: 'In review' }, { value: 'blocked', label: 'Waiting for another item' },
];

/** The list with the value taken out if it was in, else put in at the end. */
export const toggled = <T>(values: T[], value: T): T[] => (values.includes(value) ? values.filter((each) => each !== value) : [...values, value]);
const list = <T>(value: T[] | undefined | null): T[] => value ?? [];
const same = (a: string[] | undefined, b: string[] | undefined) => list(a).length === list(b).length && [...list(a)].sort().join('\n') === [...list(b)].sort().join('\n');
export const sameFilter = (a: Filter, b: Filter): boolean =>
  (a.scope ?? null) === (b.scope ?? null) && same(a.types, b.types) && same(a.owners, b.owners) && same(a.agents, b.agents)
  && same(a.labels, b.labels) && same(a.states, b.states);
/** How many of a filter's parts narrow the board, not counting the types it shows. */
export const narrowing = (f: Filter): number =>
  [f.scope ? 1 : 0, list(f.owners).length, list(f.agents).length, list(f.labels).length, list(f.states).length].filter(Boolean).length;
/** A filter as the backend stores it: only the parts that narrow. */
export const compact = (f: Filter): Filter =>
  Object.fromEntries(Object.entries(f).filter(([, value]) => value !== null && value !== undefined && !(Array.isArray(value) && !value.length))) as Filter;

/** Whether an item matches a typed filter: every word is in its label or title, case-insensitively. */
function matchesText(text: string, query: string): boolean {
  const lower = text.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => lower.includes(word));
}

export function matches(board: Board, item: WorkItemEntity, f: Filter, query: string, now: number, inScope?: Set<string> | null): boolean {
  if (list(f.types).length && !f.types!.includes(item.type)) return false;
  if (f.scope && !(inScope ?? new Set(descendantsOf(board, f.scope).map((each) => each.entity_id))).has(item.entity_id)) return false;
  if (list(f.owners).length && !f.owners!.some((owner) => (owner === 'me' ? board.me : owner) === item.owned_by)) return false;
  if (list(f.agents).length && !f.agents!.includes(item.agent ?? 'none')) return false;
  if (list(f.labels).length && !f.labels!.some((label) => item.labels.includes(label))) return false;
  if (list(f.states).length) {
    const group = groupOf(stateOf(board, item, now).kind);
    if (group === 'done' || !f.states!.includes(group)) return false;
  }
  if (query.trim() && !matchesText(`${labelOf(board.project, item)} ${item.title}`, query)) return false;
  return true;
}

export const DONE = 'done';
/** The board: each horizon's cards in order, and what is done, newest first, under `done`. */
export function layout(board: Board, f: Filter, query: string, now: number = Date.now()): Record<string, WorkItemEntity[]> {
  const inScope = f.scope ? new Set(descendantsOf(board, f.scope).map((each) => each.entity_id)) : null;
  const lanes: Record<string, WorkItemEntity[]> = { [DONE]: [] };
  for (const horizon of board.project.horizons) lanes[horizon.id] = [];
  const fallback = board.project.horizons[board.project.horizons.length - 1]?.id;
  for (const item of board.items) {
    if (!matches(board, item, f, query, now, inScope)) continue;
    const lane = item.done_at ? DONE : lanes[item.horizon] ? item.horizon : fallback;
    if (lane) lanes[lane].push(item);
  }
  lanes[DONE].sort((a, b) => Date.parse(b.done_at ?? '') - Date.parse(a.done_at ?? ''));
  return lanes;
}
/** How many open items a view shows. */
export const openCount = (board: Board, f: Filter, now: number = Date.now()): number =>
  Object.entries(layout(board, f, '', now)).reduce((sum, [lane, items]) => sum + (lane === DONE ? 0 : items.length), 0);

/** Every label in use on the board, by name. */
export const labelsOf = (board: Board): string[] => [...new Set(board.items.flatMap((item) => item.labels))].sort((a, b) => a.localeCompare(b));
