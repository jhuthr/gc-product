// A board: its project's work items of some types, in columns by status. Dragging a card changes its status.
/// <reference path="./dnd-kit.d.ts" />
import { useEffect, useMemo, useState } from 'react';
import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { OpenLink, Skeleton, defineView, entityPath, useEntity, useHost } from '@graphcore/react-kernel';

import { ItemLink, StatusMark, TypeBadge, kernel, useAct, usePeek, useProjectOf, useReviewStatuses, useVocabulary, type Vocabulary } from './data';
import { TracksStrategies } from './generated/strategies';
import { AssigneeButton, NewItemRow, statusOptions, typeOptions, useProjectArtifacts, useProjectItems } from './items';
import {
  BOARD, humanize, layoutBoard, matchesText, pathOf, plural, usable, type ArtifactEntity, type BoardEntity, type ProjectEntity,
  type ReviewStatus, type WorkItemEntity,
} from './model';
import { DeleteDialog, PageHeader, ShortcutSheet, useShortcuts } from './parts';
import { ItemPeeks } from './WorkItemView';
import {
  AppRoot, ArtifactIcon, BoardIcon, Button, ChevronIcon, EmptyState, Field, GearIcon, IconButton, Modal, Notice, Picker, PlusIcon,
  SearchIcon, TextInput, TrashIcon, Unavailable, XIcon, useToast,
} from './ui';

const toggled = <T,>(list: T[], value: T): T[] => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

