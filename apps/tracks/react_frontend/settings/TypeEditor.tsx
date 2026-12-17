// A work item type: its name and look, its stages drawn as a pipeline, when its items start, and its layout.

import { useState } from 'react';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import {
  TYPE_COLORS, artifactOf, layoutOf, plural, reviewed, tabId, tabName, uniqueName, type Board, type Doer,
  type StageDef, type WorkItemTypeEntity,
} from '../model';
import { Button, FOCUS, IconButton, LABEL, Problem, TextArea, TextInput, errorText } from '../ui';
import { Modal, Picker } from '../ui/floating';
import { ArrowIcon, ChevronIcon, GateIcon, PlusIcon, TYPE_ICONS, TabIcon, TrashIcon, TypeGlyph } from '../ui/icons';
import { SWATCH } from '../ui/marks';

type NewStage = Omit<StageDef, 'id'> & { id?: string };
const work = (name: string, hands_over: string | null = null, doer: Doer = 'agent'): NewStage => ({ name, kind: 'work', doer, hands_over });
const review = (name: string): NewStage => ({ name, kind: 'review', doer: 'owner', hands_over: null });
/** Optional starting points for a new type's stages; a new type starts with none. An artifact the project no longer has is left out. */
const PRESETS: { name: string; stages: NewStage[] }[] = [
  { name: 'Do, then review', stages: [work('Do'), review('Review')] },
  { name: 'Plan, review, build, review', stages: [work('Plan', 'document'), review('Plan review'), work('Build', 'pull_request'), review('Code review')] },
  { name: 'Just doing', stages: [work('Doing', null, 'owner')] },
];

