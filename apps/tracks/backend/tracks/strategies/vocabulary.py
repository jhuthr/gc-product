"""Custom work item types, artifact types and statuses (TRACKS_TDD.md, F.1 and F.2)."""
from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.persistence import AllOf, ContainsValue, Equal
from graphcore.public.strategies import register_strategy

from tracks.entities import Artifact, ArtifactType, Board, Project, Status, TypeColor, WorkItem, WorkItemType
from tracks.strategies._common import KINDS, Targeted, type_filter, vocabulary
from tracks.strategies._schema import CUSTOM_FIELDS, ICON, NAME, SLUG, params, some_of

LEVEL = {"type": "integer", "minimum": 1, "maximum": 20,
         "description": "Its usual depth in the hierarchy: 1 sits in the project, 2 under a level 1 item, and so on"}
COLOR = {"type": "string", "enum": [c.value for c in TypeColor]}


def _require_project(target, action: str) -> None:
    if not isinstance(target, Project):
        raise InvalidRequest(f"{action} happens in a project")


def _require_custom(entity, parent) -> None:
    if not isinstance(parent, Project):
        raise InvalidRequest(
            f"{entity.slug!r} is built in: it is the same in every project and changes only with a release of Tracks")


class _CreateInProject(Targeted):
    """Creates a custom type or status. The project's lock makes the slug check and the create one step."""
    creates: type = None
    lock: str = ''

    async def _create(self, **fields) -> Entity:
        _require_project(self.entity, f"Adding a {KINDS[self.creates]}")
        project_id = self.entity.entity_id
        if not await self.try_acquire_lock(self.lock):
            raise Conflict(f"Someone else is adding a {KINDS[self.creates]} to this project right now; try again")
        entity = self.session.create(self.creates)
        taken = await vocabulary(self.session, project_id, self.creates, excluding=entity.entity_id)
        slug = self.given['slug']
        if slug in taken:
            where = 'this project' if taken[slug].parent_id == project_id else 'the built-in ones'
            raise Conflict(f"{slug!r} is already a {KINDS[self.creates]} in {where}", slug=slug)
        entity.slug = slug
        for name, value in fields.items():
            setattr(entity, name, value)
        entity.set_parent(project_id)
        return await self.save_entity(entity)

    async def cleanup(self) -> None:
        await self.release_lock(self.lock)


@register_strategy(Entity)
class CreateWorkItemType(_CreateInProject):
    strategy_description = (
        "Adds a custom work item type to a project. Its slug is what work items name it by and never changes."
    )
    param_schema = params({"slug": SLUG, "name": NAME, "level": LEVEL, "icon": ICON, "color": COLOR,
                           "custom_fields": CUSTOM_FIELDS}, required=('slug', 'name', 'level'))
    creates, lock = WorkItemType, 'types'

    async def apply(self) -> tuple:
        given = self.given
        created = await self._create(
            name=given['name'].strip(), level=given['level'], icon=given.get('icon') or '',
            color=WorkItemType.parse_field('color', given.get('color') or 'none'),
            custom_fields=_fields(given.get('custom_fields') or []),
        )
        self.strategy_request.ret_val['type_id'] = created.entity_id
        return self.strategy_request, self.entity


@register_strategy(Entity)
class CreateArtifactType(_CreateInProject):
    strategy_description = "Adds a custom artifact type to a project. Its slug is what artifacts name it by and never changes."
    param_schema = params({"slug": SLUG, "name": NAME, "icon": ICON}, required=('slug', 'name'))
    creates, lock = ArtifactType, 'types'

    async def apply(self) -> tuple:
        created = await self._create(name=self.given['name'].strip(), icon=self.given.get('icon') or '')
        self.strategy_request.ret_val['type_id'] = created.entity_id
        return self.strategy_request, self.entity


@register_strategy(Entity)
class CreateStatus(_CreateInProject):
    strategy_description = (
        "Adds a custom status to a project. It is a column on a board once that board's statuses list it."
    )
    param_schema = params({"slug": SLUG, "name": NAME}, required=('slug', 'name'))
    creates, lock = Status, 'statuses'

    async def apply(self) -> tuple:
        created = await self._create(name=self.given['name'].strip())
        self.strategy_request.ret_val['status_id'] = created.entity_id
        return self.strategy_request, self.entity


def _fields(custom_fields: list) -> list:
    names = [field['name'] for field in custom_fields]
    if len(set(names)) != len(names):
        raise InvalidRequest("A custom field's name is used once in a type")
    return [{'name': field['name'], 'label': field['label'].strip()} for field in custom_fields]


