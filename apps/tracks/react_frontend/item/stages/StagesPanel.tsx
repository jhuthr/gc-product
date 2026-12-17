// An item's stages, where its work happens. On their own tab they run left to right, each finished one with the
// artifact it produced; under them is the stage picked: at first the one the item is in, as a card with the
// reader's move when it is theirs (hand the work over, decide a review, or keep the agent going), or an
// earlier stage with what it produced at full size. Where a layout has no stages tab, the overview shows
// them first instead: the card, then every stage as a journey down the page.

import { useEffect, useRef, useState, type ReactNode } from 'react';

import { TracksStrategies } from '../../generated/strategies';
import { useAct } from '../../hooks/act';
import {
  ago, capitalName, doerOf, reviewed, stageSentence, typeOf, type Board, type StageDef, type StageRunEntity,
  type State, type WorkItemEntity,
} from '../../model';
import { Button, FOCUS } from '../../ui';
import { DocIcon, LinkIcon, TypeIcon } from '../../ui/icons';
import { When } from '../../ui/marks';
import { Artifact } from './ArtifactsPanel';
import { Marker, useRuns, type Mark } from './runs';
import { Focus, StagesHero } from './StagesHero';

/** What a step in the row stands for: one of the type's stages, or the end, Done. */
type Step = { stage: StageDef | null; index: number };

/**
 * The stages tab: every stage left to right, then the one picked below them. A stage that produced something
 * shows it on its step; picking it opens what it produced under the row. Nothing picked is the stage the
 * item is in, with the reader's move.
 */
