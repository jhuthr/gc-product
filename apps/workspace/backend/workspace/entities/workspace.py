from typing import Optional

from graphcore.public.entities import Entity, register_entity


@register_entity()
class Workspace(Entity):
    """A person's canvas. `apps` is the addresses of the catalog entries it
    shows, in icon order; None shows every app of the home connection.
    `agent_mirror` offers, in every window, what an agent reads at its page."""
    name: str = ''
    apps: Optional[list[str]] = None
    shortcuts: list[dict] = []
    focused_window_id: Optional[str] = None
    agent_mirror: bool = False


@register_entity()
class Window(Entity):
    """One framed page on a canvas: the deployment it is on (`backend_id`), the path there, and
    where it sits."""
    backend_id: str = ''
    path: str = '/'
    title: str = ''
    x: float = 0.0
    y: float = 0.0
    width: float = 960.0
    height: float = 640.0
    z: int = 0
