// Tracks' client rules, with no React and no network: what the views compute from the entities they hold
// (docs/TRACKS_TDD.md, Appendix G and H.2). Everything here is unit-tested in tests/model.test.ts.
import type { Entity } from '@graphcore/react-kernel';

export const PROJECT = 'tracks.Project';
export const BUILTIN_SET = 'tracks.BuiltinSet';
export const WORK_ITEM_TYPE = 'tracks.WorkItemType';
export const ARTIFACT_TYPE = 'tracks.ArtifactType';
export const STATUS = 'tracks.Status';
export const WORK_ITEM = 'tracks.WorkItem';
export const BOARD = 'tracks.Board';
export const ARTIFACT = 'tracks.Artifact';
export const REVIEW = 'tracks.Review';
export const COMMENT = 'tracks.Comment';
export const BUILTINS_KEY = 'tracks.builtins';

export type TypeColor = 'none' | 'ember' | 'saffron' | 'moss' | 'lagoon' | 'harbor' | 'cobalt';
export const TYPE_COLORS: TypeColor[] = ['none', 'ember', 'saffron', 'moss', 'lagoon', 'harbor', 'cobalt'];

export interface ProjectEntity extends Entity { name: string; description: string }
export interface CustomField { name: string; label: string }
export interface WorkItemTypeEntity extends Entity {
  slug: string; name: string; icon: string; color: TypeColor; level: number; custom_fields: CustomField[];
}
export interface ArtifactTypeEntity extends Entity { slug: string; name: string; icon: string }
export interface StatusEntity extends Entity { slug: string; name: string }
export interface WorkItemEntity extends Entity {
  title: string; description: string; type: string; status: string; assignee: string | null;
  fields: Record<string, string>; refs: string[]; opened_at: string | null; version: number;
}
export interface BoardEntity extends Entity { name: string; types: string[]; statuses: string[] }
export interface ArtifactEntity extends Entity {
  title: string; type: string; links: string[]; latest_review: string | null; attached_at: string | null;
}
export type Decision = 'approved' | 'changes_requested';
export interface ReviewEntity extends Entity {
  reviewer: string; requested_by: string; requested_at: string | null; decision: Decision | null;
  decided_by: string | null; decided_at: string | null; note: string; version: number;
}
export interface CommentEntity extends Entity {
  body: string; resolved: boolean | null; resolved_by: string | null; edited: boolean; posted_at: string | null;
}

/** Whether an entity can be shown: loaded, not deleted and readable. */
export const usable = <T extends Entity>(entity: T | null | undefined): entity is T =>
  !!entity && !entity.deleted && !entity.forbidden;

/** Siblings in their own order. */
export const inOrder = <T extends Entity>(entities: T[]): T[] =>
  [...entities].sort((a, b) => (a.sibling_position ?? 0) - (b.sibling_position ?? 0) || a.entity_id.localeCompare(b.entity_id));

// --- types and statuses ----------------------------------------------------

interface Slugged extends Entity { slug: string }

/**
 * What a project's controls list for a kind: the built-in ones in their order, then the project's own in
 * theirs. A project's own entry replaces a built-in one of the same slug in place.
 */
export function offered<T extends Slugged>(builtIn: T[], own: T[]): T[] {
  const mine = new Map(inOrder(own).map((entry) => [entry.slug, entry]));
  const listed = inOrder(builtIn).map((entry) => {
    const replacement = mine.get(entry.slug);
    if (replacement) mine.delete(entry.slug);
    return replacement ?? entry;
  });
  return [...listed, ...mine.values()];
}

export const bySlug = <T extends Slugged>(entries: T[]): Map<string, T> => new Map(entries.map((entry) => [entry.slug, entry]));

/** A slug as words, for one that no longer resolves: `in_review` reads "In review". */
export function humanize(slug: string): string {
  const words = slug.replace(/_/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Unknown';
}

/** The types a new item under `parentType` most likely is: the next level down, else the same level. */
export function suggestedTypes(types: WorkItemTypeEntity[], parentType: WorkItemTypeEntity | null | undefined): WorkItemTypeEntity[] {
  if (!types.length) return [];
  const level = parentType ? parentType.level : 0;
  const deeper = types.filter((type) => type.level > level);
  if (!deeper.length) return types.filter((type) => type.level === level);
  const next = Math.min(...deeper.map((type) => type.level));
  return deeper.filter((type) => type.level === next);
}

/** Turns a name into a slug the server accepts: lowercase letters, digits and _, starting with a letter. */
export function slugify(name: string): string {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '');
  return slug.slice(0, 32);
}

// --- review ----------------------------------------------------------------

export type ReviewStatus = 'draft' | 'in_review' | 'approved';

/** What an artifact shows, read from its latest review: none or changes requested is a draft. */
export function reviewStatus(latest: Pick<ReviewEntity, 'decision'> | null | undefined): ReviewStatus {
  if (!latest || latest.decision === 'changes_requested') return 'draft';
  return latest.decision === 'approved' ? 'approved' : 'in_review';
}

export const REVIEW_LABEL: Record<ReviewStatus, string> = { draft: 'Draft', in_review: 'In review', approved: 'Approved' };

