"""Authorization policy for Stacks (STACKS_TDD.md, Policy). Kernel roles and
permissions only, so any container's ordinary roles reach into its stacks."""
from graphcore.public.auth.perms import Create, Delete, Read
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment
from graphcore.public.strategies import DeleteEntity

from stacks.entities import Comment, Document, Folder, Stack
from stacks.strategies import CreateComment, CreateDocument, CreateFolder, CreateStack, UpdateComment, UploadDocument


def configure(policy: AccessPolicy) -> None:
    create_inside = {CreateFolder: Create(), CreateDocument: Create(), UploadDocument: Create()}
    policy.define(Stack, shareable=True, can_contain=[Folder, Document], strategies=create_inside)
    policy.define(Folder, contained_by=[Stack, Folder], can_contain=[Folder, Document], strategies=create_inside)
    policy.define(
        Document, shareable=True, contained_by=[Stack, Folder], can_contain=[Comment],
        strategies={CreateComment: Read()},
    )
    policy.define(
        Comment, create=Read(), contained_by=[Document, Comment], can_contain=[Comment],
        other_strategies=False,
        strategies={CreateComment: Read(), UpdateComment: Read(), DeleteEntity: Delete()},
    )
    policy.extend(Deployment, strategies={CreateStack: Create()})
