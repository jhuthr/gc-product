// Entities for the tests of the board: a project with four horizons, a few types, and builders for work items.
import { boardOf, type Board, type ProjectEntity, type StageDef, type WorkItemEntity, type WorkItemTypeEntity } from '../model';

export const NOW = Date.parse('2026-12-15T10:00:00Z');
export const ME = 'gc://b/me';
export const PRIYA = 'gc://b/priya';
export const ATLAS = 'gc://b/atlas';

const stage = (id: string, patch: Partial<StageDef> = {}): StageDef => ({ id, name: id[0].toUpperCase() + id.slice(1), kind: 'work', doer: 'agent', hands_over: null, ...patch });
export const FIX = [stage('fix', { hands_over: 'pull_request' }), stage('review', { kind: 'review', doer: 'owner' })];

export const project = {
  entity_id: 'gc://b/p', entity_type_id: 'tracks.Project', prefix: 'BILL', version: 1, name: 'Billing', description: '', artifacts: [], intake: 'intake',
  horizons: [{ id: 'intake', name: 'Intake' }, { id: 'now', name: 'Now' }, { id: 'next', name: 'Next' }, { id: 'later', name: 'Later' }],
} as unknown as ProjectEntity;

export const type = (slug: string, stages: StageDef[], position: number): WorkItemTypeEntity =>
  ({ entity_id: `gc://b/t-${slug}`, entity_type_id: 'tracks.WorkItemType', parent_id: 'gc://b/p', slug, name: slug === 'bug' ? 'Bug' : 'Task', icon: '', color: 'none', stages, start_in: null, version: 1, sibling_position: position }) as WorkItemTypeEntity;
export const types = [type('task', [], 1), type('bug', FIX, 2)];

let n = 0;
/** A work item, numbered as it is made. `at` pins its number and place. */
export function item(patch: Partial<WorkItemEntity> = {}, at?: number): WorkItemEntity {
  n = at ?? n + 1;
  return {
    entity_id: `gc://b/i${n}`, entity_type_id: 'tracks.WorkItem', parent_id: 'gc://b/p', number: n, title: `Item ${n}`, description: '', type: 'task', parent_item: null, horizon: 'now', owned_by: ME, agent: null,
    labels: [], waits_for: [], start_in: null, not_before: null, stage: null, run: null, opened_at: null, done_at: null, version: 1,
    sibling_position: n, ...patch,
  } as WorkItemEntity;
}
export const reset = () => { n = 0; };

/** The same entity after an update: a new object, a later version, the rest as it was. */
export const updated = (entity: WorkItemEntity, patch: Partial<WorkItemEntity>): WorkItemEntity => ({ ...entity, ...patch, version: entity.version + 1 });
/** A list with one entity replaced by its updated self; every other entity is the same object. */
export const withUpdate = (items: WorkItemEntity[], id: string, patch: Partial<WorkItemEntity>): WorkItemEntity[] =>
  items.map((each) => (each.entity_id === id ? updated(each, patch) : each));

export const boardFrom = (items: WorkItemEntity[], me: string | null = ME): Board => boardOf(project, items, types, me);
