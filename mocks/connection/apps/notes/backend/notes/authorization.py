"""Authorization policy for the notes app: notes are their owner's, by the kernel's defaults."""
from graphcore.public.auth.perms import Create
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment

from notes.strategies import CreateNote


def configure(policy: AccessPolicy) -> None:
    policy.extend(Deployment, strategies={CreateNote: Create()})
