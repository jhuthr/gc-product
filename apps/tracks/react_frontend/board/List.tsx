// A board shown as a list: every item it matches down one side, what waits on the reader first, and the item
// picked open beside it, so a queue such as "My reviews" can be worked through one item after another.

import { useRef, type ReactNode } from 'react';
import { useEntity } from '@graphcore/react-kernel';

import {
  DONE, ago, horizonName, labelOf, layout, stateOf, stateText, typeOf, usable, type Board, type Filter,
  type StageRunEntity, type WorkItemEntity,
} from '../model';
import { EmptyState, LABEL } from '../ui';
import { CheckIcon, InboxIcon } from '../ui/icons';
import { StageTrack, TypeMark } from '../ui/marks';

/** The items a board shows as a list, in groups: waiting on the reader, the rest still open, then done. */
export function listed(board: Board, filter: Filter, query: string, now: number): { title: string; items: WorkItemEntity[] }[] {
  const lanes = layout(board, filter, query, now);
  const open = board.project.horizons.flatMap((horizon) => lanes[horizon.id] ?? []);
  const mine = open.filter((item) => stateOf(board, item, now).mine);
  const rest = open.filter((item) => !mine.includes(item));
  return [
    { title: 'Waiting on you', items: mine },
    { title: mine.length ? 'Everything else' : 'Open', items: rest },
    { title: 'Done', items: (lanes[DONE] ?? []).slice(0, 30) },
  ].filter((group) => group.items.length > 0);
}

export function ItemList({ board, groups, now, name, selected, onOpen, empty, className = '', width }: {
  board: Board; groups: { title: string; items: WorkItemEntity[] }[]; now: number; name: (id: string | null) => string;
  selected: string | null; onOpen: (id: string) => void; empty: ReactNode; className?: string; width?: number;
}) {
  const root = useRef<HTMLDivElement>(null);
  const all = groups.flatMap((group) => group.items);
  // Up and down walk the list and open each item as they reach it.
  const walk = (event: React.KeyboardEvent) => {
    const step = event.key === 'ArrowDown' || event.key === 'j' ? 1 : event.key === 'ArrowUp' || event.key === 'k' ? -1 : 0;
    if (!step || event.altKey || event.metaKey || event.ctrlKey || !all.length) return;
    event.preventDefault();
    const at = all.findIndex((item) => item.entity_id === (document.activeElement as HTMLElement | null)?.dataset.card);
    const next = all[Math.min(all.length - 1, Math.max(0, at < 0 ? 0 : at + step))];
    onOpen(next.entity_id);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-card="${next.entity_id}"]`)?.focus());
  };
  return (
    <div ref={root} role="navigation" aria-label="Items" onKeyDown={walk} style={width ? { width } : undefined}
      className={`flex min-h-0 flex-col overflow-y-auto bg-surface ${className}`}>
      {!all.length ? <div className="flex flex-1 items-center justify-center p-6">{empty}</div> : groups.map((group) => (
        <section key={group.title} aria-label={group.title} className="flex flex-col">
          <h2 className={`${LABEL} sticky top-0 z-10 flex h-8 items-center gap-2 border-b border-line-soft bg-surface/95 px-4 text-muted backdrop-blur-sm`}>
            {group.title}<span className="font-sans text-xs font-normal normal-case tracking-normal tabular-nums">{group.items.length}</span>
          </h2>
          <ul className="flex flex-col">
            {group.items.map((item) => <Row key={item.entity_id} board={board} item={item} now={now} name={name} on={item.entity_id === selected} onOpen={onOpen} />)}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Row({ board, item, now, name, on, onOpen }: { board: Board; item: WorkItemEntity; now: number; name: (id: string | null) => string; on: boolean; onOpen: (id: string) => void }) {
  const type = typeOf(board, item.type);
  const state = stateOf(board, item, now);
  const text = stateText(board, item, state, name, now);
  const run = useEntity(item.run ?? undefined) as StageRunEntity | null;
  // How long it has been where it is: in its stage, or done.
  const since = item.done_at ?? (usable(run) ? run.started_at : null) ?? item.opened_at;
  const done = state.kind === 'done';
  return (
    <li className="border-b border-line-soft">
      <button type="button" data-card={item.entity_id} aria-current={on ? 'true' : undefined} onClick={() => onOpen(item.entity_id)}
        className={`flex w-full flex-col gap-1 px-4 py-2.5 text-left outline-none transition-colors focus-visible:bg-surface-2 ${on ? 'bg-accent/10 shadow-[inset_3px_0_0_var(--color-accent)]' : 'hover:bg-surface-2'}`}>
        <span className="flex h-5 items-center gap-1.5">
          {state.mine && <span aria-label="Waiting on you" className="size-1.5 shrink-0 rounded-full bg-warn" />}
          <TypeMark type={type} />
          <span className="font-mono text-[11px] text-muted">{labelOf(board.project, item)}</span>
          {!done && <span className="min-w-0 truncate text-xs text-muted">· {horizonName(board.project, item.horizon)}</span>}
          <span className="flex-1" />
          {since && <span className="shrink-0 font-mono text-[11px] text-muted" title={new Date(since).toLocaleString()}>{ago(since, now)}</span>}
        </span>
        <span className={`line-clamp-2 text-sm font-medium leading-snug ${done ? 'text-muted' : 'text-fg'}`}>{item.title}</span>
        {(text || done) && (
          <span className="flex min-h-5 items-center gap-1.5 text-xs text-muted">
            {done ? <><span className="text-good"><CheckIcon /></span>Done</> : <><StageTrack stages={type.stages} state={state} /><span className={`truncate ${state.mine ? 'font-medium text-warn' : ''}`}>{text}</span></>}
          </span>
        )}
      </button>
    </li>
  );
}

/** The side of a list with nothing picked yet. */
export function NothingPicked({ count }: { count: number }) {
  return (
    <div className="flex flex-1 items-center justify-center bg-canvas p-6">
      <EmptyState icon={<InboxIcon />} title={count ? 'Pick an item to open it here' : 'Nothing to open'}>
        {count ? 'It opens beside the list. ↑ and ↓ move to the next one.' : 'When the board matches an item, it shows in the list.'}
      </EmptyState>
    </div>
  );
}
