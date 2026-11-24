"""Authorization policy for the workspace app (WORKSPACE_TDD.md, Policy):
workspaces are personal, and each type allows only the strategies listed."""
from graphcore.public.auth.perms import Create, Delete, Write
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment
from graphcore.public.strategies import DeleteEntity

from workspace.entities.workspace import Window, Workspace
from workspace.strategies.workspaces import (
    CreateWorkspace, FocusWindow, MoveWindow, NavigateWindow, OpenWindow, UpdateWorkspace,
)


def configure(policy: AccessPolicy) -> None:
    policy.define(
        Workspace, shareable=False, can_contain=[Window], other_strategies=False,
        strategies={
            UpdateWorkspace: Write(), OpenWindow: Create(), DeleteEntity: Delete(),
            # These write a workspace without targeting it: creating one, and focusing a window on it.
            CreateWorkspace: Create(), FocusWindow: Write(),
        },
    )
    policy.define(
        Window, contained_by=[Workspace], can_contain=[], other_strategies=False,
        strategies={
            MoveWindow: Write(), NavigateWindow: Write(), FocusWindow: Write(), DeleteEntity: Delete(),
            OpenWindow: Write(),
        },
    )
    policy.extend(Deployment, strategies={CreateWorkspace: Create()})
