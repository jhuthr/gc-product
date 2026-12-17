"""Work item types: their stages, what an item of them starts with, and its layout (TRACKS_TDD.md, Stages,
Item layout)."""
from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.persistence import AllOf, Equal
from graphcore.public.strategies import register_strategy

from tracks.entities import ATTACHABLE, SECTIONS, TAB_KINDS, BoardView, Doer, Project, StageKind, TypeColor, WorkItem, WorkItemType
from tracks.strategies._common import TracksStrategy, read_if_reachable, require_horizon, slugify, type_filter, types_of
from tracks.strategies._schema import ENTITY_ID, HORIZON, ICON, NAME, SLUG, nullable, params, some_of

MAX_TABS = 12
TYPE_ID = r"^[a-z][a-z0-9_]*\.[A-Z][A-Za-z0-9]*$"

COLOR = {"type": "string", "enum": [c.value for c in TypeColor]}
STAGES = {
    "type": "array", "maxItems": 20,
    "items": params({
        "id": {**SLUG, "description": "An existing stage's id, to keep or change it; leave out for a new stage"},
        "name": NAME,
        "kind": {"type": "string", "enum": [kind.value for kind in StageKind],
                 "description": "`work` (the default): someone does it and hands something over. `review`: the item's "
                                "owner looks at what the work stage before it handed over, and approves it or "
                                "sends the item back to that stage."},
        "doer": {"type": "string", "enum": [doer.value for doer in Doer],
                 "description": "A work stage: the item's agent (its owner when it has none), or always its owner. "
                                "A review stage is always its owner's."},
        "hands_over": nullable(SLUG, "A work stage: the id of the project's artifact it hands over; null for nothing"),
    }, required=('name',)),
    "description": "The stages an item of this type goes through, in order. Replaces the whole list; empty for none.",
}
COPY_OF = {**ENTITY_ID, "description": "A work item type to copy: one in the type catalog, or in a project you can read"}
DESCRIPTION = {"type": "string", "maxLength": 2000, "description": "What an item of this type is for"}
START_IN = nullable(HORIZON, "The horizon a new item of this type starts in by itself; null to start items by hand")
ATTACHES = {"type": "array", "uniqueItems": True, "items": {"type": "string", "enum": list(ATTACHABLE)},
            "description": "What is made inside an item of this type when it starts, as its owner: `sandbox` makes "
                           "a sandbox for the work. Replaces the whole list; empty for nothing"}
TAB = params({
    "kind": {"type": "string", "enum": list(TAB_KINDS),
             "description": "`stages` (where the item is and what each stage handed over), `overview` (description, "
                            "items under it, comments, details), `agent` (its conversations), `artifacts` (what its "
                            "stages handed over, at full size), `sandbox`, or `linked` (one of the item's links, by `key`)"},
    "name": {"type": "string", "maxLength": 40, "description": "The tab's name; '' for the kind's own"},
    "key": {**SLUG, "description": "For a `linked` tab: the key of the item's link it shows"},
    "accepts": nullable({"type": "string", "pattern": TYPE_ID, "maxLength": 100},
                        "For a `linked` tab: the entity type it links to, such as stacks.Document; null for any"),
}, required=('kind',))
LAYOUT = {
    "type": "object", "additionalProperties": False,
    "properties": {
        "tabs": {"type": "array", "minItems": 1, "maxItems": MAX_TABS, "items": TAB,
                 "description": "The item's tabs, in order; an item opens on the first. One `overview`, and each other "
                                "kind once, except `linked`, once per key"},
        "sections": {"type": "array", "uniqueItems": True, "items": {"type": "string", "enum": list(SECTIONS)},
                     "description": "What the overview shows, in order; every section when left out"},
    },
    "description": "How an item of this type is laid out when it is open. Replaces the whole layout; {} for the "
                   "layout its stages and attachments suggest",
}


def _layout(given: dict) -> dict:
    """The layout a request asks for, complete: the overview once, each other kind once, a `linked` tab once
    per key and with a key. {} stays {}: the default."""
    if not given:
        return {}
    tabs, seen = [], set()
    for each in given.get('tabs') or [{'kind': 'overview'}]:
        kind = each['kind']
        tab = {'kind': kind, 'name': (each.get('name') or '').strip()}
        if kind == 'linked':
            if not each.get('key'):
                raise InvalidRequest("A `linked` tab names the `key` of the link it shows")
            tab.update(key=each['key'], accepts=each.get('accepts'))
            identity = f"linked:{each['key']}"
        elif 'key' in each or 'accepts' in each:
            raise InvalidRequest(f"Only a `linked` tab has `key` and `accepts`, not `{kind}`")
        else:
            identity = kind
        if identity in seen:
            raise InvalidRequest(f"A layout has one `{kind}` tab" if kind != 'linked' else f"Two tabs show the key {each['key']!r}")
        seen.add(identity)
        tabs.append(tab)
    if 'overview' not in seen:
        raise InvalidRequest("A layout keeps the `overview` tab")
    return {'tabs': tabs, 'sections': list(given.get('sections', SECTIONS))}


