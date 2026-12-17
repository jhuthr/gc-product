// A project's boards as tabs, and what can be done with the one on show: rename, copy, show as a list, delete.

import { useState, type ReactNode } from 'react';

import { TracksStrategies } from '../generated/strategies';
import { kernel, useAct } from '../hooks/act';
import { compact, isPersonal, openCount, type Board, type BoardViewEntity, type Filter } from '../model';
import { Button, FOCUS, Field, IconButton, TextInput } from '../ui';
import { Menu, Modal } from '../ui/floating';
import { BoardIcon, DotsIcon, ListIcon, PencilIcon, PersonIcon, PlusIcon, TrashIcon } from '../ui/icons';

/** Makes a board from a filter and shows it. */
function useCreateBoard(board: Board, onActive: (id: string) => void) {
  const { act } = useAct();
  return async (name: string, personal: boolean, from: Filter) => {
    const created = await act<{ view_id: string }>(TracksStrategies.createBoardView(board.project.entity_id, { name, filter: compact(from), personal }));
    if (created) onActive(created.view_id);
  };
}

/**
 * A project's boards as tabs: everyone's first, then the reader's own (marked with a person), and `+` to make a
 * new one. Everything about the board on show is in its menu in the filter bar (`BoardMenu`).
 */
export function BoardTabs({ board, views, active, filter, onActive, now }: {
  board: Board; views: BoardViewEntity[]; active: BoardViewEntity | null; filter: Filter; onActive: (id: string) => void; now: number;
}) {
  const [adding, setAdding] = useState(false);
  const create = useCreateBoard(board, onActive);
  return (
    <div className="flex min-w-0 items-center gap-0.5">
      <div role="tablist" aria-label="Boards" className="flex min-w-0 items-center gap-0.5 overflow-x-auto overflow-y-hidden"
        onKeyDown={(e) => {
          if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || !active) return;
          e.preventDefault();
          const at = views.findIndex((view) => view.entity_id === active.entity_id);
          const next = views[(at + (e.key === 'ArrowRight' ? 1 : views.length - 1)) % views.length];
          onActive(next.entity_id);
          requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-view="${next.entity_id}"]`)?.focus());
        }}>
        {views.map((view) => {
          const on = view.entity_id === active?.entity_id;
          const count = view.show_count ? openCount(board, on ? filter : view.filter, now) : 0;
          const personal = isPersonal(view);
          return (
            <button key={view.entity_id} type="button" role="tab" data-view={view.entity_id} aria-selected={on} tabIndex={on ? 0 : -1} onClick={() => onActive(view.entity_id)}
              title={personal ? 'Only you see this board' : 'Everyone on the project sees this board'}
              className={`flex h-7.5 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-sm outline-none transition-colors touch:min-h-tap focus-visible:bg-surface-2 ${on ? 'bg-surface-2 font-semibold text-fg' : 'font-medium text-muted hover:text-fg'}`}>
              {personal && <span className="text-muted"><PersonIcon /></span>}
              {view.name}
              {personal && <span className="sr-only">, only you</span>}
              {count > 0 && <span className="tracks-tint-accent rounded-full px-1.5 text-xs font-semibold tabular-nums">{count}</span>}
            </button>
          );
        })}
      </div>
      <IconButton label="New board" onClick={() => setAdding(true)}><PlusIcon /></IconButton>
      {adding && (
        <BoardDialog title="New board" initial="" action="Create board" chooseWho hint="Starts with everything in the project. Filter it, then save."
          onClose={() => setAdding(false)} onSave={(name, personal) => create(name, personal, {})} />
      )}
    </div>
  );
}

/** The menu of the board on show, in the filter bar beside what it filters: rename it, copy it, its tab's count, delete it. */
export function BoardMenu({ board, views, active, filter, onActive }: {
  board: Board; views: BoardViewEntity[]; active: BoardViewEntity; filter: Filter; onActive: (id: string) => void;
}) {
  const [dialog, setDialog] = useState<'copy' | 'rename' | null>(null);
  const { act } = useAct();
  const create = useCreateBoard(board, onActive);
  return (
    <>
      <Menu label={`Options for the board ${active.name}`} icon={<DotsIcon />} items={[
        { label: 'Rename board', icon: <PencilIcon />, onSelect: () => setDialog('rename') },
        { label: 'Copy to a new board', icon: <PlusIcon />, onSelect: () => setDialog('copy') },
        { label: active.show_count ? 'Hide the count on its tab' : 'Show a count on its tab', onSelect: () => void act(TracksStrategies.updateBoardView(active.entity_id, { show_count: !active.show_count })) },
        { label: 'Delete board', icon: <TrashIcon />, danger: true, disabled: views.length < 2, onSelect: () => void act(kernel.remove(active.entity_id)) },
      ]} />
      {dialog === 'rename' && (
        <BoardDialog title="Rename board" initial={active.name} action="Rename" onClose={() => setDialog(null)}
          onSave={(name) => act(TracksStrategies.updateBoardView(active.entity_id, { name })).then(() => undefined)} />
      )}
      {dialog === 'copy' && (
        <BoardDialog title={`Copy “${active.name}” to a new board`} initial="" action="Create board" chooseWho hint="Starts with the filters this board has now."
          onClose={() => setDialog(null)} onSave={(name, personal) => create(name, personal, filter)} />
      )}
    </>
  );
}

/** How the board on show lays out its items: a lane per horizon, or one list with the item picked open beside it. */
export function ShownAs({ view }: { view: BoardViewEntity }) {
  const { act } = useAct();
  const shown = view.shown_as ?? 'board';
  const choice = (value: 'board' | 'list', label: string, icon: ReactNode) => (
    <button type="button" aria-pressed={shown === value} title={label} aria-label={label}
      onClick={() => { if (shown !== value) void act(TracksStrategies.updateBoardView(view.entity_id, { shown_as: value })); }}
      className={`flex size-7 items-center justify-center rounded-[3px] transition-colors touch:size-tap ${shown === value ? 'bg-surface text-fg shadow-xs' : 'text-muted hover:text-fg'} ${FOCUS}`}>{icon}</button>
  );
  return (
    <div role="group" aria-label="Show the board as" className="flex shrink-0 items-center gap-0.5 rounded-control bg-surface-2 p-0.5">
      {choice('board', 'Show as a board: a lane per horizon', <BoardIcon />)}
      {choice('list', 'Show as a list, the item picked open beside it', <ListIcon />)}
    </div>
  );
}

/** Names a board, and for a new one says who sees it: only its maker, or everyone on the project. */
function BoardDialog({ title, initial, action, hint, chooseWho = false, onClose, onSave }: {
  title: string; initial: string; action: string; hint?: string; chooseWho?: boolean; onClose: () => void; onSave: (name: string, personal: boolean) => void | Promise<void>;
}) {
  const [name, setName] = useState(initial);
  const [personal, setPersonal] = useState(true);
  const choice = (mine: boolean, label: string, detail: string) => (
    <label className={`flex cursor-pointer items-start gap-2.5 rounded-control border px-3 py-2 ${personal === mine ? 'border-accent bg-accent/10' : 'border-line hover:bg-surface-2'}`}>
      <input type="radio" name="board-who" checked={personal === mine} onChange={() => setPersonal(mine)} className="mt-1 accent-[var(--color-accent)]" />
      <span className="flex flex-col"><span className="text-sm font-medium">{label}</span><span className="text-xs text-muted">{detail}</span></span>
    </label>
  );
  return (
    <Modal title={title} onClose={onClose} width="max-w-sm">
      <form className="flex flex-col gap-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void onSave(name.trim(), personal); onClose(); } }}>
        <Field label="Name" htmlFor="board-name" hint={hint}>
          <TextInput id="board-name" autoFocus maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="Such as My work" />
        </Field>
        {chooseWho && (
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-xs font-medium text-muted">Who sees it</legend>
            {choice(true, 'Only me', 'A board for your own work. Nobody else gets a tab for it.')}
            {choice(false, 'Everyone on the project', 'A shared board, such as a roadmap or a review queue.')}
          </fieldset>
        )}
        <div className="flex justify-end gap-2"><Button onClick={onClose}>Cancel</Button><Button kind="primary" type="submit" disabled={!name.trim()}>{action}</Button></div>
      </form>
    </Modal>
  );
}