export interface InboxRow { review: ReviewEntity; artifact: ArtifactEntity }
export interface Inbox { needsMyReview: InboxRow[]; waitingOnOthers: InboxRow[]; recentlyDecided: InboxRow[] }

const DAY = 86_400_000;
const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : 0) || 0;

/**
 * The inbox's three lists from the reviews the queries returned (Appendix G).
 * - Needs my review: open reviews asking me, that their artifact still names; oldest request first.
 * - Waiting on others: my open requests, and the changes I requested, that their artifact still names,
 *   less what already needs my review; oldest first.
 * - Recently decided: decisions of the last seven days that their artifact still names, less the changes I
 *   am waiting on, newest first. A decision a later review replaced is the artifact's history, shown on the
 *   artifact. So an artifact is in one list at most.
 */
export function buildInbox(reviews: ReviewEntity[], artifacts: Map<string, ArtifactEntity>, me: string, now: number = Date.now()): Inbox {
  const rows: InboxRow[] = [];
  for (const review of new Map(reviews.filter(usable).map((r) => [r.entity_id, r])).values()) {
    const artifact = artifacts.get(review.parent_id ?? '');
    if (usable(artifact)) rows.push({ review, artifact });
  }
  const current = rows.filter(({ review, artifact }) => artifact.latest_review === review.entity_id);
  const oldestFirst = (a: InboxRow, b: InboxRow) =>
    time(a.review.requested_at) - time(b.review.requested_at) || a.review.entity_id.localeCompare(b.review.entity_id);
  const needsMyReview = current.filter(({ review }) => review.decision === null && review.reviewer === me).sort(oldestFirst);
  const mine = new Set(needsMyReview.map(({ review }) => review.entity_id));
  const waitingOnOthers = current.filter(({ review }) => !mine.has(review.entity_id) && (
    (review.decision === null && review.requested_by === me)
    || (review.decision === 'changes_requested' && review.decided_by === me)
  )).sort(oldestFirst);
  const waiting = new Set(waitingOnOthers.map(({ review }) => review.entity_id));
  const recentlyDecided = current
    .filter(({ review }) => review.decision !== null && !waiting.has(review.entity_id) && time(review.decided_at) >= now - 7 * DAY)
    .sort((a, b) => time(b.review.decided_at) - time(a.review.decided_at) || a.review.entity_id.localeCompare(b.review.entity_id));
  return { needsMyReview, waitingOnOthers, recentlyDecided };
}

// --- the outline -----------------------------------------------------------

export interface OutlineRow { item: WorkItemEntity; depth: number; childCount: number; descendantCount: number }

/** Work items by parent, each list in sibling order. */
export function childrenByParent(items: WorkItemEntity[]): Map<string, WorkItemEntity[]> {
  const byParent = new Map<string, WorkItemEntity[]>();
  for (const item of items) {
    const key = item.parent_id ?? '';
    byParent.set(key, [...(byParent.get(key) ?? []), item]);
  }
  for (const [key, list] of byParent) byParent.set(key, inOrder(list));
  return byParent;
}

/**
 * The outline's visible rows under `rootId`, depth first. An item shows its children when it is in
 * `expanded`. With `matches`, the rows are those that match plus their ancestors, all expanded.
 */
export function outlineRows(
  items: WorkItemEntity[], rootId: string, expanded: ReadonlySet<string>, matches?: (item: WorkItemEntity) => boolean,
): OutlineRow[] {
  const byParent = childrenByParent(items);
  const counts = new Map<string, number>();
  const count = (id: string): number => {
    if (!counts.has(id)) counts.set(id, (byParent.get(id) ?? []).reduce((sum, child) => sum + 1 + count(child.entity_id), 0));
    return counts.get(id)!;
  };
  const kept = new Set<string>();
  if (matches) {
    const byId = new Map(items.map((item) => [item.entity_id, item]));
    for (const item of items) {
      if (!matches(item)) continue;
      for (let at: WorkItemEntity | undefined = item; at && !kept.has(at.entity_id); at = byId.get(at.parent_id ?? '')) kept.add(at.entity_id);
    }
  }
  const rows: OutlineRow[] = [];
  const walk = (parentId: string, depth: number) => {
    for (const item of byParent.get(parentId) ?? []) {
      if (matches && !kept.has(item.entity_id)) continue;
      rows.push({ item, depth, childCount: (byParent.get(item.entity_id) ?? []).length, descendantCount: count(item.entity_id) });
      if (matches || expanded.has(item.entity_id)) walk(item.entity_id, depth + 1);
    }
  };
  walk(rootId, 0);
  return rows;
}

/** An item's ancestors inside its project, outermost first. */
export function pathOf(item: Entity, byId: Map<string, WorkItemEntity>): WorkItemEntity[] {
  const path: WorkItemEntity[] = [];
  for (let at = byId.get(item.parent_id ?? ''); at; at = byId.get(at.parent_id ?? '')) path.unshift(at);
  return path;
}

