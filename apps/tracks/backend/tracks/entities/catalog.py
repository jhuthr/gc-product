"""The type catalog (TRACKS_TDD.md, Type catalog)."""
from typing import ClassVar

from graphcore.public.entities import Entity, register_entity

from tracks.entities.projects import Artifact


@register_entity()
class Catalog(Entity):
    """The built-in work item types, as WorkItemTypes inside it, which any project can add a copy of. One per
    deployment, declared by Tracks' manifest (key `tracks.catalog`) and readable by everyone."""
    display_field: ClassVar[str] = 'name'
    name: str = ''
    artifacts: list[Artifact] = []        # what its types' stages hand over, as a project's artifacts are