export function StagesPanel({ board, item, state, now, name, onTab, onEditType }: {
  board: Board; item: WorkItemEntity; state: State; now: number; name: (id: string | null) => string; onTab: (tab: string) => void; onEditType: (slug: string) => void;
}) {
  const type = typeOf(board, item.type);
  const runs = useRuns(item.entity_id);
  const [picked, setPicked] = useState<string | null>(null);
  const row = useRef<HTMLDivElement>(null);
  // When the item moves, the row goes back to where it now is.
  useEffect(() => setPicked(null), [item.stage, item.done_at, item.run]);
  useEffect(() => { row.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' }); }, [picked]);
  if (!type.stages.length) {
    return (
      <div className="h-full overflow-y-auto">
        <div className="mx-auto w-full max-w-4xl px-4 pb-16 pt-5 md:px-6">
          <StagesHero board={board} item={item} state={state} now={now} name={name} onTab={onTab} onEditType={onEditType} />
        </div>
      </div>
    );
  }
  const stages = type.stages;
  const done = !!item.done_at;
  const started = item.stage !== null;
  const steps: Step[] = [...stages.map((stage, index) => ({ stage, index })), { stage: null, index: stages.length }];
  const stepId = (step: Step) => step.stage?.id ?? 'done';
  const here = done ? 'done' : item.stage;            // null: not started
  const chosen = steps.find((step) => stepId(step) === picked) ?? null;
  const finishedRun = (stage: StageDef) => [...runs].reverse().find((run) => run.stage === stage.id && run.submitted_at) ?? null;
  const move = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const at = steps.findIndex((step) => stepId(step) === (picked ?? here ?? stepId(steps[0])));
    const next = steps[Math.min(steps.length - 1, Math.max(0, at + (event.key === 'ArrowRight' ? 1 : -1)))];
    setPicked(stepId(next) === here ? null : stepId(next));
    requestAnimationFrame(() => row.current?.querySelector<HTMLElement>(`[data-step="${stepId(next)}"]`)?.focus());
  };
  const selectedId = picked ?? here ?? null;

  return (
    <div className="h-full overflow-y-auto">
      <div className="sticky top-0 z-10 border-b border-line-soft bg-surface/95 backdrop-blur-sm">
        <div ref={row} role="tablist" aria-label="Stages" onKeyDown={move} className="mx-auto flex w-full max-w-6xl overflow-x-auto px-2 pb-2 pt-3 [scrollbar-width:thin] md:px-4">
          {steps.map((step) => {
            const { stage, index } = step;
            const id = stepId(step);
            const current = id === here && !done;
            const passed = done || (started && index < state.at);
            const finished = stage ? finishedRun(stage) : null;
            const produced = stage?.kind === 'work' && finished?.content ? finished : null;
            const mark: Mark = !stage ? (done ? 'done' : 'todo') : current ? (state.mine ? 'mine' : 'working') : passed && finished ? 'done' : 'todo';
            const selected = id === selectedId;
            let sub: ReactNode;
            if (current) sub = <span className={`rounded-full px-1.5 text-[11px] font-semibold ${state.mine ? 'tracks-tint-warn' : 'bg-accent/12 text-fg'}`}>{state.mine ? (stage?.kind === 'review' ? 'Your review' : 'Your turn') : 'Now'}</span>;
            else if (produced) sub = <span className="flex min-w-0 items-center gap-1 text-xs font-medium text-accent"><span className="shrink-0"><ArtifactGlyph run={produced} /></span><span className="truncate">{produced.hands_over_name || 'Produced'}</span></span>;
            else if (stage?.kind === 'review' && finished && passed) sub = <span className="text-xs text-muted">{finished.decision === 'changes_requested' ? 'Sent back' : 'Approved'}</span>;
            else if (!stage) sub = <span className="text-xs text-muted">{done ? ago(item.done_at, now) : ''}</span>;
            else if (passed) sub = <span className="text-xs text-muted">Skipped</span>;
            else sub = <span className="truncate text-xs text-muted">{stage.kind === 'review' ? `Review · ${name(item.owned_by)}` : capitalName(name(doerOf(item, stage)))}</span>;
            return (
              <button key={id} type="button" role="tab" data-step={id} aria-selected={selected} tabIndex={selected ? 0 : -1} aria-current={current ? 'step' : undefined}
                aria-label={`${stage?.name ?? 'Done'}${current ? ', the stage it is in' : produced ? `, produced ${produced.hands_over_name || 'something'}` : ''}`}
                onClick={() => setPicked(id === here ? null : id)}
                className={`group/step relative flex min-w-[8.5rem] flex-1 basis-0 flex-col items-center gap-1 rounded-control px-1.5 pb-2 pt-1 text-center outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent/40 ${selected ? 'bg-accent/10' : 'hover:bg-surface-2'}`}>
                <span aria-hidden className="flex w-full items-center">
                  <span className={`h-px flex-1 ${index === 0 ? 'opacity-0' : passed || current ? 'bg-fg/35' : 'bg-fg/12'}`} />
                  <span className="mx-1.5 flex"><Marker mark={mark} /></span>
                  <span className={`h-px flex-1 ${!stage ? 'opacity-0' : passed ? 'bg-fg/35' : 'bg-fg/12'}`} />
                </span>
                <span className={`flex max-w-full items-center gap-1 text-sm ${mark === 'todo' ? 'text-muted' : 'font-semibold text-fg'}`}>
                  <span className="truncate">{stage?.name ?? 'Done'}</span>
                  {stage?.kind === 'review' && <span aria-hidden title="A review" className="shrink-0 text-muted"><ReviewGlyph /></span>}
                </span>
                <span className="flex h-5 max-w-full items-center">{sub}</span>
                {selected && <span aria-hidden className="absolute inset-x-3 -bottom-2 h-[3px] rounded-full bg-accent" />}
              </button>
            );
          })}
        </div>
      </div>
      <div role="tabpanel" aria-label={chosen?.stage?.name ?? (selectedId === 'done' ? 'Done' : 'Where it is')} className="mx-auto w-full max-w-4xl px-4 pb-16 pt-5 md:px-6">
        {!chosen || stepId(chosen) === here
          ? <Focus board={board} item={item} state={state} now={now} name={name} runs={runs} onTab={onTab} />
          : <StagePicked board={board} item={item} state={state} step={chosen} now={now} name={name} runs={runs} onBack={() => setPicked(null)} />}
      </div>
    </div>
  );
}

const ReviewGlyph = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M1.75 8s2.25-4.25 6.25-4.25S14.25 8 14.25 8 12 12.25 8 12.25 1.75 8 1.75 8Z" /><circle cx="8" cy="8" r="1.75" /></svg>
);
function ArtifactGlyph({ run }: { run: StageRunEntity }) {
  if (run.form === 'document') return <DocIcon />;
  if (run.form === 'entity') return <TypeIcon type={run.entity_type} />;
  return <LinkIcon />;
}

