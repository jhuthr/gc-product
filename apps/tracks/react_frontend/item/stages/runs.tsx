// An item's stage runs, and the mark each stage gets from them: done, in progress, waiting, to come.

import { useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { STAGE_RUN, inOrder, usable, type StageRunEntity } from '../../model';

export type Mark = 'done' | 'working' | 'waiting' | 'mine' | 'todo';
const MARK: Record<Mark, string> = {
  done: 'border-transparent bg-fg/60 text-surface', working: 'border-accent bg-surface text-accent', waiting: 'border-accent bg-accent text-surface',
  mine: 'border-warn bg-warn text-surface', todo: 'border-fg/25 bg-surface text-transparent',
};
export function Marker({ mark }: { mark: Mark }) {
  return (
    <span aria-hidden className={`relative z-10 mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px] ${MARK[mark]}`}>
      {mark === 'done' && <svg viewBox="0 0 16 16" width="9" height="9" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3 3 7-7" /></svg>}
      {mark === 'working' && <span className="size-1.5 rounded-full bg-accent" />}
    </span>
  );
}

/** An item's runs, oldest first. */
export function useRuns(itemId: string): StageRunEntity[] {
  const { ids } = useEntityQuery({ typeIds: [STAGE_RUN], parentId: itemId, all: true, suspend: true });
  return inOrder(useEntities(ids).filter(usable) as StageRunEntity[]).filter((run) => run.parent_id === itemId);
}
