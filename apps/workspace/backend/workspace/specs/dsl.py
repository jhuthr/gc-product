import json

from graphcore.public.live_testing import Actor, Dsl, HttpError, strategy

WINDOW = 'workspace.Window'


def address_of(entity_id: str) -> str:
    return '/e/' + entity_id.removeprefix('gc://')


class Person(Actor):
    async def creates_a_workspace(self, name: str) -> str:
        outcome = await self.execute_one(strategy('CreateWorkspace', name=name))
        assert outcome['status'] == 'succeeded', outcome
        workspace = outcome['ret_val']['workspace_id']
        self.dsl.cleanup(lambda: self.execute_one(strategy('DeleteEntity', workspace)))
        return workspace

    async def own_page(self) -> str:
        """The address of this person's own entity: a place every person can open."""
        return address_of(await self.entity_id())

    async def opens_a_window(self, workspace: str, address: str, **geometry) -> str:
        outcome = await self.execute_one(strategy('OpenWindow', workspace, address=address, **geometry))
        assert outcome['status'] == 'succeeded', outcome
        return outcome['ret_val']['window_id']

    async def tries_to_open_a_window(self, workspace: str, address: str) -> dict:
        try:
            return await self.execute_one(strategy('OpenWindow', workspace, address=address))
        except HttpError as error:
            return {'status': 'refused', 'error': error.body}

    async def moves(self, window: str, **geometry) -> None:
        outcome = await self.execute_one(strategy('MoveWindow', window, **geometry))
        assert outcome['status'] == 'succeeded', outcome

    async def tries_to_send(self, window: str, address: str) -> dict:
        try:
            return await self.execute_one(strategy('NavigateWindow', window, address=address))
        except HttpError as error:
            return {'status': 'refused', 'error': error.body}

    async def closes(self, window: str) -> None:
        outcome = await self.execute_one(strategy('DeleteEntity', window))
        assert outcome['status'] == 'succeeded', outcome

    async def sets_the_agent_mirror(self, workspace: str, on: bool) -> None:
        outcome = await self.execute_one(strategy('UpdateWorkspace', workspace, agent_mirror=on))
        assert outcome['status'] == 'succeeded', outcome

    async def windows_of(self, workspace: str) -> list[dict]:
        return await self.find(WINDOW, parent_id=workspace)

    async def can_read(self, entity_id: str) -> bool:
        try:
            entity = await self.get(entity_id)
        except HttpError:
            return False
        return not entity.get('forbidden') and not entity.get('deleted')

    async def agent_opens(self, at: str) -> str:
        """What an agent connected over MCP as this person reads at `at`."""
        result = await self.mcp_tool('open', at=at)
        assert not result.get('isError'), result
        return result['content'][0]['text']

    async def agent_calls(self, at: str, tool: str, **params) -> dict:
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        assert not result.get('isError'), result
        return json.loads(result['content'][0]['text'])


class WorkspaceDsl(Dsl):
    actor_class = Person
