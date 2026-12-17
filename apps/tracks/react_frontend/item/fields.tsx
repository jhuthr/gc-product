// The fields of an item's details: horizon, owner, agent, start rule and labels.

import { useState, type ReactNode } from 'react';

import { momentText, toggled, type Board, type WorkItemEntity } from '../model';
import { FOCUS } from '../ui';
import { Picker, Popover, ROW, Tick } from '../ui/floating';
import { Face } from '../ui/marks';

/** The item's agent, as a control. Tracks only names the agent: the work reaches it through its own tools. */
export function AgentPicker({ item, agents, onChange, className = '' }: { item: WorkItemEntity; agents: { id: string; name: string }[]; onChange: (agent: string | null) => void; className?: string }) {
  return (
    <Picker label="Agent" className={className} value={item.agent ?? 'none'} onChange={(agent) => onChange(agent === 'none' ? null : agent)}
      options={[{ value: 'none', label: 'No agent', icon: <Face id={null} agent /> }, ...agents.map((agent) => ({ value: agent.id, label: agent.name, icon: <Face id={agent.id} agent /> }))]} />
  );
}

export const Prop = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <><dt className="text-xs text-muted" title={hint}>{label}</dt><dd className="min-w-0">{children}</dd></>
);

/** When the item starts by itself: in which horizon, or only by hand; and not before a moment. */
export function StartPicker({ board, item, now, disabled, onChange }: {
  board: Board; item: WorkItemEntity; now: number; disabled: boolean; onChange: (change: { start_in?: string | null; not_before?: string | null }) => void;
}) {
  const at = (days: number, hour: number) => { const d = new Date(now + days * 86_400_000); d.setHours(hour, 0, 0, 0); return d.toISOString(); };
  const toMonday = ((8 - new Date(now).getDay()) % 7) || 7;
  const moments = [...new Set([at(1, 9), at(toMonday, 9), ...(item.not_before && Date.parse(item.not_before) > now ? [item.not_before] : [])])].sort();
  if (disabled) {
    return <Picker label="Starts" disabled value="x" options={[{ value: 'x', label: item.done_at ? 'Done' : 'Started' }]} onChange={() => undefined} />;
  }
  const held = item.not_before && Date.parse(item.not_before) > now ? item.not_before : null;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Picker label="Starts" className="w-full" value={item.start_in ?? 'hand'}
        options={[...board.project.horizons.map((horizon) => ({ value: horizon.id, label: `When it is in ${horizon.name}` })), { value: 'hand', label: 'When someone starts it' }]}
        onChange={(value) => onChange({ start_in: value === 'hand' ? null : value })} />
      {item.start_in !== null && (
        <Picker label="Not before" className="w-full" value={held ?? 'any'}
          options={[{ value: 'any', label: 'Any time' }, ...moments.map((moment) => ({ value: moment, label: `Not before ${momentText(moment, now)}` }))]}
          onChange={(value) => onChange({ not_before: value === 'any' ? null : value })} />
      )}
    </div>
  );
}

/** An item's labels: tick the ones in use on the board, or type a new one. */
export function LabelsField({ value, known, onChange }: { value: string[]; known: string[]; onChange: (labels: string[]) => void }) {
  const [text, setText] = useState('');
  const all = [...new Set([...known, ...value])].sort((a, b) => a.localeCompare(b));
  const add = () => { const label = text.trim().slice(0, 32); if (label && !value.includes(label)) onChange([...value, label]); setText(''); };
  return (
    <Popover label="Labels" width="w-56" trigger={({ open, toggle, ref, id }) => (
      <button ref={ref} type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} aria-label={value.length ? `Labels: ${value.join(', ')}` : 'Labels: none'}
        className={`flex h-7.5 w-full min-w-0 items-center gap-1 rounded-control border border-line bg-surface px-2 text-left text-sm transition-colors touch:min-h-tap hover:bg-surface-2 ${FOCUS}`}>
        {value.length ? value.map((label) => <span key={label} className="truncate rounded-control bg-surface-2 px-1.5 text-xs text-fg">{label}</span>) : <span className="text-muted">None</span>}
      </button>
    )}>
      {() => (
        <>
          <div className="border-b border-line-soft p-1">
            <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} maxLength={32}
              placeholder="New label, then Enter" aria-label="New label" className="h-7 w-full rounded-control bg-surface-2 px-2 text-sm text-fg outline-none placeholder:text-muted" />
          </div>
          <div role="menu" aria-label="Labels" className="overflow-y-auto p-1">
            {all.map((label) => (
              <button key={label} type="button" data-row role="menuitemcheckbox" aria-checked={value.includes(label)} onClick={() => onChange(toggled(value, label))} className={ROW}>
                <Tick on={value.includes(label)} /><span className="min-w-0 flex-1 truncate">{label}</span>
              </button>
            ))}
            {!all.length && <p className="px-2 py-1.5 text-sm text-muted">No labels yet.</p>}
          </div>
        </>
      )}
    </Popover>
  );
}
