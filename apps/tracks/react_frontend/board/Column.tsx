// One column of the board: a horizon's cards, with a composer at its foot; and Done, folded at the edge.

/// <reference path="../dnd-kit.d.ts" />
import { useEffect, useRef, useState } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { DONE, typeOf, type Board as BoardData, type Filter } from '../model';
import { Button, FOCUS, IconButton, LABEL } from '../ui';
import { Popover, ROW } from '../ui/floating';
import { CheckIcon, ChevronIcon, PlusIcon, SmallChevron } from '../ui/icons';
import { TypeMark } from '../ui/marks';
import { useToast } from '../ui/toasts';
import { LANE, type Lane } from './lanes';

const COLUMN = 'flex max-h-full min-w-64 flex-1 flex-col rounded-window border transition-colors duration-150';

export function Column({ lane, name, count, ids, children, footer, dragging, narrow, onAdd }: {
  lane: Lane; name: string; count: number; ids: string[]; children: React.ReactNode; footer: React.ReactNode; dragging: boolean; narrow: boolean; onAdd: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: LANE + lane });
  const over = dragging && isOver;
  return (
    <section ref={setNodeRef} aria-label={`${name}, ${count} ${count === 1 ? 'item' : 'items'}`} data-lane={lane}
      className={`${COLUMN} ${narrow ? '' : 'max-w-md'} ${over ? 'border-accent/50 bg-accent/5' : 'border-line bg-surface-2/60'}`}>
      {!narrow && (
        <header className="flex h-10 shrink-0 items-center gap-2 pl-3 pr-1.5">
          <h2 className={`${LABEL} truncate`}>{name}</h2>
          <span className="font-mono text-[11px] tabular-nums text-muted">{count}</span>
          <span className="flex-1" />
          <IconButton label={`Add an item to ${name}`} onClick={onAdd} className="size-6.5"><PlusIcon /></IconButton>
        </header>
      )}
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className={`flex min-h-10 flex-col gap-2 overflow-y-auto px-2 ${narrow ? 'pt-2' : ''}`}>
          {children}
          {count === 0 && <li className={`rounded-control border border-dashed px-2 py-4 text-center text-xs transition-colors ${over ? 'border-accent/50 text-fg' : 'border-transparent text-muted'}`}>{dragging ? 'Drop here' : `Nothing in ${name}`}</li>}
        </ul>
      </SortableContext>
      <div className="shrink-0 p-2">{footer}</div>
    </section>
  );
}

/** Done, folded: a rail that counts what is finished, takes a dropped card, and opens into a column. */
export function DoneRail({ count, dragging, onOpen }: { count: number; dragging: boolean; onOpen: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: LANE + DONE });
  const over = dragging && isOver;
  return (
    <button ref={setNodeRef} type="button" onClick={onOpen} data-lane="done" title="Show done items"
      className={`flex w-10 shrink-0 flex-col items-center gap-2 rounded-window border py-3 transition-colors duration-150 ${over ? 'border-good/60 bg-good/10 text-fg' : dragging ? 'border-dashed border-muted/50 bg-surface-2/60 text-muted' : 'border-line bg-surface-2/60 text-muted hover:bg-surface-2 hover:text-fg'} ${FOCUS}`}>
      <span className={over ? 'text-good' : ''}><CheckIcon /></span>
      <span className={`${LABEL} [writing-mode:vertical-rl]`}>Done</span>
      <span className="font-mono text-[11px] tabular-nums">{count}</span>
      <span className="sr-only">{count === 1 ? 'item' : 'items'}, show</span>
    </button>
  );
}

export function DoneColumn({ ids, children, dragging, narrow, onCollapse }: { ids: string[]; children: React.ReactNode[]; dragging: boolean; narrow: boolean; onCollapse: (() => void) | null }) {
  const { setNodeRef, isOver } = useDroppable({ id: LANE + DONE });
  const [all, setAll] = useState(false);
  const over = dragging && isOver;
  const RECENT = 12;
  return (
    <section ref={setNodeRef} aria-label={`Done, ${ids.length} items`} data-lane="done"
      className={`${COLUMN} ${narrow ? '' : 'max-w-md'} ${over ? 'border-good/60 bg-good/5' : 'border-line bg-surface-2/60'}`}>
      {onCollapse && (
        <header className="flex h-10 shrink-0 items-center gap-2 pl-3 pr-1.5">
          <h2 className={LABEL}>Done</h2>
          <span className="font-mono text-[11px] tabular-nums text-muted">{ids.length}</span>
          <span className="flex-1" />
          <IconButton label="Hide done items" onClick={onCollapse} className="size-6.5"><ChevronIcon /></IconButton>
        </header>
      )}
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul className={`flex min-h-10 flex-col gap-2 overflow-y-auto px-2 pb-2 ${narrow ? 'pt-2' : ''}`}>
          {all ? children : children.slice(0, RECENT)}
          {ids.length === 0 && <li className="px-2 py-4 text-center text-xs text-muted">{dragging ? 'Drop to finish' : 'Nothing finished yet'}</li>}
          {!all && ids.length > RECENT && <li><button type="button" onClick={() => setAll(true)} className={`h-8 w-full rounded-control text-sm text-muted hover:bg-fg/5 hover:text-fg ${FOCUS}`}>Show {ids.length - RECENT} older</button></li>}
        </ul>
      </SortableContext>
    </section>
  );
}

