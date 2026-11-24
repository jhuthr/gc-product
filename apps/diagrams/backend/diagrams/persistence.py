from diagrams.entities import Diagram
from diagrams.models import DiagramModel


def configure(entities) -> None:
    entities.bind_storage(Diagram, DiagramModel)
