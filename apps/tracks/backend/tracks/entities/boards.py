"""Boards: named filters over a project's work (TRACKS_TDD.md, Boards)."""
from enum import StrEnum
from typing import ClassVar, Optional

from graphcore.public.entities import Entity, register_entity


class ShownAs(StrEnum):
    BOARD = 'board'                       # a lane per horizon
    LIST = 'list'                         # one list, the item picked open beside it


@register_entity()
class BoardView(Entity):
    """A board. One inside the project is everyone's; one with no parent is its owner's alone, and goes when
    the project does."""
    dependent_on: ClassVar[tuple] = ('project',)
    project: Optional[str] = None         # the project it shows; set on every board
    name: str = ''
    filter: dict = {}                     # types, scope, owners, agents, labels, states: see strategies/boards.py
    show_count: bool = False              # its tab shows how many open items match
    shown_as: ShownAs = ShownAs.BOARD
