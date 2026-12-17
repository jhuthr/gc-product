"""Tracks' entity model (TRACKS_TDD.md, Entity model).

    Project ─┬─ WorkItemType          a kind of item and its stages
             ├─ BoardView             a shared board (a personal one has no parent)
             └─ WorkItem ─┬─ StageRun        one time in one stage
                          ├─ Comment ── Comment   a thread and its replies
                          └─ Conversation, Sandbox (other apps', made for the work)
    TracksSettings                    a person's own, top-level
    Catalog ── WorkItemType           the built-in types, which a project adds copies of
"""
from tracks.entities.boards import BoardView, ShownAs
from tracks.entities.catalog import Catalog
from tracks.entities.comments import Comment
from tracks.entities.projects import Artifact, ArtifactForm, Horizon, Project
from tracks.entities.settings import TracksSettings
from tracks.entities.item_types import (
    ATTACHABLE, SECTIONS, TAB_KINDS, Doer, Layout, Stage, StageKind, Tab, TypeColor, WorkItemType,
)
from tracks.entities.work_items import Decision, StageRun, WorkItem

__all__ = [
    'ATTACHABLE', 'SECTIONS', 'TAB_KINDS', 'Artifact', 'ArtifactForm', 'BoardView', 'Catalog', 'Comment', 'Decision', 'Doer',
    'Horizon', 'Layout', 'Project', 'ShownAs', 'Stage', 'StageKind', 'StageRun', 'Tab', 'TracksSettings',
    'TypeColor', 'WorkItem', 'WorkItemType',
]