/** A board's columns and cards. Placed by the board's own view and by the project's Boards tab. */
export function BoardPane({ board, project }: { board: BoardEntity; project: ProjectEntity }) {
  const projectId = project.entity_id;
  const vocabulary = useVocabulary(projectId);
  const items = useProjectItems(projectId);
  const artifacts = useProjectArtifacts(projectId);
  const reviewOf = useReviewStatuses(artifacts);
  const { act } = useAct();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [settings, setSettings] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  // A card shows in its new column at once; the overlay clears when the server's item says the same.
  const [pending, setPending] = useState<Record<string, string>>({});

  useEffect(() => {
    const settled = Object.keys(pending).filter((id) => items.find((item) => item.entity_id === id)?.status === pending[id]);
    if (settled.length) setPending((now) => Object.fromEntries(Object.entries(now).filter(([id]) => !settled.includes(id))));
  }, [items, pending]);

  const shown = useMemo(() => items.map((item) => (pending[item.entity_id] ? { ...item, status: pending[item.entity_id] } : item)), [items, pending]);
  const byId = useMemo(() => new Map(items.map((item) => [item.entity_id, item])), [items]);
  const layout = useMemo(() => layoutBoard(board, shown, vocabulary.statuses, query.trim() ? (item) => matchesText(item.title, query) : undefined),
    [board, shown, vocabulary.statuses, query]);
  const artifactsOf = useMemo(() => {
    const map = new Map<string, ArtifactEntity[]>();
    for (const artifact of artifacts) map.set(artifact.parent_id ?? '', [...(map.get(artifact.parent_id ?? '') ?? []), artifact]);
    return map;
  }, [artifacts]);
  const total = layout.columns.reduce((sum, column) => sum + column.cards.length, 0);

  const setStatus = async (item: WorkItemEntity, status: string, undoable = true) => {
    const from = item.status;
    if (from === status) return;
    setPending((now) => ({ ...now, [item.entity_id]: status }));
    const done = await act(TracksStrategies.updateWorkItem(item.entity_id, { status }));
    if (!done) { setPending((now) => Object.fromEntries(Object.entries(now).filter(([id]) => id !== item.entity_id))); return; }
    if (undoable) {
      toast.say(`Moved “${item.title}” to ${vocabulary.status(status)?.name ?? humanize(status)}`, {
        label: 'Undo', run: () => void setStatus({ ...item, status }, from, false),
      });
    }
  };

  // A mouse drags at once; a finger holds a card a moment first, so a swipe that starts on a card scrolls.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );
  const onDragEnd = async (event: DragEndEvent) => {
    setDragging(null);
    const item = byId.get(String(event.active.id));
    const over = event.over ? String(event.over.id) : null;
    if (!item || !over) return;
    const onCard = byId.get(over);
    const status = onCard ? (pending[onCard.entity_id] ?? onCard.status) : over.replace(/^column:/, '');
    const current = pending[item.entity_id] ?? item.status;
    if (status !== current) await setStatus({ ...item, status: current }, status);
    // Dropped on a card beside it in the outline: it takes that card's place.
    if (onCard && onCard.entity_id !== item.entity_id && onCard.parent_id === item.parent_id) {
      const below = (item.sibling_position ?? 0) < (onCard.sibling_position ?? 0);
      await act(below ? kernel.after(item.entity_id, onCard.entity_id) : kernel.before(item.entity_id, onCard.entity_id));
    }
  };
  /** Shift+Arrow on a card moves it one column over. */
  const shift = (item: WorkItemEntity, by: number) => {
    const at = board.statuses.indexOf(pending[item.entity_id] ?? item.status);
    const next = board.statuses[at + by];
    if (at >= 0 && next) void setStatus(item, next);
  };
  const addColumn = (slug: string) => void act(TracksStrategies.updateBoard(board.entity_id, { statuses: [...board.statuses, slug] }));

  useShortcuts({ '?': () => setHelp(true) });
  const draggedItem = dragging ? byId.get(dragging) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="relative min-w-40 flex-1 sm:max-w-xs">
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"><SearchIcon /></span>
          <TextInput type="search" aria-label="Filter cards by title" placeholder="Filter cards" value={query} onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-7.5" onKeyDown={(e) => { if (e.key === 'Escape') setQuery(''); }} />
        </div>
        <span className="text-xs text-muted">
          {board.types.length ? board.types.map((slug) => vocabulary.type(slug)?.name ?? humanize(slug)).join(', ') : 'All types'}
        </span>
        <span className="flex-1" />
        <span className="text-xs tabular-nums text-muted" aria-live="polite">{plural(total, 'card')}</span>
        <Button onClick={() => setSettings(true)}><GearIcon />Board settings</Button>
      </div>

      {(layout.leftOut.length > 0 || layout.unknown > 0) && (
        <div className="flex shrink-0 flex-col gap-1.5 border-b border-line bg-surface px-3 py-2">
          {layout.leftOut.map(({ status, count }) => (
            <Notice key={status.slug} tone="warn"
              action={<Button size="sm" onClick={() => addColumn(status.slug)}><PlusIcon />Add column</Button>}>
              {plural(count, 'item')} in <strong className="font-semibold">{status.name}</strong> {count === 1 ? 'isn’t' : 'aren’t'} shown: this board has no column for that status.
            </Notice>
          ))}
          {layout.unknown > 0 && (
            <Notice tone="warn">{plural(layout.unknown, 'item')} {layout.unknown === 1 ? 'has' : 'have'} a status that was removed from the project. Open the outline to give {layout.unknown === 1 ? 'it' : 'them'} a new one.</Notice>
          )}
        </div>
      )}

      {board.statuses.length === 0 ? (
        <div className="p-6">
          <EmptyState icon={<BoardIcon />} title="This board has no columns" action={<Button kind="primary" onClick={() => setSettings(true)}>Choose columns</Button>}>
            Pick the statuses this board shows as columns.
          </EmptyState>
        </div>
      ) : (
        <DndContext sensors={sensors} onDragStart={(e) => setDragging(String(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
          <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto bg-canvas p-3 [&>*:first-child]:ml-auto [&>*:last-child]:mr-auto" role="group" aria-label={`Columns of ${board.name}`}>
            {layout.columns.map((column) => (
              <Column key={column.slug} slug={column.slug} name={column.name} known={column.known} count={column.cards.length}
                adding={adding === column.slug} onAdd={() => setAdding(column.slug)}
                footer={adding === column.slug && (
                  <NewItemRow parentId={projectId} vocabulary={vocabulary} status={column.slug} types={board.types} onClose={() => setAdding(null)}
                    className="flex-wrap rounded-control border border-line bg-surface p-1.5 [&>input]:min-w-24" />
                )}>
                {column.cards.map((item) => (
                  <Card key={item.entity_id} item={item} vocabulary={vocabulary} projectId={projectId} parent={pathOf(item, byId)[0] ?? null}
                    artifacts={artifactsOf.get(item.entity_id) ?? []} reviewOf={reviewOf} hidden={dragging === item.entity_id}
                    saving={!!pending[item.entity_id]} onShift={(by) => shift(item, by)} />
                ))}
                {column.cards.length === 0 && adding !== column.slug && (
                  <p className="px-1 py-3 text-center text-xs text-muted">{query ? 'No matching cards' : 'Nothing here'}</p>
                )}
              </Column>
            ))}
          </div>
          <DragOverlay dropAnimation={null}>
            {draggedItem && (
              <div className="tracks-app w-64 rotate-1 rounded-control border border-line bg-surface p-2.5 text-sm shadow-lg">
                <span className="flex items-start gap-2"><TypeBadge slug={draggedItem.type} vocabulary={vocabulary} compact /><span className="line-clamp-2">{draggedItem.title}</span></span>
              </div>
            )}
          </DragOverlay>
        </DndContext>
      )}

      {settings && <BoardSettings board={board} vocabulary={vocabulary} onClose={() => setSettings(false)} />}
      {help && (
        <ShortcutSheet onClose={() => setHelp(false)} shortcuts={[
          ['Enter', 'Open the focused card'], ['Shift → ←', 'Move the card one column'], ['?', 'Show shortcuts'],
        ]} />
      )}
    </div>
  );
}

function Column({ slug, name, known, count, children, footer, adding, onAdd }: {
  slug: string; name: string; known: boolean; count: number; children: React.ReactNode; footer: React.ReactNode; adding: boolean; onAdd: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${slug}` });
  return (
    <section ref={setNodeRef} aria-label={`${name}, ${plural(count, 'card')}`} data-column={slug}
      className={`flex max-h-full min-w-72 max-w-md flex-1 basis-72 flex-col rounded-window border bg-surface-2/60 transition-colors ${isOver ? 'border-accent bg-accent/8' : 'border-line'}`}>
      <header className="flex h-10 shrink-0 items-center gap-2 px-3">
        <StatusMark slug={slug} />
        <h3 className="min-w-0 truncate text-sm font-semibold" title={known ? undefined : 'This status was removed from the project'}>{name}</h3>
        <span className="rounded-full bg-surface px-1.5 text-xs tabular-nums text-muted">{count}</span>
        <span className="flex-1" />
        <IconButton label={`Add an item to ${name}`} onClick={onAdd} className="size-6.5"><PlusIcon /></IconButton>
      </header>
      <ul className="flex min-h-12 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-2">{children}</ul>
      {adding && <div className="shrink-0 px-2 pb-2">{footer}</div>}
    </section>
  );
}

function Card({ item, vocabulary, projectId, parent, artifacts, reviewOf, hidden, saving, onShift }: {
  item: WorkItemEntity; vocabulary: Vocabulary; projectId: string; parent: WorkItemEntity | null; artifacts: ArtifactEntity[];
  reviewOf: Map<string, ReviewStatus>; hidden: boolean; saving: boolean; onShift: (by: number) => void;
}) {
  const drag = useDraggable({ id: item.entity_id });
  const target = useDroppable({ id: item.entity_id });
  const host = useHost();
  const peek = usePeek();
  const inReview = artifacts.filter((artifact) => reviewOf.get(artifact.entity_id) === 'in_review').length;
  const approved = artifacts.filter((artifact) => reviewOf.get(artifact.entity_id) === 'approved').length;
  return (
    <li ref={target.setNodeRef}>
      <div ref={drag.setNodeRef} {...drag.listeners} role="group" tabIndex={0} data-card={item.entity_id} aria-roledescription="Card"
        aria-label={`${item.title}. ${vocabulary.type(item.type)?.name ?? humanize(item.type)}. Shift and arrow keys move it between columns.`}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); onShift(e.key === 'ArrowRight' ? 1 : -1); }
          else if (e.key === 'Enter') { e.preventDefault(); if (peek) peek(item.entity_id); else void host.open(entityPath(item.entity_id)); }
        }}
        className={`flex cursor-grab touch-manipulation select-none flex-col gap-2 rounded-control border border-line bg-surface p-2.5 text-sm shadow-xs outline-none transition-shadow hover:shadow-sm focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/25 ${hidden ? 'opacity-30' : ''} ${saving ? 'opacity-70' : ''} ${target.isOver && !hidden ? 'border-accent' : ''}`}>
        <ItemLink id={item.entity_id} tabIndex={-1} className="line-clamp-3 font-medium leading-snug text-fg outline-none hover:underline">{item.title}</ItemLink>
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <TypeBadge slug={item.type} vocabulary={vocabulary} compact />
          {parent && <span className="min-w-0 truncate" title={`In ${parent.title}`}>{parent.title}</span>}
          <span className="flex-1" />
          {artifacts.length > 0 && (
            <span className={`inline-flex shrink-0 items-center gap-0.5 tabular-nums ${inReview ? 'text-warn' : approved === artifacts.length ? 'text-good' : ''}`}
              title={`${plural(artifacts.length, 'artifact')}${inReview ? `, ${inReview} in review` : ''}${approved ? `, ${approved} approved` : ''}`}>
              <ArtifactIcon />{artifacts.length}
            </span>
          )}
          <span onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} className="flex"><AssigneeButton item={item} projectId={projectId} /></span>
        </div>
      </div>
    </li>
  );
}

/** A board's name, the types it shows and its columns in order. */
export function BoardSettings({ board, vocabulary, onClose, onDeleted }: { board: BoardEntity; vocabulary: Vocabulary; onClose: () => void; onDeleted?: () => void }) {
  const { act, busy } = useAct();
  const [name, setName] = useState(board.name);
  const [deleting, setDeleting] = useState(false);
  const save = (patch: { name?: string; types?: string[]; statuses?: string[] }) => act(TracksStrategies.updateBoard(board.entity_id, patch));
  const move = (index: number, by: number) => {
    const next = [...board.statuses];
    const [slug] = next.splice(index, 1);
    next.splice(index + by, 0, slug);
    void save({ statuses: next });
  };
  const unused = statusOptions(vocabulary).filter((option) => !board.statuses.includes(option.value));
  if (deleting) {
    return <DeleteDialog ids={[board.entity_id]} title={`Delete “${board.name}”?`} what="the board. Its work items stay in the project" onClose={() => setDeleting(false)}
      onDeleted={() => { onClose(); onDeleted?.(); }} />;
  }
  return (
    <Modal title="Board settings" onClose={onClose} width="max-w-md"
      footer={<><Button kind="ghost" className="mr-auto text-bad" onClick={() => setDeleting(true)}><TrashIcon />Delete board</Button><Button kind="primary" onClick={onClose}>Done</Button></>}>
      <div className="flex flex-col gap-4">
        <Field label="Name" htmlFor="board-name">
          <TextInput id="board-name" value={name} maxLength={255} onChange={(e) => setName(e.target.value)}
            onBlur={() => { if (name.trim() && name.trim() !== board.name) void save({ name: name.trim() }); else setName(board.name); }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </Field>
        <Field label="Types" hint="The work item types this board shows. With none chosen it shows every type.">
          <Picker label="Types this board shows" multiple value={board.types} options={typeOptions(vocabulary)} placeholder="All types"
            onChange={(slug) => void save({ types: toggled(board.types, slug) })}
            render={(chosen) => (chosen.length ? <span className="truncate">{chosen.map((c) => c.label).join(', ')}</span> : <span className="text-muted">All types</span>)} />
        </Field>
        <Field label="Columns" hint="One column per status, left to right.">
          <ol className="flex flex-col gap-1" aria-label="Columns in order">
            {board.statuses.map((slug, index) => (
              <li key={slug} className="flex h-8 items-center gap-2 rounded-control border border-line bg-surface pl-2 pr-1 text-sm">
                <StatusMark slug={slug} /><span className="min-w-0 flex-1 truncate">{vocabulary.status(slug)?.name ?? `${humanize(slug)} (removed)`}</span>
                <IconButton label={`Move ${humanize(slug)} left`} disabled={busy || index === 0} onClick={() => move(index, -1)} className="size-6.5 -rotate-90"><ChevronIcon /></IconButton>
                <IconButton label={`Move ${humanize(slug)} right`} disabled={busy || index === board.statuses.length - 1} onClick={() => move(index, 1)} className="size-6.5 rotate-90"><ChevronIcon /></IconButton>
                <IconButton label={`Remove the ${humanize(slug)} column`} disabled={busy} onClick={() => void save({ statuses: board.statuses.filter((s) => s !== slug) })} className="size-6.5"><XIcon /></IconButton>
              </li>
            ))}
            {board.statuses.length === 0 && <li className="text-sm text-muted">No columns yet.</li>}
          </ol>
          {unused.length > 0 && (
            <Picker label="Add a column" value={null} placeholder="Add a column" options={unused} className="mt-1"
              onChange={(slug) => void save({ statuses: [...board.statuses, slug] })} />
          )}
        </Field>
      </div>
    </Modal>
  );
}

export function NewBoardDialog({ projectId, vocabulary, onClose, onCreated }: { projectId: string; vocabulary: Vocabulary; onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const { act, busy } = useAct();
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    const created = await act<{ board_id: string }>(TracksStrategies.createBoard(projectId, {
      name: name.trim(), types, statuses: vocabulary.statuses.map((status) => status.slug),
    }));
    if (created) { onClose(); onCreated(created.board_id); }
  };
  return (
    <Modal title="New board" onClose={onClose} width="max-w-md">
      <form onSubmit={create} className="flex flex-col gap-3">
        <Field label="Name" htmlFor="new-board-name">
          <TextInput id="new-board-name" autoFocus required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} placeholder="Such as Sprint board" />
        </Field>
        <Field label="Types" hint="Leave empty to show every type. Columns start as all of the project’s statuses; change them in the board’s settings.">
          <Picker label="Types this board shows" multiple value={types} options={typeOptions(vocabulary)} onChange={(slug) => setTypes((now) => toggled(now, slug))}
            render={(chosen) => (chosen.length ? <span className="truncate">{chosen.map((c) => c.label).join(', ')}</span> : <span className="text-muted">All types</span>)} />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy || !name.trim()}>Create board</Button>
        </div>
      </form>
    </Modal>
  );
}

export const BoardSkeleton = () => (
  <div className="flex gap-3 p-3" aria-hidden>
    {[3, 2, 4, 1].map((cards, column) => (
      <div key={column} className="flex w-72 shrink-0 flex-col gap-2 rounded-window border border-line bg-surface-2/60 p-2">
        <Skeleton width={96} height={16} className="m-1" />
        {Array.from({ length: cards }, (_, i) => <Skeleton key={i} height={64} className="w-full" />)}
      </div>
    ))}
  </div>
);

function BoardPage({ entityId }: { entityId?: string | null }) {
  const board = useEntity(entityId, { suspend: true }) as BoardEntity | null;
  const project = useProjectOf(board);
  if (!usable(board) || !project) return <Unavailable what="board" />;
  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      <ItemPeeks>
      <PageHeader back={{ to: entityPath(project.entity_id), label: `Back to ${project.name}` }}
        title={<>
          <OpenLink to={entityPath(project.entity_id)} className="truncate text-sm text-muted hover:text-fg hover:underline max-sm:hidden">{project.name}</OpenLink>
          <span className="text-muted max-sm:hidden" aria-hidden>/</span>
          <h1 className="truncate text-base font-semibold tracking-tight">{board.name}</h1>
        </>} />
      <BoardPane board={board} project={project} />
      </ItemPeeks>
    </AppRoot>
  );
}

export const BoardView = defineView('tracks.board', BoardPage, { defaultFor: [BOARD], label: 'Board', fallback: <BoardSkeleton /> });
