"""Work items and boards (TRACKS_TDD.md, F.3 and F.4)."""
from datetime import datetime, timezone

from graphcore.public.entities import Entity
from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import register_strategy

from tracks.entities import Board, Project, Status, WorkItem, WorkItemType
from tracks.strategies._common import (
    Targeted, project_of, require_current, require_principal, require_references, require_slugs, vocabulary,
)
from tracks.strategies._schema import ENTITY_ID, NAME, PRINCIPAL, SLUG, SLUGS, TEXT, VERSION, params, some_of

FIELD_VALUE = {"anyOf": [{"type": "string", "maxLength": 10_000}, {"type": "number"}, {"type": "boolean"}, {"type": "null"}]}
FIELDS = {
    "type": "object", "maxProperties": 100,
    "propertyNames": {"minLength": 1, "maxLength": 64},
    "additionalProperties": FIELD_VALUE,
    "description": "Custom field values by name: text, a number or true/false. A name given as null is removed; "
                   "names not given are untouched.",
}
REFERENCES = {"type": "array", "items": ENTITY_ID, "maxItems": 200,
              "description": "Entity identifiers this item refers to, in order. Replaces the whole list."}
ASSIGNEE = {"anyOf": [PRINCIPAL, {"type": "null"}], "description": "Who the item is assigned to; null for nobody"}
TYPE = {**SLUG, "description": "A work item type's slug; the project's place lists them"}
STATUS = {**SLUG, "description": "A status's slug; the project's place lists them"}


def _merged(fields: dict, changes: dict) -> dict:
    merged = dict(fields)
    for name, value in changes.items():
        if value is None:
            merged.pop(name, None)
        else:
            merged[name] = value
    return merged


@register_strategy(Entity)
class CreateWorkItem(Targeted):
    strategy_description = (
        "Creates a work item inside a project or inside another work item, last among its siblings. "
        "`type` and `status` are slugs the project has; the status is not_started unless given."
    )
    param_schema = params({
        "title": NAME, "type": TYPE, "description": TEXT, "status": STATUS, "assignee": ASSIGNEE,
        "fields": FIELDS, "refs": REFERENCES,
    }, required=('title', 'type'))

    async def apply(self) -> tuple:
        given, parent = self.given, self.entity
        if not isinstance(parent, (Project, WorkItem)):
            raise InvalidRequest("A work item is created in a project or inside another work item")
        project = await project_of(self.session, parent)
        status = given.get('status') or 'not_started'
        await require_slugs(self.session, project.entity_id, WorkItemType, [given['type']])
        await require_slugs(self.session, project.entity_id, Status, [status])
        if given.get('assignee'):
            await require_principal(self.session, given['assignee'], 'assignee', parent.entity_id)

        item = self.session.create(WorkItem)
        item.title = given['title'].strip()
        item.type = given['type']
        item.status = status
        item.description = given.get('description') or ''
        item.assignee = given.get('assignee')
        item.fields = _merged({}, given.get('fields') or {})
        item.refs = require_references(given.get('refs') or [])
        item.opened_at = datetime.now(timezone.utc)
        item.set_parent(parent.entity_id)
        item = await self.save_entity(item)
        self.strategy_request.ret_val.update({'work_item_id': item.entity_id, 'version': item.version})
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class UpdateWorkItem(Targeted):
    strategy_description = (
        "Changes a work item. Each call sets only the fields it names. `fields` merges (null removes a name); "
        "`refs` (the item's references) replaces the whole list; `description` replaces the whole text and needs `base_version`, "
        "the version you read. Returns the new version."
    )
    param_schema = some_of({
        "title": NAME, "type": TYPE, "status": STATUS, "assignee": ASSIGNEE, "fields": FIELDS,
        "refs": REFERENCES,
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
        if 'type' in given or 'status' in given:
            project = await project_of(self.session, item)
            if 'type' in given:
                await require_slugs(self.session, project.entity_id, WorkItemType, [given['type']])
            if 'status' in given:
                await require_slugs(self.session, project.entity_id, Status, [given['status']])
        if given.get('assignee'):
            await require_principal(self.session, given['assignee'], 'assignee', item.entity_id)
        refs = require_references(given['refs']) if 'refs' in given else None

        if 'title' in given:
            item.title = given['title'].strip()
        if 'type' in given:
            item.type = given['type']
        if 'status' in given:
            item.status = given['status']
        if 'assignee' in given:
            item.assignee = given['assignee']
        if 'fields' in given:
            item.fields = _merged(item.fields, given['fields'])
        if refs is not None:
            item.refs = refs
        if 'description' in given:
            item.description = given['description']
        self.entity = await self.save_entity(item)
        self.strategy_request.ret_val['version'] = self.entity.version
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class MoveWorkItem(Targeted):
    strategy_description = (
        "Moves a work item, with the items and artifacts under it, into another work item or into a project. "
        "An item does not move under itself."
    )
    param_schema = params({"parent_id": {**ENTITY_ID, "description": "The work item or project to move it into"}},
                          required=('parent_id',))

    async def apply(self) -> tuple:
        item, parent_id = self.entity, self.given['parent_id']
        if parent_id != item.parent_id:
            parent = await self.get_entity(parent_id)
            if not isinstance(parent, (Project, WorkItem)):
                raise InvalidRequest("A work item moves into a project or another work item")
            if parent_id == item.entity_id or item.entity_id in (parent.ancestor_ids or ()):
                raise InvalidRequest("A work item does not move under itself or under an item inside it")
            item.set_parent(parent_id)
        self.strategy_request.ret_val['parent_id'] = item.parent_id
        return self.strategy_request, self.entity


async def _board_slugs(session, project_id: str, given: dict) -> None:
    if given.get('types'):
        await require_slugs(session, project_id, WorkItemType, given['types'])
    if given.get('statuses'):
        await require_slugs(session, project_id, Status, given['statuses'])


@register_strategy(Entity)
class CreateBoard(Targeted):
    strategy_description = (
        "Creates a board in a project: the work items of the chosen types (every type when none is given), "
        "in one column per chosen status, in the order given (every status the project has when none is given)."
    )
    param_schema = params({"name": NAME, "types": SLUGS, "statuses": SLUGS}, required=('name',))

    async def apply(self) -> tuple:
        given, project = self.given, self.entity
        if not isinstance(project, Project):
            raise InvalidRequest("A board is created in a project")
        await _board_slugs(self.session, project.entity_id, given)
        board = self.session.create(Board)
        board.name = given['name'].strip()
        board.types = list(given.get('types') or [])
        board.statuses = (list(given['statuses']) if 'statuses' in given
                          else list(await vocabulary(self.session, project.entity_id, Status)))
        board.set_parent(project.entity_id)
        board = await self.save_entity(board)
        self.strategy_request.ret_val['board_id'] = board.entity_id
        return self.strategy_request, self.entity


@register_strategy(Board)
class UpdateBoard(Targeted):
    strategy_description = "Renames a board, or replaces its types or its columns (`statuses`, in order)"
    param_schema = some_of({"name": NAME, "types": SLUGS, "statuses": SLUGS})

    async def apply(self) -> tuple:
        given, board = self.given, self.entity
        await _board_slugs(self.session, board.parent_id, given)
        if 'name' in given:
            board.name = given['name'].strip()
        if 'types' in given:
            board.types = list(given['types'])
        if 'statuses' in given:
            board.statuses = list(given['statuses'])
        return self.strategy_request, self.entity
