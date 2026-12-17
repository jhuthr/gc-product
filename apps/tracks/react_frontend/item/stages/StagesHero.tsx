// The stage an item is in, as a card with the reader's move, and every stage as a journey down the page.

import { type ReactNode } from 'react';

import { TracksStrategies } from '../../generated/strategies';
import { useAct } from '../../hooks/act';
import {
  ago, capitalName, doerOf, horizonName, labelOf, momentText, reviewed, stageSentence, typeOf, type Board,
  type StageDef, type StageRunEntity, type State, type WorkItemEntity,
} from '../../model';
import { Button, FOCUS, LABEL } from '../../ui';
import { Menu } from '../../ui/floating';
import { CheckIcon, DotsIcon } from '../../ui/icons';
import { Face, When } from '../../ui/marks';
import { useConversations } from '../Agent';
import { Decide, Submit } from './actions';
import { Artifact } from './ArtifactsPanel';
import { Marker, useRuns, type Mark } from './runs';

/**
 * The stage the item is in, as a card with the reader's move, then the journey through every stage with what
 * each produced. An item whose type has no stages is simply open or done.
 */
export function StagesHero({ board, item, state, now, name, onTab, onEditType }: {
  board: Board; item: WorkItemEntity; state: State; now: number; name: (id: string | null) => string; onTab: (tab: string) => void; onEditType: (slug: string) => void;
}) {
  const type = typeOf(board, item.type);
  const runs = useRuns(item.entity_id);
  const { act, busy } = useAct();
  const id = item.entity_id;
  if (!type.stages.length) {
    const done = !!item.done_at;
    return (
      <Card tone={done ? 'good' : 'plain'} label={done ? 'Done' : 'No stages'} title={done ? `Done ${ago(item.done_at, now)}` : state.kind === 'blocked' ? `Waits for ${state.blockers.map((other) => labelOf(board.project, other)).join(', ')}` : 'Open'}
        detail={done ? undefined : <>{type.name} items have no stages: mark it done when it is. <button type="button" onClick={() => onEditType(type.slug)} className={`underline underline-offset-2 hover:text-fg ${FOCUS}`}>Give {type.name} stages</button></>}
        action={done ? <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.reopenWorkItem(id))}>Reopen</Button>
          : <Button size="sm" kind="primary" disabled={busy} onClick={() => void act(TracksStrategies.completeWorkItem(id))}><span className="text-accent"><CheckIcon /></span>Mark done</Button>} />
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <Focus board={board} item={item} state={state} now={now} name={name} runs={runs} onTab={onTab} />
      <Journey board={board} item={item} state={state} now={now} name={name} runs={runs} />
    </div>
  );
}

type Tone = 'mine' | 'agent' | 'good' | 'plain';
const TONE: Record<Tone, string> = { mine: 'tracks-tint-warn', agent: 'bg-accent/8 text-fg', good: 'tracks-tint-good', plain: 'bg-surface-2/70 text-fg' };

