// The moves at a stage: hand the work over with its artifact, or decide a review.

import { useState } from 'react';
import { useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { TracksStrategies } from '../../generated/strategies';
import { useAct } from '../../hooks/act';
import { usable, type StageDef, type StageRunEntity } from '../../model';
import { Button, TextArea, TextInput } from '../../ui';
import { Picker } from '../../ui/floating';
import { CheckIcon } from '../../ui/icons';

/** Choosing something from another app to hand over: one of the type the artifact asks for, or any identifier when it asks for none. */
function EntityField({ type, what, value, onChange }: { type: string | null; what: string; value: string; onChange: (id: string) => void }) {
  if (!type) return <TextInput aria-label={what} placeholder={`${what}: its identifier (gc://…)`} value={value} onChange={(e) => onChange(e.target.value)} />;
  return <EntitySelect type={type} what={what} value={value} onChange={onChange} />;
}
function EntitySelect({ type, what, value, onChange }: { type: string; what: string; value: string; onChange: (id: string) => void }) {
  const { ids } = useEntityQuery({ typeIds: [type], all: true });
  const found = useEntities(ids).filter(usable);
  return (
    <Picker label={what} filterable value={value || 'none'} onChange={(chosen) => onChange(chosen === 'none' ? '' : chosen)}
      options={[{ value: 'none', label: found.length ? `Choose the ${what.toLowerCase()}` : `No ${what.toLowerCase()} you can see yet` }, ...found.map((each) => ({ value: each.entity_id, label: each.display_name || 'Untitled' }))]} />
  );
}

/**
 * Finishing the work stage the item is in, with what the stage hands over. It is the same form whoever does
 * the work: the item then moves to the next stage. When the work is an agent's, the agent does this over MCP;
 * a person on the project can still hand it over for the agent, behind one more click.
 */
export function Submit({ run, stage, id, next, reviewer, forAgent, previous }: {
  run: StageRunEntity; stage: StageDef; id: string; next: StageDef | null; reviewer: string | null; forAgent: string | null; previous: StageRunEntity | null;
}) {
  const [open, setOpen] = useState(!forAgent);
  const [content, setContent] = useState(previous?.content ?? '');
  const { act, busy } = useAct();
  const what = run.hands_over_name;
  const ready = !run.form || !!content.trim();
  const label = !next ? 'Finish and mark done' : next.kind === 'review' ? `Hand over for ${next.name.toLowerCase()}` : `Finish and move to ${next.name}`;
  if (!open) {
    return <div><Button size="sm" kind="ghost" className="-ml-2" onClick={() => setOpen(true)}>Hand over {what ? `the ${what}` : 'the work'} for {forAgent}</Button></div>;
  }
  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (ready) void act(TracksStrategies.submitStage(id, run.form ? { content } : {})); }}>
      {run.form && <p className="text-xs text-muted">{stage.name} hands over: <span className="font-medium text-fg">{what}</span></p>}
      {run.form === 'document' && <TextArea aria-label={what} placeholder={`${what}, in Markdown`} minRows={4} maxRows={14} value={content} onChange={(e) => setContent(e.target.value)} />}
      {run.form === 'text' && <TextInput aria-label={what} placeholder={`${what}: a link, a number, or any text`} value={content} onChange={(e) => setContent(e.target.value)} />}
      {run.form === 'entity' && <EntityField type={run.entity_type} what={what} value={content} onChange={setContent} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" kind={forAgent ? 'secondary' : 'primary'} type="submit" disabled={busy || !ready}>{label}</Button>
        {forAgent && <Button size="sm" kind="ghost" onClick={() => setOpen(false)}>Cancel</Button>}
        <span className="text-xs text-muted">{!next ? 'This is the last stage.' : reviewer ? `Next: ${next.name}, by ${reviewer}.` : `Next: ${next.name}.`}</span>
      </div>
    </form>
  );
}

/** The owner's decision in a review stage: approve, and the item moves on; or send it back to the work stage with what should change. */
export function Decide({ id, next, back }: { id: string; next: StageDef | null; back: StageDef | null }) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const { act, busy } = useAct();
  const send = () => { if (note.trim()) void act(TracksStrategies.decideStage(id, { decision: 'changes_requested', note: note.trim() })); };
  if (asking) {
    return (
      <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <TextArea autoFocus aria-label="What should change" placeholder="What should change?" minRows={2} value={note} onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setAsking(false); } }} />
        <div className="flex gap-2"><Button size="sm" kind="primary" type="submit" disabled={busy || !note.trim()}>Send back to {back?.name}</Button><Button size="sm" kind="ghost" onClick={() => setAsking(false)}>Cancel</Button></div>
      </form>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" kind="primary" disabled={busy} onClick={() => void act(TracksStrategies.decideStage(id, { decision: 'approved' }))}><span className="text-accent"><CheckIcon /></span>Approve</Button>
      {back && <Button size="sm" disabled={busy} onClick={() => setAsking(true)}>Request changes</Button>}
      <span className="text-xs text-muted">Approve moves it to {next ? next.name : 'Done'}.{back ? ` Request changes sends it back to ${back.name}.` : ''}</span>
    </div>
  );
}
