"""A person's own settings for Tracks (TRACKS_TDD.md, Agents on work items)."""
from typing import Optional

from graphcore.public.entities import Entity, register_entity


@register_entity()
class TracksSettings(Entity):
    """Top-level, owned by its person, read by no one else."""
    person: str = ''                      # whose they are: the creator
    default_agent: Optional[str] = None   # the agent Tracks starts on their items when no item names one
