// A project's outline: the tree of its work items, to create, nest, reorder, move and change in place.
/// <reference path="./dnd-kit.d.ts" />
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragMoveEvent } from '@dnd-kit/core';
import { entityPath, useHost } from '@graphcore/react-kernel';

import { ItemLink, TypeBadge, kernel, useAct, usePeek, type Vocabulary } from './data';
import { TracksStrategies } from './generated/strategies';
import { AssigneeButton, MoveDialog, NewItemRow, StatusPicker, statusOptions, typeOptions } from './items';
import {
  childrenByParent, isInside, matchesText, outlineRows, plural, type OutlineRow, type ProjectEntity, type WorkItemEntity,
} from './model';
import { DeleteDialog, ShortcutSheet, takesWithIt, useOpenElsewhere, useShortcuts } from './parts';
import {
  Button, ChevronIcon, DotsIcon, EmptyState, ExternalIcon, GripIcon, Menu, MoveIcon, OutlineIcon, Picker, PlusIcon, SearchIcon,
  TextInput, TrashIcon, XIcon, useToast,
} from './ui';
import { StatusMark } from './data';

type Zone = 'before' | 'inside' | 'after';
interface Drop { id: string; zone: Zone }

// Taller on a touch screen, so a row and its controls take a finger.
const ROW = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches ? 44 : 36;
// Where a top-level row's expander starts, and how far each level sits in from the one above.
const LEAD = 34;
const STEP = 20;
const WINDOW_FROM = 150;

const toggled = <T,>(list: T[], value: T): T[] => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);

