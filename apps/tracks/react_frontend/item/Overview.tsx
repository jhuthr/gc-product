// An item's overview tab: its description, its items and comments, and its details beside them.

import { useState, type ReactNode } from 'react';
import { Loading } from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import {
  blockersOf, blocking, childrenOf, descendantsOf, horizonName, labelOf, progressOf, stateOf, toggled, typeOf,
  type Board, type Layout, type State, type WorkItemEntity,
} from '../model';
import { Button, FOCUS, LABEL, Markdown, TextArea, isConflict } from '../ui';
import { Picker, type Option } from '../ui/floating';
import { BackIcon, BlockedIcon, CheckIcon } from '../ui/icons';
import { Face, Progress, StageTrack, TypeMark } from '../ui/marks';
import { Threads } from './Comments';
import { AgentPicker, LabelsField, Prop, StartPicker } from './fields';
import { LinkedList } from './Linked';
import { StagesHero } from './stages/StagesHero';

/**
 * The overview: the description, the items under it and the comments, in the order its type's layout gives;
 * and beside them (folded under them, when there is no room) what the item is: its horizon, owner, agent, what
 * it waits for. When the layout has no stages tab, the stages come first here.
 */
export function Overview({ board, item, layout, state, now, name, people, agents, labels, onOpen, onScope, onEditType, onTab }: {
  board: Board; item: WorkItemEntity; layout: Layout; state: State; now: number; name: (id: string | null) => string;
  people: { id: string; name: string }[]; agents: { id: string; name: string }[]; labels: string[];
  onOpen: (id: string) => void; onScope: (id: string | null) => void; onEditType: (slug: string) => void; onTab: (tab: string) => void;
}) {
  const { act } = useAct();
  const id = item.entity_id;
  const type = typeOf(board, item.type);
  const update = (change: Parameters<typeof TracksStrategies.updateWorkItem>[1]) => act(TracksStrategies.updateWorkItem(id, change));
  const children = childrenOf(board, id);
  const under = new Set([id, ...descendantsOf(board, id).map((each) => each.entity_id)]);
  const others = board.items.filter((each) => !under.has(each.entity_id));
  const itemOption = (each: WorkItemEntity): Option => ({ value: each.entity_id, label: `${labelOf(board.project, each)} ${each.title}`, icon: <TypeMark type={typeOf(board, each.type)} /> });
  const started = item.stage !== null;
  const agentic = type.stages.some((stage) => stage.kind === 'work' && stage.doer === 'agent');
  const [unfolded, setUnfolded] = useState(false);

  const fields = (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-1.5 @xl:grid-cols-[5.5rem_minmax(0,1fr)_5.5rem_minmax(0,1fr)] @4xl:grid-cols-[5.5rem_minmax(0,1fr)]">
      <Prop label="Horizon" hint="When the project means to do it">
        <Picker label="Horizon" value={item.horizon} options={board.project.horizons.map((horizon) => ({ value: horizon.id, label: horizon.name }))}
          onChange={(horizon) => void act(TracksStrategies.placeWorkItem(id, { horizon }))} />
      </Prop>
      <Prop label="Owner" hint="Answers for it and does its reviews">
        <Picker label="Owner" value={item.owned_by} onChange={(owned_by) => void update({ owned_by })}
          options={people.map((person) => ({ value: person.id, label: person.id === board.me ? `${person.name} (you)` : person.name, icon: <Face id={person.id} /> }))} />
      </Prop>
      <Prop label="Agent" hint="Does the work; with none, the owner does">
        <AgentPicker item={item} agents={agents} onChange={(agent) => void update({ agent })} />
      </Prop>
      {(agentic || item.agent) && (
        <Prop label="Hand-off" hint="Whether Tracks asks the agent to do each of its stages when the owner moves the item into one">
          <Picker label="Hand-off to the agent" value={item.continue_automatically ? 'auto' : 'hand'} onChange={(value) => void update({ continue_automatically: value === 'auto' })}
            options={[{ value: 'auto', label: 'Automatic', hint: 'the agent is asked at each of its stages' }, { value: 'hand', label: 'By hand', hint: 'you start it, or work from Claude Code' }]} />
        </Prop>
      )}
      {type.stages.length > 0 && (
        <Prop label="Starts" hint="When it enters its first stage by itself">
          <StartPicker board={board} item={item} now={now} disabled={started || !!item.done_at} onChange={(change) => void update(change)} />
        </Prop>
      )}
      <Prop label="Waits for" hint="Items that must be done first">
        <Picker label={item.waits_for.length ? 'Waits for' : 'Waits for: Nothing'} multiple filterable value={item.waits_for} placeholder="Nothing" options={others.map(itemOption)}
          onChange={(other) => void update({ waits_for: toggled(item.waits_for, other) })}
          render={(chosen) => (chosen.length ? <span className="truncate">{chosen.map((each) => each.label.split(' ')[0]).join(', ')}</span> : <span className="text-muted">Nothing</span>)} />
      </Prop>
      <Prop label="Labels">
        <LabelsField value={item.labels} known={labels} onChange={(next) => void update({ labels: next })} />
      </Prop>
      <Prop label="Under" hint="The item this one is part of">
        <Picker label="Under" filterable value={item.parent_item ?? 'none'} onChange={(parent) => void update({ parent_item: parent === 'none' ? null : parent })}
          options={[{ value: 'none', label: 'Nothing' }, ...others.map(itemOption)]} />
      </Prop>
      <Prop label="Type">
        <Picker label="Type" value={item.type} disabled={started} onChange={(slug) => void update({ type: slug })}
          options={board.types.map((each) => ({ value: each.slug, label: each.name, icon: <TypeMark type={each} /> }))} />
      </Prop>
    </dl>
  );
  const head = (title: string, action?: ReactNode, extra?: ReactNode) => (
    <div className="flex h-6 items-center gap-2"><h2 className={`${LABEL} text-muted`}>{title}</h2>{extra}<span className="flex-1" />{action}</div>
  );
  const quiet = `rounded-control text-xs text-muted hover:text-fg hover:underline ${FOCUS}`;
  const sections: Record<string, ReactNode> = {
    description: <Description key={`d-${id}`} item={item} />,
    items: children.length > 0 && (
      <section key="items" aria-label="Items under it" className="flex flex-col gap-1.5">
        {head('Under it', <button type="button" onClick={() => onScope(id)} className={quiet}>Show on board</button>, <Progress {...progressOf(board, id)} />)}
        <ul className="-mx-2 flex flex-col">{children.map((child) => <ItemRow key={child.entity_id} board={board} item={child} now={now} onOpen={onOpen} />)}</ul>
      </section>
    ),
    comments: (
      <section key="comments" aria-label="Comments" className="flex flex-col gap-2">
        {head('Comments')}
        <Loading fallback={<div className="tracks-shimmer h-12 rounded-control" />}><Threads key={id} subjectId={id} empty="No comments yet." /></Loading>
      </section>
    ),
  };
  const details = (
    <>
      {fields}
      <Dependencies board={board} item={item} now={now} onOpen={onOpen} />
      {Object.keys(item.links ?? {}).length > 0 && (
        <section aria-label="Linked" className="flex flex-col gap-1.5">
          <h2 className={`${LABEL} text-muted`}>Linked</h2>
          <LinkedList item={item} tabs={layout.tabs} onOpen={(key) => onTab(`linked:${key}`)} />
        </section>
      )}
    </>
  );
  return (
    <div className="@container h-full overflow-y-auto">
      <div className="mx-auto grid w-full max-w-6xl items-start gap-x-10 gap-y-8 px-4 pb-16 pt-5 md:px-6 @4xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-8">
          {/* Without a tab of their own, the stages come first: they are where the item's work happens. */}
          {!layout.tabs.some((tab) => tab.kind === 'stages') && <section aria-label="Stages" className="flex flex-col gap-3">
            {head(type.stages.length ? 'Stages' : 'Progress', <button type="button" onClick={() => onEditType(type.slug)} className={quiet}>{type.stages.length ? `Edit ${type.name} stages` : `Give ${type.name} stages`}</button>)}
            <Loading fallback={<div className="tracks-shimmer h-40 rounded-window" />}>
              <StagesHero board={board} item={item} state={state} now={now} name={name} onTab={onTab} onEditType={onEditType} />
            </Loading>
          </section>}
          {/* Without room for a column of their own, the details fold into one line. */}
          <section aria-label="Details" className="flex flex-col gap-4 @4xl:hidden">
            <button type="button" aria-expanded={unfolded} onClick={() => setUnfolded(!unfolded)}
              className={`flex min-h-tap items-center gap-2 rounded-control border border-line-soft bg-surface-2/60 px-3 text-left text-sm ${FOCUS}`}>
              <span className={`${LABEL} shrink-0 text-muted`}>Details</span>
              <span className="min-w-0 flex-1 truncate text-muted">{[horizonName(board.project, item.horizon), name(item.owned_by), item.agent ? name(item.agent) : null, ...item.labels].filter(Boolean).join(' · ')}</span>
              <span aria-hidden className={`shrink-0 text-muted transition-transform ${unfolded ? 'rotate-90' : '-rotate-90'}`}><BackIcon /></span>
            </button>
            {unfolded && details}
          </section>
          {layout.sections.filter((section) => section in sections).map((section) => sections[section])}
        </div>
        <aside aria-label="Details" className="hidden flex-col gap-5 @4xl:sticky @4xl:top-5 @4xl:flex">
          <h2 className={`${LABEL} text-muted`}>Details</h2>
          {details}
        </aside>
      </div>
    </div>
  );
}

