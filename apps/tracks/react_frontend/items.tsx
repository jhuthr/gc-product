// What several views do with work items: read a project's, change status, type and assignee, create and move.
import { useEffect, useMemo, useRef, useState } from 'react';
import { containsValue, equal, useAuth, useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { Avatar, StatusMark, TypeBadge, useAct, usePersonName, useVocabulary, type Vocabulary } from './data';
import { TracksStrategies } from './generated/strategies';
import {
  ARTIFACT, BOARD, PROJECT, WORK_ITEM, flatOrder, humanize, inOrder, isInside, matchesText, pathOf, suggestedTypes, usable,
  type ArtifactEntity, type BoardEntity, type ProjectEntity, type WorkItemEntity,
} from './model';
import { PersonPicker } from './parts';
import { Button, FOCUS, Field, Modal, Picker, ProjectIcon, TextInput, TypeGlyph, type Option } from './ui';

const shownBefore = new Set<string>();

/**
 * Asks a query again when its view comes back. A view that was closed did not hear what was made meanwhile,
 * and the kernel reuses results a few seconds old without asking.
 */
export function useRefetchOnReturn(key: string, refresh: () => void): void {
  useEffect(() => {
    if (shownBefore.has(key)) refresh(); else shownBefore.add(key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}

/** Every work item in a project, at any depth. */
export function useProjectItems(projectId: string, suspend = true): WorkItemEntity[] {
  const { ids, refresh } = useEntityQuery({ typeIds: [WORK_ITEM], where: containsValue('ancestor_ids', projectId), all: true, suspend, enabled: !!projectId });
  useRefetchOnReturn(`items:${projectId}`, refresh);
  const loaded = useEntities(ids);
  return useMemo(() => loaded.filter(usable).filter((item) => (item.ancestor_ids ?? []).includes(projectId)) as WorkItemEntity[],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [projectId, loaded.map((item) => `${item.entity_id}:${item.version}:${item.sibling_position}:${item.parent_id}:${item.deleted}`).join()]);
}

/** Every artifact in a project. */
export function useProjectArtifacts(projectId: string, suspend = false): ArtifactEntity[] {
  const { ids, refresh } = useEntityQuery({ typeIds: [ARTIFACT], where: containsValue('ancestor_ids', projectId), all: true, suspend, enabled: !!projectId });
  useRefetchOnReturn(`artifacts:${projectId}`, refresh);
  return useEntities(ids).filter(usable).filter((artifact) => (artifact.ancestor_ids ?? []).includes(projectId)) as ArtifactEntity[];
}

export function useBoards(projectId: string, suspend = false): BoardEntity[] {
  const { ids, refresh } = useEntityQuery({ typeIds: [BOARD], parentId: projectId, all: true, suspend, enabled: !!projectId });
  useRefetchOnReturn(`boards:${projectId}`, refresh);
  return inOrder(useEntities(ids).filter(usable) as BoardEntity[]).filter((board) => board.parent_id === projectId);
}

/** The projects the reader can open: their own, then those shared with them. */
export function useMyProjects(): ProjectEntity[] {
  const { principalEntityId: me } = useAuth();
  const mine = useEntityQuery({ typeIds: [PROJECT], where: equal('owner', me ?? ''), all: true });
  const shared = useEntityQuery({ typeIds: [PROJECT], grantedToMe: true, all: true });
  const all = useEntities([...new Set([...mine.ids, ...shared.ids])]).filter(usable) as ProjectEntity[];
  return [...all].sort((a, b) => a.name.localeCompare(b.name));
}

// --- controls --------------------------------------------------------------

export const statusOptions = (vocabulary: Vocabulary, current?: string): Option[] => {
  const options = vocabulary.statuses.map((status) => ({ value: status.slug, label: status.name, icon: <StatusMark slug={status.slug} /> }));
  if (current && !vocabulary.status(current)) options.push({ value: current, label: `${humanize(current)} (removed)`, icon: <StatusMark slug={current} /> });
  return options;
};

export const typeOptions = (vocabulary: Vocabulary, current?: string): Option[] => {
  const options = vocabulary.types.map((type) => ({ value: type.slug, label: type.name, icon: <TypeBadge slug={type.slug} vocabulary={vocabulary} compact /> }));
  if (current && !vocabulary.type(current)) options.push({ value: current, label: `${humanize(current)} (removed)`, icon: <TypeGlyph name="" /> });
  return options;
};

export function StatusPicker({ item, vocabulary, className = '', onChanged }: {
  item: WorkItemEntity; vocabulary: Vocabulary; className?: string; onChanged?: (status: string) => void;
}) {
  const { act } = useAct();
  return (
    <Picker label={`Status of ${item.title}`} className={className} options={statusOptions(vocabulary, item.status)} value={item.status}
      onChange={async (status) => {
        if (status !== item.status && await act(TracksStrategies.updateWorkItem(item.entity_id, { status }))) onChanged?.(status);
      }} />
  );
}

/** Who an item is assigned to: an avatar that opens the people picker. */
export function AssigneeButton({ item, projectId, showName = false }: { item: WorkItemEntity; projectId: string | null; showName?: boolean }) {
  const { principalEntityId: me } = useAuth();
  const { act } = useAct();
  const [picking, setPicking] = useState(false);
  const name = usePersonName(item.assignee, me);
  const label = item.assignee ? `Assigned to ${name}. Change` : 'Assign';
  return (
    <>
      <button type="button" aria-label={`${label}: ${item.title}`} title={label} onClick={(e) => { e.stopPropagation(); setPicking(true); }}
        className={`inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-full text-sm text-fg hover:opacity-80 ${showName ? 'rounded-control pr-1.5' : ''} ${FOCUS}`}>
        <Avatar id={item.assignee} size={showName ? 'md' : 'sm'} />
        {showName && <span className={`truncate ${item.assignee ? '' : 'text-muted'}`}>{item.assignee ? name : 'Unassigned'}</span>}
      </button>
      {picking && (
        <PersonPicker projectId={projectId} value={item.assignee} title="Assign to" allowNone onClose={() => setPicking(false)}
          onPick={(assignee) => void act(TracksStrategies.updateWorkItem(item.entity_id, { assignee }))} />
      )}
    </>
  );
}

/**
 * One line that creates work items: a type, a title, Enter. It stays open so several can be typed in a row;
 * Escape or leaving it empty closes it.
 */
export function NewItemRow({ parentId, vocabulary, parentType, status, types, onClose, onCreated, className = '' }: {
  parentId: string; vocabulary: Vocabulary; parentType?: string | null; status?: string; types?: string[];
  onClose: () => void; onCreated?: (id: string) => void; className?: string;
}) {
  const offeredTypes = types?.length ? vocabulary.types.filter((type) => types.includes(type.slug)) : vocabulary.types;
  const suggested = suggestedTypes(offeredTypes.length ? offeredTypes : vocabulary.types, parentType ? vocabulary.type(parentType) : null);
  const [type, setType] = useState(suggested[0]?.slug ?? vocabulary.types[0]?.slug ?? 'task');
  const [title, setTitle] = useState('');
  const { act } = useAct();
  const input = useRef<HTMLInputElement>(null);
  // Creations run one after another, so a person can type the next title while the last one is being saved
  // and the items land in the order they were entered.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const create = (event: React.FormEvent) => {
    event.preventDefault();
    const wanted = title.trim();
    if (!wanted) return;
    setTitle('');
    input.current?.focus();
    queue.current = queue.current.then(async () => {
      const created = await act<{ work_item_id: string }>(TracksStrategies.createWorkItem(parentId, { title: wanted, type, status }));
      if (created) onCreated?.(created.work_item_id);
      else setTitle((typed) => typed || wanted);
    });
  };
  return (
    <form onSubmit={create} className={`flex min-w-0 items-center gap-1.5 ${className}`}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node) && !title.trim() && !document.querySelector('[role=listbox]')) onClose(); }}>
      <Picker label="Type of the new item" className="w-auto shrink-0" value={type} onChange={setType}
        options={typeOptions(vocabulary).filter((option) => !offeredTypes.length || offeredTypes.some((t) => t.slug === option.value))}
        render={() => <TypeBadge slug={type} vocabulary={vocabulary} compact />} />
      <TextInput ref={input} autoFocus aria-label="Title of the new item" placeholder="What needs doing? Enter to add" maxLength={255}
        value={title} onChange={(e) => setTitle(e.target.value)} className="flex-1"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }} />
      <Button kind="primary" type="submit" disabled={!title.trim()}>Add</Button>
    </form>
  );
}

