"""Projects (TRACKS_TDD.md, Appendix E)."""
from typing import Optional

from graphcore.public.entities import Entity
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from tracks.entities import Project
from tracks.strategies._common import Targeted
from tracks.strategies._schema import NAME, TEXT, params, some_of


@register_strategy(Entity)
class CreateProject(Strategy):
    strategy_description = (
        "Creates a project: inside the target to share it with whoever can reach the target, or with no target "
        "as a personal project. It starts with the built-in types and statuses and nothing else."
    )
    param_schema = params({"name": NAME, "description": TEXT}, required=('name',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        project = self.session.create(Project)
        project.name = given['name'].strip()
        project.description = given.get('description') or ''
        if self.entity is not None:
            project.set_parent(self.entity.entity_id)
        project = await self.save_entity(project)
        self.strategy_request.ret_val['project_id'] = project.entity_id
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: Optional[str] = None, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Project)
class UpdateProject(Targeted):
    strategy_description = "Renames a project or changes its description"
    param_schema = some_of({"name": NAME, "description": TEXT})

    async def apply(self) -> tuple:
        if 'name' in self.given:
            self.entity.name = self.given['name'].strip()
        if 'description' in self.given:
            self.entity.description = self.given['description']
        return self.strategy_request, self.entity
