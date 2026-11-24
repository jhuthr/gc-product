"""Authorization policy for Diagrams (DIAGRAMS_TDD.md, Policy). Kernel roles and permissions only."""
from graphcore.public.auth.perms import Create, Read
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment

from diagrams.entities import Diagram
from diagrams.strategies import CreateDiagram, ReadDiagram


def configure(policy: AccessPolicy) -> None:
    policy.define(Diagram, shareable=True, can_contain=[], strategies={ReadDiagram: Read()})
    policy.extend(Deployment, strategies={CreateDiagram: Create()})
