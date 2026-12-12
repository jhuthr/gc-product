"""Authorization policy for Stacks (STACKS_TDD.md, Policy). Kernel roles and
permissions only, so any container's ordinary roles reach into its stacks."""
from graphcore.public.auth.perms import Create, Delete, Read, Write
from graphcore.public.auth.policy import AccessPolicy
from graphcore.public.entities import Deployment
from graphcore.public.strategies import DeleteEntity

from diagrams.entities import Diagram
from diagrams.strategies import CreateDiagram, UploadDiagram
from stacks.entities import Comment, Document, Folder, Stack
from stacks.strategies import (
    CreateComment, CreateDocument, CreateFolder, CreateStack, MoveDocument, MoveFolder, RenameFolder, UpdateComment,
    UploadDocument,
)


def configure(policy: AccessPolicy) -> None:
    # Diagrams live beside the documents that embed them, with the stack's access (DIAGRAMS_TDD.md).
    create_inside = {
        CreateFolder: Create(), CreateDocument: Create(), UploadDocument: Create(),
        CreateDiagram: Create(), UploadDiagram: Create(),
    }
    policy.define(Stack, shareable=True, can_contain=[Folder, Document, Diagram], strategies=create_inside)
    # A folder moves only with `MoveFolder`, not the kernel's `ReparentChild`, which would let it be moved into
    # its own descendant and cut it off from its stack.
    policy.define(
        Folder, contained_by=[Stack, Folder], can_contain=[Folder, Document, Diagram], other_strategies=False,
        strategies={**create_inside, RenameFolder: Write(), MoveFolder: Write(), DeleteEntity: Delete()},
    )
    policy.define(
        Document, shareable=True, contained_by=[Stack, Folder], can_contain=[Comment],
        strategies={CreateComment: Read(), MoveDocument: Write()},
    )
    policy.define(
        Comment, create=Read(), contained_by=[Document, Comment], can_contain=[Comment],
        other_strategies=False,
        strategies={CreateComment: Read(), UpdateComment: Read(), DeleteEntity: Delete()},
    )
    policy.extend(Deployment, strategies={CreateStack: Create()})
