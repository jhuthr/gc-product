// One card on the board: what the item is, where it is, and the moves its menu offers.
//
// A card is drawn from its model (`cardModel`: plain values) and a few handlers that are the same for every card
// and every render, and take the card's id. So a card is drawn again only when what it shows changed.

/// <reference path="../dnd-kit.d.ts" />
import { memo } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { DONE, type CardModel } from '../model';
import { Button, FOCUS } from '../ui';
import { Menu } from '../ui/floating';
import { BlockedIcon, CheckIcon, ClockIcon, DotsIcon, TrashIcon } from '../ui/icons';
import { Face, Progress, StageTrack, TypeMark } from '../ui/marks';
import { type Lane } from './lanes';
import { noteRender } from './renders';

type Act = ReturnType<typeof useAct>['act'];
interface CardProps {
  model: CardModel; selected?: boolean; lifted?: boolean;
  act?: Act; onOpen?: (id: string) => void; onScope?: (id: string | null) => void; onMove?: (id: string, to: Lane, top?: boolean) => void; onDelete?: (id: string) => void;
}

/** The card's place in its column: what drag and drop moves. It holds the card, which is drawn only when its model changes. */
export const SortableCard = memo(function SortableCard(props: CardProps & { onKey: (e: React.KeyboardEvent, id: string) => void }) {
  const { model, onKey, onOpen, ...face } = props;
  const id = model.item.entity_id;
  noteRender('shell', id);
  const { setNodeRef, listeners, transform, transition, isDragging } = useSortable({ id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }}
      className={isDragging ? 'rounded-control bg-accent/8 outline-1 outline-dashed -outline-offset-1 outline-accent/45' : ''}>
      <div {...listeners} data-card={id} role="group" tabIndex={0} aria-roledescription="card" aria-label={model.aria}
        onClick={() => onOpen?.(id)} onKeyDown={(e) => onKey(e, id)}
        className={`touch-manipulation select-none rounded-control outline-none focus-visible:ring-2 focus-visible:ring-accent ${isDragging ? 'invisible' : ''}`}>
        <CardFace model={model} onOpen={onOpen} {...face} />
      </div>
    </li>
  );
});

const quiet = (e: React.SyntheticEvent) => e.stopPropagation();

export const CardFace = memo(function CardFace({ model, selected, lifted, act, onOpen, onScope, onMove, onDelete }: CardProps) {
  const { item, type, label, horizons, kind, mine, text } = model;
  noteRender('face', item.entity_id);
  const done = kind === 'done';
  const id = item.entity_id;
  // In the intake an item waits to be placed: its card offers each other horizon, one click away.
  const triage = !done && !lifted && item.horizon === model.intake && !!onMove;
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
              ...horizons.filter((horizon) => done || horizon.id !== item.horizon).map((horizon) => ({ label: `Move to ${horizon.name}`, onSelect: () => onMove(id, horizon.id, true) })),
              ...(done ? [] : [{ label: 'Move to top', onSelect: () => onMove(id, item.horizon, true) }, { label: 'Mark done', onSelect: () => onMove(id, DONE) }]),
              ...(model.isParent && onScope ? [{ label: 'Show what is under it', onSelect: () => onScope(id) }] : []),
              ...(onDelete ? [{ label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => onDelete(id) }] : []),
            ]} />
          </span>
        )}
        <Face id={item.owned_by} role="Owner" />
        {item.agent && <Face id={item.agent} agent role="Agent" />}
      </div>
      <p className={`line-clamp-3 text-[13px] font-medium leading-[1.4] ${done ? 'text-muted' : 'text-fg'}`}>{item.title}</p>
      {model.isParent && model.progressTotal > 0 && <Progress done={model.progressDone} total={model.progressTotal} />}
      {(text || done) && (
        <div className="flex min-h-5 items-center gap-1.5 text-xs text-muted">
          {done ? <><span className="text-good"><CheckIcon /></span><span>Done {model.doneAgo}</span></>
            : kind === 'blocked' ? <><BlockedIcon /><span className="truncate">{text}</span></>
              : kind === 'scheduled' || kind === 'ready' ? <><ClockIcon /><span className={`truncate ${mine ? 'font-medium text-warn' : ''}`}>{text}</span></>
                : <><StageTrack stages={model.stages} state={model} /><span className={`truncate ${mine ? 'font-medium text-warn' : ''}`}>{text}</span></>}
          <span className="flex-1" />
          {act && mine && kind === 'review' && (
            <span onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet} className="flex gap-1">
              <Button size="sm" kind="primary" className="h-6 px-2" onClick={() => onOpen?.(id)}
                aria-label={`Review ${model.stageName} of ${label}`}>Review</Button>
            </span>
          )}
          {act && mine && kind === 'ready' && (
            <span onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet}>
              <Button size="sm" className="h-6 px-2" onClick={() => void act(TracksStrategies.startWorkItem(id, {}))} aria-label={`Start ${label}`}>Start</Button>
            </span>
          )}
        </div>
      )}
      {triage && (
        <div onMouseDown={quiet} onTouchStart={quiet} onClick={quiet} onKeyDown={quiet} role="group" aria-label={`Place ${label}`} className="-mx-1 flex flex-wrap items-center gap-1 pt-0.5">
          <span className="px-1 text-xs text-muted">Move to</span>
          {horizons.filter((horizon) => horizon.id !== item.horizon).map((horizon) => (
            <button key={horizon.id} type="button" onClick={() => onMove!(id, horizon.id)} aria-label={`Move ${label} to ${horizon.name}`}
              className={`h-6 rounded-control border border-line bg-surface px-2 text-xs font-medium text-fg transition-colors touch:min-h-tap hover:border-fg/30 hover:bg-surface-2 ${FOCUS}`}>{horizon.name}</button>
          ))}
        </div>
      )}
      {model.parentId && (
        <button type="button" onMouseDown={quiet} onClick={(e) => { e.stopPropagation(); onScope?.(model.parentId); }} tabIndex={lifted ? -1 : 0} title={`Show only what is under ${model.parentTitle}`}
          className={`-mx-1 -mb-0.5 flex max-w-full items-center self-start truncate rounded-control px-1 text-xs text-muted hover:text-fg hover:underline ${FOCUS}`}>
          <span className="truncate">{model.parentTitle}</span>
        </button>
      )}
    </div>
  );
});
