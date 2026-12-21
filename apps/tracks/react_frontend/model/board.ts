// A project's board as the views hold it: the project, its types, items and runs, and how items relate to each
// other (parents, children, what waits on what).

import { inOrder, type Artifact, type ProjectEntity, type StageDef, type TypeColor, type WorkItemEntity, type WorkItemTypeEntity } from './entities';
import { humanize } from './format';

/** What a project's board is drawn from: its items in board order, its types, and who is looking. */
export interface Board {
  project: ProjectEntity;
  /** Open and done items in the project's one order. */
  items: WorkItemEntity[];
  byId: Map<string, WorkItemEntity>;
  types: WorkItemTypeEntity[];
  me: string | null;
}

export function boardOf(project: ProjectEntity, items: WorkItemEntity[], types: WorkItemTypeEntity[], me: string | null): Board {
  const ordered = inOrder(items);
  return { project, items: ordered, byId: new Map(ordered.map((item) => [item.entity_id, item])), types: inOrder(types), me };
}

const NO_TYPE = { slug: '', name: 'Unknown type', icon: '', color: 'none' as TypeColor, stages: [] as StageDef[], start_in: null };
export type TypeLike = Pick<WorkItemTypeEntity, 'slug' | 'name' | 'icon' | 'color' | 'stages' | 'start_in'> & { attaches?: WorkItemTypeEntity['attaches']; layout?: WorkItemTypeEntity['layout'] };
/** What a type no longer in the project stands in as. One object per slug, so a card that shows one does not look changed. */
const unknownTypes = new Map<string, TypeLike>();
export const typeOf = (board: Board, slug: string): TypeLike => {
  const known = board.types.find((type) => type.slug === slug);
  if (known) return known;
  if (!unknownTypes.has(slug)) unknownTypes.set(slug, { ...NO_TYPE, slug, name: humanize(slug) });
  return unknownTypes.get(slug)!;
};
export const labelOf = (project: Pick<ProjectEntity, 'prefix'>, item: Pick<WorkItemEntity, 'number'>): string => `${project.prefix}-${item.number}`;
export const horizonName = (project: ProjectEntity, id: string | null): string =>
  project.horizons.find((horizon) => horizon.id === id)?.name ?? (id ? humanize(id) : '');

/** The soonest horizon that is not the intake: where "now" is, whatever the project calls it. */
export const soonest = (project: ProjectEntity): string | null => project.horizons.find((horizon) => horizon.id !== project.intake)?.id ?? null;
/** Where a new item goes when nobody says: the intake, else the last horizon. */
export const landing = (project: ProjectEntity): string | null =>
  (project.intake && project.horizons.some((horizon) => horizon.id === project.intake) ? project.intake : project.horizons[project.horizons.length - 1]?.id ?? null);

/** Who is under whom, built once for a board: a card asks for its children, and asking must not scan every item. */
const childIndexes = new WeakMap<Board, Map<string, WorkItemEntity[]>>();
function childIndex(board: Board): Map<string, WorkItemEntity[]> {
  let index = childIndexes.get(board);
  if (!index) {
    index = new Map();
    for (const item of board.items) if (item.parent_item) index.set(item.parent_item, [...(index.get(item.parent_item) ?? []), item]);
    childIndexes.set(board, index);
  }
  return index;
}
export const childrenOf = (board: Board, id: string): WorkItemEntity[] => childIndex(board).get(id) ?? [];

export function ancestorsOf(board: Board, id: string): WorkItemEntity[] {
  const path: WorkItemEntity[] = [];
  for (let at = board.byId.get(id)?.parent_item; at && board.byId.has(at) && path.length < 30; at = board.byId.get(at)!.parent_item) path.unshift(board.byId.get(at)!);
  return path;
}
export function descendantsOf(board: Board, id: string): WorkItemEntity[] {
  const found: WorkItemEntity[] = [];
  const seen = new Set<string>([id]);
  const walk = (parent: string) => {
    for (const child of childrenOf(board, parent)) {
      if (seen.has(child.entity_id)) continue;
      seen.add(child.entity_id);
      found.push(child);
      walk(child.entity_id);
    }
  };
  walk(id);
  return found;
}
/** Parents, as an outline: every item with something under it, with its depth. */
export function parentTree(board: Board): { item: WorkItemEntity; depth: number }[] {
  const parents = new Set(board.items.map((item) => item.parent_item).filter((id): id is string => !!id && board.byId.has(id)));
  const rows: { item: WorkItemEntity; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const item of board.items) {
      const above = item.parent_item && board.byId.has(item.parent_item) ? item.parent_item : null;
      if (above !== parent || !parents.has(item.entity_id) || depth > 30) continue;
      rows.push({ item, depth });
      walk(item.entity_id, depth + 1);
    }
  };
  walk(null, 0);
  return rows;
}
/** How much of what is under an item is done, counting the items that hold nothing themselves. */
export function progressOf(board: Board, id: string): { done: number; total: number } {
  const all = descendantsOf(board, id);
  const parents = new Set(all.map((item) => item.parent_item));
  const leaves = all.filter((item) => !parents.has(item.entity_id));
  return { done: leaves.filter((item) => item.done_at).length, total: leaves.length };
}

/** The open items an item waits for. */
export const blockersOf = (board: Board, item: WorkItemEntity): WorkItemEntity[] =>
  item.waits_for.map((id) => board.byId.get(id)).filter((other): other is WorkItemEntity => !!other && !other.done_at);
/** The open items that wait for this one. */
export const blocking = (board: Board, id: string): WorkItemEntity[] => board.items.filter((item) => item.waits_for.includes(id) && !item.done_at);
export const artifactOf = (project: Pick<ProjectEntity, 'artifacts'>, id: string | null): Artifact | null =>
  (project.artifacts ?? []).find((each) => each.id === id) ?? null;
