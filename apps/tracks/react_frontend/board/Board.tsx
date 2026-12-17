// The board itself: one column per horizon, cards in the order someone put them in, and Done folded away at
// the edge. Cards drag between and within columns; the same moves are on the keyboard and in each card's menu.
// A column is a horizon and nothing more: what a card is doing is its own line, read from its stage.

/// <reference path="../dnd-kit.d.ts" />
import { useMemo, useRef, useState } from 'react';
import { DndContext, DragOverlay, MouseSensor, TouchSensor, useSensor, useSensors, type DragEndEvent, type DragOverEvent } from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';

import { TracksStrategies } from '../generated/strategies';
import { kernel, useAct } from '../hooks/act';
import { DONE, descendantsOf, labelOf, layout, type Board as BoardData, type Filter } from '../model';
import { DeleteDialog, takesWithIt } from '../shell/dialogs';
import { FOCUS } from '../ui';
import { PlusIcon } from '../ui/icons';
import { useToast } from '../ui/toasts';
import { CardFace, SortableCard } from './Card';
import { Column, Composer, DoneColumn, DoneRail } from './Column';
import { collide, isLane, laneIn, type Ids, type Item, type Lane } from './lanes';

interface BoardProps {
  board: BoardData; filter: Filter; now: number; query: string; narrow: boolean; selected: string | null;
  name: (id: string | null) => string;
  adding: string | null; onAdding: (horizon: string | null) => void;
  doneOpen: boolean; onDoneOpen: (open: boolean) => void;
  onOpen: (id: string) => void; onScope: (id: string | null) => void;
}