/** Whether `targetId` is `itemId` or inside it: where an item must never be moved. */
export function isInside(targetId: string, itemId: string, byId: Map<string, Entity>): boolean {
  for (let at: Entity | undefined = byId.get(targetId); at; at = byId.get(at.parent_id ?? '')) {
    if (at.entity_id === itemId) return true;
  }
  return targetId === itemId;
}

/** The project an entity is in: the first of its ancestors, outermost first, that is one of `projectIds`. */
export const projectIdOf = (entity: Entity | null | undefined, isProject: (id: string) => boolean): string | null =>
  (entity?.ancestor_ids ?? []).find(isProject) ?? null;

// --- boards ----------------------------------------------------------------

export interface BoardColumn { slug: string; name: string; known: boolean; cards: WorkItemEntity[] }
export interface LeftOut { status: StatusEntity; count: number }
export interface BoardLayout { columns: BoardColumn[]; leftOut: LeftOut[]; unknown: number }

/**
 * A board's columns with their cards, in outline order, and the statuses it leaves out that have items of
 * its types: never hidden silently. `unknown` counts its items whose status no longer exists.
 */
export function layoutBoard(
  board: Pick<BoardEntity, 'types' | 'statuses'>, items: WorkItemEntity[], statuses: StatusEntity[],
  matches: (item: WorkItemEntity) => boolean = () => true,
): BoardLayout {
  const known = bySlug(statuses);
  const shown = items.filter((item) => !board.types.length || board.types.includes(item.type));
  const order = new Map(flatOrder(items).map((item, index) => [item.entity_id, index]));
  const sorted = [...shown].sort((a, b) => (order.get(a.entity_id) ?? 0) - (order.get(b.entity_id) ?? 0));
  const columns = board.statuses.map((slug) => ({
    slug, name: known.get(slug)?.name ?? humanize(slug), known: known.has(slug),
    cards: sorted.filter((item) => item.status === slug && matches(item)),
  }));
  const leftOut = statuses
    .filter((status) => !board.statuses.includes(status.slug))
    .map((status) => ({ status, count: shown.filter((item) => item.status === status.slug).length }))
    .filter(({ count }) => count > 0);
  const unknown = shown.filter((item) => !known.has(item.status) && !board.statuses.includes(item.status)).length;
  return { columns, leftOut, unknown };
}

/** Every item in outline order: depth first, siblings in their own order. */
export function flatOrder(items: WorkItemEntity[]): WorkItemEntity[] {
  const ids = new Set(items.map((item) => item.entity_id));
  const byParent = childrenByParent(items);
  const out: WorkItemEntity[] = [];
  const walk = (parentId: string) => {
    for (const item of byParent.get(parentId) ?? []) { out.push(item); walk(item.entity_id); }
  };
  for (const [parentId] of byParent) if (!ids.has(parentId)) walk(parentId);
  return out;
}

// --- links -----------------------------------------------------------------

export type LinkKind = 'entity' | 'remote' | 'url';

const ENTITY_ID = /^gc:\/\/([0-9A-Za-z]+)\/[0-9A-Za-z]+$/;

/** How a link shows: an entity of this deployment, an entity of another one, or a URL. */
export function linkKind(link: string, here: string | null | undefined): LinkKind {
  const match = ENTITY_ID.exec(link);
  if (!match) return 'url';
  return !here || backendOf(here) === match[1] ? 'entity' : 'remote';
}

export const backendOf = (entityId: string): string | null => ENTITY_ID.exec(entityId)?.[1] ?? null;
export const isEntityId = (text: string): boolean => ENTITY_ID.test(text.trim());
export const isHttpsUrl = (text: string): boolean => /^https:\/\/[^\s/]+\.[^\s]+$/.test(text.trim()) || /^https:\/\/localhost[^\s]*$/.test(text.trim());

/** A URL as a person reads it: host and path, without the scheme or a trailing slash. */
export function prettyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return (parsed.host + parsed.pathname).replace(/\/$/, '');
  } catch {
    return url;
  }
}

// --- time and people -------------------------------------------------------

/** How long ago, in the fewest words: "just now", "5m ago", "3h ago", "2d ago", then the date. */
export function ago(iso: string | null | undefined, now: number = Date.now()): string {
  const then = time(iso);
  if (!then) return '';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m ago`;
  if (seconds < DAY / 1000) return `${Math.round(seconds / 3600)}h ago`;
  if (seconds < 7 * DAY / 1000) return `${Math.round(seconds / (DAY / 1000))}d ago`;
  const date = new Date(then);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** The full moment, for a tooltip. */
export const exactTime = (iso: string | null | undefined): string => (time(iso) ? new Date(time(iso)).toLocaleString() : '');

/** Up to two initials of a name, for an avatar. */
export function initials(name: string): string {
  const parts = name.replace(/@.*$/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** A stable one of six tints for a person, so the same person has the same avatar everywhere. */
export function tintOf(id: string): TypeColor {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TYPE_COLORS[1 + (hash % (TYPE_COLORS.length - 1))];
}

export const plural = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** Whether an item matches a typed filter: every word is in its title, case-insensitively. */
export function matchesText(title: string, query: string): boolean {
  const text = title.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((word) => text.includes(word));
}
