"""Work items and their stage runs (TRACKS_TDD.md, Work items, Stages)."""
from datetime import datetime
from enum import StrEnum
from typing import ClassVar, Optional

from graphcore.public.entities import Entity, register_entity

from tracks.entities.projects import ArtifactForm
from tracks.entities.item_types import Doer, Stage, StageKind


class Decision(StrEnum):
    APPROVED = 'approved'
    CHANGES_REQUESTED = 'changes_requested'


@register_entity()
class WorkItem(Entity):
    """One tracked thing. Every item sits directly in its project; the item above it is `parent_item`, and
    deleting that one deletes this."""
    dependent_on: ClassVar[tuple] = ('parent_item',)
    number: int = 0                       # unique in its project, never reused
    title: str = ''
    description: str = ''                 # Markdown
    type: str = ''                        # a work item type's slug
    parent_item: Optional[str] = None     # the work item above it
    horizon: str = ''                     # one of its project's horizon ids
    owned_by: str = ''                    # the person who answers for it and decides its reviews
    agent: Optional[str] = None           # the agent doing the work: an entity identifier
    labels: list[str] = []
    waits_for: list[str] = []             # work items it depends on; shown, never enforced on a start by hand
    start_in: Optional[str] = None        # the horizon it starts in by itself; None: started by hand
    not_before: Optional[datetime] = None  # it does not start by itself before this moment
    stage: Optional[str] = None           # the stage it is in: a stage id of its type; None before the first
    run: Optional[str] = None             # the StageRun of the stage it is in; None exactly when `stage` is
    # When one of the agent's stages begins by its owner's doing, Tracks asks the agent to do it: in the latest
    # conversation in the item, else a new one with the item's agent or the owner's default agent.
    continue_automatically: bool = True
    # Entities the item links to, by a key its type's `linked` tabs name: {'design_doc': 'gc://…'}. They stay
    # where they are; the kernel indexes each identifier in `reference_ids`, so they can be found from it.
    links: dict[str, str] = {}
    opened_at: Optional[datetime] = None
    done_at: Optional[datetime] = None    # set exactly while it is done

    def doer_of(self, stage: Stage) -> str:
        """Who a stage's work falls to: the item's agent when the stage is the agent's and the item has one,
        else its owner."""
        return self.agent if stage['doer'] == Doer.AGENT and self.agent else self.owned_by


@register_entity()
class StageRun(Entity):
    """One time its work item was in one stage: who it fell to, and what they handed over (a work stage) or
    decided (a review stage). What the stage was is copied in when the run begins, so a run reads the same
    after its type changes."""
    display_field: ClassVar[str] = 'stage_name'
    stage: str = ''                       # the stage's id in the item's type
    stage_name: str = ''
    kind: StageKind = StageKind.WORK
    attempt: int = 1                      # 1, then one more each time the item comes back to the stage
    doer: str = ''                        # who it fell to: a person's or an agent's identifier
    # The artifact the stage asks for: its id, name, form and, for an entity, the type asked for.
    hands_over: Optional[str] = None
    hands_over_name: str = ''
    form: Optional[ArtifactForm] = None
    entity_type: Optional[str] = None
    started_at: Optional[datetime] = None
    submitted_at: Optional[datetime] = None
    submitted_by: Optional[str] = None
    content: str = ''                     # what was handed over: text, Markdown, or an entity identifier, by `form`
    decision: Optional[Decision] = None   # a review stage's outcome; None until decided, and on a work stage
    decided_by: Optional[str] = None
    decided_at: Optional[datetime] = None
    note: str = ''                        # what should change: on the review that asked, and on the work run it began