export function TypeEditor({ board, type, onDeleted, onArtifacts, onLayout }: { board: Board; type: WorkItemTypeEntity; onDeleted: () => void; onArtifacts: () => void; onLayout: () => void }) {
  const { attempt, busy } = useAct();
  const [problem, setProblem] = useState<unknown>(null);
  const [selected, setSelected] = useState<string | null>(type.stages[0]?.id ?? null);
  const [deleting, setDeleting] = useState(false);
  const used = board.items.filter((item) => item.type === type.slug).length;
  const save = async (change: Parameters<typeof TracksStrategies.updateWorkItemType>[1]) => {
    try { await attempt(TracksStrategies.updateWorkItemType(type.entity_id, change)); setProblem(null); return true; }
    catch (error) { setProblem(error); return false; }
  };
  const stages = type.stages;
  const stage = stages.find((each) => each.id === selected) ?? null;
  const setStage = (id: string, patch: Partial<StageDef>) => void save({ stages: stages.map((each) => (each.id === id ? { ...each, ...patch } : each)) });
  const insert = async (index: number) => {
    const name = uniqueName('New stage', stages.map((each) => each.name));
    const next: NewStage[] = [...stages];
    next.splice(index, 0, work(name));
    await save({ stages: next });
    setSelected(null);
  };
  const moveStage = (index: number, by: number) => {
    const next = [...stages];
    const [moved] = next.splice(index, 1);
    next.splice(index + by, 0, moved);
    void save({ stages: next });
  };
  const index = stage ? stages.indexOf(stage) : -1;
  const startOptions = [...board.project.horizons.map((horizon) => ({ value: horizon.id, label: `When they are in ${horizon.name}` })), { value: 'hand', label: 'When someone starts them' }];

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-6 overflow-y-auto p-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex min-w-40 flex-1 flex-col gap-1 text-xs font-medium text-muted">Name
          <TextInput defaultValue={type.name} maxLength={40} onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== type.name) void save({ name }); else e.target.value = type.name; }}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        </label>
        <div className="flex flex-col gap-1 text-xs font-medium text-muted">Icon
          <div role="radiogroup" aria-label="Icon" className="flex h-7.5 items-center gap-0.5">
            {TYPE_ICONS.map((name) => (
              <button key={name} type="button" role="radio" aria-checked={type.icon === name} aria-label={name} title={name} onClick={() => void save({ icon: name })}
                className={`flex size-6.5 items-center justify-center rounded-control ${FOCUS} ${type.icon === name ? 'bg-fg text-on-fg' : 'text-muted hover:bg-surface-2 hover:text-fg'}`}><TypeGlyph name={name} /></button>
            ))}
          </div>
        </div>
        <div className="flex flex-col gap-1 text-xs font-medium text-muted">Colour
          <div role="radiogroup" aria-label="Colour" className="flex h-7.5 items-center gap-1.5">
            {TYPE_COLORS.map((color) => (
              <button key={color} type="button" role="radio" aria-checked={type.color === color} aria-label={color === 'none' ? 'No colour' : color} title={color === 'none' ? 'No colour' : color} onClick={() => void save({ color })}
                className={`size-4 rounded-full ${SWATCH[color]} ${FOCUS} ${type.color === color ? 'ring-2 ring-fg ring-offset-2 ring-offset-surface' : ''}`} />
            ))}
          </div>
        </div>
      </div>
      <label className="-mt-3 flex flex-col gap-1 text-xs font-medium text-muted">Description
        <TextArea defaultValue={type.description ?? ''} minRows={1} maxRows={4} maxLength={2000} placeholder="What an item of this type is for"
          onBlur={(e) => { const description = e.target.value.trim(); if (description !== (type.description ?? '')) void save({ description }); }} />
      </label>

      <section aria-label="Stages" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className={`${LABEL} text-muted`}>Stages</h3>
          <span className="text-xs text-muted">{stages.length ? 'An item of this type goes through these, left to right. Select a stage to change it.' : 'None yet: an item of this type is open, then done. Add a stage with +.'}</span>
        </div>

        <Pipeline stages={stages} handsOver={(id) => artifactOf(board.project, id)?.name ?? null} selected={selected} onSelect={setSelected} onInsert={(at) => void insert(at)} busy={busy} />

        {stage && (
          <div className="tracks-fade flex flex-col gap-3 rounded-window border border-line p-3">
            <div className="grid grid-cols-1 gap-x-4 gap-y-3 md:grid-cols-[minmax(0,1fr)_9rem_10rem_11rem]">
              <label className="flex flex-col gap-1 text-xs font-medium text-muted">Stage name
                <TextInput key={stage.id} defaultValue={stage.name} maxLength={24}
                  onBlur={(e) => { const name = e.target.value.trim(); if (name && name !== stage.name) setStage(stage.id, { name }); else e.target.value = stage.name; }}
                  onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
              </label>
              <div className="flex flex-col gap-1 text-xs font-medium text-muted">Kind
                <Picker label={`What kind of stage ${stage.name} is`} value={stage.kind} onChange={(kind) => setStage(stage.id, kind === 'review' ? { kind: 'review', doer: 'owner', hands_over: null } : { kind: 'work', doer: 'agent' })}
                  options={[{ value: 'work', label: 'Work', hint: 'done, then handed over' }, { value: 'review', label: 'Review', hint: 'approve or send back' }]} />
              </div>
              {stage.kind === 'work' ? (
                <>
                  <div className="flex flex-col gap-1 text-xs font-medium text-muted">Done by
                    <Picker label={`Who does ${stage.name}`} value={stage.doer} onChange={(doer) => setStage(stage.id, { doer: doer as Doer })}
                      options={[{ value: 'agent', label: 'The agent', hint: 'or the owner, with none' }, { value: 'owner', label: 'The owner' }]} />
                  </div>
                  <div className="flex flex-col gap-1 text-xs font-medium text-muted">Hands over
                    <Picker label={`What ${stage.name} hands over`} value={stage.hands_over ?? 'nothing'}
                      onChange={(value) => { if (value === '+') onArtifacts(); else setStage(stage.id, { hands_over: value === 'nothing' ? null : value }); }}
                      options={[{ value: 'nothing', label: 'Nothing' }, ...(board.project.artifacts ?? []).map((each) => ({ value: each.id, label: each.name })), { value: '+', label: 'Edit artifacts…' }]} />
                  </div>
                </>
              ) : (
                <div className="flex flex-col gap-1 text-xs font-medium text-muted md:col-span-2">Done by
                  <p className="flex min-h-7.5 items-center text-sm font-normal text-fg">The owner</p>
                </div>
              )}
            </div>
            <p className="text-xs text-muted">
              {stage.kind === 'review'
                ? (reviewed(stages, index) ? `The owner looks at what ${reviewed(stages, index)!.name} handed over. Approving moves the item on; requesting changes sends it back to ${reviewed(stages, index)!.name}.` : 'A review needs a work stage before it.')
                : `Whoever does it hands it over${stage.hands_over ? ` with: ${artifactOf(board.project, stage.hands_over)?.name ?? stage.hands_over}` : ''}, and the item moves to ${stages[index + 1]?.name ?? 'Done'}. It is the same whether a person or an agent does it.`}
            </p>
            <div className="flex items-center gap-0.5">
              {stage.kind === 'work' && stages[index + 1]?.kind !== 'review' && (
                <Button size="sm" disabled={busy} onClick={() => { const next: NewStage[] = [...stages]; next.splice(index + 1, 0, review(uniqueName(`${stage.name} review`, stages.map((each) => each.name)))); void save({ stages: next }); }}><PlusIcon />Add a review after it</Button>
              )}
              <span className="flex-1" />
              <IconButton label={`Move ${stage.name} earlier`} disabled={busy || index === 0} onClick={() => moveStage(index, -1)} className="rotate-180"><ChevronIcon /></IconButton>
              <IconButton label={`Move ${stage.name} later`} disabled={busy || index === stages.length - 1} onClick={() => moveStage(index, 1)}><ChevronIcon /></IconButton>
              <IconButton label={`Remove ${stage.name}`} disabled={busy} onClick={() => void save({ stages: stages.filter((each) => each.id !== stage.id) }).then((ok) => { if (ok) setSelected(null); })}><TrashIcon /></IconButton>
            </div>
          </div>
        )}

        {stages.length === 0 && (
          <p className="flex flex-wrap items-center gap-x-1 text-xs text-muted">
            <span>Or start from a template:</span>
            {PRESETS.map((preset, at) => (
              <span key={preset.name} className="flex items-center gap-x-1">
                <button type="button" disabled={busy} title={`Fill in the stages: ${preset.stages.map((each) => each.name).join(', ')}`}
                  onClick={() => void save({ stages: preset.stages.map((each) => ({ ...each, hands_over: artifactOf(board.project, each.hands_over) ? each.hands_over : null })) })}
                  className={`inline-flex items-center rounded-control font-medium text-fg underline decoration-accent/60 underline-offset-2 touch:min-h-tap hover:decoration-accent disabled:opacity-45 ${FOCUS}`}>{preset.name}</button>
                {at < PRESETS.length - 1 && <span aria-hidden>·</span>}
              </span>
            ))}
          </p>
        )}
        <Problem>{problem ? errorText(problem) : null}</Problem>
      </section>

      {stages.length > 0 && (
        <section aria-label="Starting" className="flex flex-col gap-2">
          <h3 className={`${LABEL} text-muted`}>Starting</h3>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>New items of this type start</span>
            <Picker label="When new items start" className="w-64" value={type.start_in ?? 'hand'} options={startOptions}
              onChange={(value) => void save({ start_in: value === 'hand' ? null : value })} />
          </div>
          <p className="max-w-prose text-xs text-muted">This is the default each new item takes; an item can say otherwise. Starting puts the item in its first stage, once nothing it waits for is open.</p>
        </section>
      )}

      <section aria-label="Item layout" className="flex flex-col gap-2">
        <h3 className={`${LABEL} text-muted`}>Item layout</h3>
        <div className="flex flex-col gap-3 rounded-window border border-line-soft p-3 sm:flex-row sm:items-center">
          <ol aria-label="Tabs" className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {layoutOf(type).tabs.map((tab, index) => (
              <li key={tabId(tab)} className={`inline-flex h-7 items-center gap-1.5 rounded-control border px-2 text-xs ${index === 0 ? 'border-line bg-surface-2 font-medium text-fg' : 'border-line-soft text-muted'}`}>
                <TabIcon tab={tab} />{tabName(tab)}
              </li>
            ))}
          </ol>
          <Button onClick={onLayout} className="shrink-0 self-start sm:self-auto">Customize layout</Button>
        </div>
        <p className="text-xs text-muted">The tabs an open {type.name} item shows, in order. It opens on the first.</p>
      </section>

      <div className="mt-auto flex items-center gap-2 border-t border-line-soft pt-3 text-xs text-muted">
        <span className="flex-1">{used ? `${plural(used, 'item')} ${used === 1 ? 'has' : 'have'} this type.` : 'No item has this type.'}</span>
        <Button size="sm" kind="ghost" className="text-bad" disabled={busy || board.types.length < 2} title={board.types.length < 2 ? 'A project keeps at least one type' : undefined}
          onClick={() => setDeleting(true)}><TrashIcon />Delete type</Button>
      </div>
      {deleting && <DeleteType type={type} used={used} onClose={() => setDeleting(false)} onDeleted={onDeleted} />}
    </div>
  );
}

