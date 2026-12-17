"""Work item types: the stages an item of a type goes through, what it starts with, and how it is laid out
when open (TRACKS_TDD.md, Stages, Item layout)."""
from enum import StrEnum
from typing import ClassVar, NotRequired, Optional, TypedDict

from graphcore.public.entities import Entity, register_entity


class TypeColor(StrEnum):
    NONE = 'none'
    EMBER = 'ember'
    SAFFRON = 'saffron'
    MOSS = 'moss'
    LAGOON = 'lagoon'
    HARBOR = 'harbor'
    COBALT = 'cobalt'


class StageKind(StrEnum):
    WORK = 'work'                         # its doer does it and hands something over
    REVIEW = 'review'                     # the owner approves what the work stage before it handed over, or sends it back


class Doer(StrEnum):
    AGENT = 'agent'                       # the item's agent; its owner when it has none
    OWNER = 'owner'                       # always the item's owner (every review stage)


class Stage(TypedDict):
    id: str                               # a slug, unique in the type, never changed
    name: str
    kind: str                             # a StageKind
    doer: str                             # a Doer
    hands_over: Optional[str]             # a work stage's artifact: one of the project's artifact ids; None for nothing


# What can be made inside an item, by its type when it starts or by hand: the kind, and the entity type that
# holds it. Only what belongs to the item lives in it; anything else is linked (WorkItem.links).
ATTACHABLE = {'sandbox': 'sandbox.Sandbox'}

# The tabs an item's layout can show: its stages (where its work happens), the overview (the description,
# the items under it, comments and details), the agent's conversations, the artifacts its stages handed over,
# its sandbox, and any number of `linked` tabs, each showing one of the item's links.
TAB_KINDS = ('stages', 'overview', 'agent', 'artifacts', 'sandbox', 'linked')
# What the overview shows, in order. Without a `stages` tab, the stages come first on the overview.
SECTIONS = ('description', 'items', 'comments')


class Tab(TypedDict):
    kind: str                             # one of TAB_KINDS
    name: str                             # '' for the kind's own name
    key: NotRequired[str]                 # a `linked` tab: the key of the item's link it shows
    accepts: NotRequired[Optional[str]]   # a `linked` tab: the entity type it links to; None for any


class Layout(TypedDict, total=False):
    tabs: list[Tab]                       # in order; an item opens on the first
    sections: list[str]                   # from SECTIONS, in order


@register_entity()
class WorkItemType(Entity):
    """A kind of work item in one project, with the stages an item of it goes through. A type with no stages
    is open, then done. A type in the Catalog is a built-in one, which a project adds a copy of."""
    display_field: ClassVar[str] = 'name'
    write_once_fields: ClassVar[tuple] = ('slug',)
    slug: str = ''
    name: str = ''
    description: str = ''                 # what an item of this type is for, in a sentence or two
    icon: str = ''
    color: TypeColor = TypeColor.NONE
    stages: list[Stage] = []              # in order
    start_in: Optional[str] = None        # the horizon a new item of this type starts in; None: started by hand
    attaches: list[str] = []              # kinds from ATTACHABLE, made inside an item when it starts, as its owner
    layout: Layout = {}                   # {}: the layout its stages and attachments suggest, worked out by the web view

    def stage(self, stage_id: Optional[str]) -> Optional[Stage]:
        return next((stage for stage in self.stages if stage['id'] == stage_id), None)

    def stage_after(self, stage_id: Optional[str]) -> Optional[Stage]:
        """The stage after `stage_id`; None after the last."""
        ids = [stage['id'] for stage in self.stages]
        at = ids.index(stage_id) + 1 if stage_id in ids else len(ids)
        return self.stages[at] if at < len(ids) else None

    def work_stage_before(self, stage_id: str) -> Optional[Stage]:
        """The work stage a review stage reviews: the nearest one before it."""
        found = None
        for stage in self.stages:
            if stage['id'] == stage_id:
                return found
            if stage['kind'] == StageKind.WORK:
                found = stage
        return None
