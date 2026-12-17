// The head of an open item: what it is, how far along it is and whose move it is.

import { useEffect, useState, type ReactNode } from 'react';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { ago, capitalName, horizonName, labelOf, momentText, reviewed, typeOf, type Board, type State, type WorkItemEntity } from '../model';
import { Button } from '../ui';
import { CheckIcon } from '../ui/icons';
import { useConversations } from './Agent';
import { AgentPicker } from './fields';

/**
 * How far along the item is and whose move it is, said plainly, with the move itself when it is the reader's:
 * review a stage, do one that falls to them, or start the item. Otherwise it names who the item waits on.
 */
export function Head({ board, item, state, now, name, agents, onStage, onAgent, quiet = false }: {
  board: Board; item: WorkItemEntity; state: State; now: number; name: (id: string | null) => string; agents: { id: string; name: string }[]; onStage: () => void; onAgent: () => void;
  /** The stages are in sight, and their card has the move and the row of stages: the head only says where the item is. */
  quiet?: boolean;
}) {
  const { act, busy } = useAct();
  const type = typeOf(board, item.type);
  const id = item.entity_id;
  const who = (other: string | null) => capitalName(name(other));
  const conversations = useConversations(id);
  const running = conversations.some((each) => each.status === 'running');
  const talked = conversations.length > 0;
  let said: { mine: boolean; title: string; detail?: string; action?: ReactNode; good?: boolean; stalled?: boolean } | null = null;
  switch (state.kind) {
    case 'done':
      said = { mine: false, good: true, title: `Done ${ago(item.done_at, now)}`, action: <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.reopenWorkItem(id))}>Reopen</Button> };
      break;
    case 'review': {
      const work = reviewed(type.stages, state.at);
      said = state.mine
        ? { mine: true, title: `Your review: ${state.stage!.name}`, detail: `Look at ${work ? `what ${work.name} handed over` : 'the work so far'}, then approve it or send it back.`, action: <Button size="sm" kind="primary" onClick={onStage}>Review</Button> }
        : { mine: false, title: `Waiting on ${who(item.owned_by)}`, detail: `${state.stage!.name}: the owner does the review.` };
      break;
    }
    case 'working':
      if (!state.mine) {
        // The stage is the agent's, and no conversation in the item is running: nothing is happening until someone asks it again.
        const stalled = state.stage!.doer === 'agent' && !!item.agent && state.actor === item.agent && !running;
        said = stalled
          ? { mine: false, stalled: true, title: `${who(state.actor)} is not working`, detail: `${state.stage!.name} is theirs to do, and no conversation here is running.`,
            action: item.owned_by === board.me && talked
              ? <Button size="sm" disabled={busy} onClick={() => { onAgent(); void act(TracksStrategies.startAgent(id, { why: 'nudge' })); }}>Nudge {name(state.actor)}</Button>
              : <Button size="sm" onClick={onAgent}>Open the agent</Button> }
          : { mine: false, title: `Waiting on ${who(state.actor)}`, detail: `${state.stage!.name} is theirs to do.` };
      }
      // The stage is the agent's by its type, and falls to the owner only because the item has no agent.
      else if (state.stage!.doer === 'agent' && !item.agent) {
        said = { mine: true, title: `${state.stage!.name} has nobody on it`, detail: 'Give the item an agent, or do the stage yourself and hand it over.',
          action: <AgentPicker item={item} agents={agents} className="w-40" onChange={(agent) => void act(TracksStrategies.updateWorkItem(id, { agent }))} /> };
      } else said = { mine: true, title: `Yours to do: ${state.stage!.name}`, detail: 'Hand it over when it is ready.', action: <Button size="sm" kind="primary" onClick={onStage}>Hand over</Button> };
      break;
    case 'ready':
      said = { mine: state.mine, title: state.mine ? 'Yours to start' : `Waiting on ${who(item.owned_by)} to start it`, detail: 'It starts only when someone starts it.',
        action: <Button size="sm" kind={state.mine ? 'primary' : 'secondary'} disabled={busy} onClick={() => void act(TracksStrategies.startWorkItem(id, {}))}>Start</Button> };
      break;
    case 'blocked':
      // What it waits for is said for clarity, never enforced: it can be started, or marked done, anyway.
      said = { mine: false, title: `Waits for ${state.blockers.map((other) => labelOf(board.project, other)).join(', ')}`,
        detail: type.stages.length ? 'You can start it anyway.' : undefined,
        action: type.stages.length
          ? <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.startWorkItem(id, {}))}>Start anyway</Button>
          : <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.completeWorkItem(id))}><CheckIcon />Mark done</Button> };
      break;
    case 'scheduled':
      said = { mine: false, title: `Starts ${momentText(item.not_before!, now)}` };
      break;
    case 'todo':
      if (item.horizon === board.project.intake) said = { mine: false, title: 'Not placed yet', detail: `It is in ${horizonName(board.project, item.horizon)}. Give it a horizon to say when the project means to do it.` };
      else if (!type.stages.length) said = { mine: false, title: 'Open', action: <Button size="sm" kind="primary" disabled={busy} onClick={() => void act(TracksStrategies.completeWorkItem(id))}><span className="text-accent"><CheckIcon /></span>Mark done</Button> };
      else said = { mine: false, title: 'Not started', detail: item.start_in === null ? 'It starts when someone starts it.' : `It starts when it is in ${horizonName(board.project, item.start_in)}.`,
        action: <Button size="sm" disabled={busy} onClick={() => void act(TracksStrategies.startWorkItem(id, {}))}>Start now</Button> };
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <div role="status" data-move={said.mine ? 'mine' : 'theirs'} className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className={`inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-semibold ${said.mine ? 'tracks-tint-warn' : said.good ? 'tracks-tint-good' : 'bg-surface-2 text-fg'}`}>
          <span aria-hidden className={`size-1.5 rounded-full ${said.mine ? 'bg-warn' : said.good ? 'bg-good' : state.kind === 'working' && !said.stalled ? 'tracks-pulse bg-accent' : 'bg-muted/60'}`} />{said.title}
        </span>
        {said.detail && !quiet && <span className="min-w-0 text-xs text-muted">{said.detail}</span>}
        {!quiet && said.action}
      </div>
      {!quiet && <span className="hidden flex-1 md:block" />}
      {!quiet && <StageRail board={board} item={item} state={state} />}
    </div>
  );
}

