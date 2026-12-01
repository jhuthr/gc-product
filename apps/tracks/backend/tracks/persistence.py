from tracks.entities import (
    Artifact, ArtifactType, Board, BuiltinSet, Comment, Project, Review, Status, WorkItem, WorkItemType,
)
from tracks.models import (
    ArtifactModel, ArtifactTypeModel, BoardModel, BuiltinSetModel, TracksCommentModel, ProjectModel, ReviewModel,
    StatusModel, WorkItemModel, WorkItemTypeModel,
)


def configure(entities) -> None:
    entities.bind_storage(Project, ProjectModel)
    entities.bind_storage(BuiltinSet, BuiltinSetModel)
    entities.bind_storage(WorkItemType, WorkItemTypeModel)
    entities.bind_storage(ArtifactType, ArtifactTypeModel)
    entities.bind_storage(Status, StatusModel)
    entities.bind_storage(WorkItem, WorkItemModel)
    entities.bind_storage(Board, BoardModel)
    entities.bind_storage(Artifact, ArtifactModel)
    entities.bind_storage(Review, ReviewModel)
    entities.bind_storage(Comment, TracksCommentModel)
