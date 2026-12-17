// The parts of a work item that other apps draw and that live inside it: the conversations (each drawn by the
// agents app's own view) and its sandbox (drawn by the sandbox app). What lives elsewhere is linked (Linked.tsx).
// Tracks gives each the whole tab, and around it only says what is there and offers the next move. It
// starts or nudges an agent only for the item's owner: a turn runs as whoever asks.

import { useState } from 'react';
import { EntityView, Loading, useAuth, useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { ATTACHABLE, ago, labelOf, typeOf, usable, type Attachable, type Board, type WorkItemEntity } from '../model';
import { useShownEntity } from '../shell/Pane';
import { Button, IconButton } from '../ui';
import { Picker } from '../ui/floating';
import { PlusIcon } from '../ui/icons';
import { Face } from '../ui/marks';
import { Blank } from './Linked';

const CONVERSATION = 'agents.Conversation';
const SETTINGS = 'tracks.TracksSettings';

interface ConversationEntity { entity_id: string; title: string; agent_id: string | null; status: 'idle' | 'running'; last_active_at: number | null; updated_at?: string | null }

/** The conversations kept in an item, the most recently active last. */
export function useConversations(itemId: string): ConversationEntity[] {
  const { ids } = useEntityQuery({ typeIds: [CONVERSATION], parentId: itemId, all: true });
  return (useEntities(ids).filter(usable) as unknown as ConversationEntity[])
    .sort((a, b) => (a.last_active_at ?? 0) - (b.last_active_at ?? 0) || a.entity_id.localeCompare(b.entity_id));
}

/** The reader's own default agent, from their Tracks settings, which no one else reads. */
export function useMyDefaultAgent(): string | null {
  const { principalEntityId: me } = useAuth();
  const { ids } = useEntityQuery({ typeIds: [SETTINGS], all: true });
  const mine = useEntities(ids).filter(usable).filter((each) => each.person === me) as unknown as { default_agent: string | null }[];
  return mine[0]?.default_agent ?? null;
}

const since = (conversation: ConversationEntity, now: number) => ago(new Date((conversation.last_active_at ?? 0) * 1000).toISOString(), now);
const Dot = ({ on }: { on: boolean }) => <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${on ? 'tracks-pulse bg-accent' : 'bg-muted/50'}`} />;

/**
 * The agent's tab: the conversation, filling it, under one bar that says which conversation it is, whether
 * the agent is at work in it, and offers the owner's moves (start, nudge, a new conversation). "At work" is
 * said from what holds for any agent: a conversation in the item is running.
 */
export function AgentPanel({ board, item, agents, now, name }: {
  board: Board; item: WorkItemEntity; agents: { id: string; name: string }[]; now: number; name: (id: string | null) => string;
}) {
  const { act, busy } = useAct();
  const conversations = useConversations(item.entity_id);
  const myDefault = useMyDefaultAgent();
  const [shown, setShown] = useState<string | null>(null);
  const [choice, setChoice] = useState<string | null>(null);
  const type = typeOf(board, item.type);
  const stage = type.stages.find((each) => each.id === item.stage) ?? null;
  const owner = item.owned_by === board.me;
  const latest = conversations[conversations.length - 1] ?? null;
  const agentsStage = !!stage && stage.kind === 'work' && stage.doer === 'agent' && !item.done_at;
  const agentId = choice ?? item.agent ?? myDefault;
  const agentName = agents.find((each) => each.id === agentId)?.name ?? (agentId ? name(agentId) : null);
  const open = conversations.find((each) => each.entity_id === shown) ?? latest;
  useShownEntity(open?.entity_id);
  const id = item.entity_id;
  const ownerName = name(item.owned_by);
  const agentStages = type.stages.filter((each) => each.kind === 'work' && each.doer === 'agent').map((each) => each.name);

  const newConversation = async () => {
    if (!agentId) return;
    const started = await act<{ conversation_id: string }>({
      strategy_name: 'CreateConversation', target_entity_id: agentId,
      param_config: { title: `${labelOf(board.project, item)} · ${item.title}`.slice(0, 200), parent_id: id, context_ids: [id] },
    });
    if (started?.conversation_id) setShown(started.conversation_id);
  };
  const chooser = !item.agent && (
    <Picker label="Agent to start" className="w-48" value={agentId ?? 'none'} onChange={(chosen) => setChoice(chosen === 'none' ? null : chosen)}
      options={[{ value: 'none', label: 'Choose an agent', icon: <Face id={null} agent /> }, ...agents.map((agent) => ({ value: agent.id, label: agent.name, icon: <Face id={agent.id} agent /> }))]} />
  );

  if (!open) {
    if (!owner) {
      return <Blank icon={<Face id={item.agent} agent size="md" />} title="No conversation yet">Only {ownerName} starts an agent on this item, because the agent runs with their access. What the agent does will show here.</Blank>;
    }
    if (agentsStage) {
      return (
        <Blank icon={<Face id={agentId} agent size="md" />} title={`${stage!.name} is the agent’s to do`}
          action={<div className="flex flex-wrap items-center justify-center gap-2">
            {chooser}
            <Button kind="primary" disabled={busy || !agentId} onClick={() => void act(TracksStrategies.startAgent(id, { why: 'start', ...(agentId ? { agent: agentId } : {}) }))}>
              {agentName ? `Start ${agentName} on ${stage!.name}` : 'Start an agent'}
            </Button>
          </div>}>
          {agentId ? 'It works in a conversation kept inside this item, as you. Anyone who can read the item can follow along.' : 'Choose an agent, or set your default agent in the project’s settings.'}
        </Blank>
      );
    }
    return (
      <Blank icon={<Face id={agentId} agent size="md" />} title="No conversation yet"
        action={<div className="flex flex-wrap items-center justify-center gap-2">{chooser}<Button disabled={busy || !agentId} onClick={() => void newConversation()}><PlusIcon />New conversation</Button></div>}>
        {agentStages.length ? `Tracks asks the agent when the item enters ${agentStages.length > 1 ? 'one of its stages' : 'its stage'} (${agentStages.join(', ')}). You can also talk to it about the item now.` : 'Talk to an agent about this item. The conversation is kept inside it.'}
      </Blank>
    );
  }

  const running = open.status === 'running';
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line-soft px-3 touch:h-12">
        {conversations.length > 1 ? (
          <Picker label="Conversation" className="w-60 min-w-0 shrink" value={open.entity_id} onChange={setShown}
            options={[...conversations].reverse().map((each) => ({ value: each.entity_id, label: each.title || 'Conversation', icon: <Face id={each.agent_id} agent />, hint: each.status === 'running' ? 'working' : since(each, now) }))} />
        ) : (
          <span className="flex min-w-0 items-center gap-2 text-sm font-medium"><Face id={open.agent_id} agent /><span className="truncate">{name(open.agent_id)}</span></span>
        )}
        <span data-agent-status={running ? 'working' : 'idle'} className="inline-flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted">
          <Dot on={running} /><span className="truncate">{running ? 'Working' : `Idle since ${since(open, now)}`}</span>
        </span>
        {agentsStage && !running && open === latest && (owner
          ? <Button size="sm" disabled={busy} title={`Asks the agent to carry on with ${stage!.name} in this conversation`} onClick={() => void act(TracksStrategies.startAgent(id, { why: 'nudge' }))}>Nudge on {stage!.name}</Button>
          : <span className="text-xs text-muted">Only {ownerName} nudges the agent</span>)}
        {agentId && <IconButton label="New conversation" disabled={busy} onClick={() => void newConversation()}><PlusIcon /></IconButton>}
      </div>
      <div className="tracks-conversation min-h-0 flex-1">
        <EntityView key={open.entity_id} entityId={open.entity_id} slot={`conversation-${open.entity_id}`} className="h-full" />
      </div>
    </div>
  );
}

/** What is attached to an item, of one kind: the entity another app keeps directly inside it. */
function useAttached(itemId: string, kind: Attachable) {
  const type = ATTACHABLE.find((each) => each.value === kind)!.type;
  const { ids } = useEntityQuery({ typeIds: [type], parentId: itemId, all: true });
  return useEntities(ids).filter(usable).sort((a, b) => a.entity_id.localeCompare(b.entity_id))[0] ?? null;
}

/**
 * The item's sandbox as a tab, drawn by the sandbox app and given the whole tab.
 * With none yet, it says when one is made and makes one on request.
 */
export function AttachedPanel({ board, item, kind, title }: { board: Board; item: WorkItemEntity; kind: Attachable; title: string }) {
  const { act, busy } = useAct();
  const what = ATTACHABLE.find((each) => each.value === kind)!;
  const attached = useAttached(item.entity_id, kind);
  useShownEntity(attached?.entity_id);
  const type = typeOf(board, item.type);
  if (!attached) {
    const auto = (type.attaches ?? []).includes(kind) && item.stage === null && !item.done_at;
    return (
      <Blank title={`No ${title.toLowerCase()} yet`}
        action={<Button kind={auto ? 'secondary' : 'primary'} disabled={busy} onClick={() => void act(TracksStrategies.attachToItem(item.entity_id, { kind }))}><PlusIcon />Add {what.a} now</Button>}>
        {what.hint} {auto ? `${type.name} items get ${what.a} when their owner starts them.` : 'It is kept inside the item, so whoever can read the item can open it.'}
      </Blank>
    );
  }
  // The sandbox app heads its own view (its name, its state, its actions), so Tracks adds no bar of its own.
  return (
    <div className="h-full min-h-0 overflow-hidden">
      <Loading fallback={<div className="p-6"><div className="tracks-shimmer h-24 rounded-control" /></div>}>
        <EntityView entityId={attached.entity_id} slot={`attached-${attached.entity_id}`} className="h-full" />
      </Loading>
    </div>
  );
}