function Description({ item }: { item: WorkItemEntity }) {
  const [editing, setEditing] = useState<{ text: string; base: number } | null>(null);
  const { attempt } = useAct();
  const [problem, setProblem] = useState('');
  const save = async () => {
    if (!editing) return;
    if (editing.text === item.description) { setEditing(null); return; }
    try {
      await attempt(TracksStrategies.updateWorkItem(item.entity_id, { description: editing.text, base_version: editing.base }));
      setEditing(null); setProblem('');
    } catch (error) {
      // Someone changed the item while this was being typed: keep the text, and save over the item as it now is.
      if (isConflict(error)) { setProblem('This item changed while you were writing. Check your text against it, then save again.'); setEditing({ ...editing, base: item.version }); }
      else setProblem(error instanceof Error ? error.message : 'Could not save');
    }
  };
  return (
    <section aria-label="Description" className="flex flex-col gap-1.5">
      <h2 className={`${LABEL} flex h-6 items-center text-muted`}>Description</h2>
      {editing ? (
        <div className="flex flex-col gap-2">
          <TextArea autoFocus aria-label="Description" minRows={4} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} placeholder="Markdown"
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setEditing(null); setProblem(''); }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void save();
            }} />
          {problem && <p role="alert" className="text-xs text-bad">{problem}</p>}
          <div className="flex gap-2"><Button size="sm" kind="primary" onClick={() => void save()}>Save</Button><Button size="sm" kind="ghost" onClick={() => { setEditing(null); setProblem(''); }}>Cancel</Button></div>
        </div>
      ) : (
        <button type="button" onClick={() => setEditing({ text: item.description, base: item.version })} aria-label="Edit description"
          className={`-mx-2 cursor-text rounded-control px-2 py-1 text-left hover:bg-surface-2 ${FOCUS}`}>
          {item.description ? <Markdown>{item.description}</Markdown> : <span className="text-sm text-muted">Add a description</span>}
        </button>
      )}
    </section>
  );
}

