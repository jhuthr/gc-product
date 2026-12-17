"""Agents on work items (TRACKS_TDD.md, Agents on work items).

A work item keeps its conversations and what it was given at start (a sandbox) inside it, so whoever can
read the item reads them. Tracks starts an agent for one person only: the item's owner, by their own doing,
with an agent they can use. An agent's turn runs as whoever sent the message, so this is what keeps one
person's action from running an agent with another person's access."""
from typing import Optional

from agents.entities.conversation import Conversation, ConversationStatus
from agents.strategies.conversations import CreateConversation
from agents.strategies.messages import SendMessage
from graphcore.public.entities import Deployment
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest
from graphcore.public.persistence import Equal
from graphcore.public.strategies import register_strategy
from sandbox.entities import Sandbox
from sandbox.strategies.sandboxes import CreateSandbox

from tracks.entities import Doer, Stage, StageKind, TracksSettings, WorkItem, WorkItemType
from tracks.strategies._common import TracksStrategy, read_if_reachable, require_type, type_filter
from tracks.strategies._schema import ENTITY_ID, TEXT, nullable, params

# The entity that holds each kind of attachment, directly inside the item (entities.ATTACHABLE).
ATTACHED_TYPES = {'sandbox': Sandbox}
# Why an agent is asked to do a stage, and the first words it is told.
WHY = {
    'start': "Please work on {label}, “{title}”. It is in the stage {stage}.",
    'next': "{label} has moved on to the stage {stage}.",
    'back': "{label} is back in the stage {stage}: its owner asked for changes.",
    'moved': "{label} was moved to the stage {stage}.",
    'nudge': "Please carry on with the stage {stage} of {label}.",
}


async def settings_of(session, person: str) -> Optional[TracksSettings]:
    """A person's own settings, if they have saved any. Only they can read them."""
    found = await session.list_all(type_filter(TracksSettings, where=Equal('person', person)))
    return min(found, key=lambda each: each.entity_id) if found else None


async def default_agent_of(session, person: str) -> Optional[str]:
    settings = await settings_of(session, person)
    return settings.default_agent if settings is not None else None


async def conversations_in(session, item_id: str) -> list:
    """The conversations kept in an item, the most recently active last."""
    found = await session.list_all(type_filter(Conversation, parent_id=item_id))
    return sorted(found, key=lambda each: (each.last_active_at or 0, each.entity_id))


def stage_message(label: str, item: WorkItem, stage: Stage, why: str, note: str = '') -> str:
    """The first message of a stage for the agent: generic, the same for every type. The item is in the
    conversation's context, and its place says what the stage hands over and how."""
    parts = [WHY[why].format(label=label, title=item.title, stage=stage['name'])]
    if note:
        parts.append(f"What should change:\n\n{note}")
    parts.append("Do this stage, then hand it over with `submit_stage` on the work item. The work item is in "
                 "your context: open it for its description, its stages and what this one hands over. If you "
                 "cannot finish, say what is in the way.")
    return '\n\n'.join(parts)


class AgentHandOff:
    """What a strategy that moves an item into a stage does next, mixed into the item strategies: make what
    the item's type attaches when it has just started, and ask the agent to do a stage that is the agent's.
    Each happens only when the caller owns the item: what is made, and the agent's turn, run as the caller."""

    async def after_entering(self, item: WorkItem, kind: WorkItemType, why: str, note: str = '') -> WorkItem:
        """Called once `item` entered a stage in this request (`why` 'start' for its first), with everything
        else already saved. Saves the item when it hands anything on, so what runs next reads where it is,
        and returns it; the strategy returns `self.entity`, which this keeps current."""
        if self.principal_entity_id != item.owned_by or item.done_at is not None:
            return item
        stage = kind.stage(item.stage)
        makes = await self._to_attach(item, kind) if why == 'start' else []
        agent = await self._agent_request(item, stage, why, note) if stage is not None else None
        if not makes and agent is None:
            return item
        item = await self.save_entity(item)
        if self.entity is not None and self.entity.entity_id == item.entity_id:
            self.entity = item
        for request in makes:
            await self.execute_request(request, wait=False)
        if agent is not None:
            await self.execute_request(agent, wait=False)
        return item

    async def _to_attach(self, item: WorkItem, kind: WorkItemType) -> list:
        return [AttachToItem.request_constructor(item.entity_id, kind=what) for what in kind.attaches
                if not await self.session.list_all(type_filter(ATTACHED_TYPES[what], parent_id=item.entity_id))]

    async def _agent_request(self, item: WorkItem, stage: Stage, why: str, note: str):
        """The StartAgent request for a stage that is the agent's, when the item continues automatically:
        in its latest conversation, or a new one with the item's agent or the caller's default agent."""
        if stage['kind'] != StageKind.WORK or stage['doer'] != Doer.AGENT or not item.continue_automatically:
            return None
        latest = (await conversations_in(self.session, item.entity_id) or [None])[-1]
        if latest is not None:
            if latest.status is ConversationStatus.RUNNING:
                return None           # the agent is at work in it, and reads where the item is from its tools
            return StartAgent.request_constructor(item.entity_id, why=why, note=note, stage=stage['id'])
        agent_id = item.agent or await default_agent_of(self.session, self.principal_entity_id)
        if agent_id is None:
            return None
        return StartAgent.request_constructor(item.entity_id, why=why, note=note, stage=stage['id'], agent=agent_id)