def _stages(given: list, before: list, project: Project) -> list:
    """The stage list a request asks for, with an id for every stage: the one given, or one made from the
    name. An id given must be one the type already has."""
    known = {stage['id'] for stage in before}
    named = [stage['id'] for stage in given if 'id' in stage]
    if len(set(named)) != len(named):
        raise InvalidRequest("A stage is listed once")
    unknown = [stage_id for stage_id in named if stage_id not in known]
    if unknown:
        raise InvalidRequest(f"This type has no stage {unknown[0]!r}; leave `id` out for a new stage",
                             unknown=unknown, known=sorted(known))
    taken, stages = set(known), []
    for stage in given:
        stage_id = stage.get('id') or slugify(stage['name'], taken, fallback='s')
        taken.add(stage_id)
        if stage.get('kind') == StageKind.REVIEW:
            if not any(earlier['kind'] == StageKind.WORK for earlier in stages):
                raise InvalidRequest(f"{stage['name'].strip()!r} is a review, and a review comes after the work stage it reviews")
            stages.append({'id': stage_id, 'name': stage['name'].strip(), 'kind': 'review', 'doer': 'owner',
                           'hands_over': None})
            continue
        hands_over = stage.get('hands_over')
        artifacts = [d['id'] for d in project.artifacts]
        if hands_over is not None and hands_over not in artifacts:
            raise InvalidRequest(
                f"No artifact {hands_over!r} in this project. It has: {', '.join(artifacts) or 'none'}.",
                unknown=[hands_over], known=artifacts)
        stages.append({'id': stage_id, 'name': stage['name'].strip(), 'kind': 'work',
                       'doer': stage.get('doer') or 'agent', 'hands_over': hands_over})
    return stages


@register_strategy(Entity)
class CreateWorkItemType(TracksStrategy):
    strategy_description = (
        "Adds a work item type to a project. Its slug is what work items name it by and never changes. "
        "`stages` are the steps an item of the type goes through, each a work stage or a review of the work "
        "before it; with none, an item is open and then done. With `copy_of`, it adds a copy of another type: "
        "one in the type catalog (open tracks.Catalog for the built-in types) or in a project you can read. "
        "The copy brings the artifacts its stages hand over, takes a free slug, and any field given here "
        "replaces the copied one."
    )
    param_schema = params({"copy_of": COPY_OF, "slug": SLUG, "name": NAME, "description": DESCRIPTION, "icon": ICON,
                           "color": COLOR, "stages": STAGES, "start_in": START_IN, "attaches": ATTACHES,
                           "layout": LAYOUT})

    def verify_executable(self):
        given = self.strategy_request.param_config
        if not given.get('copy_of') and not (given.get('slug') and given.get('name')):
            raise InvalidRequest("Give `slug` and `name`, or `copy_of` a type to copy")

    async def apply(self) -> tuple:
        project, given = self.entity, self.given
        if not isinstance(project, Project):
            raise InvalidRequest("A work item type is added to a project")
        if not await self.try_acquire_lock('types'):
            raise Conflict("Someone else is adding a type to this project right now; try again")
        kind = self.session.create(WorkItemType)
        existing = [t for t in (await types_of(self.session, project.entity_id)).values() if t.entity_id != kind.entity_id]
        taken = {t.slug for t in existing}
        if given.get('slug') in taken:
            raise Conflict(f"{given['slug']!r} is already a work item type in this project", slug=given['slug'])
        if given.get('start_in'):
            require_horizon(project, given['start_in'], '`start_in` horizon')
        before = list(project.artifacts)
        copied = await self._copy(project, given['copy_of'], taken, {t.name.casefold() for t in existing}) if given.get('copy_of') else {}

        kind.slug = given.get('slug') or copied['slug']
        kind.name = (given.get('name') or copied['name']).strip()
        kind.description = given['description'] if 'description' in given else copied.get('description', '')
        kind.icon = given['icon'] if 'icon' in given else copied.get('icon', '')
        kind.color = WorkItemType.parse_field('color', given.get('color') or copied.get('color') or 'none')
        kind.stages = _stages(given['stages'], [], project) if 'stages' in given else copied.get('stages', [])
        kind.start_in = given['start_in'] if 'start_in' in given else copied.get('start_in')
        kind.attaches = list(given['attaches'] if 'attaches' in given else copied.get('attaches', []))
        kind.layout = _layout(given['layout']) if 'layout' in given else copied.get('layout', {})
        kind.set_parent(project.entity_id)
        kind = await self.save_entity(kind)
        if project.artifacts != before:
            # The copy brought artifacts in. Saving the type changed the project, so they go on a fresh read.
            fresh = await self.session.get(project.entity_id)
            fresh.artifacts = project.artifacts
            self.entity = await self.save_entity(fresh)
        self.strategy_request.ret_val.update({'type_id': kind.entity_id, 'slug': kind.slug})
        return self.strategy_request, self.entity

    async def _copy(self, project: Project, source_id: str, taken: set, names: set) -> dict:
        """The fields of a copy of `source_id` for `project`: a free slug and name, stages whose artifacts the
        project has (added to it when it has none by that id or name), and `start_in` only when the project
        has that horizon."""
        source = await read_if_reachable(self.session, source_id, project.entity_id)
        if not isinstance(source, WorkItemType):
            raise InvalidRequest(f"`copy_of` names a work item type you can read; {source_id!r} is not one")
        home = await self.session.get(source.parent_id)
        slug, name, n = source.slug, source.name, 2
        while slug in taken or name.casefold() in names:
            slug, name, n = f"{source.slug}_{n}"[:32], f"{source.name} {n}", n + 1
        stages = []
        for stage in source.stages:
            stage = dict(stage)
            if stage.get('hands_over'):
                stage['hands_over'] = _bring_artifact(project, getattr(home, 'artifacts', []), stage['hands_over'])
            stages.append(stage)
        return {
            'slug': slug, 'name': name, 'description': source.description, 'icon': source.icon,
            'color': source.color.value, 'stages': stages, 'attaches': list(source.attaches),
            'start_in': source.start_in if source.start_in in project.horizon_ids() else None,
            'layout': dict(source.layout or {}),
        }

    async def cleanup(self) -> None:
        await self.release_lock('types')