// --- quick add -------------------------------------------------------------

/** Brings a card that was just added into sight and marks it for a moment. It may take a few frames to arrive. */
function showCard(id: string, onHidden: () => void, tries = 40) {
  const card = document.querySelector<HTMLElement>(`[data-card="${id}"]`);
  // Still not there after two seconds: the board's filters or search leave it out.
  if (!card) { if (tries > 0) setTimeout(() => showCard(id, onHidden, tries - 1), 50); else onHidden(); return; }
  // Instantly, and once more after the column has settled: closing the composer changes the column's height,
  // which cuts a smooth scroll short.
  const show = () => card.scrollIntoView({ block: 'nearest' });
  show();
  setTimeout(show, 250);
  card.classList.add('tracks-flash');
  card.focus({ preventScroll: true });
  setTimeout(() => card.classList.remove('tracks-flash'), 1600);
}

/** Adds an item to a horizon by title: Enter adds it and closes, Escape closes. */
export function Composer({ board, filter, horizon, name, onClose, onOpen }: { board: BoardData; filter: Filter; horizon: string; name: string; onClose: () => void; onOpen: (id: string) => void }) {
  const toast = useToast();
  const offered = filter.types?.length ? board.types.filter((type) => filter.types!.includes(type.slug)) : board.types;
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState(() => (offered.find((type) => type.slug === 'task') ?? offered[0] ?? board.types[0])?.slug ?? '');
  const type = typeOf(board, slug);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const scope = filter.scope ? board.byId.get(filter.scope) : null;
  const { act, busy } = useAct();
  useEffect(() => { box.current?.scrollIntoView({ block: 'nearest' }); }, []);
  const add = async () => {
    if (!title.trim() || busy || !slug) return;
    const created = await act<{ work_item_id?: string }>(TracksStrategies.createWorkItem(board.project.entity_id, { title: title.trim(), type: slug, horizon, parent_item: scope?.entity_id }));
    if (!created) return;
    onClose();
    const id = created.work_item_id;
    const added = title.trim();
    // An item made on a filtered board ("My reviews") may not belong on it: say it was made, and offer to open it.
    if (id) showCard(id, () => toast.say(`Added “${added.length > 40 ? `${added.slice(0, 40)}…` : added}”. This board’s filters hide it.`, { label: 'Open it', run: () => onOpen(id) }));
  };
  return (
    <div ref={box} className="tracks-fade flex flex-col gap-1.5 rounded-control border border-accent bg-surface px-3 pb-2 pt-2 shadow-[0_0_0_1px_var(--color-accent)]"
      onBlur={(e) => { const to = e.relatedTarget as Element | null; if (!title.trim() && !e.currentTarget.contains(to) && !to?.closest?.('[data-popover]')) onClose(); }}>
      <textarea ref={input} autoFocus rows={2} value={title} onChange={(e) => setTitle(e.target.value)} aria-label={`Title of a new item in ${name}`} placeholder="What needs doing?" maxLength={255}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void add(); }
          else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
        }}
        className="w-full resize-none bg-transparent text-base font-medium leading-[1.4] text-fg outline-none placeholder:font-normal placeholder:text-muted md:text-[13px]" />
      <div className="flex items-center gap-1.5 text-xs text-muted">
        <Popover label="Type of the new item" width="w-48" trigger={({ open, toggle, ref, id }) => (
          <button ref={ref} type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={`Type: ${type.name}`}
            className={`-ml-1 inline-flex h-6 items-center gap-1 rounded-control px-1 font-medium text-fg hover:bg-surface-2 ${FOCUS}`}>
            <TypeMark type={type} />{type.name}<span className="text-muted"><SmallChevron /></span>
          </button>
        )}>
          {(close) => (
            <div className="overflow-y-auto p-1">
              {board.types.map((each) => (
                <button key={each.slug} type="button" data-row onClick={() => { setSlug(each.slug); close(); input.current?.focus(); }} className={`${ROW} ${each.slug === slug ? 'font-semibold' : ''}`}>
                  <span aria-hidden className="flex"><TypeMark type={each} /></span>{each.name}
                </button>
              ))}
            </div>
          )}
        </Popover>
        {scope && <span className="min-w-0 truncate">under {scope.title}</span>}
        <span className="flex-1" />
        <Button size="sm" kind="primary" className="h-6 px-2" disabled={!title.trim() || busy} onClick={() => void add()}>Add</Button>
      </div>
    </div>
  );
}