export function Outline({ project, items, vocabulary, expanded, onExpanded }: {
  project: ProjectEntity; items: WorkItemEntity[]; vocabulary: Vocabulary; expanded: string[]; onExpanded: (ids: string[]) => void;
}) {
  const projectId = project.entity_id;
  const { act } = useAct();
  const toast = useToast();
  const host = useHost();
  const peek = usePeek();
  const [query, setQuery] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [creating, setCreating] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [moving, setMoving] = useState<WorkItemEntity[] | null>(null);
  const [deleting, setDeleting] = useState<WorkItemEntity[] | null>(null);
  const [help, setHelp] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const filter = useRef<HTMLInputElement>(null);

  const byId = useMemo(() => new Map(items.map((item) => [item.entity_id, item])), [items]);
  const byParent = useMemo(() => childrenByParent(items), [items]);
  const filtering = !!query.trim() || types.length > 0 || statuses.length > 0;
  const matches = filtering
    ? (item: WorkItemEntity) => matchesText(item.title, query) && (!types.length || types.includes(item.type)) && (!statuses.length || statuses.includes(item.status))
    : undefined;
  const open = useMemo(() => new Set(expanded), [expanded]);
  const expandable = useMemo(() => items.filter((item) => byParent.has(item.entity_id)).map((item) => item.entity_id), [items, byParent]);
  const allOpen = expandable.every((id) => open.has(id));
  const rows = useMemo(() => outlineRows(items, projectId, open, matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [items, projectId, open, query, types.join(), statuses.join()]);
  const selected = selection.map((id) => byId.get(id)).filter((item): item is WorkItemEntity => !!item);
  // A long outline draws only the rows near what is in view. When it turns long (a large expand, the new item
  // row closing) the window starts where the list is already scrolled to, not at the top.
  const windowed = rows.length > WINDOW_FROM && !creating;
  useLayoutEffect(() => {
    if (windowed && scroller.current) setScrollTop(scroller.current.scrollTop);
  }, [windowed]);
  /** The selected items that are not inside another selected one: what a bulk move or delete acts on. */
  const outermost = selected.filter((item) => !selected.some((other) => other !== item && isInside(item.entity_id, other.entity_id, byId)));

  const setOpen = (id: string, on: boolean) => { if (open.has(id) !== on) onExpanded(on ? [...expanded, id] : expanded.filter((x) => x !== id)); };
  /** Focuses a row, first scrolling it into the drawn window when the outline is long. */
  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocused(id);
    const box = scroller.current;
    const index = rows.findIndex((r) => r.item.entity_id === id);
    if (windowed && box && index >= 0) {
      const top = index * ROW;
      if (top < box.scrollTop || top + ROW > box.scrollTop + box.clientHeight) {
        box.scrollTop = Math.max(0, top - box.clientHeight / 2);
        setScrollTop(box.scrollTop);
      }
    }
    // The row may be drawn a frame or two later, once the window has moved to it.
    const attempt = (frames: number) => requestAnimationFrame(() => {
      const row = box?.querySelector<HTMLElement>(`[data-row="${CSS.escape(id)}"]`);
      if (row) row.focus(); else if (frames > 0) attempt(frames - 1);
    });
    attempt(3);
  };
  const startCreating = (parentId: string) => { if (parentId !== projectId) setOpen(parentId, true); setCreating(parentId); };

  /** Puts an item before, inside or after another, and offers to undo it. */
  const place = async (item: WorkItemEntity, target: WorkItemEntity, zone: Zone) => {
    if (item.entity_id === target.entity_id) return;
    if (isInside(target.entity_id, item.entity_id, byId)) { toast.fail(new Error('An item can’t be moved inside itself.')); return; }
    const from = item.parent_id ?? projectId;
    const siblings = byParent.get(from) ?? [];
    const was = siblings.findIndex((s) => s.entity_id === item.entity_id);
    const next = siblings[was + 1];
    const previous = siblings[was - 1];
    const to = zone === 'inside' ? target.entity_id : (target.parent_id ?? projectId);
    if (to !== from && !(await act(TracksStrategies.moveWorkItem(item.entity_id, { parent_id: to })))) return;
    if (zone === 'before' && !(await act(kernel.before(item.entity_id, target.entity_id)))) return;
    if (zone === 'after' && !(await act(kernel.after(item.entity_id, target.entity_id)))) return;
    if (zone === 'inside') setOpen(target.entity_id, true);
    toast.say(`Moved “${item.title}”`, {
      label: 'Undo',
      run: async () => {
        if (to !== from) await act(TracksStrategies.moveWorkItem(item.entity_id, { parent_id: from }));
        if (next) await act(kernel.before(item.entity_id, next.entity_id));
        else if (previous) await act(kernel.after(item.entity_id, previous.entity_id));
      },
    });
  };

  /** Alt+Arrow: up and down among siblings, right into the item above, left out to after the parent. */
  const nudge = (item: WorkItemEntity, key: string) => {
    const siblings = byParent.get(item.parent_id ?? projectId) ?? [];
    const at = siblings.findIndex((s) => s.entity_id === item.entity_id);
    const parent = byId.get(item.parent_id ?? '');
    if (key === 'ArrowUp' && at > 0) void place(item, siblings[at - 1], 'before');
    else if (key === 'ArrowDown' && at < siblings.length - 1) void place(item, siblings[at + 1], 'after');
    else if (key === 'ArrowRight' && at > 0) void place(item, siblings[at - 1], 'inside');
    else if (key === 'ArrowLeft' && parent) void place(item, parent, 'after');
    else return;
    focusRow(item.entity_id);
  };

  const onRowKey = (event: React.KeyboardEvent, row: OutlineRow) => {
    if (event.target !== event.currentTarget) return;
    const { item } = row;
    const at = rows.findIndex((r) => r.item.entity_id === item.entity_id);
    const arrows = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'];
    if (event.altKey && arrows.includes(event.key)) { event.preventDefault(); nudge(item, event.key); return; }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); focusRow(rows[at + 1]?.item.entity_id); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); focusRow(rows[at - 1]?.item.entity_id); }
    else if (event.key === 'Home') { event.preventDefault(); focusRow(rows[0]?.item.entity_id); }
    else if (event.key === 'End') { event.preventDefault(); focusRow(rows[rows.length - 1]?.item.entity_id); }
    else if (event.key === 'ArrowRight') {
      event.preventDefault();
      if (row.childCount && !open.has(item.entity_id)) setOpen(item.entity_id, true);
      else if (row.childCount) focusRow(rows[at + 1]?.item.entity_id);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      if (row.childCount && open.has(item.entity_id) && !filtering) setOpen(item.entity_id, false);
      else if (item.parent_id !== projectId) focusRow(item.parent_id ?? undefined);
    } else if (event.key === 'Enter') { event.preventDefault(); if (peek) peek(item.entity_id); else void host.open(entityPath(item.entity_id)); }
    else if (event.key === ' ') { event.preventDefault(); setSelection((now) => toggled(now, item.entity_id)); }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); setDeleting([item]); }
  };

  useShortcuts({
    c: (e) => { e.preventDefault(); startCreating(focused && byId.has(focused) && document.activeElement?.getAttribute('data-row') === focused ? focused : projectId); },
    '/': (e) => { e.preventDefault(); filter.current?.focus(); },
    '?': () => setHelp(true),
    Escape: () => { if (selection.length) setSelection([]); },
  });

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const onDragMove = (event: DragMoveEvent) => {
    const over = event.over;
    const moved = event.active.rect.current.translated;
    if (!over || !moved || over.id === event.active.id) { setDrop(null); return; }
    const middle = moved.top + moved.height / 2;
    const offset = (middle - over.rect.top) / over.rect.height;
    setDrop({ id: String(over.id), zone: offset < 0.3 ? 'before' : offset > 0.7 ? 'after' : 'inside' });
  };
  const onDragEnd = (event: DragEndEvent) => {
    const item = byId.get(String(event.active.id));
    const target = drop && byId.get(drop.id);
    const zone = drop?.zone;
    setDragging(null); setDrop(null);
    if (item && target && zone) void place(item, target, zone);
  };

  const height = scroller.current?.clientHeight ?? 800;
  const first = windowed ? Math.max(0, Math.floor(scrollTop / ROW) - 12) : 0;
  const last = windowed ? Math.min(rows.length, Math.ceil((scrollTop + height) / ROW) + 12) : rows.length;
  const drawn = rows.slice(first, last);
  // The tree keeps one tab stop among the rows it draws.
  const tabbable = focused && drawn.some((r) => r.item.entity_id === focused) ? focused : drawn[0]?.item.entity_id;
  const draggedItem = dragging ? byId.get(dragging) : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-surface px-3 py-2">
        <div className="relative min-w-40 flex-1 sm:max-w-xs">
          <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"><SearchIcon /></span>
          <TextInput ref={filter} type="search" aria-label="Filter items by title" placeholder="Filter items" value={query}
            onChange={(e) => setQuery(e.target.value)} className="w-full pl-7.5"
            onKeyDown={(e) => { if (e.key === 'Escape') { setQuery(''); e.currentTarget.blur(); } }} />
        </div>
        <Picker label="Filter by type" multiple className="w-auto" value={types} onChange={(slug) => setTypes((now) => toggled(now, slug))}
          options={typeOptions(vocabulary)} render={(chosen) => <span className={chosen.length ? '' : 'text-muted'}>{chosen.length ? `Type: ${chosen.length === 1 ? chosen[0].label : chosen.length}` : 'Type'}</span>} />
        <Picker label="Filter by status" multiple className="w-auto" value={statuses} onChange={(slug) => setStatuses((now) => toggled(now, slug))}
          options={statusOptions(vocabulary)} render={(chosen) => <span className={chosen.length ? '' : 'text-muted'}>{chosen.length ? `Status: ${chosen.length === 1 ? chosen[0].label : chosen.length}` : 'Status'}</span>} />
        {filtering && <Button kind="ghost" onClick={() => { setQuery(''); setTypes([]); setStatuses([]); }}><XIcon />Clear</Button>}
        <span className="flex-1" />
        <span className="text-xs tabular-nums text-muted" aria-live="polite">
          {filtering ? `${rows.filter((row) => matches!(row.item)).length} of ${items.length}` : plural(items.length, 'item')}
        </span>
        {expandable.length > 0 && !filtering && (
          <Button kind="ghost" onClick={() => onExpanded(allOpen ? [] : expandable)}>{allOpen ? 'Collapse all' : 'Expand all'}</Button>
        )}
        <Button kind="primary" onClick={() => startCreating(projectId)}><PlusIcon />New item</Button>
      </div>

      {selection.length > 0 && (
        <div role="toolbar" aria-label="Selected items" className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line bg-accent/8 px-3 py-1.5 text-sm">
          <span className="font-medium">{plural(selected.length, 'item')} selected</span>
          <Picker label="Set status of selected items" className="w-auto" value={null} placeholder="Set status" options={statusOptions(vocabulary)}
            onChange={async (status) => {
              const changed = selected.filter((item) => item.status !== status);
              const done = await Promise.all(changed.map((item) => act(TracksStrategies.updateWorkItem(item.entity_id, { status }))));
              const count = done.filter(Boolean).length;
              if (count) {
                toast.say(`Set ${plural(count, 'item')} to ${vocabulary.status(status)?.name ?? status}`, {
                  label: 'Undo',
                  run: () => changed.forEach((item, i) => { if (done[i]) void act(TracksStrategies.updateWorkItem(item.entity_id, { status: item.status })); }),
                });
              }
            }} />
          <Button onClick={() => setMoving(outermost)}><MoveIcon />Move</Button>
          <Button onClick={() => setDeleting(outermost)}><TrashIcon />Delete</Button>
          <span className="flex-1" />
          <Button kind="ghost" onClick={() => setSelection([])}>Clear selection</Button>
        </div>
      )}

      <div ref={scroller} onScroll={(e) => { if (windowed) setScrollTop(e.currentTarget.scrollTop); }} className="min-h-0 flex-1 overflow-y-auto bg-canvas">
        <div className="mx-auto w-full max-w-5xl px-2 py-3 sm:px-4">
          {items.length === 0 && creating === null ? (
            <EmptyState icon={<OutlineIcon />} title="Nothing in this project yet"
              action={<Button kind="primary" onClick={() => startCreating(projectId)}><PlusIcon />Add the first item</Button>}>
              Start with an epic or a task. Items nest as deep as the work does: drag one onto another, or add one inside it.
            </EmptyState>
          ) : rows.length === 0 && filtering ? (
            <EmptyState icon={<SearchIcon />} title="Nothing matches these filters"
              action={<Button onClick={() => { setQuery(''); setTypes([]); setStatuses([]); }}>Clear filters</Button>} />
          ) : (
            <DndContext sensors={sensors} onDragStart={(e) => setDragging(String(e.active.id))} onDragMove={onDragMove} onDragEnd={onDragEnd}
              onDragCancel={() => { setDragging(null); setDrop(null); }}>
              <div className="rounded-window border border-line bg-surface shadow-xs">
              <div role="tree" aria-label={`Work items in ${project.name}`} aria-multiselectable>
                {first > 0 && <div style={{ height: first * ROW }} aria-hidden />}
                {drawn.map((row) => (
                  <div key={row.item.entity_id} role="none">
                    <Row row={row} vocabulary={vocabulary} projectId={projectId}
                      open={filtering || open.has(row.item.entity_id)} canToggle={!filtering}
                      selected={selection.includes(row.item.entity_id)} tabbable={row.item.entity_id === tabbable}
                      drop={drop?.id === row.item.entity_id ? drop.zone : null} dimmed={!!matches && !matches(row.item)}
                      dragging={dragging !== null && isInside(row.item.entity_id, dragging, byId)}
                      onToggle={() => setOpen(row.item.entity_id, !open.has(row.item.entity_id))}
                      onSelect={() => setSelection((now) => toggled(now, row.item.entity_id))}
                      onFocus={() => setFocused(row.item.entity_id)} onKeyDown={(e) => onRowKey(e, row)}
                      onAdd={() => startCreating(row.item.entity_id)} onMove={() => setMoving([row.item])} onDelete={() => setDeleting([row.item])} />
                    {creating === row.item.entity_id && (
                      <div role="treeitem" aria-level={row.depth + 2} aria-selected={false} aria-label={`New item inside ${row.item.title}`}
                        className="border-b border-line-soft bg-surface-2/40 py-1.5 pr-3" style={{ paddingLeft: LEAD + (row.depth + 1) * STEP }}>
                        <NewItemRow parentId={row.item.entity_id} parentType={row.item.type} vocabulary={vocabulary} onClose={() => setCreating(null)} />
                      </div>
                    )}
                  </div>
                ))}
                {last < rows.length && <div style={{ height: (rows.length - last) * ROW }} aria-hidden />}
              </div>
                {creating === projectId ? (
                  <div className="px-3 py-1.5"><NewItemRow parentId={projectId} vocabulary={vocabulary} onClose={() => setCreating(null)} /></div>
                ) : !filtering && (
                  <button type="button" onClick={() => startCreating(projectId)}
                    className="flex h-9 w-full items-center gap-2 rounded-b-window px-3 text-left text-sm text-muted outline-none hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2">
                    <PlusIcon />Add item
                  </button>
                )}
              </div>
              <DragOverlay dropAnimation={null}>
                {draggedItem && (
                  <div className="tracks-app flex h-9 w-72 items-center gap-2 rounded-control border border-line bg-surface px-2 text-sm shadow-lg">
                    <TypeBadge slug={draggedItem.type} vocabulary={vocabulary} compact /><span className="truncate">{draggedItem.title}</span>
                  </div>
                )}
              </DragOverlay>
            </DndContext>
          )}
        </div>
      </div>

      {moving && <MoveDialog items={moving} projectId={projectId} onClose={() => setMoving(null)} onMoved={() => setSelection([])} />}
      {deleting && (
        <DeleteDialog ids={deleting.map((item) => item.entity_id)} onClose={() => setDeleting(null)} onDeleted={() => setSelection([])}
          title={deleting.length === 1 ? `Delete “${deleting[0].title}”?` : `Delete ${deleting.length} items?`}
          what={deleting.length === 1
            ? takesWithIt(rows.find((row) => row.item.entity_id === deleting[0].entity_id)?.descendantCount ?? 0)
            : `${deleting.length} items, everything inside them, and their artifacts and comments`} />
      )}
      {help && (
        <ShortcutSheet onClose={() => setHelp(false)} shortcuts={[
          ['c', 'New item (inside the focused one)'], ['/', 'Filter'], ['↑ ↓', 'Move between items'], ['→ ←', 'Expand or collapse'],
          ['Enter', 'Open the item'], ['Space', 'Select'], ['Alt ↑ ↓', 'Reorder'], ['Alt → ←', 'Nest or un-nest'], ['Del', 'Delete'], ['?', 'Show shortcuts'],
        ]} />
      )}
    </div>
  );
}

