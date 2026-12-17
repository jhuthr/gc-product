"""Tracks' strategies, by what they change (TRACKS_TDD.md, Strategies).

    projects.py     a project, its horizons and artifacts
    item_types.py   work item types: stages, attachments, layout
    work_items.py   a work item's fields, links and place
    stages.py       how far along an item is: start, hand over, decide, move, done, reopen
    agents.py       agents and attachments on an item; a person's default agent
    boards.py       boards
    comments.py     comment threads
"""
from tracks.strategies.agents import AttachToItem, SetDefaultAgent, StartAgent
from tracks.strategies.boards import CreateBoardView, UpdateBoardView
from tracks.strategies.comments import AddComment, EditComment
from tracks.strategies.item_types import CreateWorkItemType, DeleteWorkItemType, UpdateWorkItemType
from tracks.strategies.projects import CreateProject, SetArtifacts, SetHorizons, UpdateProject
from tracks.strategies.stages import (
    CompleteWorkItem, DecideStage, MoveToStage, ReopenWorkItem, StartWorkItem, SubmitStage,
)
from tracks.strategies.work_items import CreateWorkItem, PlaceWorkItem, SetLink, UpdateWorkItem

__all__ = [
    'AddComment', 'AttachToItem', 'CompleteWorkItem', 'CreateBoardView', 'CreateProject', 'CreateWorkItem',
    'CreateWorkItemType', 'DecideStage', 'DeleteWorkItemType', 'EditComment', 'MoveToStage', 'PlaceWorkItem',
    'ReopenWorkItem', 'SetArtifacts', 'SetDefaultAgent', 'SetHorizons', 'SetLink', 'StartAgent', 'StartWorkItem',
    'SubmitStage', 'UpdateBoardView', 'UpdateProject', 'UpdateWorkItem', 'UpdateWorkItemType',
]
