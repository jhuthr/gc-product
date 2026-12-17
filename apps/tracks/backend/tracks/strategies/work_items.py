"""Work items: what each one is, what it links to, and where it sits (TRACKS_TDD.md, Work items, Placement)."""
from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.strategies import Workload, register_strategy

from tracks.entities import Project, WorkItem
from tracks.numbers import take_number
from tracks.strategies._common import (
    TracksStrategy, now, read_if_reachable, require_agent, require_current, require_horizon, require_items,
    require_person, require_type, types_of,
)
from tracks.strategies._items import ItemStrategy
from tracks.strategies._schema import ENTITY_ID, ENTITY_IDS, HORIZON, NAME, PRINCIPAL, SLUG, TEXT, VERSION, nullable, params, some_of

TYPE = {**SLUG, "description": "A work item type's slug; the project's place lists them"}
OWNED_BY = {**PRINCIPAL, "description": "The person who answers for the item and decides its reviews"}
AGENT = nullable(ENTITY_ID, "The agent doing the work, by its identifier; null for none, and the owner does it")
LABELS = {"type": "array", "uniqueItems": True, "maxItems": 30,
          "items": {"type": "string", "minLength": 1, "maxLength": 32, "pattern": r"^\S(.*\S)?$"},
          "description": "Replaces the whole list"}
WAITS_FOR = {**ENTITY_IDS, "description": "Work items of this project it depends on. They never stop a start by hand; "
             "an item that starts by itself waits for them. Replaces the whole list."}
PARENT_ITEM = nullable(ENTITY_ID, "The work item this one is under; null for none")
START_IN = nullable(HORIZON, "The horizon the item starts in by itself; null to start it by hand")
NOT_BEFORE = nullable({"type": "string", "format": "date-time"},
                      "The item does not start by itself before this moment (ISO 8601 with an offset)")
CONTINUE = {"type": "boolean", "description": "When one of the agent's stages begins by the owner's doing, ask the "
            "agent to do it: in the item's latest conversation, else a new one. On unless turned off"}
ITEM_FIELDS = {
    "title": NAME, "type": TYPE, "description": TEXT, "owned_by": OWNED_BY, "agent": AGENT, "labels": LABELS,
    "waits_for": WAITS_FOR, "parent_item": PARENT_ITEM, "start_in": START_IN, "not_before": NOT_BEFORE,
    "continue_automatically": CONTINUE,
}


async def _item_fields(strategy: ItemStrategy, project: Project, item: WorkItem, given: dict) -> None:
    """Checks the fields a create or an update names, before anything is saved."""
    session, here = strategy.session, project.entity_id
    if 'owned_by' in given:
        await require_person(session, given['owned_by'], 'owner', here)
    if given.get('agent'):
        await require_agent(session, given['agent'], here)
    if given.get('start_in'):
        require_horizon(project, given['start_in'], '`start_in` horizon')
    if given.get('waits_for'):
        if item.entity_id in given['waits_for']:
            raise InvalidRequest("An item does not wait for itself")
        for other in await require_items(session, here, given['waits_for'], "What an item waits for"):
            await _refuse_cycle(session, item, other, 'waits_for',
                                f"{project.label_of(other)} already waits for this item, directly or through others")
    if given.get('parent_item'):
        if given['parent_item'] == item.entity_id:
            raise InvalidRequest("An item is not under itself")
        (parent,) = await require_items(session, here, [given['parent_item']], "The item above")
        await _refuse_cycle(session, item, parent, 'parent_item', "An item does not go under an item inside it")


async def _refuse_cycle(session, item: WorkItem, other: WorkItem, field: str, message: str) -> None:
    """Refuses when following `field` from `other` reaches `item`."""
    seen, frontier = set(), [other]
    while frontier and len(seen) < 500:
        current = frontier.pop()
        if current.entity_id in seen:
            continue
        seen.add(current.entity_id)
        value = getattr(current, field)
        ids = [value] if isinstance(value, str) else list(value or [])
        if item.entity_id in ids:
            raise InvalidRequest(message)
        frontier.extend(e for e in (await session.get_many(ids)).values() if isinstance(e, WorkItem))


def _set_fields(item: WorkItem, given: dict) -> None:
    if 'title' in given:
        item.title = given['title'].strip()
    if 'description' in given:
        item.description = given['description']
    for name in ('owned_by', 'agent', 'parent_item', 'start_in'):
        if name in given:
            setattr(item, name, given[name])
    if 'labels' in given:
        item.labels = list(given['labels'])
    if 'waits_for' in given:
        item.waits_for = list(given['waits_for'])
    if 'continue_automatically' in given:
        item.continue_automatically = given['continue_automatically']
    if 'not_before' in given:
        item.not_before = WorkItem.parse_field('not_before', given['not_before']) if given['not_before'] else None