function Row({ row, vocabulary, projectId, open, canToggle, selected, tabbable, drop, dimmed, dragging, onToggle, onSelect, onFocus, onKeyDown, onAdd, onMove, onDelete }: {
  row: OutlineRow; vocabulary: Vocabulary; projectId: string; open: boolean; canToggle: boolean; selected: boolean; tabbable: boolean;
  drop: Zone | null; dimmed: boolean; dragging: boolean;
  onToggle: () => void; onSelect: () => void; onFocus: () => void; onKeyDown: (event: React.KeyboardEvent) => void;
  onAdd: () => void; onMove: () => void; onDelete: () => void;
}) {
  const { item, depth, childCount } = row;
  const drag = useDraggable({ id: item.entity_id });
  const target = useDroppable({ id: item.entity_id, disabled: dragging });
  const { label: elsewhere, openElsewhere } = useOpenElsewhere();
  return (
    <div ref={target.setNodeRef} data-row={item.entity_id} role="treeitem" aria-level={depth + 1} aria-selected={selected}
      aria-expanded={childCount ? open : undefined} tabIndex={tabbable ? 0 : -1} onFocus={(e) => { if (e.target === e.currentTarget) onFocus(); }} onKeyDown={onKeyDown}
      style={{ height: ROW }}
      className={`group/row relative flex items-center gap-1.5 border-b border-line-soft pl-4 pr-1.5 text-sm max-sm:pl-2.5 outline-none focus-visible:bg-accent/8 focus-visible:shadow-[inset_3px_0_0_var(--color-accent)] ${selected ? 'bg-accent/8' : 'hover:bg-surface-2/60'} ${dragging ? 'opacity-40' : ''} ${drop === 'inside' ? 'bg-accent/14 shadow-[inset_0_0_0_1.5px_var(--color-accent)]' : ''}`}>
      {(drop === 'before' || drop === 'after') && (
        <span aria-hidden className={`pointer-events-none absolute right-0 z-10 h-0.5 bg-accent ${drop === 'before' ? '-top-px' : '-bottom-px'}`} style={{ left: LEAD + depth * STEP }} />
      )}
      <button type="button" ref={drag.setNodeRef} {...drag.listeners} tabIndex={-1} aria-label={`Drag ${item.title}`} title="Drag to reorder or nest"
        className="absolute inset-y-0 left-0 flex w-4 cursor-grab touch-none items-center justify-center text-muted opacity-0 outline-none group-hover/row:opacity-100 touch:opacity-100 max-sm:hidden">
        <GripIcon />
      </button>
      <input type="checkbox" checked={selected} onChange={onSelect} tabIndex={-1} aria-label={`Select ${item.title}`}
        className={`size-3.5 shrink-0 accent-(--color-accent) ${selected ? '' : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 touch:opacity-100 max-sm:opacity-100'}`} />
      {depth > 0 && <span style={{ width: depth * STEP - 6 }} className="shrink-0" aria-hidden />}
      {childCount ? (
        <button type="button" tabIndex={-1} onClick={onToggle} disabled={!canToggle} aria-label={open ? `Collapse ${item.title}` : `Expand ${item.title}`}
          className="-mx-0.5 flex size-5 shrink-0 items-center justify-center rounded-control text-muted hover:bg-surface-2 hover:text-fg">
          <ChevronIcon open={open} />
        </button>
      ) : <span className="size-4 shrink-0" aria-hidden />}
      <TypeBadge slug={item.type} vocabulary={vocabulary} compact />
      <ItemLink id={item.entity_id} tabIndex={-1} title={item.title}
        className={`min-w-0 truncate rounded-control outline-none hover:underline ${dimmed ? 'text-muted' : 'text-fg'} ${item.status === 'completed' ? 'text-muted line-through decoration-line' : ''}`}>
        {item.title}
      </ItemLink>
      {childCount > 0 && !open && <span className="shrink-0 rounded-full bg-surface-2 px-1.5 text-xs tabular-nums text-muted" title={plural(row.descendantCount, 'item') + ' inside'}>{row.descendantCount}</span>}
      <span className="min-w-2 flex-1" />
      <span className="sm:hidden" title={vocabulary.status(item.status)?.name}><StatusMark slug={item.status} /></span>
      <div className="w-36 shrink-0 max-sm:hidden [&_button]:h-6.5 [&_button]:border-transparent [&_button]:bg-transparent" onKeyDown={(e) => e.stopPropagation()}>
        <StatusPicker item={item} vocabulary={vocabulary} />
      </div>
      <span onKeyDown={(e) => e.stopPropagation()} className="flex shrink-0"><AssigneeButton item={item} projectId={projectId} /></span>
      <span onKeyDown={(e) => e.stopPropagation()} className="flex shrink-0">
        <Menu label={`More for ${item.title}`} icon={<DotsIcon />} buttonClassName="size-6.5" items={[
          { label: elsewhere, icon: <ExternalIcon />, onSelect: () => openElsewhere(entityPath(item.entity_id)) },
          { label: 'Add item inside', icon: <PlusIcon />, onSelect: onAdd },
          { label: 'Move', icon: <MoveIcon />, onSelect: onMove },
          { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: onDelete },
        ]} />
      </span>
    </div>
  );
}
