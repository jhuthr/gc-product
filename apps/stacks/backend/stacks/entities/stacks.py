from typing import Optional

from graphcore.public.entities import Entity, register_entity


@register_entity()
class Stack(Entity):
    """A named collection of folders and documents. A grant on it reaches everything inside."""
    name: str = ''
    description: str = ''


@register_entity()
class Folder(Entity):
    """A grouping inside a stack or another folder. It has its stack's access."""
    name: str = ''


@register_entity()
class Document(Entity):
    """A title and a Markdown body."""
    title: str = ''
    body: str = ''


@register_entity()
class Comment(Entity):
    """A thread when its parent is a document, a reply when its parent is a thread.
    Only threads carry `anchor` and `resolved`."""
    body: str = ''
    anchor: Optional[dict] = None
    resolved: Optional[bool] = None
