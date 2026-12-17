// The entities Tracks reads, as the backend sends them (docs/TRACKS_TDD.md, Entity model), and the type ids they
// are stored under.

import { type Entity } from '@graphcore/react-kernel';

import { type Layout } from './layout';

export const PROJECT = 'tracks.Project';
export const WORK_ITEM_TYPE = 'tracks.WorkItemType';
/** The type catalog: the built-in work item types, readable by everyone, which a project adds copies of. */
export const CATALOG = 'tracks.Catalog';
export const WORK_ITEM = 'tracks.WorkItem';
export const STAGE_RUN = 'tracks.StageRun';
export const BOARD_VIEW = 'tracks.BoardView';
export const COMMENT = 'tracks.Comment';

export type TypeColor = 'none' | 'ember' | 'saffron' | 'moss' | 'lagoon' | 'harbor' | 'cobalt';
export const TYPE_COLORS: TypeColor[] = ['none', 'ember', 'saffron', 'moss', 'lagoon', 'harbor', 'cobalt'];

export interface Horizon { id: string; name: string }
export interface ProjectEntity extends Entity {
  name: string; description: string; prefix: string; horizons: Horizon[];
  /** The horizon new items land in until someone places them. */
  intake: string | null;
  /** What a stage can hand over. */
  artifacts: Artifact[];
}

/** How an artifact is given: one line of anything, Markdown written on the item, or something from another app. */
export type Form = 'text' | 'document' | 'entity';
export interface Artifact { id: string; name: string; form: Form; entity_type: string | null }
/** What "something from another app" can be asked to be. The kernel has no list of types to offer, so these are named here. */
export const ENTITY_TYPES: { value: string; label: string }[] = [
  { value: 'stacks.Document', label: 'Stacks document' }, { value: 'stacks.Stack', label: 'Stack' },
  { value: 'diagrams.Diagram', label: 'Diagram' }, { value: 'any', label: 'Anything' },
];

export type Doer = 'agent' | 'owner';
/** A work stage is done and handed over; a review stage is the owner's decision on the work stage before it. */
type StageKind = 'work' | 'review';
export interface StageDef { id: string; name: string; kind: StageKind; doer: Doer; hands_over: string | null }
export interface WorkItemTypeEntity extends Entity {
  slug: string; name: string; icon: string; color: TypeColor; stages: StageDef[]; start_in: string | null;
  /** What an item of the type is for. */
  description?: string;
  /** What is made inside an item of the type when it starts, as its owner. */
  attaches: Attachable[];
  /** How an open item of the type is laid out; {} for the layout its stages and attachments suggest. */
  layout?: Partial<Layout>;
}
/** What can be made inside an item, by its type when it starts or by hand: the kind, and the entity type that holds it. */
export type Attachable = 'sandbox';
export const ATTACHABLE: { value: Attachable; name: string; a: string; type: string; hint: string }[] = [
  { value: 'sandbox', name: 'Sandbox', a: 'a sandbox', type: 'sandbox.Sandbox', hint: 'A machine for the work: a terminal, an editor, a preview.' },
];

export interface WorkItemEntity extends Entity {
  number: number; title: string; description: string; type: string; parent_item: string | null; horizon: string;
  owned_by: string; agent: string | null; labels: string[]; waits_for: string[]; start_in: string | null;
  not_before: string | null; stage: string | null; run: string | null;
  /** What the item links to elsewhere, by the key a linked tab names: { design_doc: 'gc://…' }. */
  links?: Record<string, string>;
  /** When one of the agent's stages begins by the owner's doing, Tracks asks the agent to do it. */
  continue_automatically: boolean;
  opened_at: string | null; done_at: string | null; version: number;
}
type Decision = 'approved' | 'changes_requested';
export interface StageRunEntity extends Entity {
  stage: string; stage_name: string; kind: StageKind; attempt: number; doer: string;
  hands_over: string | null; hands_over_name: string; form: Form | null; entity_type: string | null;
  started_at: string | null; submitted_at: string | null; submitted_by: string | null; content: string;
  decision: Decision | null; decided_by: string | null; decided_at: string | null; note: string;
}
export type StateGroup = 'not_started' | 'in_progress' | 'in_review' | 'blocked';
/** What a view shows. Every part is optional; an absent or empty part does not narrow. */
export interface Filter {
  types?: string[]; scope?: string | null; owners?: string[]; agents?: string[]; labels?: string[]; states?: StateGroup[];
}
/** A board: a named filter over a project's work. Inside the project it is everyone's; with no parent it is its owner's alone. */
export interface BoardViewEntity extends Entity {
  project: string | null; name: string; filter: Filter; show_count: boolean;
  /** A lane per horizon, or one list with the item picked open beside it. */
  shown_as?: 'board' | 'list';
}
export const isPersonal = (board: Pick<BoardViewEntity, 'parent_id'>): boolean => !board.parent_id;
export interface CommentEntity extends Entity {
  body: string; resolved: boolean | null; resolved_by: string | null; edited: boolean; posted_at: string | null;
}

/** Whether an entity can be shown: loaded, not deleted and readable. */
export const usable = <T extends Entity>(entity: T | null | undefined): entity is T =>
  !!entity && !entity.deleted && !entity.forbidden;

/** Siblings in their own order. */
export const inOrder = <T extends Entity>(entities: T[]): T[] =>
  [...entities].sort((a, b) => (a.sibling_position ?? 0) - (b.sibling_position ?? 0) || a.entity_id.localeCompare(b.entity_id));
