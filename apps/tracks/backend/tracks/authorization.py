"""Tracks' policy (TRACKS_TDD.md, Policy). Kernel roles and permissions only, so a container's roles reach
the projects it holds. Every allowlist is closed: each Tracks entity is created and changed only by the
Tracks strategy that enforces its rules.

Two things differ from a plain reading of the kernel defaults. A project is deleted only by someone who
manages access to it, so an editor cannot delete the whole project. A review stage is decided with
`DecideStage`, which needs `Write` and then refuses anyone but the item's owner. `StartAgent` likewise
needs `Write` and refuses anyone but the owner."""
from graphcore.public.auth.perms import Create, Delete, ManageAccess, Read, Write
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment
from graphcore.public.strategies import CreateGrant, CreateInvite, DeleteEntity, ReorderChild, ReparentChild

from agents.entities.conversation import Conversation
from sandbox.entities import Sandbox
from sandbox.strategies.sandboxes import CreateSandbox
from tracks.entities import BoardView, Catalog, Comment, Project, StageRun, TracksSettings, WorkItem, WorkItemType
from tracks.strategies import (
    AddComment, AttachToItem, CompleteWorkItem, CreateBoardView, CreateProject, CreateWorkItem, CreateWorkItemType, DecideStage,
    DeleteWorkItemType, EditComment, MoveToStage, PlaceWorkItem, ReopenWorkItem, SetDefaultAgent, SetArtifacts,
    SetHorizons, SetLink, StartAgent, StartWorkItem, SubmitStage, UpdateBoardView, UpdateProject, UpdateWorkItem,
    UpdateWorkItemType,
)


def configure(policy: AccessPolicy) -> None:
    policy.define(Project, shareable=True, delete=ManageAccess(),
                  can_contain=[WorkItem, WorkItemType, BoardView],
                  other_strategies=False,
                  strategies={CreateProject: Create(), UpdateProject: Write(), SetHorizons: Write(),
                              SetArtifacts: Write(),
                              CreateWorkItem: Create(), CreateWorkItemType: Create(), CreateBoardView: Create(),
                              ReparentChild: Write(), DeleteEntity: ManageAccess(),
                              CreateGrant: ManageAccess(), CreateInvite: ManageAccess()})
    # The type catalog is declared by Tracks' manifest and written only by migrate: no strategy changes it.
    # Its built-in types are read by everyone, and copied into a project with CreateWorkItemType's `from`.
    policy.define(Catalog, shareable=True, can_contain=[WorkItemType], other_strategies=False, strategies={})
    policy.define(WorkItemType, contained_by=[Project, Catalog], can_contain=[],
                  other_strategies=False,
                  strategies={CreateProject: Create(), CreateWorkItemType: Create(),
                              UpdateWorkItemType: Write(), SetHorizons: Write(),
                              ReorderChild: Write(), DeleteWorkItemType: Delete()})
    # An item keeps its conversations (the agents app's) and its sandbox inside it, so they have its access.
    # Making a sandbox in it also needs the sandbox app's own permission to create one. Anything that lives
    # elsewhere (a document, a diagram) is only linked (SetLink) and keeps its own access.
    policy.define(WorkItem, contained_by=[Project], can_contain=[StageRun, Comment, Conversation, Sandbox],
                  other_strategies=False,
                  strategies={CreateWorkItem: Create(), UpdateWorkItem: Write(), PlaceWorkItem: Write(),
                              StartWorkItem: Write(), SubmitStage: Write(), DecideStage: Write(),
                              MoveToStage: Write(), StartAgent: Write(), AttachToItem: Write(), SetLink: Write(),
                              CreateSandbox: Create(),
                              CompleteWorkItem: Write(), ReopenWorkItem: Write(), SetHorizons: Write(),
                              AddComment: Read(), ReorderChild: Write(), DeleteEntity: Delete()})
    policy.define(StageRun, contained_by=[WorkItem], can_contain=[],
                  other_strategies=False,
                  strategies={strategy: Write() for strategy in (
                      CreateWorkItem, UpdateWorkItem, PlaceWorkItem, StartWorkItem, SubmitStage, DecideStage,
                      MoveToStage, CompleteWorkItem)})
    policy.define(BoardView, can_contain=[],
                  other_strategies=False,
                  strategies={CreateProject: Create(), CreateBoardView: Create(), UpdateBoardView: Write(),
                              DeleteWorkItemType: Write(), ReorderChild: Write(), DeleteEntity: Delete()})
    policy.define(Comment, create=Read(), contained_by=[WorkItem, Comment],
                  can_contain=[Comment],
                  other_strategies=False,
                  strategies={AddComment: Read(), EditComment: Read(),
                              DeleteEntity: Delete()})
    # A person's own settings: top-level, theirs alone, changed only by SetDefaultAgent.
    policy.define(TracksSettings, shareable=False, can_contain=[], other_strategies=False,
                  strategies={SetDefaultAgent: Create(), DeleteEntity: Delete()})
    # A personal board has no parent, so creating one is checked against the deployment as well.
    policy.extend(Deployment, strategies={CreateProject: Create(), CreateBoardView: Create(),
                                          SetDefaultAgent: Create()})
