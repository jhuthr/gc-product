"""Projects: their names, horizons and artifacts (TRACKS_TDD.md, Projects, Horizons)."""
import re
from copy import deepcopy

from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.persistence import Equal
from graphcore.public.strategies import register_strategy

from tracks import defaults
from tracks.entities import ArtifactForm, BoardView, Project, ShownAs, WorkItem, WorkItemType
from tracks.strategies._common import TracksStrategy, slugify, type_filter, types_of
from tracks.strategies._schema import HORIZON, NAME, SLUG, TEXT, nullable, params, some_of

PREFIX = {"type": "string", "pattern": "^[A-Z][A-Z0-9]{0,7}$",
          "description": "What item numbers are written after, as in BILL-12: capitals and digits, at most 8"}

def default_prefix(name: str) -> str:
    """Up to four capitals from the name: its words' initials when it has several, else its first letters."""
    words = re.findall(r'[A-Za-z0-9]+', name)
    letters = ''.join(word[0] for word in words) if len(words) > 1 else ''.join(words)
    prefix = re.sub(r'^[^A-Za-z]+', '', letters).upper()[:4]
    return prefix or 'T'


@register_strategy(Entity)
class CreateProject(TracksStrategy):
    strategy_description = (
        "Creates a project: inside the target to share it with whoever can reach the target, or with no target "
        "as a personal project. It starts with the horizons Intake, Now, Next and Later (new items land in "
        "Intake), a copy of each type in the type catalog, two artifacts (Pull request, Document) and three "
        "boards, all of which its settings change."
    )
    param_schema = params({"name": NAME, "description": TEXT, "prefix": PREFIX}, required=('name',))

    async def apply(self) -> tuple:
        given = self.given
        project = self.session.create(Project)
        project.name = given['name'].strip()
        project.description = given.get('description') or ''
        project.prefix = given.get('prefix') or default_prefix(project.name)
        project.horizons = [dict(horizon) for horizon in defaults.HORIZONS]
        project.intake = defaults.INTAKE
        project.artifacts = [dict(artifact) for artifact in defaults.ARTIFACTS]
        if self.entity is not None:
            project.set_parent(self.entity.entity_id)
        project = await self.save_entity(project)
        for fields in defaults.TYPES:
            kind = self.session.create(WorkItemType)
            for field, value in deepcopy(fields).items():
                setattr(kind, field, value)
            kind.set_parent(project.entity_id)
            await self.save_entity(kind)
        for name, view_filter, show_count, shown_as in defaults.VIEWS:
            view = self.session.create(BoardView)
            view.name, view.filter, view.show_count, view.shown_as = name, dict(view_filter), show_count, ShownAs(shown_as)
            view.project = project.entity_id
            view.set_parent(project.entity_id)
            await self.save_entity(view)
        self.strategy_request.ret_val['project_id'] = project.entity_id
        return self.strategy_request, self.entity


@register_strategy(Project)
class UpdateProject(TracksStrategy):
    strategy_description = "Renames a project, or changes its description or the prefix of its item numbers"
    param_schema = some_of({"name": NAME, "description": TEXT, "prefix": PREFIX})

    async def apply(self) -> tuple:
        if 'name' in self.given:
            self.entity.name = self.given['name'].strip()
        if 'description' in self.given:
            self.entity.description = self.given['description']
        if 'prefix' in self.given:
            self.entity.prefix = self.given['prefix']
        return self.strategy_request, self.entity


