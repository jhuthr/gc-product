"""Tracks' entity types (TRACKS_TDD.md, Appendix B)."""
from datetime import datetime
from enum import StrEnum
from typing import ClassVar, Optional

from graphcore.public.entities import Entity, register_entity


class TypeColor(StrEnum):
    NONE = 'none'
    EMBER = 'ember'
    SAFFRON = 'saffron'
    MOSS = 'moss'
    LAGOON = 'lagoon'
    HARBOR = 'harbor'
    COBALT = 'cobalt'


class Decision(StrEnum):
    APPROVED = 'approved'
    CHANGES_REQUESTED = 'changes_requested'


@register_entity()
class Project(Entity):
    """Holds work items, boards, custom types and custom statuses. A grant on
    it reaches everything inside."""
    name: str = ''
    description: str = ''


@register_entity()
class BuiltinSet(Entity):
    """The one top-level holder of the built-in types and statuses, declared
    by the manifest."""
    name: str = ''


@register_entity()
class WorkItemType(Entity):
    """Built-in inside the built-in set, custom inside a project."""
    display_field: ClassVar[str] = 'name'
    write_once_fields: ClassVar[tuple] = ('key', 'slug')
    slug: str = ''
    name: str = ''
    icon: str = ''
    color: TypeColor = TypeColor.NONE
    level: int = 3
    custom_fields: list[dict] = []        # [{'name': ..., 'label': ...}], in order


@register_entity()
class ArtifactType(Entity):
    """Built-in inside the built-in set, custom inside a project."""
    display_field: ClassVar[str] = 'name'
    write_once_fields: ClassVar[tuple] = ('key', 'slug')
    slug: str = ''
    name: str = ''
    icon: str = ''


@register_entity()
class Status(Entity):
    """Built-in inside the built-in set, custom inside a project."""
    display_field: ClassVar[str] = 'name'
    write_once_fields: ClassVar[tuple] = ('key', 'slug')
    slug: str = ''
    name: str = ''


@register_entity()
class WorkItem(Entity):
    """One tracked thing. Its parent is its project or the item above it."""
    title: str = ''
    description: str = ''                 # Markdown
    type: str = ''                        # a work item type's slug
    status: str = 'not_started'           # a status's slug
    assignee: Optional[str] = None        # a principal's identifier
    fields: dict = {}                     # custom field values, by name
    refs: list[str] = []                  # references: entity identifiers, in order
    opened_at: Optional[datetime] = None  # when it was created


@register_entity()
class Board(Entity):
    """A query over its project's work items, shown as columns."""
    name: str = ''
    types: list[str] = []                 # work item type slugs; empty is every type
    statuses: list[str] = []              # status slugs: the columns, in order


@register_entity()
class Artifact(Entity):
    """Links from a work item to the real thing. Its reviews and comments are
    inside it."""
    title: str = ''
    type: str = ''                        # an artifact type's slug
    links: list[str] = []                 # entity identifiers or https URLs, in order
    latest_review: Optional[str] = None   # the newest Review inside it
    attached_at: Optional[datetime] = None


@register_entity()
class Review(Entity):
    """One request for a decision on its artifact, with the decision once made."""
    reviewer: str = ''
    requested_by: str = ''
    requested_at: Optional[datetime] = None
    decision: Optional[Decision] = None   # null while open
    decided_by: Optional[str] = None
    decided_at: Optional[datetime] = None
    note: str = ''


@register_entity()
class Comment(Entity):
    """A thread when its parent is a work item or an artifact, a reply when
    its parent is a thread. Only threads carry `resolved`."""
    display_field: ClassVar[str] = 'body'
    body: str = ''                        # Markdown
    resolved: Optional[bool] = None
    resolved_by: Optional[str] = None     # who last resolved the thread
    edited: bool = False
    posted_at: Optional[datetime] = None
