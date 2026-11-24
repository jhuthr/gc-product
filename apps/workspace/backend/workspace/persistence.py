from workspace.entities.workspace import Window, Workspace
from workspace.models import WindowModel, WorkspaceModel


def configure(entities) -> None:
    entities.bind_storage(Workspace, WorkspaceModel)
    entities.bind_storage(Window, WindowModel)
