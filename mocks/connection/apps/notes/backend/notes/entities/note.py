from graphcore.public.entities import Entity, register_entity


@register_entity()
class Note(Entity):
    title: str = ''
    body: str = ''
