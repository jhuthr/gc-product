"""Authorization policy for the sandbox app (docs/SANDBOX_TDD.md, Policy).

Creating a sandbox needs a permission of its own on the deployment, wherever
the sandbox is placed: a machine costs money, and being able to edit a
container is not permission to spend it."""
from dataclasses import dataclass
from typing import ClassVar

from graphcore.public.auth.perms import Create, CreatePermission, Delete, ManageAccess, Read, Write
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.auth.roles import Role
from graphcore.public.entities import Deployment
from graphcore.public.strategies import CreateGrant, CreateInvite, DeleteEntity

from sandbox.entities.sandbox import Environment, Run, Sandbox, Secret
from sandbox.strategies.coding_agents import (
    InterruptCodingSession, ListCodingSessions, ReadCodingSession, SendToCodingSession, StartCodingSession,
    WaitForCodingSession,
)
from sandbox.strategies.commands import ReadLog, ReleaseHold, RunCommand
from sandbox.strategies.environments import CreateEnvironment, UpdateEnvironment
from sandbox.strategies.sandboxes import (
    CreateSandbox, Heartbeat, ListOptions, Observe, Start, Stop, UpdateSandbox,
)
from sandbox.strategies.secrets import SetSecret


@dataclass(frozen=True)
class CreateSandboxes(CreatePermission):
    description: ClassVar[str] = "Create sandboxes"


CREATOR = Role(
    'sandbox.creator', perms=frozenset({CreateSandboxes()}), description="Can create sandboxes, which cost money",
)


def configure(policy: AccessPolicy) -> None:
    policy.define(
        Sandbox, shareable=True, can_contain=[Run], other_strategies=False,
        # Checked on the deployment for every create, beside `Create` on the container.
        deployment_fields={'size': CreateSandboxes()},
        strategies={
            # Writes a sandbox without targeting it. The only way one is made.
            CreateSandbox: Create(),
            # A viewer's preview link wakes a stopped sandbox; everything else needs Write.
            Start: Read(),
            UpdateSandbox: Write(), Stop: Write(), Heartbeat: Write(), Observe: Write(), RunCommand: Write(),
            # A coding agent runs commands with the owner's secrets, and a session shows files and command
            # output: as private as a terminal. A viewer has nothing of a sandbox's sessions.
            ListCodingSessions: Write(), StartCodingSession: Write(), SendToCodingSession: Write(),
            WaitForCodingSession: Write(), InterruptCodingSession: Write(), ReadCodingSession: Write(),
            DeleteEntity: Delete(), CreateGrant: ManageAccess(), CreateInvite: ManageAccess(),
        },
    )
    policy.define(
        Run, contained_by=[Sandbox], can_contain=[], other_strategies=False,
        # A run's output is as private as a terminal: reading it needs Write, as opening one does.
        # The reconciler releases a hold as the run's owner, as it observes the run.
        strategies={
            RunCommand: Write(), Observe: Write(), ReleaseHold: Write(), ReadLog: Write(), DeleteEntity: Delete(),
        },
    )
    policy.define(
        Secret, shareable=False, can_contain=[], other_strategies=False,
        strategies={SetSecret: Write(), DeleteEntity: Delete()},
    )
    policy.define(
        # Text until a sandbox is created from it, so saving one needs no more than creating anything does.
        # Reading it is enough to create a sandbox from it: the script then runs as the creator, in theirs.
        Environment, shareable=True, can_contain=[], other_strategies=False,
        strategies={
            CreateEnvironment: Create(), UpdateEnvironment: Write(),
            DeleteEntity: Delete(), CreateGrant: ManageAccess(), CreateInvite: ManageAccess(),
        },
    )
    policy.extend(
        Deployment, roles=[CREATOR],
        strategies={
            CreateSandbox: CreateSandboxes(), CreateEnvironment: Create(), SetSecret: Create(), ListOptions: Read(),
        },
    )