export function Board({ board, filter, now, query, narrow, selected, name, adding, onAdding, doneOpen, onDoneOpen, onOpen, onScope }: BoardProps) {
  const horizons = board.project.horizons;
  const LANES = useMemo(() => [...horizons.map((horizon) => horizon.id), DONE], [horizons]);
  const laneName = (lane: Lane) => (lane === DONE ? 'Done' : horizons.find((horizon) => horizon.id === lane)?.name ?? lane);
  const lanes = useMemo(() => layout(board, filter, query, now), [board, filter, query, now]);
  const fromWorld = useMemo<Ids>(() => Object.fromEntries(Object.entries(lanes).map(([lane, items]) => [lane, items.map((item) => item.entity_id)])), [lanes]);
  const [drag, setDrag] = useState<{ id: string; ids: Ids } | null>(null);
  // Where a card was just dropped, held until the server has said the same, so the card does not jump back.
  const [held, setHeld] = useState<Ids | null>(null);
  const [tab, setTab] = useState<Lane>(horizons[0]?.id ?? DONE);
  const [said, setSaid] = useState('');
  // The card whose deletion is being asked about.
  const [deleting, setDeleting] = useState<Item | null>(null);
  const toast = useToast();
  const { act } = useAct();
  const settled = useMemo<Ids>(() => {
    if (!held) return fromWorld;
    const shown = new Set(Object.values(fromWorld).flat());
    const kept = Object.fromEntries(LANES.map((lane) => [lane, (held[lane] ?? []).filter((id) => shown.has(id))]));
    const placed = new Set(Object.values(kept).flat());
    for (const lane of LANES) kept[lane] = [...kept[lane], ...(fromWorld[lane] ?? []).filter((id) => !placed.has(id))];
    return kept;
  }, [held, fromWorld, LANES]);
  const ids = drag?.ids ?? settled;
  const live = useRef(ids);
  live.current = ids;
  const detect = useMemo(() => collide(() => live.current), []);
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 8 } }),
  );

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over) return;
    const id = String(active.id);
    setDrag((now) => {
      if (!now) return now;
      const from = laneIn(now.ids, id);
      const to = laneIn(now.ids, String(over.id));
      if (!from || !to || from === to) return now;
      const target = [...now.ids[to]];
      const at = target.indexOf(String(over.id));
      const below = at >= 0 && !!active.rect.current.translated && active.rect.current.translated.top > over.rect.top + over.rect.height / 2;
      target.splice(at >= 0 ? at + (below ? 1 : 0) : target.length, 0, id);
      return { ...now, ids: { ...now.ids, [from]: now.ids[from].filter((each) => each !== id), [to]: target } };
    });
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    const state = drag;
    setDrag(null);
    if (!state) return;
    const id = String(active.id);
    const lane = laneIn(state.ids, id);
    if (!lane) return;
    let order = state.ids[lane];
    if (over && !isLane(over.id) && String(over.id) !== id && order.includes(String(over.id))) order = arrayMove(order, order.indexOf(id), order.indexOf(String(over.id)));
    const at = order.indexOf(id);
    if (lane === laneIn(fromWorld, id) && at === fromWorld[lane].indexOf(id)) return;
    move(board.byId.get(id)!, lane, order[at + 1] ?? null, order[at - 1] ?? null, state.ids);
  };

  /** Puts a card in a lane, between two others. Onto Done finishes it; out of Done reopens it first. */
  const move = async (item: Item, to: Lane, before?: string | null, after?: string | null, shown?: Ids) => {
    if (!item) return;
    const label = labelOf(board.project, item);
    if (to === DONE) {
      if (item.done_at) return;
      if (shown) setHeld(shown);
      const done = await act(TracksStrategies.completeWorkItem(item.entity_id));
      setHeld(null);
      if (done) toast.say(`${label} marked done`, { label: 'Undo', run: () => void act(TracksStrategies.reopenWorkItem(item.entity_id)) });
      return;
    }
    if (shown) setHeld(shown);
    if (item.done_at && !(await act(TracksStrategies.reopenWorkItem(item.entity_id)))) { setHeld(null); return; }
    const placed = await act<{ started: boolean }>(TracksStrategies.placeWorkItem(item.entity_id, {
      horizon: to === item.horizon ? undefined : to, before: before ?? undefined, after: before ? undefined : after ?? undefined,
    }));
    setHeld(null);
    if (placed?.started && item.stage === null) toast.say(`${label} started`);
  };
  const focusCard = (id: string) => requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card="${id}"]`)?.focus()));

  /** The keyboard's version of a drag: Shift with an arrow moves the card; a bare arrow moves the focus. */
  const onCardKey = (e: React.KeyboardEvent, item: Item) => {
    if (e.target !== e.currentTarget) return;
    const lane = laneIn(fromWorld, item.entity_id)!;
    const order = fromWorld[lane];
    const at = order.indexOf(item.entity_id);
    const shown = LANES.filter((each) => each !== DONE || doneOpen || narrow);
    const side = shown[shown.indexOf(lane) + (e.key === 'ArrowRight' ? 1 : -1)];
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(item.entity_id); return; }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); setDeleting(item); return; }
    if (!e.key.startsWith('Arrow')) return;
    e.preventDefault();
    const vertical = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    const by = e.key === 'ArrowDown' ? 1 : -1;
    if (!e.shiftKey) {
      const target = vertical ? order[at + by] : side && fromWorld[side][Math.min(at, fromWorld[side].length - 1)];
      if (target) { if (narrow && !vertical && side) setTab(side); focusCard(target); }
      return;
    }
    if (vertical) {
      const other = order[at + by];
      if (!other || lane === DONE) return;
      void move(item, lane, by < 0 ? other : order[at + 2] ?? null, by > 0 ? other : null);
      setSaid(`${item.title} moved ${by < 0 ? 'up' : 'down'}, ${at + by + 1} of ${order.length} in ${laneName(lane)}`);
    } else {
      const to = LANES[LANES.indexOf(lane) + (e.key === 'ArrowRight' ? 1 : -1)];
      if (!to) return;
      void move(item, to, fromWorld[to][0] ?? null);
      if (narrow) setTab(to);
      setSaid(`${item.title} moved to ${laneName(to)}`);
    }
    focusCard(item.entity_id);
  };

  const card = (id: string) => {
    const item = board.byId.get(id);
    return item && <SortableCard key={id} item={item} board={board} now={now} name={name} act={act} selected={selected === id} scope={filter.scope ?? null}
      onOpen={onOpen} onScope={onScope} onKey={onCardKey} onDelete={() => setDeleting(item)}
      onMove={(to, top) => void move(item, to, top ? ids[to].find((each) => each !== id) ?? null : null, top ? null : [...ids[to]].reverse().find((each) => each !== id) ?? null)} />;
  };
  const dragged = drag ? board.byId.get(drag.id) : null;
  const columns = narrow ? horizons.filter((horizon) => horizon.id === tab) : horizons;

  return (
    <DndContext sensors={sensors} collisionDetection={detect} onDragStart={(e) => setDrag({ id: String(e.active.id), ids: settled })}
      onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setDrag(null)}>
      {narrow && (
        <div role="tablist" aria-label="Columns" className="flex shrink-0 gap-1 border-b border-line bg-surface px-3">
          {LANES.map((lane) => (
            <button key={lane} type="button" role="tab" aria-selected={tab === lane} onClick={() => setTab(lane)}
              className={`flex items-center gap-1.5 px-2.5 pb-2 pt-1.5 text-sm outline-none focus-visible:bg-surface-2 ${tab === lane ? 'font-semibold text-fg shadow-[inset_0_-3px_0_var(--color-accent)]' : 'font-medium text-muted'}`}>
              {laneName(lane)}<span className="text-xs tabular-nums text-muted">{(ids[lane] ?? []).length}</span>
            </button>
          ))}
        </div>
      )}
      <div role="group" aria-label="Board" className={`flex min-h-0 flex-1 gap-3 bg-canvas p-3 ${narrow ? '' : 'overflow-x-auto'}`}>
        {columns.map((column) => (
          <Column key={column.id} lane={column.id} name={column.name} count={(ids[column.id] ?? []).length} ids={ids[column.id] ?? []} dragging={!!drag} narrow={narrow}
            onAdd={() => onAdding(column.id)}
            footer={adding === column.id
              ? <Composer board={board} filter={filter} horizon={column.id} name={column.name} onClose={() => onAdding(null)} onOpen={onOpen} />
              : <button type="button" onClick={() => onAdding(column.id)} className={`flex h-8 w-full items-center gap-1.5 rounded-control px-2 text-sm text-muted transition-colors touch:h-tap hover:bg-fg/5 hover:text-fg ${FOCUS}`}><PlusIcon />Add item</button>}>
            {(ids[column.id] ?? []).map(card)}
          </Column>
        ))}
        {narrow ? tab === DONE && <DoneColumn ids={ids[DONE]} dragging={!!drag} narrow onCollapse={null}>{ids[DONE].map(card)}</DoneColumn>
          : doneOpen
            ? <DoneColumn ids={ids[DONE]} dragging={!!drag} narrow={false} onCollapse={() => onDoneOpen(false)}>{ids[DONE].map(card)}</DoneColumn>
            : <DoneRail count={ids[DONE].length} dragging={!!drag} onOpen={() => onDoneOpen(true)} />}
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.2, 0, 0, 1)' }}>
        {dragged && <div className="tracks-app"><CardFace item={dragged} board={board} now={now} name={name} scope={filter.scope ?? null} lifted /></div>}
      </DragOverlay>
      <span role="status" aria-live="assertive" className="sr-only">{said}</span>
      {deleting && (
        <DeleteDialog ids={[deleting.entity_id]} title={`Delete ${labelOf(board.project, deleting)}?`} what={takesWithIt(descendantsOf(board, deleting.entity_id).length)}
          onClose={() => setDeleting(null)} request={kernel.remove} />
      )}
    </DndContext>
  );
}

export const BoardSkeleton = () => (
  <div className="flex min-h-0 flex-1 gap-3 bg-canvas p-3" aria-hidden>
    {[4, 3, 2].map((cards, column) => (
      <div key={column} className="flex min-w-64 max-w-md flex-1 flex-col gap-2 rounded-window border border-line bg-surface-2/60 p-2">
        <div className="tracks-shimmer m-1 h-4 w-16 rounded-control" />
        {Array.from({ length: cards }, (_, i) => <div key={i} className="tracks-shimmer h-[84px] rounded-control" />)}
      </div>
    ))}
    <div className="w-10 shrink-0 rounded-window border border-line bg-surface-2/60" />
  </div>
);