/** A stage other than the one the item is in, picked in the row: what it produced, what it decided, or what it will do. */
function StagePicked({ board, item, state, step, now, name, runs, onBack }: {
  board: Board; item: WorkItemEntity; state: State; step: Step; now: number; name: (id: string | null) => string; runs: StageRunEntity[]; onBack: () => void;
}) {
  const { act, busy } = useAct();
  const stages = typeOf(board, item.type).stages;
  const id = item.entity_id;
  const done = !!item.done_at;
  const started = item.stage !== null;
  const { stage, index } = step;
  const back = (
    <button type="button" onClick={onBack} className={`flex items-center gap-1 self-start rounded-control text-xs text-muted hover:text-fg hover:underline ${FOCUS}`}>
      <span aria-hidden>←</span>{done ? 'Where it ended: Done' : started ? `Where it is now: ${state.stage?.name ?? 'its stage'}` : 'Where it is now: not started'}
    </button>
  );
  const heading = (title: string, meta: ReactNode, action?: ReactNode) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="text-xs text-muted">{meta}</p>
      </div>
      {action}
    </div>
  );
  if (!stage) {
    return (
      <div className="flex flex-col gap-3">
        {heading('Done', `After ${stages[stages.length - 1].name}, the item is done.`)}
        {back}
      </div>
    );
  }
  const mine = runs.filter((run) => run.stage === stage.id);
  const finished = [...mine].reverse().find((run) => run.submitted_at) ?? null;
  const passed = done || (started && index < state.at);
  const go = !done && started && (
    <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.moveToStage(id, { stage: stage.id }))}>{index < state.at ? `Back to ${stage.name}` : `Skip to ${stage.name}`}</Button>
  );
  if (!passed) {
    return (
      <div className="flex flex-col gap-4">
        {heading(stage.name, stage.kind === 'review' ? 'A review: approve, or send it back' : 'Still to come', go)}
        <p className="text-sm">{stageSentence(board, item, stages, index, name, false)}.</p>
        {back}
      </div>
    );
  }
  if (!finished) {
    return (
      <div className="flex flex-col gap-4">
        {heading(stage.name, 'Skipped: the item moved past it before it was finished', go)}
        {back}
      </div>
    );
  }
  if (stage.kind === 'review') {
    const work = reviewed(stages, index);
    const given = work ? [...runs].reverse().find((run) => run.stage === work.id && run.submitted_at && Date.parse(run.submitted_at) <= Date.parse(finished.decided_at ?? finished.submitted_at ?? '')) ?? null : null;
    const sentBack = finished.decision === 'changes_requested';
    return (
      <div className="flex flex-col gap-4">
        {heading(stage.name, <>{sentBack ? 'Sent back' : 'Approved'} by {name(finished.decided_by)} · <When at={finished.decided_at ?? finished.submitted_at} />{mine.length > 1 ? ` · ${mine.length} times` : ''}</>, go)}
        {sentBack && finished.note && <blockquote className="rounded-control border-l-2 border-warn/70 bg-warn/8 px-3 py-2 text-sm">{finished.note}</blockquote>}
        {given?.content && (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted">What it looked at</p>
            <Artifact run={given} name={name} now={now} />
          </div>
        )}
        {back}
      </div>
    );
  }
  const earlier = mine.filter((run) => run.submitted_at && run !== finished).reverse();
  return (
    <div className="flex flex-col gap-4">
      {heading(finished.hands_over_name ? `${stage.name}: ${finished.hands_over_name}` : stage.name,
        <>Finished by {capitalName(name(finished.submitted_by ?? finished.doer))} · <When at={finished.submitted_at} />{finished.attempt > 1 ? ` · attempt ${finished.attempt}` : ''}</>, go)}
      {finished.content ? <Artifact run={finished} name={name} now={now} open /> : <p className="text-sm text-muted">{stage.name} was finished with nothing to hand over.</p>}
      {earlier.length > 0 && (
        <details className="text-sm">
          <summary className={`cursor-pointer rounded-control text-xs text-muted hover:text-fg ${FOCUS}`}>{earlier.length === 1 ? 'The earlier attempt' : `${earlier.length} earlier attempts`}</summary>
          <div className="mt-2 flex flex-col gap-3">{earlier.map((run) => <Artifact key={run.entity_id} run={run} name={name} now={now} />)}</div>
        </details>
      )}
      {back}
    </div>
  );
}
