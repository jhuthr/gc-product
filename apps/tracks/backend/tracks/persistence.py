from tracks.entities import BoardView, Catalog, Comment, Project, StageRun, TracksSettings, WorkItem, WorkItemType
from tracks.models import (
    BoardViewModel, CatalogModel, ProjectModel, StageRunModel, TracksCommentModel, TracksSettingsModel, WorkItemModel,
    WorkItemTypeModel,
)


def configure(entities) -> None:
    entities.bind_storage(Project, ProjectModel)
    entities.bind_storage(WorkItemType, WorkItemTypeModel)
    entities.bind_storage(Catalog, CatalogModel)
    entities.bind_storage(WorkItem, WorkItemModel)
    entities.bind_storage(StageRun, StageRunModel)
    entities.bind_storage(BoardView, BoardViewModel)
    entities.bind_storage(Comment, TracksCommentModel)
    entities.bind_storage(TracksSettings, TracksSettingsModel)