/** What this item waits for and what waits for it, as links. */
function Dependencies({ board, item, now, onOpen }: { board: Board; item: WorkItemEntity; now: number; onOpen: (id: string) => void }) {
  const before = item.waits_for.map((id) => board.byId.get(id)).filter((other): other is WorkItemEntity => !!other);
  const after = blocking(board, item.entity_id);
  if (!before.length && !after.length) return null;
  const open = blockersOf(board, item).length;
  return (
    <section aria-label="Waits for and blocks" className="flex flex-col gap-3">
      {before.length > 0 && (
        <div className="flex flex-col gap-1">
          <h2 className={`${LABEL} flex h-6 items-center gap-2 text-muted`}>Waits for{open > 0 && <span className="font-sans text-xs font-normal normal-case tracking-normal">{open} still open</span>}</h2>
          <ul className="-mx-2 flex flex-col">{before.map((other) => <ItemRow key={other.entity_id} board={board} item={other} now={now} onOpen={onOpen} />)}</ul>
        </div>
      )}
      {after.length > 0 && (
        <div className="flex flex-col gap-1">
          <h2 className={`${LABEL} flex h-6 items-center text-muted`}>Blocks</h2>
          <ul className="-mx-2 flex flex-col">{after.map((other) => <ItemRow key={other.entity_id} board={board} item={other} now={now} onOpen={onOpen} />)}</ul>
        </div>
      )}
    </section>
  );
}

function ItemRow({ board, item, now, onOpen }: { board: Board; item: WorkItemEntity; now: number; onOpen: (id: string) => void }) {
  const state = stateOf(board, item, now);
  const type = typeOf(board, item.type);
  return (
    <li>
      <button type="button" onClick={() => onOpen(item.entity_id)} className={`flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-sm touch:h-tap hover:bg-surface-2 ${FOCUS}`}>
        <TypeMark type={type} />
        <span className="w-16 shrink-0 truncate font-mono text-[11px] text-muted">{labelOf(board.project, item)}</span>
        <span className={`min-w-0 flex-1 truncate ${item.done_at ? 'text-muted line-through decoration-muted/50' : ''}`}>{item.title}</span>
        {item.done_at ? <span className="text-good"><CheckIcon /></span>
          : state.kind === 'blocked' ? <span className="text-muted"><BlockedIcon /></span>
            : <StageTrack stages={type.stages} state={state} />}
        <span className="w-12 shrink-0 truncate text-right text-xs text-muted">{item.done_at ? '' : horizonName(board.project, item.horizon)}</span>
      </button>
    </li>
  );
}