@register_strategy(Project)
class SetHorizons(TracksStrategy):
    strategy_description = (
        "Replaces a project's horizons, soonest first. Give an existing horizon's `id` to keep or rename it; one "
        "without an id is new. A horizon left out is removed: if items are in it, name the horizon they move to "
        "in `move_items_to`. A horizon carries no behaviour: an item starts by itself in the horizon its own "
        "`start_in` names. `intake` names the horizon new items land in until someone places them (null: they "
        "land in the last horizon); left out, it stays as it is, and is cleared if its horizon is removed."
    )
    param_schema = params({
        "horizons": {
            "type": "array", "minItems": 1, "maxItems": 12,
            "items": params({"id": SLUG, "name": NAME}, required=('name',)),
        },
        "move_items_to": {**HORIZON, "description": "Where the items of removed horizons go: an id that stays"},
        "intake": nullable(HORIZON, "The horizon new items land in: an id that stays, or null for none"),
    }, required=('horizons',))

    async def apply(self) -> tuple:
        project, given = self.entity, self.given
        before = project.horizon_ids()
        kept = [h['id'] for h in given['horizons'] if 'id' in h]
        if len(set(kept)) != len(kept):
            raise InvalidRequest("A horizon is listed once")
        unknown = [horizon_id for horizon_id in kept if horizon_id not in before]
        if unknown:
            raise InvalidRequest(f"No horizon {unknown[0]!r} in this project; leave `id` out for a new one",
                                 unknown=unknown, known=before)
        taken, horizons = set(before), []
        for horizon in given['horizons']:
            horizon_id = horizon.get('id') or slugify(horizon['name'], taken, fallback='h')
            taken.add(horizon_id)
            horizons.append({'id': horizon_id, 'name': horizon['name'].strip()})
        names = [h['name'].lower() for h in horizons]
        if len(set(names)) != len(names):
            raise InvalidRequest("Two horizons can't have the same name")
        after = [h['id'] for h in horizons]
        removed = [horizon_id for horizon_id in before if horizon_id not in after]

        move_to = given.get('move_items_to')
        if move_to is not None and move_to not in after:
            raise InvalidRequest(f"`move_items_to` names a horizon that stays; {move_to!r} does not")
        for horizon_id in removed:
            items = await self.session.list_all(type_filter(
                WorkItem, parent_id=project.entity_id, where=Equal('horizon', horizon_id)))
            if items and move_to is None:
                name = next(h['name'] for h in project.horizons if h['id'] == horizon_id)
                raise Conflict(
                    f"{len(items)} item{'' if len(items) == 1 else 's'} are in {name!r}. "
                    "Say where they go with `move_items_to`.", horizon=horizon_id, count=len(items))
            for item in items:
                item.horizon = move_to
                await self.save_entity(item)
        if removed:
            # A type that started its items in a removed horizon now leaves them to be started by hand.
            for kind in (await types_of(self.session, project.entity_id)).values():
                if kind.start_in in removed:
                    kind.start_in = None
                    await self.save_entity(kind)
        intake = given['intake'] if 'intake' in given else project.intake
        if 'intake' in given and intake is not None and intake not in after:
            raise InvalidRequest(f"`intake` names a horizon that stays; {intake!r} does not")
        project.intake = intake if intake in after else None
        project.horizons = horizons
        self.strategy_request.ret_val.update({'horizons': after, 'intake': project.intake})
        return self.strategy_request, self.entity


@register_strategy(Project)
class SetArtifacts(TracksStrategy):
    strategy_description = (
        "Replaces the list of things a stage in this project can hand over. Each has a `name` and a `form`: "
        "`text` is one line of anything (a link, a number, a sentence), `document` is Markdown written on the "
        "item, `entity` points at something in another app and may name the `entity_type` it must be (for "
        "example stacks.Document). Give an existing artifact's `id` to keep or change it; one without an "
        "id is new. One that a type's stage hands over cannot be removed."
    )
    param_schema = params({
        "artifacts": {
            "type": "array", "maxItems": 30,
            "items": params({
                "id": SLUG, "name": NAME, "form": {"type": "string", "enum": [form.value for form in ArtifactForm]},
                "entity_type": nullable({"type": "string", "maxLength": 255}, "With form `entity`: the entity type it must be; null for any"),
            }, required=('name', 'form')),
        },
    }, required=('artifacts',))

    async def apply(self) -> tuple:
        project, given = self.entity, self.given['artifacts']
        before = {d['id']: d for d in project.artifacts}
        kept = [d['id'] for d in given if 'id' in d]
        if len(set(kept)) != len(kept):
            raise InvalidRequest("An artifact is listed once")
        unknown = [d for d in kept if d not in before]
        if unknown:
            raise InvalidRequest(f"No artifact {unknown[0]!r} in this project; leave `id` out for a new one",
                                 unknown=unknown, known=list(before))
        taken, after = set(before), []
        for artifact in given:
            artifact_id = artifact.get('id') or slugify(artifact['name'], taken, fallback='d')
            taken.add(artifact_id)
            form = artifact['form']
            after.append({'id': artifact_id, 'name': artifact['name'].strip(), 'form': form,
                          'entity_type': (artifact.get('entity_type') or None) if form == ArtifactForm.ENTITY else None})
        names = [d['name'].lower() for d in after]
        if len(set(names)) != len(names):
            raise InvalidRequest("Two artifacts can't have the same name")
        staying = {d['id'] for d in after}
        for kind in (await types_of(self.session, project.entity_id)).values():
            for stage in kind.stages:
                if stage.get('hands_over') and stage['hands_over'] not in staying:
                    name = before[stage['hands_over']]['name']
                    raise Conflict(f"{kind.name}'s stage {stage['name']!r} hands over {name!r}. Change the stage first.",
                                   artifact=stage['hands_over'], type=kind.slug, stage=stage['id'])
        project.artifacts = after
        self.strategy_request.ret_val['artifacts'] = [d['id'] for d in after]
        return self.strategy_request, self.entity
