from graphcore.public.entities import Deployment
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from notes.entities.note import Note

TITLE = {"type": "string", "minLength": 1, "maxLength": 255}
BODY = {"type": "string", "maxLength": 20000}


@register_strategy(Deployment)
class CreateNote(Strategy):
    strategy_description = "Creates a note owned by the caller"
    param_schema = {"type": "object", "properties": {"title": TITLE, "body": BODY}, "required": ["title"], "additionalProperties": False}

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        note = self.session.create(Note, title=given['title'].strip(), body=given.get('body', ''), parent_id=None)
        note = await self.save_entity(note)
        self.strategy_request.ret_val['note_id'] = note.entity_id
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=None, param_config=fields)


@register_strategy(Note)
class UpdateNote(Strategy):
    strategy_description = "Sets a note's title or body"
    param_schema = {"type": "object", "properties": {"title": TITLE, "body": BODY}, "additionalProperties": False}

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        if 'title' in given:
            self.entity.title = given['title'].strip()
        if 'body' in given:
            self.entity.body = given['body']
        self.entity = await self.save_entity(self.entity)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)
