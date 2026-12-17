// The type catalog: the built-in work item types, which a project adds a copy of. A copy is the project's
// own; it brings the artifacts its stages hand over, and takes a free slug when the project has one already.

import { useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { CATALOG, WORK_ITEM_TYPE, inOrder, slugify, usable, type Board, type WorkItemTypeEntity } from '../model';
import { Button, FOCUS, LABEL } from '../ui';
import { ArrowIcon, GateIcon, PlusIcon } from '../ui/icons';
import { TypeMark } from '../ui/marks';

/** The catalog's types, in catalog order; empty until they load. */
export function useCatalog(): WorkItemTypeEntity[] {
  const roots = useEntityQuery({ typeIds: [CATALOG], all: true }).ids;
  const ids = useEntityQuery({ typeIds: [WORK_ITEM_TYPE], parentId: roots[0], all: true, enabled: !!roots[0] }).ids;
  return inOrder(useEntities(roots[0] ? ids : []).filter(usable) as WorkItemTypeEntity[]);
}

export function TypeCatalog({ board, onAdded }: { board: Board; onAdded: (slug: string) => void }) {
  const { act, busy } = useAct();
  const have = new Set(board.types.map((each) => each.slug));
  // What the project lacks first, in catalog order; then what it has, to add another copy of.
  const catalog = useCatalog();
  const types = [...catalog.filter((type) => !have.has(type.slug)), ...catalog.filter((type) => have.has(type.slug))];
  const add = async (change: Parameters<typeof TracksStrategies.createWorkItemType>[1]) => {
    const made = await act(TracksStrategies.createWorkItemType(board.project.entity_id, change));
    const slug = (made as { slug?: string } | undefined)?.slug;
    if (slug) onAdded(slug);
  };
  const blank = () => {
    const slug = slugify('New type', [...have]);
    return add({ slug, name: 'New type', icon: 'square' });
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4 md:p-5">
      <div className="flex flex-col gap-1">
        <h3 className={`${LABEL} text-muted`}>Add a type</h3>
        <p className="max-w-prose text-xs text-muted">
          Start from a built-in type. The project gets its own copy to change as it likes, with the artifacts its stages hand over.
        </p>
      </div>
      <ul aria-label="Built-in types" className="grid gap-2 md:grid-cols-2">
        {types.map((type) => {
          const added = have.has(type.slug);
          return (
            <li key={type.entity_id} className="flex flex-col gap-2 rounded-window border border-line bg-surface p-3">
              <div className="flex items-center gap-2">
                <span aria-hidden className="flex"><TypeMark type={type} /></span>
                <span className="min-w-0 flex-1 truncate text-sm font-semibold tracking-tight">{type.name}</span>
                {added && <span className="font-mono text-[11px] text-muted" title="This project has this type">Added</span>}
              </div>
              <p className="text-xs text-muted">{type.description}</p>
              <Stages type={type} />
              <div className="mt-auto flex justify-end">
                <Button size="sm" disabled={busy} onClick={() => void add({ copy_of: type.entity_id })}
                  aria-label={added ? `Add another ${type.name}` : `Add ${type.name}`}>
                  <PlusIcon />{added ? 'Add another' : 'Add'}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
      <button type="button" disabled={busy} onClick={() => void blank()}
        className={`flex min-h-11 items-center gap-2 rounded-window border border-dashed border-muted/50 px-3 text-left text-sm text-muted hover:border-fg/40 hover:text-fg md:min-h-12 ${FOCUS}`}>
        <PlusIcon />
        <span className="flex flex-col">
          <span className="font-medium text-fg">Blank type</span>
          <span className="text-xs">No stages: an item is open, then done. Add stages after.</span>
        </span>
      </button>
    </div>
  );
}

/** A type's stages in one line: names, with a gate before each review. */
function Stages({ type }: { type: WorkItemTypeEntity }) {
  if (!type.stages.length) return <p className="text-xs text-muted">No stages: open, then done.</p>;
  return (
    <p aria-label={`Stages: ${type.stages.map((stage) => stage.name).join(', ')}`} className="flex flex-wrap items-center gap-x-1 gap-y-0.5 text-xs">
      {type.stages.map((stage, index) => (
        <span key={stage.id} className="flex items-center gap-1">
          {index > 0 && <span aria-hidden className="text-muted"><ArrowIcon /></span>}
          {stage.kind === 'review' && <span aria-hidden className="text-warn"><GateIcon /></span>}
          <span className="font-medium">{stage.name}</span>
        </span>
      ))}
    </p>
  );
}