/** The card for where the item is: a band naming whose move it is, the stage, and below it what to do. */
function Card({ tone, label, title, detail, meta, action, children }: {
  tone: Tone; label: string; title: string; detail?: ReactNode; meta?: ReactNode; action?: ReactNode; children?: ReactNode;
}) {
  return (
    <section aria-label={`${label}: ${title}`} data-focus className="overflow-hidden rounded-window border border-line bg-surface shadow-xs">
      <div className={`flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-1.5 ${TONE[tone]}`}>
        <span className={LABEL}>{label}</span>
        {meta && <span className="min-w-0 flex-1 truncate text-right text-xs opacity-80">{meta}</span>}
      </div>
      <div className="flex flex-col gap-4 p-4 md:p-5">
        <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
          <div className="flex min-w-0 flex-1 basis-64 flex-col gap-1">
            <h3 className="text-lg font-semibold tracking-tight md:text-xl">{title}</h3>
            {detail && <p className="text-sm text-muted">{detail}</p>}
          </div>
          {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
        </div>
        {children}
      </div>
    </section>
  );
}

export function Focus({ board, item, state, now, name, runs, onTab }: {
  board: Board; item: WorkItemEntity; state: State; now: number; name: (id: string | null) => string; runs: StageRunEntity[]; onTab: (tab: string) => void;
}) {
  const type = typeOf(board, item.type);
  const stages = type.stages;
  const { act, busy } = useAct();
  const conversations = useConversations(item.entity_id);
  const id = item.entity_id;
  const Name = (who: string | null) => capitalName(name(who));
  const owner = item.owned_by === board.me;
  const handedBy = (stage: StageDef | null) => (stage ? [...runs].reverse().find((run) => run.stage === stage.id && run.submitted_at) ?? null : null);

  if (item.done_at) {
    return <Card tone="good" label="Done" title={`Finished ${ago(item.done_at, now)}`} detail="Every stage is behind it."
      action={<Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.reopenWorkItem(id))}>Reopen</Button>} />;
  }
  if (item.stage === null) {
    const first = stages[0];
    // What it waits for is there for clarity, not a lock: it can always be started by hand.
    const waits = state.blockers.map((other) => labelOf(board.project, other)).join(', ');
    const detail = state.kind === 'blocked' ? `It waits for ${waits}${item.start_in === null ? '' : ', and starts by itself once that is done'}. You can start it now anyway.`
      : state.kind === 'scheduled' ? `It starts ${momentText(item.not_before!, now)}.`
        : item.start_in === null ? 'It starts when someone starts it.' : `It starts by itself when it is in ${horizonName(board.project, item.start_in)}.`;
    return (
      <Card tone={state.kind === 'ready' && state.mine ? 'mine' : 'plain'} label="Not started" title={`First: ${first.name}`} detail={detail}
        action={<Button size="sm" kind={state.kind === 'ready' && state.mine ? 'primary' : 'secondary'} disabled={busy} onClick={() => void act(TracksStrategies.startWorkItem(id, {}))}>{state.kind === 'blocked' ? 'Start anyway' : 'Start now'}</Button>}>
        <p className="text-sm">{stageSentence(board, item, stages, 0, name, false)}</p>
      </Card>
    );
  }

  const index = Math.max(0, state.at);
  const stage = stages[index];
  const next = stages[index + 1] ?? null;
  const mine = runs.filter((run) => run.stage === stage.id);
  const last = mine[mine.length - 1];
  const meta = [last && last.attempt > 1 ? `Attempt ${last.attempt}` : '', last?.started_at ? `Started ${ago(last.started_at, now)}` : ''].filter(Boolean).join(' · ');

  if (stage.kind === 'review') {
    const work = reviewed(stages, index);
    const given = handedBy(work);
    return (
      <Card tone={owner ? 'mine' : 'plain'} label={owner ? 'Your review' : 'In review'} title={stage.name} meta={meta}
        detail={owner ? `Look at what ${work?.name ?? 'the work'} produced, then approve it or send it back.` : `${Name(item.owned_by)} reviews what ${work?.name ?? 'the work'} produced.`}>
        {given ? <Artifact run={given} name={name} now={now} open /> : <p className="text-sm text-muted">{work ? `${work.name} has not produced anything.` : 'There is nothing to review.'}</p>}
        {owner && <Decide id={id} next={next} back={work} />}
      </Card>
    );
  }

  const doer = doerOf(item, stage);
  const self = doer === board.me;
  const agents = stage.doer === 'agent' && !!item.agent && doer === item.agent;
  const running = conversations.some((each) => each.status === 'running');
  const previous = [...mine].reverse().find((run) => run.submitted_at) ?? null;
  const sentBack = last?.note ? [...runs].reverse().find((run) => run.kind === 'review' && run.decision === 'changes_requested') ?? null : null;
  const produces = last?.hands_over_name;
  return (
    <Card tone={self ? 'mine' : agents ? 'agent' : 'plain'} label={self ? 'Your turn' : agents ? (running ? `${Name(doer)} is working` : `${Name(doer)} is not working`) : `With ${Name(doer)}`}
      title={stage.name} meta={meta}
      detail={<>{self ? 'Do the work, then hand it over' : `${Name(doer)} does it and hands it over`}{produces ? <> with the <span className="font-medium text-fg">{produces}</span></> : ''}. {next ? `Next: ${next.name}${next.kind === 'review' ? `, ${owner ? 'your' : `${name(item.owned_by)}’s`} review` : ''}.` : 'It is the last stage.'}</>}
      action={agents && (
        <>
          <Button size="sm" onClick={() => onTab('agent')}><Face id={doer} agent />Open the conversation</Button>
          {owner && !running && conversations.length > 0 && <Button size="sm" kind="primary" disabled={busy} onClick={() => void act(TracksStrategies.startAgent(id, { why: 'nudge' }))}>Nudge {name(doer)}</Button>}
          {owner && !running && !conversations.length && <Button size="sm" kind="primary" disabled={busy} onClick={() => void act(TracksStrategies.startAgent(id, { why: 'start' }))}>Start {name(doer)}</Button>}
        </>
      )}>
      {last?.note && (
        <blockquote className="rounded-control border-l-2 border-warn/70 bg-warn/8 px-3 py-2 text-sm">
          <p className="mb-0.5 text-xs text-muted">{sentBack ? `${Name(sentBack.decided_by)} sent it back from ${sentBack.stage_name}` : 'Sent back'} · <When at={sentBack?.decided_at ?? last.started_at} /></p>
          {last.note}
        </blockquote>
      )}
      {last?.note && previous?.content && (
        <details className="text-sm">
          <summary className={`cursor-pointer rounded-control text-xs text-muted hover:text-fg ${FOCUS}`}>What attempt {previous.attempt} produced</summary>
          <div className="mt-2"><Artifact run={previous} name={name} now={now} /></div>
        </details>
      )}
      {last && <Submit key={last.entity_id} run={last} stage={stage} id={id} next={next} reviewer={next?.kind === 'review' ? name(item.owned_by) : null}
        forAgent={self ? null : Name(doer)} previous={previous} />}
    </Card>
  );
}