/**
 * Asks before deleting a type. The backend deletes a type only when no item, open or done, has it, and then takes
 * it off every board's types filter; while items have it, this says so and offers no Delete.
 */
function DeleteType({ type, used, onClose, onDeleted }: { type: WorkItemTypeEntity; used: number; onClose: () => void; onDeleted: () => void }) {
  const { attempt, busy } = useAct();
  const [problem, setProblem] = useState<unknown>(null);
  const remove = async () => {
    try { await attempt(TracksStrategies.deleteWorkItemType(type.entity_id)); onClose(); onDeleted(); }
    catch (error) { setProblem(error); }
  };
  return (
    <Modal title={`Delete the type “${type.name}”?`} onClose={onClose} width="max-w-md"
      footer={used ? <Button kind="primary" autoFocus onClick={onClose}>OK</Button>
        : <><Button onClick={onClose}>Cancel</Button><Button kind="danger" autoFocus disabled={busy} onClick={() => void remove()}>Delete type</Button></>}>
      <div className="flex flex-col gap-3 text-sm">
        {used ? (
          <p>{plural(used, 'item')} {used === 1 ? 'has' : 'have'} this type, counting done items. A type can’t be deleted while any item has it: give {used === 1 ? 'it' : 'them'} another type first, then delete {type.name}.</p>
        ) : (
          <p>No item has this type, so no item is changed or deleted. {type.name} and its stages are deleted, and boards that show only some types stop listing it. It can’t be undone.</p>
        )}
        <Problem>{problem ? errorText(problem) : null}</Problem>
      </div>
    </Modal>
  );
}

