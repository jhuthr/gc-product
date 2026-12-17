"""Comments on work items (TRACKS_TDD.md, Comments)."""
from datetime import datetime
from typing import ClassVar, Optional

from graphcore.public.entities import Entity, register_entity


@register_entity()
class Comment(Entity):
    """A thread when its parent is a work item, a reply when its parent is a thread. Only threads carry
    `resolved`."""
    display_field: ClassVar[str] = 'body'
    body: str = ''                        # Markdown
    resolved: Optional[bool] = None
    resolved_by: Optional[str] = None     # who last resolved the thread
    edited: bool = False
    posted_at: Optional[datetime] = None