/** Every stage in order: what each produced, the one the item is in, and what is still to come. */
function Journey({ board, item, state, now, name, runs }: {
  board: Board; item: WorkItemEntity; state: State; now: number; name: (id: string | null) => string; runs: StageRunEntity[];
}) {
  const stages = typeOf(board, item.type).stages;
  const { act, busy } = useAct();
  const done = !!item.done_at;
  const started = item.stage !== null;
  const id = item.entity_id;
  const rows = [...stages, null];
  return (
    <ol aria-label="Stages" className="flex flex-col">
      {rows.map((stage, index) => {
        const last = index === rows.length - 1;
        const mine = stage ? runs.filter((run) => run.stage === stage.id) : [];
        const finished = [...mine].reverse().find((run) => run.submitted_at) ?? null;
        const before = done || (started && index < state.at);
        const current = !done && started && index === state.at;
        const mark: Mark = !stage ? (done ? 'done' : 'todo') : current ? (state.mine ? 'mine' : 'working') : before && finished ? 'done' : 'todo';
        const move = stage && !done && started && !current && (
          <Menu label={`More for ${stage.name}`} icon={<DotsIcon />} buttonClassName="size-6.5"
            items={[{ label: index < state.at ? `Back to ${stage.name}` : `Skip to ${stage.name}`, onSelect: () => void act(TracksStrategies.moveToStage(id, { stage: stage.id })) }]} />
        );
        let summary: ReactNode;
        if (!stage) summary = done ? `${ago(item.done_at, now)}` : '';
        else if (current) summary = 'In progress, above';
        else if (finished && stage.kind === 'review') summary = `${finished.decision === 'changes_requested' ? 'Sent back' : 'Approved'} by ${name(finished.decided_by)} · ${ago(finished.decided_at ?? finished.submitted_at, now)}`;
        else if (finished) summary = `${capitalName(name(finished.submitted_by ?? finished.doer))} · ${ago(finished.submitted_at, now)}${mine.length > 1 ? ` · ${mine.length} attempts` : ''}`;
        else summary = done ? 'Skipped' : stageSentence(board, item, stages, index, name, false);
        return (
          <li key={stage?.id ?? 'done'} aria-current={current ? 'step' : undefined} className="relative flex gap-3 pb-5 last:pb-0">
            {!last && <span aria-hidden className={`absolute bottom-0 left-[7.25px] top-5 w-px ${before ? 'bg-fg/35' : 'bg-fg/12'}`} />}
            <Marker mark={mark} />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <div className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-0.5">
                <span className={`text-sm ${mark === 'todo' ? 'text-muted' : 'font-semibold text-fg'}`}>{stage?.name ?? 'Done'}</span>
                {stage?.kind === 'review' && <span className="rounded-full border border-line px-1.5 text-[11px] text-muted">Review</span>}
                {current && <span className="rounded-full bg-accent/12 px-1.5 text-[11px] font-medium text-fg">Now</span>}
                <span className="min-w-0 flex-1 basis-40 text-xs text-muted">{summary}</span>
                {move}
              </div>
              {stage?.kind === 'work' && finished?.content && !current && <Artifact run={finished} name={name} now={now} bare />}
              {stage?.kind === 'review' && finished?.decision === 'changes_requested' && finished.note && !current && <p className="text-xs text-muted">“{finished.note}”</p>}
              {!stage && done && <div><Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.reopenWorkItem(id))}>Reopen</Button></div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
