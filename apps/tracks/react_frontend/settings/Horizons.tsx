// A project's horizons: their names and order, where new items land, and moving items out of one removed.

import { useState } from 'react';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { plural, uniqueName, type Board, type Horizon } from '../model';
import { Button, IconButton, Problem, TextInput, errorText } from '../ui';
import { Modal, Picker } from '../ui/floating';
import { ChevronIcon, PlusIcon, XIcon } from '../ui/icons';

export function Horizons({ board }: { board: Board }) {
  const { attempt, busy } = useAct();
  const [problem, setProblem] = useState<unknown>(null);
  const [removing, setRemoving] = useState<{ id: string; count: number } | null>(null);
  const horizons = board.project.horizons;
  const count = (id: string) => board.items.filter((item) => item.horizon === id).length;
  const save = async (next: (Horizon | { name: string })[], moveTo?: string) => {
    try { await attempt(TracksStrategies.setHorizons(board.project.entity_id, { horizons: next, move_items_to: moveTo })); setProblem(null); return true; }
    catch (error) { setProblem(error); return false; }
  };
  const move = (index: number, by: number) => {
    const next = [...horizons];
    const [horizon] = next.splice(index, 1);
    next.splice(index + by, 0, horizon);
    void save(next);
  };
  const remove = (id: string) => {
    const inside = count(id);
    if (inside) setRemoving({ id, count: inside });
    else void save(horizons.filter((horizon) => horizon.id !== id));
  };
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold tracking-tight">Horizons</h3>
        <p className="max-w-prose text-sm text-muted">A horizon says when the project means to do something. Each is a column on every board, in this order. A horizon does nothing by itself: an item starts where its own “Starts” rule says.</p>
      </div>
      <ol className="flex flex-col rounded-window border border-line">
        {horizons.map((horizon, index) => (
          <li key={horizon.id} className="flex items-center gap-2 border-b border-line-soft px-2 py-1.5 last:border-b-0">
            <span className="w-5 text-center font-mono text-[11px] text-muted">{index + 1}</span>
            <TextInput aria-label={`Name of horizon ${index + 1}`} defaultValue={horizon.name} maxLength={40} className="min-w-0 flex-1"
              onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== horizon.name) void save(horizons.map((each) => (each.id === horizon.id ? { ...each, name } : each))).then((ok) => { if (!ok) e.target.value = horizon.name; }); else e.target.value = horizon.name; }}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
            {horizon.id === board.project.intake && <span className="rounded-full bg-surface-2 px-2 text-xs text-muted">Intake</span>}
            <span className="hidden w-16 text-right text-xs tabular-nums text-muted md:inline">{plural(count(horizon.id), 'item')}</span>
            <IconButton label={`Move ${horizon.name} sooner`} disabled={busy || index === 0} onClick={() => move(index, -1)} className="-rotate-90"><ChevronIcon /></IconButton>
            <IconButton label={`Move ${horizon.name} later`} disabled={busy || index === horizons.length - 1} onClick={() => move(index, 1)} className="rotate-90"><ChevronIcon /></IconButton>
            <IconButton label={`Remove ${horizon.name}`} disabled={busy || horizons.length < 2} onClick={() => remove(horizon.id)}><XIcon /></IconButton>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>New items land in</span>
        <Picker label="Where new items land" className="w-56" value={board.project.intake ?? 'none'}
          options={[...horizons.map((each) => ({ value: each.id, label: each.name })), { value: 'none', label: `The last horizon (${horizons[horizons.length - 1]?.name})` }]}
          onChange={(value) => void attempt(TracksStrategies.setHorizons(board.project.entity_id, { horizons, intake: value === 'none' ? null : value })).then(() => setProblem(null), setProblem)} />
        <span className="text-xs text-muted">Cards there offer one-click moves to the other horizons.</span>
      </div>
      <div><Button size="sm" disabled={busy || horizons.length >= 12} onClick={() => void save([...horizons, { name: uniqueName('New horizon', horizons.map((each) => each.name)) }])}><PlusIcon />Add horizon</Button></div>
      <Problem>{problem ? errorText(problem) : null}</Problem>
      {removing && (
        <Modal title={`Remove “${horizons.find((each) => each.id === removing.id)?.name}”?`} onClose={() => setRemoving(null)} width="max-w-sm">
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted">{plural(removing.count, 'item')} {removing.count === 1 ? 'is' : 'are'} in it. Move {removing.count === 1 ? 'it' : 'them'} to:</p>
            <div className="flex flex-col gap-1.5">
              {horizons.filter((each) => each.id !== removing.id).map((each) => (
                <Button key={each.id} disabled={busy} onClick={() => void save(horizons.filter((horizon) => horizon.id !== removing.id), each.id).then(() => setRemoving(null))}>{each.name}</Button>
              ))}
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