/** Moves work items under another item, or to the top of a project: this one or another the reader can open. */
export function MoveDialog({ items, projectId, onClose, onMoved }: {
  items: WorkItemEntity[]; projectId: string; onClose: () => void; onMoved?: () => void;
}) {
  const projects = useMyProjects();
  const [toProject, setToProject] = useState(projectId);
  const [query, setQuery] = useState('');
  const [target, setTarget] = useState<string>(projectId);
  const vocabulary = useVocabulary(toProject);
  const candidates = useProjectItems(toProject, false);
  const { act, busy } = useAct();
  const byId = useMemo(() => new Map(candidates.map((item) => [item.entity_id, item])), [candidates]);
  const moving = new Set(items.map((item) => item.entity_id));
  const listed = flatOrder(candidates)
    .filter((item) => ![...moving].some((id) => isInside(item.entity_id, id, byId)))
    .filter((item) => !query || matchesText(item.title, query));
  const projectName = projects.find((project) => project.entity_id === toProject)?.name ?? 'This project';
  const move = async () => {
    const todo = items.filter((item) => item.parent_id !== target);
    const results = await Promise.all(todo.map((item) => act(TracksStrategies.moveWorkItem(item.entity_id, { parent_id: target }))));
    if (results.every(Boolean)) { onClose(); onMoved?.(); }
  };
  const row = 'flex h-8 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left text-sm outline-none hover:bg-surface-2 focus-visible:bg-surface-2';
  return (
    <Modal title={items.length === 1 ? `Move “${items[0].title}”` : `Move ${items.length} items`} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button>
        <Button kind="primary" disabled={busy || items.every((item) => item.parent_id === target)} onClick={move}>Move here</Button></>}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">Everything inside moves with it.</p>
        <Field label="Project">
          <Picker label="Project to move into" value={toProject} onChange={(id) => { setToProject(id); setTarget(id); setQuery(''); }}
            options={(projects.some((p) => p.entity_id === projectId) ? projects : [{ entity_id: projectId, name: 'This project' } as ProjectEntity, ...projects])
              .map((project) => ({ value: project.entity_id, label: project.name, icon: <ProjectIcon /> }))} />
        </Field>
        <Field label="Under">
          <TextInput aria-label="Filter items" placeholder="Filter items" value={query} onChange={(e) => setQuery(e.target.value)} />
        </Field>
        <div role="listbox" aria-label="Where to move" className="flex max-h-64 flex-col overflow-y-auto rounded-control border border-line p-1">
          {!query && (
            <button type="button" role="option" aria-selected={target === toProject} onClick={() => setTarget(toProject)}
              className={`${row} ${target === toProject ? 'bg-accent/10' : ''}`}>
              <ProjectIcon /><span className="truncate font-medium">Top of {projectName}</span>
            </button>
          )}
          {listed.map((item) => (
            <button key={item.entity_id} type="button" role="option" aria-selected={target === item.entity_id} onClick={() => setTarget(item.entity_id)}
              className={`${row} ${target === item.entity_id ? 'bg-accent/10' : ''}`}
              style={{ paddingLeft: 8 + (query ? 0 : (pathOf(item, byId).length + 1) * 16) }}>
              <TypeBadge slug={item.type} vocabulary={vocabulary} compact /><span className="truncate">{item.title}</span>
            </button>
          ))}
          {query && !listed.length && <p className="px-2 py-1.5 text-sm text-muted">Nothing matches.</p>}
        </div>
      </div>
    </Modal>
  );
}
