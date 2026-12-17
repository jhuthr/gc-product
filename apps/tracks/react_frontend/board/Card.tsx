// One card on the board: what the item is, where it is, and the moves its menu offers.

/// <reference path="../dnd-kit.d.ts" />
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { DONE, ago, childrenOf, labelOf, progressOf, stateOf, stateText, typeOf, type Board as BoardData } from '../model';
import { Button, FOCUS } from '../ui';
import { Menu } from '../ui/floating';
import { BlockedIcon, CheckIcon, ClockIcon, DotsIcon, TrashIcon } from '../ui/icons';
import { Face, Progress, StageTrack, TypeMark } from '../ui/marks';
import { type Item, type Lane } from './lanes';

type Act = ReturnType<typeof useAct>['act'];
interface CardProps {
  item: Item; board: BoardData; now: number; scope: string | null; name: (id: string | null) => string; selected?: boolean; lifted?: boolean;
  act?: Act; onOpen?: (id: string) => void; onScope?: (id: string | null) => void; onMove?: (to: Lane, top?: boolean) => void; onDelete?: () => void;
}

export function SortableCard(props: CardProps & { onKey: (e: React.KeyboardEvent, item: Item) => void }) {
  const { item, board, onKey, onOpen } = props;
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id: item.entity_id });
  const type = typeOf(board, item.type);
  const state = stateOf(board, item, props.now);
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? 'rounded-control bg-accent/8 outline-1 outline-dashed -outline-offset-1 outline-accent/45' : ''}>
      <div {...listeners} data-card={item.entity_id} role="group" tabIndex={0} aria-roledescription="card"
        aria-label={`${labelOf(board.project, item)}, ${item.title}. ${type.name}. ${stateText(board, item, state, props.name, props.now) || 'Not started'}.`}
        onClick={() => onOpen?.(item.entity_id)} onKeyDown={(e) => onKey(e, item)}
        className={`touch-manipulation select-none rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent ${isDragging ? 'invisible' : ''}`}>
        <CardFace {...props} />
      </div>
    </li>
  );
}

const quiet = (e: React.SyntheticEvent) => e.stopPropagation();

export function CardFace({ item, board, now, scope, name, selected, lifted, act, onOpen, onScope, onMove, onDelete }: CardProps) {
  const type = typeOf(board, item.type);
  const state = stateOf(board, item, now);
  const text = stateText(board, item, state, name, now);
  const parent = item.parent_item && item.parent_item !== scope ? board.byId.get(item.parent_item) : null;
  const isParent = childrenOf(board, item.entity_id).length > 0;
  const progress = isParent ? progressOf(board, item.entity_id) : null;
  const done = state.kind === 'done';
  const label = labelOf(board.project, item);
  // In the intake an item waits to be placed: its card offers each other horizon, one click away.
  const triage = !done && !lifted && item.horizon === board.project.intake && !!onMove;
  return (
    <div className={`group/card flex cursor-pointer flex-col gap-1.5 rounded-control border bg-surface px-3 pb-2.5 pt-2 text-sm transition-[border-color,box-shadow] duration-150
      ${lifted ? 'rotate-[1.2deg] cursor-grabbing border-accent/40 shadow-xl' : selected ? 'border-accent shadow-[0_0_0_1px_var(--color-accent)]' : 'border-line shadow-xs hover:border-fg/25 hover:shadow-sm'}`}>
      <div className="flex h-5 items-center gap-1.5">
        <TypeMark type={type} />
        <span className="font-mono text-[11px] text-muted">{label}</span>
        <span className="flex-1" />
        {act && onMove && (
          <span onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet} className="transition-opacity focus-within:opacity-100 group-hover/card:opacity-100 has-[[aria-expanded=true]]:opacity-100 md:fine:opacity-0">
            <Menu label={`Actions for ${label}`} icon={<DotsIcon />} buttonClassName="size-5.5" items={[
              ...board.project.horizons.filter((horizon) => done || horizon.id !== item.horizon).map((horizon) => ({ label: `Move to ${horizon.name}`, onSelect: () => onMove(horizon.id, true) })),
              ...(done ? [] : [{ label: 'Move to top', onSelect: () => onMove(item.horizon, true) }, { label: 'Mark done', onSelect: () => onMove(DONE) }]),
              ...(isParent && onScope ? [{ label: 'Show what is under it', onSelect: () => onScope(item.entity_id) }] : []),
              ...(onDelete ? [{ label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: onDelete }] : []),
            ]} />
          </span>
        )}
        <Face id={item.owned_by} role="Owner" />
        {item.agent && <Face id={item.agent} agent role="Agent" />}
      </div>
      <p className={`line-clamp-3 text-[13px] font-medium leading-[1.4] ${done ? 'text-muted' : 'text-fg'}`}>{item.title}</p>
      {progress && progress.total > 0 && <Progress done={progress.done} total={progress.total} />}
      {(text || done) && (
        <div className="flex min-h-5 items-center gap-1.5 text-xs text-muted">
          {done ? <><span className="text-good"><CheckIcon /></span><span>Done {ago(item.done_at, now)}</span></>
            : state.kind === 'blocked' ? <><BlockedIcon /><span className="truncate">{text}</span></>
              : state.kind === 'scheduled' || state.kind === 'ready' ? <><ClockIcon /><span className={`truncate ${state.mine ? 'font-medium text-warn' : ''}`}>{text}</span></>
                : <><StageTrack stages={type.stages} state={state} /><span className={`truncate ${state.mine ? 'font-medium text-warn' : ''}`}>{text}</span></>}
          <span className="flex-1" />
          {act && state.mine && state.kind === 'review' && (
            <span onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet} className="flex gap-1">
              <Button size="sm" kind="primary" className="h-6 px-2" onClick={() => onOpen?.(item.entity_id)}
                aria-label={`Review ${state.stage!.name} of ${label}`}>Review</Button>
            </span>
          )}
          {act && state.mine && state.kind === 'ready' && (
            <span onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet}>
              <Button size="sm" className="h-6 px-2" onClick={() => void act(TracksStrategies.startWorkItem(item.entity_id, {}))} aria-label={`Start ${label}`}>Start</Button>
            </span>
          )}
        </div>
      )}
      {triage && (
        <div onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet} role="group" aria-label={`Place ${label}`} className="-mx-1 flex flex-wrap items-center gap-1 pt-0.5">
          <span className="px-1 text-xs text-muted">Move to</span>
          {board.project.horizons.filter((horizon) => horizon.id !== item.horizon).map((horizon) => (
            <button key={horizon.id} type="button" onClick={() => onMove!(horizon.id)} aria-label={`Move ${label} to ${horizon.name}`}
              className={`h-6 rounded-control border border-line bg-surface px-2 text-xs font-medium text-fg transition-colors touch:min-h-tap hover:border-fg/30 hover:bg-surface-2 ${FOCUS}`}>{horizon.name}</button>
          ))}
        </div>
      )}
      {parent && (
        <button type="button" onMouseDown={quiet} onClick={(e) => { e.stopPropagation(); onScope?.(parent.entity_id); }} tabIndex={lifted ? -1 : 0} title={`Show only what is under ${parent.title}`}
          className={`-mx-1 -mb-0.5 flex max-w-full items-center self-start truncate rounded-control px-1 text-xs text-muted hover:text-fg hover:underline ${FOCUS}`}>
          <span className="truncate">{parent.title}</span>
        </button>
      )}
    </div>
  );
}
