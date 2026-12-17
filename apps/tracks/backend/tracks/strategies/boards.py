"""Boards: named filters over a project's work, shared or personal (TRACKS_TDD.md, Boards)."""
from graphcore.public.entities import Entity
from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import register_strategy

from tracks.entities import BoardView, Project, ShownAs
from tracks.strategies._common import TracksStrategy
from tracks.strategies._schema import ENTITY_ID, NAME, SLUGS, nullable, params, some_of

STATES = ('not_started', 'in_progress', 'in_review', 'blocked')
SHOWN_AS = {"type": "string", "enum": [shown.value for shown in ShownAs],
            "description": "`board`: a lane per horizon; `list`: the items as one list, each opening beside it"}
FILTER = {
    **params({
        "types": {**SLUGS, "description": "Work item type slugs that are cards; empty or absent for every type"},
        "scope": nullable(ENTITY_ID, "Show only what is under this work item, at any depth"),
        "owners": {"type": "array", "uniqueItems": True, "maxItems": 50,
                   "items": {"anyOf": [ENTITY_ID, {"const": "me"}]},
                   "description": "People's identifiers; `me` is whoever is looking"},
        "agents": {"type": "array", "uniqueItems": True, "maxItems": 50,
                   "items": {"anyOf": [ENTITY_ID, {"const": "none"}]},
                   "description": "Agents' identifiers; `none` is items without an agent"},
        "labels": {"type": "array", "uniqueItems": True, "maxItems": 50, "items": {"type": "string", "maxLength": 32}},
        "states": {"type": "array", "uniqueItems": True, "items": {"type": "string", "enum": list(STATES)}},
    }),
    "description": "What the board shows. Every part is optional; an absent or empty part does not narrow.",
}


def _filter(given: dict) -> dict:
    """The filter as stored: only the parts that narrow."""
    return {name: value for name, value in given.items() if value not in (None, [], '')}


@register_strategy(Entity)
class CreateBoardView(TracksStrategy):
    strategy_description = (
        "Adds a board to a project: a name and the filter it applies over the project's work. It is for everyone "
        "on the project unless `personal` is true, in which case only you see it."
    )
    param_schema = params({"name": NAME, "filter": FILTER, "show_count": {"type": "boolean"}, "shown_as": SHOWN_AS,
                           "personal": {"type": "boolean", "description": "Only you see it; default false"}}, required=('name',))

    async def apply(self) -> tuple:
        project, given = self.entity, self.given
        if not isinstance(project, Project):
            raise InvalidRequest("A board is added to a project")
        view = self.session.create(BoardView)
        view.name = given['name'].strip()
        view.filter = _filter(given.get('filter') or {})
        view.show_count = bool(given.get('show_count'))
        view.shown_as = ShownAs(given.get('shown_as') or ShownAs.BOARD)
        view.project = project.entity_id
        if not given.get('personal'):
            view.set_parent(project.entity_id)
        view = await self.save_entity(view)
        self.strategy_request.ret_val['view_id'] = view.entity_id
        return self.strategy_request, self.entity


@register_strategy(BoardView)
class UpdateBoardView(TracksStrategy):
    strategy_description = "Renames a board, replaces its filter, sets whether its tab shows a count, or how it shows its items"
    param_schema = some_of({"name": NAME, "filter": FILTER, "show_count": {"type": "boolean"}, "shown_as": SHOWN_AS})

    async def apply(self) -> tuple:
        view, given = self.entity, self.given
        if 'name' in given:
            view.name = given['name'].strip()
        if 'filter' in given:
            view.filter = _filter(given['filter'])
        if 'show_count' in given:
            view.show_count = given['show_count']
        if 'shown_as' in given:
            view.shown_as = ShownAs(given['shown_as'])
        return self.strategy_request, self.entity
