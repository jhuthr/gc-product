// A work item where another view mentions it: a chat, a linked list, a document.

import { PreviewLine, PreviewPending, defineView, useEntities, useEntity, useEntityQuery, type ViewProps } from '@graphcore/react-kernel';

import { WORK_ITEM, WORK_ITEM_TYPE, labelOf, stageLabel, usable, type ProjectEntity, type WorkItemEntity, type WorkItemTypeEntity } from '../model';
import { TracksIcon } from '../ui/icons';
import { TypeMark } from '../ui/marks';

/** Its number, title, and the stage it is in, named from its project's types, or Done. */
function WorkItemPreviewLine({ entityId }: ViewProps) {
  const item = useEntity(entityId) as WorkItemEntity | null;
  const project = useEntity(item?.parent_id ?? undefined) as ProjectEntity | null;
  const { ids } = useEntityQuery({ typeIds: [WORK_ITEM_TYPE], parentId: item?.parent_id ?? undefined, all: true, enabled: !!item?.parent_id });
  const types = useEntities(ids).filter(usable) as WorkItemTypeEntity[];
  if (!item) return <PreviewPending />;
  const type = types.find((each) => each.slug === item.type);
  const stage = stageLabel(types, item);
  return (
    <PreviewLine>
      {type ? <TypeMark type={type} /> : <span className="shrink-0 text-muted"><TracksIcon /></span>}
      <span className="shrink-0 font-mono text-[11px] text-muted">{usable(project) ? labelOf(project, item) : `#${item.number}`}</span>
      <span className="min-w-0 truncate font-medium text-fg">{item.title || 'Untitled'}</span>
      {stage && (
        <span data-testid="work-item-preview-stage" className={`shrink-0 rounded-full px-1.5 text-xs font-medium ${item.done_at ? 'tracks-tint-good' : 'bg-surface-2 text-fg'}`}>{stage}</span>
      )}
    </PreviewLine>
  );
}

export const WorkItemPreview = defineView('tracks.work_item_preview', WorkItemPreviewLine, { for: { preview: [WORK_ITEM] } });
