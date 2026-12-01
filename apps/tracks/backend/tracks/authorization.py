"""Tracks' policy (TRACKS_TDD.md, Appendix D). Kernel roles and permissions only, so a container's
roles reach the projects it holds. Every allowlist is closed: each Tracks entity is created and changed
only by the Tracks strategy that enforces its rules.

Three things differ from a plain reading of the kernel defaults. A project is deleted only by someone who
manages access to it, so an editor cannot delete the whole project. A work item moves with `MoveWorkItem`,
not the kernel's `ReparentChild`, which would let an item be moved under its own descendant. The person a
review asks decides it with `DecideAsReviewer`, which needs only `Read`, so a viewer asked to review can
answer; everyone else decides with `DecideReview`, which needs `Write`."""
from graphcore.public.auth.perms import Create, Delete, ManageAccess, Read, Write
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment
from graphcore.public.strategies import CreateGrant, CreateInvite, DeleteEntity, ReorderChild, ReparentChild

from tracks.entities import (
    Artifact, ArtifactType, Board, BuiltinSet, Comment, Project, Review, Status, WorkItem, WorkItemType,
)
from tracks.strategies import (
    AttachArtifact, CreateArtifactType, CreateBoard, AddComment, CreateProject, CreateStatus, CreateWorkItem,
    CreateWorkItemType, DecideAsReviewer, DecideReview, DeleteStatus, DeleteType, MoveWorkItem, RequestReview, UpdateArtifact,
    UpdateArtifactType, UpdateBoard, EditComment, UpdateProject, UpdateStatus, UpdateWorkItem,
    UpdateWorkItemType,
)


def configure(policy: AccessPolicy) -> None:
    policy.define(Project, shareable=True, delete=ManageAccess(),
                  can_contain=[WorkItem, Board, WorkItemType, ArtifactType, Status],
                  other_strategies=False,
                  strategies={CreateProject: Create(), UpdateProject: Write(),
                              CreateWorkItem: Create(), CreateBoard: Create(),
                              CreateWorkItemType: Create(), CreateArtifactType: Create(),
                              CreateStatus: Create(),
                              ReparentChild: Write(), DeleteEntity: ManageAccess(),
                              CreateGrant: ManageAccess(), CreateInvite: ManageAccess()})
    policy.define(BuiltinSet, shareable=True, invitable=False,
                  can_contain=[WorkItemType, ArtifactType, Status],
                  other_strategies=False, strategies={})
    policy.define(WorkItemType, contained_by=[Project, BuiltinSet], can_contain=[],
                  other_strategies=False,
                  strategies={CreateWorkItemType: Create(), UpdateWorkItemType: Write(),
                              ReorderChild: Write(), DeleteType: Delete()})
    policy.define(ArtifactType, contained_by=[Project, BuiltinSet], can_contain=[],
                  other_strategies=False,
                  strategies={CreateArtifactType: Create(), UpdateArtifactType: Write(),
                              ReorderChild: Write(), DeleteType: Delete()})
    policy.define(Status, contained_by=[Project, BuiltinSet], can_contain=[],
                  other_strategies=False,
                  strategies={CreateStatus: Create(), UpdateStatus: Write(),
                              ReorderChild: Write(), DeleteStatus: Delete()})
    policy.define(WorkItem, contained_by=[Project, WorkItem],
                  can_contain=[WorkItem, Artifact, Comment],
                  other_strategies=False,
                  strategies={CreateWorkItem: Create(), UpdateWorkItem: Write(),
                              AttachArtifact: Create(), AddComment: Read(),
                              MoveWorkItem: Write(), ReorderChild: Write(),
                              DeleteEntity: Delete()})
    policy.define(Board, contained_by=[Project], can_contain=[],
                  other_strategies=False,
                  strategies={CreateBoard: Create(), UpdateBoard: Write(),
                              ReorderChild: Write(), DeleteEntity: Delete()})
    policy.define(Artifact, contained_by=[WorkItem], can_contain=[Review, Comment],
                  other_strategies=False,
                  strategies={AttachArtifact: Create(), UpdateArtifact: Write(),
                              RequestReview: Write(), AddComment: Read(),
                              ReparentChild: Write(), ReorderChild: Write(),
                              DeleteEntity: Delete()})
    policy.define(Review, contained_by=[Artifact], can_contain=[],
                  other_strategies=False,
                  strategies={RequestReview: Create(), DecideReview: Write(), DecideAsReviewer: Read()})
    policy.define(Comment, create=Read(), contained_by=[WorkItem, Artifact, Comment],
                  can_contain=[Comment],
                  other_strategies=False,
                  strategies={AddComment: Read(), EditComment: Read(),
                              DeleteEntity: Delete()})
    policy.extend(Deployment, strategies={CreateProject: Create()})