export function Title({ value, onSave }: { value: string; onSave: (title: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <textarea aria-label="Title" rows={1} value={text} maxLength={255} onChange={(e) => setText(e.target.value.replace(/\n/g, ' '))}
      onBlur={() => { if (text.trim() && text.trim() !== value) onSave(text.trim()); else setText(value); }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }}
      className="tracks-autosize -mx-2 w-[calc(100%+1rem)] shrink-0 resize-none rounded-control border border-transparent bg-transparent px-2 py-1 text-xl font-bold leading-snug md:text-[22px] tracking-tight text-fg outline-none transition-colors hover:border-line focus:border-accent focus:ring-2 focus:ring-accent/20" />
  );
}

/** The item's stages in a row: passed, the one it is in (amber when it waits on the reader), and still to come. */
export function StageRail({ board, item, state }: { board: Board; item: WorkItemEntity; state: State }) {
  const stages = typeOf(board, item.type).stages;
  if (!stages.length) return null;
  const done = state.kind === 'done';
  const steps = [...stages.map((stage) => stage.name), 'Done'];
  return (
    <ol aria-label="Stages" className="flex min-w-0 items-center overflow-x-auto text-xs">
      {steps.map((step, index) => {
        const passed = done || (state.at >= 0 && index < state.at);
        const current = !done && index === state.at;
        return (
          <li key={`${step}-${index}`} aria-current={current ? 'step' : undefined} className="flex shrink-0 items-center">
            {index > 0 && <span aria-hidden className={`mx-1.5 h-px w-4 ${passed || current ? 'bg-fg/40' : 'bg-fg/15'}`} />}
            <span className={`flex items-center gap-1.5 whitespace-nowrap ${current ? 'font-semibold text-fg' : passed ? 'text-muted' : 'text-muted/80'}`}>
              <span aria-hidden className={`flex size-3.5 items-center justify-center rounded-full border-[1.5px] ${passed ? 'border-transparent bg-fg/55 text-surface' : current ? (state.mine ? 'border-warn bg-warn' : 'border-accent') : 'border-fg/25'}`}>
                {passed && <svg viewBox="0 0 16 16" width="8" height="8" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.500 3 3 7-7" /></svg>}
                {current && !state.mine && <span className="size-1.5 rounded-full bg-accent" />}
              </span>
              {step}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
