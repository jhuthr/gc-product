from typing import Optional

from graphcore.agent_frontend import join_address
from graphcore.public.entities import Deployment
from graphcore.public.errors import InvalidRequest
from graphcore.public.persistence import EntityFilter
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from workspace import conf
from workspace.addresses import backend_of, checked, frameable
from workspace.entities.workspace import Window, Workspace
from workspace.strategies._schema import ADDRESS, COORDINATE, SIZE, params

GAP = 40.0

SHORTCUT = {
    "type": "object",
    "properties": {"label": {"type": "string", "minLength": 1, "maxLength": 255}, "address": ADDRESS},
    "required": ["label", "address"], "additionalProperties": False,
}
APPS = {
    "type": ["array", "null"], "items": ADDRESS, "maxItems": 200,
    "description": "Addresses of the catalog entries to show, in icon order; null shows every app of this deployment",
}


async def windows_of(session, workspace_id: str) -> list[Window]:
    found = await session.list_all(EntityFilter(
        parent_id=workspace_id, type_ids=frozenset({Window.get_entity_type_id()}),
    ))
    return [w for w in found if isinstance(w, Window)]


def _apps(given: Optional[list], own: str) -> Optional[list[str]]:
    return None if given is None else list(dict.fromkeys(checked(a, own) for a in given))


def _shortcuts(given: list, own: str) -> list[dict]:
    return [{'label': s['label'].strip(), 'address': checked(s['address'], own)} for s in given]


@register_strategy(Deployment)
class CreateWorkspace(Strategy):
    strategy_description = "Creates a workspace owned by the caller, showing the deployment's default apps"
    param_schema = params({"name": {"type": "string", "minLength": 1, "maxLength": 255}, "apps": APPS}, required=('name',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        own = backend_of(self.strategy_request.entity_id)
        apps = given['apps'] if 'apps' in given else conf.default_apps()
        workspace = self.session.create(Workspace, name=given['name'].strip(), parent_id=None)
        workspace.apps = _apps(apps, own)
        workspace = await self.save_entity(workspace)
        self.strategy_request.ret_val['workspace_id'] = workspace.entity_id
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=None, param_config=fields)


@register_strategy(Workspace)
class UpdateWorkspace(Strategy):
    strategy_description = "Sets a workspace's name, the apps it shows, its shortcuts, or whether its windows offer the agent mirror"
    param_schema = params({
        "name": {"type": "string", "minLength": 1, "maxLength": 255},
        "apps": APPS,
        "shortcuts": {"type": "array", "items": SHORTCUT, "maxItems": 200},
        "agent_mirror": {
            "type": "boolean",
            "description": "Offer in every window a pane, opened from a strip on its edge, showing what an agent reads at its page",
        },
    })

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        own = backend_of(self.entity.entity_id)
        if 'name' in given:
            self.entity.name = given['name'].strip()
        if 'apps' in given:
            self.entity.apps = _apps(given['apps'], own)
        if 'shortcuts' in given:
            self.entity.shortcuts = _shortcuts(given['shortcuts'], own)
        if 'agent_mirror' in given:
            self.entity.agent_mirror = given['agent_mirror']
        self.entity = await self.save_entity(self.entity)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


def _on_top(windows: list[Window], but: Optional[str] = None) -> int:
    return max((w.z for w in windows if w.entity_id != but), default=0) + 1


@register_strategy(Workspace)
class OpenWindow(Strategy):
    strategy_description = "Opens a window on the workspace at an address and focuses it"
    param_schema = params({
        "address": {**ADDRESS, "description": "A route such as /agents, an entity id, or a /c/<backend id>/… address"},
        "title": {"type": "string", "maxLength": 255},
        "x": COORDINATE, "y": COORDINATE, "width": SIZE, "height": SIZE,
    }, required=('address',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        backend_id, path = await frameable(self.session, given['address'])
        windows = await windows_of(self.session, self.entity.entity_id)
        focused = next((w for w in windows if w.entity_id == self.entity.focused_window_id), None)
        window = self.session.create(Window, parent_id=self.entity.entity_id, backend_id=backend_id, path=path)
        window.title = given.get('title') or ''
        window.width = given.get('width', focused.width if focused else window.width)
        window.height = given.get('height', focused.height if focused else window.height)
        window.x = given.get('x', focused.x + focused.width + GAP if focused else 0.0)
        window.y = given.get('y', focused.y if focused else 0.0)
        window.z = _on_top(windows)
        window = await self.save_entity(window)
        self.entity.focused_window_id = window.entity_id
        self.entity = await self.save_entity(self.entity)
        self.strategy_request.ret_val.update({'window_id': window.entity_id, 'address': join_address(backend_id, path)})
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Window)
class MoveWindow(Strategy):
    strategy_description = "Sets where a window sits on the canvas and its size"
    param_schema = params({"x": COORDINATE, "y": COORDINATE, "width": SIZE, "height": SIZE})

    async def apply(self) -> tuple:
        for field, value in self.strategy_request.param_config.items():
            setattr(self.entity, field, float(value))
        self.entity = await self.save_entity(self.entity)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Window)
class NavigateWindow(Strategy):
    strategy_description = "Sends a window to an address, or records the page it is on"
    param_schema = params({"address": ADDRESS, "title": {"type": "string", "maxLength": 255}}, required=('address',))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        backend_id, path = await frameable(self.session, given['address'])
        self.entity.backend_id, self.entity.path = backend_id, path
        if 'title' in given:
            self.entity.title = given['title']
        self.entity = await self.save_entity(self.entity)
        self.strategy_request.ret_val['address'] = join_address(backend_id, path)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)


@register_strategy(Window)
class FocusWindow(Strategy):
    strategy_description = "Brings a window to the front and makes it the workspace's focused one"
    param_schema = params({})

    async def apply(self) -> tuple:
        workspace = await self.session.get(self.entity.parent_id)
        if not isinstance(workspace, Workspace):
            raise InvalidRequest(f"{self.entity.entity_id} is not on a workspace")
        windows = await windows_of(self.session, workspace.entity_id)
        if workspace.focused_window_id != self.entity.entity_id or any(
            w.z >= self.entity.z for w in windows if w.entity_id != self.entity.entity_id
        ):
            self.entity.z = _on_top(windows, but=self.entity.entity_id)
            self.entity = await self.save_entity(self.entity)
            workspace.focused_window_id = self.entity.entity_id
            await self.session.save(workspace)
        return self.strategy_request, self.entity

    @classmethod
    def request_constructor(cls, target_entity_id: str) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config={})
