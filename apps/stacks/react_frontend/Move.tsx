import { useMemo, useState } from 'react';
import { containsValue, useEntities, useEntityQuery, type Entity } from '@graphcore/react-kernel';

import { StacksStrategies } from './generated/strategies';
import {
  Button, DIAGRAM, DOCUMENT, FOLDER, FolderIcon, Modal, Problem, STACK, StackIcon, byName, errorText, kernel, nameOf,
  useStrategy, type StackEntity,
} from './shared';

/** The request that moves an entry into a stack or folder: a document or folder by its own strategy, a diagram by the kernel's. */
export function moveRequest(entry: Pick<Entity, 'entity_id' | 'entity_type_id'>, parentId: string) {
  if (entry.entity_type_id === FOLDER) return StacksStrategies.moveFolder(entry.entity_id, { parent_id: parentId });
  if (entry.entity_type_id === DOCUMENT) return StacksStrategies.moveDocument(entry.entity_id, { parent_id: parentId });
  return kernel.move(entry.entity_id, parentId);
}

const KIND_NAME: Record<string, string> = { [FOLDER]: 'folder', [DOCUMENT]: 'document', [DIAGRAM]: 'diagram' };

/**
 * Picks where a document or folder goes: a stack, then the top of it or one of its folders, in this stack or
 * another. Everything inside a folder moves with it, and a folder is not offered itself or what is inside it.
 */
export function MoveDialog({ entry, onClose, onMoved }: { entry: Entity; onClose: () => void; onMoved?: () => void }) {
  const name = nameOf(entry);
  const live = (e: Entity) => !e.deleted && !e.forbidden;
  const stacks = byName((useEntities(useEntityQuery({ typeIds: [STACK], all: true }).ids) as StackEntity[]).filter(live));
  const ancestors = entry.ancestor_ids ?? [];
  const currentStack = stacks.find((s) => ancestors.includes(s.entity_id))?.entity_id ?? stacks[0]?.entity_id ?? '';
  const [chosen, setStackId] = useState<string | null>(null);
  const stackId = chosen ?? currentStack;
  const [target, setTarget] = useState<string | null>(null);
  const inStack = target ?? stackId;
  const { ids } = useEntityQuery({ typeIds: [FOLDER], where: containsValue('ancestor_ids', stackId), all: true, enabled: !!stackId });
  const folders = useEntities(ids).filter(live);
  const rows = useMemo(() => {
    const byParent = new Map<string, Entity[]>();
    for (const folder of folders) {
      if (folder.entity_id === entry.entity_id || (folder.ancestor_ids ?? []).includes(entry.entity_id)) continue;
      byParent.set(folder.parent_id ?? '', [...(byParent.get(folder.parent_id ?? '') ?? []), folder]);
    }
    const walk = (parent: string, depth: number): { folder: Entity; depth: number }[] =>
      byName(byParent.get(parent) ?? []).flatMap((folder) => [{ folder, depth }, ...walk(folder.entity_id, depth + 1)]);
    return walk(stackId, 0);
  }, [folders, stackId, entry.entity_id]);
  const { run, busy, error } = useStrategy();
  const stack = stacks.find((s) => s.entity_id === stackId);
  const leaving = !!currentStack && stackId !== currentStack;
  const move = async () => {
    if (await run(moveRequest(entry, inStack))) { onClose(); onMoved?.(); }
  };
  const row = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-sm outline-none hover:bg-surface-2 focus-visible:bg-surface-2';
  return (
    <Modal title={`Move “${name}”`} onClose={onClose} width="max-w-md">
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          {entry.entity_type_id === FOLDER ? 'The folder moves with everything in it.' : `The ${KIND_NAME[entry.entity_type_id ?? ''] ?? 'item'} moves with its comments.`}
        </p>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Stack
          <select value={stackId} onChange={(e) => { setStackId(e.target.value); setTarget(null); }}
            className="h-7.5 rounded-control border border-line bg-surface px-2 text-sm font-normal text-fg focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20">
            {stacks.map((s) => <option key={s.entity_id} value={s.entity_id}>{nameOf(s)}</option>)}
          </select>
        </label>
        <div role="listbox" aria-label="Where to move" className="flex max-h-64 flex-col overflow-y-auto rounded-control border border-line p-1">
          <button type="button" role="option" aria-selected={inStack === stackId} onClick={() => setTarget(null)}
            className={`${row} ${inStack === stackId ? 'bg-accent/10' : ''}`}>
            <StackIcon /><span className="truncate font-medium">Top of {stack ? nameOf(stack) : 'the stack'}</span>
          </button>
          {rows.map(({ folder, depth }) => (
            <button key={folder.entity_id} type="button" role="option" aria-selected={inStack === folder.entity_id}
              onClick={() => setTarget(folder.entity_id)} style={{ paddingLeft: 8 + (depth + 1) * 16 }}
              className={`${row} ${inStack === folder.entity_id ? 'bg-accent/10' : ''}`}>
              <FolderIcon /><span className="truncate">{nameOf(folder)}</span>
            </button>
          ))}
        </div>
        {leaving && (
          <p className="text-sm text-muted">
            Whoever can reach it only through its current stack will no longer see it. People it is shared with directly keep access.
          </p>
        )}
        <Problem>{error && errorText(error)}</Problem>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" disabled={busy || inStack === entry.parent_id} onClick={move}>Move here</Button>
        </div>
      </div>
    </Modal>
  );
}
