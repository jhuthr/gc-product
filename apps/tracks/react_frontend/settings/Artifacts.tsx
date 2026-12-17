// What a stage in this project can hand over. A project starts with Pull request and Document; every one is
// edited alike.

import { useEffect, useState, type ReactNode } from 'react';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { ENTITY_TYPES, uniqueName, type Artifact, type Board, type Form } from '../model';
import { Button, IconButton, LABEL, Problem, TextInput, errorText } from '../ui';
import { Picker } from '../ui/floating';
import { OutlineIcon, PencilIcon, PlusIcon, TrashIcon, TypeIcon } from '../ui/icons';
import { TypeMark } from '../ui/marks';

/** What a stage in this project can hand over. A project starts with Pull request and Document; every one is edited alike. */
/** An artifact's kind, as one choice: how it is given and, for something from another app, what it is. */
const KINDS: { value: string; label: string; hint: string; icon: ReactNode }[] = [
  { value: 'text', label: 'Link or text', hint: 'A URL, a pull request, a number', icon: <OutlineIcon /> },
  { value: 'document', label: 'Written document', hint: 'Markdown, written on the item', icon: <PencilIcon /> },
  ...ENTITY_TYPES.map((each) => ({
    value: `entity:${each.value}`, label: each.label, icon: <TypeIcon type={each.value === 'any' ? null : each.value} />,
    hint: each.value === 'any' ? 'Any entity, by its link' : 'Chosen from its app',
  })),
];
const kindOf = (artifact: Pick<Artifact, 'form' | 'entity_type'>) => (artifact.form === 'entity' ? `entity:${artifact.entity_type ?? 'any'}` : artifact.form);
const fromKind = (kind: string): Pick<Artifact, 'form' | 'entity_type'> => {
  if (!kind.startsWith('entity:')) return { form: kind as Form, entity_type: null };
  const type = kind.slice('entity:'.length);
  return { form: 'entity', entity_type: type === 'any' ? null : type };
};

export function Artifacts({ board }: { board: Board }) {
  const { attempt, busy } = useAct();
  const [problem, setProblem] = useState<unknown>(null);
  const [before, setBefore] = useState<string[] | null>(null);
  const all = board.project.artifacts ?? [];
  const save = async (next: (Artifact | Omit<Artifact, 'id'>)[]) => {
    try { await attempt(TracksStrategies.setArtifacts(board.project.entity_id, { artifacts: next })); setProblem(null); return true; }
    catch (error) { setProblem(error); return false; }
  };
  const patch = (id: string, change: Partial<Artifact>) => save(all.map((each) => (each.id === id ? { ...each, ...change } : each)));
  const usedBy = (id: string) => board.types.flatMap((type) => type.stages.filter((stage) => stage.hands_over === id).map((stage) => ({ type, stage })));
  const add = async () => {
    setBefore(all.map((each) => each.id));
    if (!await save([...all, { name: uniqueName('New artifact', all.map((each) => each.name)), form: 'text', entity_type: null }])) setBefore(null);
  };
  // A new artifact's name is ready to type over as soon as it arrives.
  useEffect(() => {
    if (!before) return;
    const made = all.find((each) => !before.includes(each.id));
    if (!made) return;
    setBefore(null);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-artifact="${made.id}"] input`)?.select());
  }, [all, before]);
  const columns = 'md:grid md:grid-cols-[minmax(0,1fr)_11.5rem_minmax(0,1fr)_2rem] md:items-center md:gap-3';

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4 md:p-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-base font-semibold tracking-tight">Artifacts</h3>
        <p className="max-w-prose text-sm text-muted">What a stage produces when it is done: a plan, a pull request, a write-up. The review after it looks at it, and the item keeps each one under Handed over.</p>
      </div>
      <div className="shrink-0 overflow-hidden rounded-window border border-line">
        <div aria-hidden className={`hidden border-b border-line-soft bg-surface-2/60 px-3 py-2 ${columns}`}>
          <span className={`${LABEL} text-muted`}>Name</span><span className={`${LABEL} text-muted`}>Kind</span><span className={`${LABEL} text-muted`}>Produced by</span><span />
        </div>
        <ol>
          {all.map((each) => {
            const used = usedBy(each.id);
            return (
              <li key={each.id} data-artifact={each.id} className={`flex flex-col gap-2 border-b border-line-soft px-3 py-3 last:border-b-0 md:py-2 ${columns}`}>
                <div className="flex items-center gap-2">
                  <TextInput aria-label={`Name of ${each.name}`} defaultValue={each.name} maxLength={40} className="min-w-0 flex-1 text-base font-medium md:text-sm"
                    onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== each.name) void patch(each.id, { name }).then((ok) => { if (!ok) e.target.value = each.name; }); else e.target.value = each.name; }}
                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.currentTarget.value = each.name; e.currentTarget.blur(); } }} />
                  <span className="md:hidden"><RemoveArtifact name={each.name} used={used.length} busy={busy} onRemove={() => void save(all.filter((other) => other.id !== each.id))} /></span>
                </div>
                <Picker label={`Kind of ${each.name}`} value={kindOf(each)} options={KINDS} onChange={(kind) => void patch(each.id, fromKind(kind))} />
                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                  {used.length ? used.map(({ type, stage }) => (
                    <span key={`${type.slug}-${stage.id}`} className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-line-soft bg-surface-2/60 px-2 text-xs text-fg">
                      <TypeMark type={type} /><span className="truncate">{type.name} · {stage.name}</span>
                    </span>
                  )) : <span className="text-xs text-muted">No stage yet</span>}
                </div>
                <span className="hidden md:flex md:justify-end"><RemoveArtifact name={each.name} used={used.length} busy={busy} onRemove={() => void save(all.filter((other) => other.id !== each.id))} /></span>
              </li>
            );
          })}
        </ol>
        {!all.length && <p className="px-3 py-6 text-center text-sm text-muted">No artifacts yet. Add one, then choose it as what a stage produces.</p>}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button disabled={busy || all.length >= 30} onClick={() => void add()}><PlusIcon />Add artifact</Button>
        <span className="text-xs text-muted">One a stage produces can be renamed, not removed. Choose what a stage produces in its type.</span>
      </div>
      <Problem>{problem ? errorText(problem) : null}</Problem>
    </div>
  );
}

function RemoveArtifact({ name, used, busy, onRemove }: { name: string; used: number; busy: boolean; onRemove: () => void }) {
  return (
    <IconButton label={used ? `${name} can’t be removed: ${used === 1 ? 'a stage produces' : `${used} stages produce`} it` : `Remove ${name}`}
      disabled={busy || used > 0} onClick={onRemove} className="disabled:opacity-30"><TrashIcon /></IconButton>
  );
}