@register_strategy(WorkItem)
class StartAgent(TracksStrategy):
    strategy_description = (
        "Asks an agent to do the stage the work item is in. With no conversation in the item yet, or with "
        "`fresh`, it starts a new conversation in the item with `agent`, else the item's agent, else your "
        "default agent; otherwise it writes in the item's latest conversation. Only the item's owner starts "
        "an agent on it, because the agent's turn runs as whoever asks."
    )
    param_schema = params({
        "agent": nullable(ENTITY_ID, "The agent for a new conversation; defaults to the item's, then yours"),
        "fresh": {"type": "boolean", "description": "Start a new conversation even if the item has one"},
        "why": {"type": "string", "enum": list(WHY), "description": "Why the agent is asked; `nudge` when left out"},
        "note": {**TEXT, "description": "What a review asked to change, passed on to the agent"},
        "stage": {"type": "string", "description": "The stage the request was made for; nothing happens if the "
                                                   "item has moved on since"},
    })

    async def apply(self) -> tuple:
        item, given = self.entity, self.given
        if self.principal_entity_id != item.owned_by:
            raise Forbidden("Only the item's owner starts an agent on it: the agent would run with your access, "
                            "not theirs.")
        kind = await require_type(self.session, item.parent_id, item.type)
        stage = kind.stage(item.stage)
        if item.done_at is not None or stage is None:
            raise Conflict("The item is not in a stage. Start it first.")
        if given.get('stage') and given['stage'] != item.stage:
            self.strategy_request.ret_val['skipped'] = 'moved on'
            return self.strategy_request, self.entity
        project = await self.session.get(item.parent_id)
        label = project.label_of(item)
        earlier = await conversations_in(self.session, item.entity_id)
        latest = None if given.get('fresh') else (earlier or [None])[-1]
        if latest is not None and latest.status is ConversationStatus.RUNNING:
            raise Conflict("The agent is already working in the item's latest conversation")
        message = stage_message(label, item, stage, given.get('why') or 'nudge', given.get('note') or '')

        if latest is None:
            agent_id = given.get('agent') or item.agent or await default_agent_of(self.session, self.principal_entity_id)
            if not agent_id:
                raise InvalidRequest("Name an agent, give the item one, or set your default agent")
            if await read_if_reachable(self.session, agent_id, item.entity_id) is None:
                raise InvalidRequest(f"The agent {agent_id!r} is not one you can use")
            started, _ = await self.execute_request(CreateConversation.request_constructor(
                agent_id, title=f"{label} · {stage['name']}", parent_id=item.entity_id,
                context_ids=[item.entity_id, *[each.entity_id for each in earlier]]))
            conversation_id = started.ret_val['conversation_id']
            if item.agent is None:
                item.agent = agent_id
        else:
            conversation_id = latest.entity_id
        await self.execute_request(SendMessage.request_constructor(conversation_id, content=message))
        self.strategy_request.ret_val.update({'conversation_id': conversation_id, 'agent': item.agent})
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class AttachToItem(TracksStrategy):
    strategy_description = (
        "Makes something inside the work item, as you, for the work on it: `sandbox` a sandbox. Whoever can "
        "read the item can read it. An item has one of each: asking again returns the one it has. To point "
        "the item at something that lives elsewhere, such as a document, use SetLink."
    )
    param_schema = params({"kind": {"type": "string", "enum": list(ATTACHED_TYPES)}}, required=('kind',))

    async def apply(self) -> tuple:
        item, what = self.entity, self.given['kind']
        has = await self.session.list_all(type_filter(ATTACHED_TYPES[what], parent_id=item.entity_id))
        if has:
            attached_id = min(each.entity_id for each in has)
        else:
            project = await self.session.get(item.parent_id)
            made, _ = await self.execute_request(CreateSandbox.request_constructor(
                item.entity_id, name=f"{project.label_of(item)} sandbox"))
            attached_id = made.ret_val['sandbox_id']
        self.strategy_request.ret_val.update({'kind': what, 'attached_id': attached_id})
        return self.strategy_request, self.entity


@register_strategy(Deployment)
class SetDefaultAgent(TracksStrategy):
    strategy_description = (
        "Sets your default agent: the one Tracks starts on your items when an item names none. Only you see "
        "it. null clears it."
    )
    param_schema = params({"agent": nullable(ENTITY_ID, "An agent you can use, by its identifier; null for none")},
                          required=('agent',))

    async def apply(self) -> tuple:
        agent_id = self.given['agent']
        if agent_id and await read_if_reachable(self.session, agent_id, self.principal_entity_id) is None:
            raise InvalidRequest(f"The agent {agent_id!r} is not one you can use")
        settings = await settings_of(self.session, self.principal_entity_id)
        if settings is None:
            settings = self.session.create(TracksSettings)
            settings.person = self.principal_entity_id
        settings.default_agent = agent_id or None
        settings = await self.save_entity(settings)
        self.strategy_request.ret_val.update({'settings_id': settings.entity_id, 'default_agent': settings.default_agent})
        return self.strategy_request, self.entity