def _bring_artifact(project: Project, theirs: list, artifact_id: str):
    """The id in `project` of the artifact `artifact_id` of `theirs`: the project's own with that id or name,
    else a copy added to the project. None when `theirs` has no such artifact."""
    artifact = next((a for a in theirs if a['id'] == artifact_id), None)
    if artifact is None:
        return None
    ours = project.artifact(artifact_id) or next(
        (a for a in project.artifacts if a['name'].casefold() == artifact['name'].casefold()), None)
    if ours is not None:
        return ours['id']
    project.artifacts = [*project.artifacts, {**artifact}]
    return artifact['id']


@register_strategy(WorkItemType)
class UpdateWorkItemType(TracksStrategy):
    strategy_description = (
        "Changes a work item type's name, look, stages, where its new items start, what they start with or how an open item is laid out. `stages` replaces the whole "
        "list: keep a stage by giving its `id`. A stage that open items are in can be renamed or reordered but "
        "not removed."
    )
    param_schema = some_of({"name": NAME, "description": DESCRIPTION, "icon": ICON, "color": COLOR, "stages": STAGES, "start_in": START_IN,
                            "attaches": ATTACHES, "layout": LAYOUT})

    async def apply(self) -> tuple:
        kind, given = self.entity, self.given
        project = await self.session.get(kind.parent_id)
        if given.get('start_in'):
            require_horizon(project, given['start_in'], '`start_in` horizon')
        if 'stages' in given:
            stages = _stages(given['stages'], kind.stages, project)
            kept = {stage['id'] for stage in stages}
            for stage in kind.stages:
                if stage['id'] in kept:
                    continue
                inside = await self.session.list_all(type_filter(WorkItem, parent_id=kind.parent_id, where=AllOf((
                    Equal('type', kind.slug), Equal('stage', stage['id']), Equal('done_at', None)))))
                if inside:
                    one = len(inside) == 1
                    raise Conflict(
                        f"{len(inside)} open item{'' if one else 's'} {'is' if one else 'are'} in {stage['name']!r}. "
                        f"Move {'it' if one else 'them'} on or finish {'it' if one else 'them'}, then remove the stage.",
                        stage=stage['id'], count=len(inside))
            kind.stages = stages
        if 'name' in given:
            kind.name = given['name'].strip()
        if 'description' in given:
            kind.description = given['description']
        if 'icon' in given:
            kind.icon = given['icon']
        if 'color' in given:
            kind.color = WorkItemType.parse_field('color', given['color'])
        if 'start_in' in given:
            kind.start_in = given['start_in']
        if 'attaches' in given:
            kind.attaches = list(given['attaches'])
        if 'layout' in given:
            kind.layout = _layout(given['layout'])
        return self.strategy_request, self.entity


@register_strategy(WorkItemType)
class DeleteWorkItemType(TracksStrategy):
    strategy_description = "Deletes a work item type that no work item in its project has"
    param_schema = params({})

    async def apply(self) -> tuple:
        kind = self.entity
        using = await self.session.list_all(type_filter(
            WorkItem, parent_id=kind.parent_id, where=Equal('type', kind.slug)))
        if using:
            one = len(using) == 1
            raise Conflict(
                f"{len(using)} work item{'' if one else 's'} {'has' if one else 'have'} this type: "
                f"give {'it' if one else 'them'} another type, then delete it.", count=len(using))
        # A board that showed only this type would show nothing; drop the slug from each board's types.
        # Boards are found by `project`, which finds the caller's personal boards as well as the shared
        # ones. The strategy reads as the caller, so other people's personal boards are not seen here and
        # keep the slug, which then matches nothing.
        for view in await self.session.list_all(type_filter(BoardView, where=Equal('project', kind.parent_id))):
            types = view.filter.get('types') or []
            if kind.slug in types:
                view.filter = {**view.filter, 'types': [slug for slug in types if slug != kind.slug]}
                await self.save_entity(view)
        await self.session.delete_tree(kind.entity_id)
        self.strategy_request.ret_val['entity_id'] = kind.entity_id
        return self.strategy_request, self.entity
