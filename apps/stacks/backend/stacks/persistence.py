from stacks.entities import Comment, Document, Folder, Stack
from stacks.models import CommentModel, DocumentModel, FolderModel, StackModel


def configure(entities) -> None:
    entities.bind_storage(Stack, StackModel)
    entities.bind_storage(Folder, FolderModel)
    entities.bind_storage(Document, DocumentModel)
    entities.bind_storage(Comment, CommentModel)