/**
 * A type's stages as a pipeline: one block per stage, joined by arrows, wrapping onto more rows when there are
 * many. A review stage is drawn in amber with a tick. The `+` between blocks adds a stage there.
 */
function Pipeline({ stages, handsOver, selected, onSelect, onInsert, busy }: {
  stages: StageDef[]; handsOver: (id: string | null) => string | null; selected: string | null; onSelect: (id: string) => void; onInsert: (index: number) => void; busy: boolean;
}) {
  const join = (index: number, label: string) => (
    <span className="flex w-11 shrink-0 flex-col items-center gap-0.5 text-muted">
      <button type="button" disabled={busy || stages.length >= 20} onClick={() => onInsert(index)} aria-label={label} title={label}
        className={`flex size-4.5 items-center justify-center rounded-full border border-dashed border-muted/60 transition-colors hover:border-fg hover:bg-surface hover:text-fg disabled:opacity-40 ${FOCUS}`}>
        <svg viewBox="0 0 16 16" width="9" height="9" aria-hidden fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M8 3v10M3 8h10" /></svg>
      </button>
      <ArrowIcon />
    </span>
  );
  const end = (text: string, dashed = false) => (
    <div className={`flex h-12 shrink-0 items-center rounded-control border px-2.5 text-sm text-muted ${dashed ? 'border-dashed border-muted/40' : 'border-line bg-surface'}`}>{text}</div>
  );
  return (
    <div className="flex flex-col gap-2 rounded-window bg-surface-2 px-3 py-3">
      <div role="group" aria-label="Pipeline" className="flex flex-wrap items-center gap-y-3">
        {end('Not started', true)}
        {stages.map((stage, index) => (
          <div key={stage.id} className="flex items-center">
            {join(index, index === 0 ? 'Add a stage first' : `Add a stage before ${stage.name}`)}
            <button type="button" aria-pressed={stage.id === selected} onClick={() => onSelect(stage.id)}
              className={`flex h-12 min-w-20 flex-col justify-center gap-0.5 rounded-control border bg-surface px-2.5 text-left transition-[border-color,box-shadow] ${FOCUS} ${stage.id === selected ? 'border-accent shadow-[0_0_0_1px_var(--color-accent)]' : stage.kind === 'review' ? 'border-warn/50 hover:border-warn' : 'border-line hover:border-fg/30'}`}>
              <span className="flex items-center gap-1 whitespace-nowrap text-sm font-medium">{stage.kind === 'review' && <span className="text-warn"><GateIcon /></span>}{stage.name}</span>
              <span className="whitespace-nowrap text-xs text-muted">
                {stage.kind === 'review' ? 'Owner reviews' : `${stage.doer === 'agent' ? 'Agent' : 'Owner'}${handsOver(stage.hands_over) ? ` · ${handsOver(stage.hands_over)}` : ''}`}
              </span>
            </button>
          </div>
        ))}
        <div className="flex items-center">
          {join(stages.length, 'Add a stage last')}
          {end('Done')}
        </div>
      </div>
    </div>
  );
}
