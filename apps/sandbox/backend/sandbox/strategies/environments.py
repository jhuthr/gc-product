from typing import Optional

from graphcore.public.entities import Entity
from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from sandbox import conf
from sandbox.entities.sandbox import Environment
from sandbox.strategies._schema import KEEP_SAVED_FOR, NAME, PORTS, SETUP, STOP_AFTER, image_schema, params, size_schema
from sandbox.strategies.sandboxes import _ports

# The settings a new sandbox takes from its environment, each left to the deployment's default when not set.
DEFAULTS = ('image', 'size', 'stop_after', 'keep_saved_for')


def _schema() -> dict:
    return {
        "name": NAME, "setup": SETUP,
        "image": image_schema("The image its sandboxes run; the deployment's default when not set"),
        "size": size_schema("The size its sandboxes are made; the deployment's default when not set"),
        "ports": PORTS, "stop_after": STOP_AFTER,
        "keep_saved_for": {**KEEP_SAVED_FOR, "maximum": conf.max_keep_saved_for()},
    }


def _set(environment: Environment, given: dict) -> None:
    """Set what a caller gave, each within the bounds a sandbox's own settings have."""
    if 'name' in given:
        environment.name = given['name'].strip()
    if 'setup' in given:
        environment.setup = given['setup']
    if 'ports' in given:
        environment.ports = _ports(given['ports'])
    for name in DEFAULTS:
        if name in given:
            setattr(environment, name, given[name])
    limit = conf.max_keep_saved_for()
    if environment.keep_saved_for is not None and environment.keep_saved_for > limit:
        raise InvalidRequest(f"Saved state is kept {limit} days at most here", maximum=limit)
    if environment.image is not None and environment.image not in conf.images():
        raise InvalidRequest(f"No image named {environment.image!r} is configured here")
    if environment.size is not None and environment.size not in conf.sizes():
        raise InvalidRequest(f"No size named {environment.size!r} is configured here")


@register_strategy(Entity)
class CreateEnvironment(Strategy):
    strategy_description = (
        "Saves an environment, inside the target or top-level, owned by the caller: an image and a size, the settings a "
        "sandbox starts with, and a setup script. CreateSandbox with `environment` makes a sandbox from it and "
        "runs the script once. Nothing runs until then"
    )

    @classmethod
    def get_request_schema(cls) -> dict:
        return params(_schema())

    async def apply(self) -> tuple:
        environment = self.session.create(
            Environment, parent_id=self.entity.entity_id if self.entity is not None else None)
        _set(environment, self.strategy_request.param_config)
        environment = await self.save_entity(environment)
        self.strategy_request.ret_val['environment_id'] = environment.entity_id
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: Optional[str] = None, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Environment)
class UpdateEnvironment(Strategy):
    strategy_description = (
        "Changes an environment's name, setup script, image, size or settings. Sandboxes already created from it "
        "are not changed and do not run the script again"
    )

    @classmethod
    def get_request_schema(cls) -> dict:
        schema = _schema()
        for name in DEFAULTS:
            # null puts the setting back to the deployment's default.
            schema[name] = {**schema[name], "type": [schema[name]["type"], "null"]}
            if "enum" in schema[name]:
                schema[name]["enum"] = [*schema[name]["enum"], None]
        return params(schema)

    async def apply(self) -> tuple:
        _set(self.entity, self.strategy_request.param_config)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)