@register_strategy(Entity)
class CreateWorkItem(ItemStrategy):
    strategy_description = (
        "Creates a work item in a project, last in its horizon. `type` is a slug the project has. Without "
        "`horizon` it goes in the project's intake horizon (its last one when it has no intake); without `owned_by` you own it; without `start_in` it takes "
        "its type's. It starts by itself when it is created ready in the horizon `start_in` names."
    )
    param_schema = params({**ITEM_FIELDS, "horizon": HORIZON}, required=('title', 'type'))

    async def apply(self) -> tuple:
        given, project = self.given, self.entity
        if not isinstance(project, Project):
            raise InvalidRequest("A work item is created in a project")
        kind = await require_type(self.session, project.entity_id, given['type'])
        horizon = require_horizon(project, given.get('horizon') or project.intake or project.horizons[-1]['id'])
        item = self.session.create(WorkItem)
        await _item_fields(self, project, item, given)

        item.number = await take_number(project.entity_id, item.entity_id)
        item.type, item.horizon = kind.slug, horizon
        item.owned_by = self.principal_entity_id
        item.start_in = kind.start_in
        _set_fields(item, given)
        item.opened_at = now()
        item.set_parent(project.entity_id)
        item = await self.save_entity(item)
        # Last on the board, by the board's own order: cards placed at the end sit past where the kernel
        # would put a new child.
        await self.order(item, None, None)
        item = await self.save_entity(item)
        if await self.start_if_ready(item, kind):
            item = await self.save_entity(item)
            item = await self.after_entering(item, kind, 'start')
        # The project is not written: the number came from its counter.
        self.strategy_request.ret_val.update({
            'work_item_id': item.entity_id, 'number': item.number, 'label': project.label_of(item),
            'started': item.stage is not None})
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class UpdateWorkItem(ItemStrategy):
    strategy_description = (
        "Changes a work item. Each call sets only the fields it names. `labels` and `waits_for` replace their "
        "whole list; `description` replaces the whole text and needs `base_version`, the version you read. The "
        "type changes only while the item is not in a stage. Returns the new version."
    )
    param_schema = some_of({
        **ITEM_FIELDS,
        "description": {**TEXT, "description": "The whole new description; needs base_version"},
        "base_version": {**VERSION, "description": "The version this change was made against; refused if the item has changed since"},
    })

    def verify_executable(self):
        given = self.strategy_request.param_config
        if 'description' in given and 'base_version' not in given:
            raise InvalidRequest("Replacing the description needs `base_version`, the version you read")
        if not given.keys() - {'base_version'}:
            raise InvalidRequest("Name a field to change")

    async def apply(self) -> tuple:
        given, item = self.given, self.entity
        require_current(given.get('base_version'), item, 'work item')
        project = await self.session.get(item.parent_id)
        if 'type' in given and given['type'] != item.type and item.stage is not None:
            raise Conflict("The item is in a stage of its type. Finish it or mark it done, then change its type.")
        kind = await require_type(self.session, project.entity_id, given.get('type') or item.type)
        await _item_fields(self, project, item, given)

        item.type = kind.slug
        _set_fields(item, given)
        started = await self.start_if_ready(item, kind)
        self.entity = await self.save_entity(item)
        if started:
            await self.after_entering(self.entity, kind, 'start')
        self.strategy_request.ret_val.update({'version': self.entity.version, 'started': item.stage is not None})
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class PlaceWorkItem(ItemStrategy):
    strategy_description = (
        "Puts a work item in a horizon and in an order: the two say when the project means to do it. Name "
        "`horizon`, and `before` or `after` another item to sit next to it; with neither it goes last in its "
        "horizon. It starts by itself when this brings it, ready, into the horizon its `start_in` names."
    )
    workload = Workload.INLINE
    param_schema = some_of({
        "horizon": HORIZON,
        "before": {**ENTITY_ID, "description": "The item it sits just above"},
        "after": {**ENTITY_ID, "description": "The item it sits just below"},
    })

    async def apply(self) -> tuple:
        given, item = self.given, self.entity
        project = await self.session.get(item.parent_id)
        horizon = require_horizon(project, given.get('horizon') or item.horizon)
        anchor = given.get('before') or given.get('after')
        if anchor is not None:
            if anchor == item.entity_id:
                raise InvalidRequest("An item is not placed next to itself")
            await require_items(self.session, project.entity_id, [anchor], "The item it sits next to")
        moved = horizon != item.horizon
        item.horizon = horizon
        if anchor is not None or moved:
            await self.order(item, given.get('before'), given.get('after'))
        kind = (await types_of(self.session, project.entity_id)).get(item.type)
        if kind is not None and await self.start_if_ready(item, kind):
            await self.after_entering(item, kind, 'start')
        self.strategy_request.ret_val.update({'horizon': item.horizon, 'started': item.stage is not None})
        return self.strategy_request, self.entity


MAX_LINKS = 30


@register_strategy(WorkItem)
class SetLink(TracksStrategy):
    strategy_description = (
        "Points the work item at an entity that lives elsewhere, under a key: `design_doc` -> a document. "
        "The item's type shows a `linked` tab for a key, and the item's place lists its links. The "
        "entity stays where it is and keeps its own access: someone who cannot read it sees that it is "
        "linked, not what it is. `entity_id` null removes the link."
    )
    param_schema = params({
        "key": {**SLUG, "description": "The link's key, such as design_doc; a type's `linked` tab names it"},
        "entity_id": nullable(ENTITY_ID, "The entity to point to, which you can read; null to remove the link"),
    }, required=('key', 'entity_id'))

    async def apply(self) -> tuple:
        item, key, target = self.entity, self.given['key'], self.given['entity_id']
        links = dict(item.links or {})
        if target is None:
            links.pop(key, None)
        else:
            if target == item.entity_id:
                raise InvalidRequest("An item does not link to itself")
            if await read_if_reachable(self.session, target, item.entity_id) is None:
                raise InvalidRequest(f"There is no entity {target!r} that you can read")
            if key not in links and len(links) >= MAX_LINKS:
                raise InvalidRequest(f"An item has at most {MAX_LINKS} links; remove one first")
            links[key] = target
        item.links = links
        self.entity = await self.save_entity(item)
        self.strategy_request.ret_val.update({'key': key, 'entity_id': target, 'version': self.entity.version})
        return self.strategy_request, self.entity
