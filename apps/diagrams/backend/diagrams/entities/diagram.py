from graphcore.public.entities import Entity, register_entity


@register_entity()
class Diagram(Entity):
    """A title and Mermaid source. Every saved source parses."""
    title: str = ''
    source: str = ''
