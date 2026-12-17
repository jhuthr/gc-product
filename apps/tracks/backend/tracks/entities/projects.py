"""A project, its horizons and the artifacts its stages can hand over (TRACKS_TDD.md, Entity model, Horizons)."""
from enum import StrEnum
from typing import Optional, TypedDict

from graphcore.public.entities import Entity, register_entity


class Horizon(TypedDict):
    """When the project means to do something: Now, Next, Later. Its board shows a lane per horizon."""
    id: str                               # a slug, unique in the project, never changed
    name: str


class ArtifactForm(StrEnum):
    """How an artifact is handed over."""
    TEXT = 'text'                         # one line of anything: a link, a pull request's number, a sentence
    DOCUMENT = 'document'                 # Markdown written on the item
    ENTITY = 'entity'                     # an identifier of something in another app


class Artifact(TypedDict):
    """Something a work stage can hand over, such as a pull request or a plan."""
    id: str                               # a slug, unique in the project
    name: str
    form: str                             # an ArtifactForm
    entity_type: Optional[str]            # with form `entity`: the entity type it must be; None for any


@register_entity()
class Project(Entity):
    """Holds work items, their types and its shared boards. A grant on it reaches everything inside."""
    name: str = ''
    description: str = ''
    prefix: str = ''                      # what its items' numbers are written after: BILL-12
    horizons: list[Horizon] = []          # in board order, soonest first
    intake: Optional[str] = None          # the horizon new items land in until someone places them; None: the last
    artifacts: list[Artifact] = []

    def horizon_ids(self) -> list[str]:
        return [horizon['id'] for horizon in self.horizons]

    def artifact(self, artifact_id: Optional[str]) -> Optional[Artifact]:
        return next((artifact for artifact in self.artifacts if artifact['id'] == artifact_id), None)

    def label_of(self, item) -> str:
        """How people name one of its work items: BILL-12."""
        return f"{self.prefix}-{item.number}"