class _UpdateCustom(Targeted):
    async def _custom(self):
        _require_custom(self.entity, await self.session.get(self.entity.parent_id))
        return self.entity


@register_strategy(WorkItemType)
class UpdateWorkItemType(_UpdateCustom):
    strategy_description = "Changes a custom work item type's name, look, level or custom fields"
    param_schema = some_of({"name": NAME, "level": LEVEL, "icon": ICON, "color": COLOR, "custom_fields": CUSTOM_FIELDS})

    async def apply(self) -> tuple:
        entity, given = await self._custom(), self.given
        if 'name' in given:
            entity.name = given['name'].strip()
        if 'level' in given:
            entity.level = given['level']
        if 'icon' in given:
            entity.icon = given['icon']
        if 'color' in given:
            entity.color = WorkItemType.parse_field('color', given['color'])
        if 'custom_fields' in given:
            entity.custom_fields = _fields(given['custom_fields'])
        return self.strategy_request, self.entity


@register_strategy(ArtifactType)
class UpdateArtifactType(_UpdateCustom):
    strategy_description = "Changes a custom artifact type's name or icon"
    param_schema = some_of({"name": NAME, "icon": ICON})

    async def apply(self) -> tuple:
        entity = await self._custom()
        if 'name' in self.given:
            entity.name = self.given['name'].strip()
        if 'icon' in self.given:
            entity.icon = self.given['icon']
        return self.strategy_request, self.entity


@register_strategy(Status)
class UpdateStatus(_UpdateCustom):
    strategy_description = "Renames a custom status"
    param_schema = some_of({"name": NAME})

    async def apply(self) -> tuple:
        entity = await self._custom()
        entity.name = self.given['name'].strip()
        return self.strategy_request, self.entity


# What a board that still lists the slug says, for one board and for several.
ON_BOARDS = {
    'statuses': ("has it as a column: remove the column in the board's settings",
                 "have it as a column: remove the column in each board's settings"),
    'types': ("shows this type: remove it from the board's types in its settings",
              "show this type: remove it from each board's types in its settings"),
}


class _DeleteUnused(Targeted):
    """Deletes a custom type or status that nothing in its project names: no work item or artifact has it,
    and no board lists it. Otherwise it is refused with what to change first, so nothing is left naming a
    slug that resolves to nothing."""
    param_schema = params({})

    async def _delete_unless_used(self, users: type, field: str, noun: str, board_field: str = '') -> tuple:
        entity = self.entity
        _require_custom(entity, await self.session.get(entity.parent_id))
        using = await self.session.list_all(type_filter(users, where=AllOf((
            ContainsValue('ancestor_ids', entity.parent_id), Equal(field, entity.slug)))))
        boards = [board for board in await self.session.list_all(type_filter(Board, parent_id=entity.parent_id))
                  if entity.slug in (getattr(board, board_field) or [])] if board_field else []
        if using or boards:
            steps = ''
            if using:
                one = len(using) == 1
                steps += (f"{len(using)} {noun}{'' if one else 's'} in this project {'has' if one else 'have'} it: "
                          f"give {'it' if one else 'them'} another {field}. ")
            if boards:
                one = len(boards) == 1
                names = ', '.join(f'"{board.name}"' for board in boards)
                steps += f"The board{'' if one else 's'} {names} {ON_BOARDS[board_field][0 if one else 1]}. "
            raise Conflict(
                f"{entity.slug!r} is still in use, so it can't be deleted yet. {steps}Then delete it.",
                count=len(using), boards=[board.entity_id for board in boards],
            )
        await self.session.delete_tree(entity.entity_id)
        self.strategy_request.ret_val['entity_id'] = entity.entity_id
        return self.strategy_request, self.entity


@register_strategy(Entity)
class DeleteType(_DeleteUnused):
    strategy_description = (
        "Deletes a custom work item type or artifact type that nothing in its project uses: no work item or "
        "artifact has it, and no board shows it"
    )

    async def apply(self) -> tuple:
        if isinstance(self.entity, WorkItemType):
            return await self._delete_unless_used(WorkItem, 'type', 'work item', 'types')
        if isinstance(self.entity, ArtifactType):
            return await self._delete_unless_used(Artifact, 'type', 'artifact')
        raise InvalidRequest("DeleteType deletes a work item type or an artifact type")


@register_strategy(Status)
class DeleteStatus(_DeleteUnused):
    strategy_description = "Deletes a custom status that no work item in its project has and no board has as a column"

    async def apply(self) -> tuple:
        return await self._delete_unless_used(WorkItem, 'status', 'work item', 'statuses')
