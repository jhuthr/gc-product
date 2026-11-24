"""Diagrams' vocabulary for spec tests. Scenarios reach the app as its clients do:
HTTP, /mcp, and the render page's own request with a read token."""
import asyncio
import json
import urllib.error
import urllib.request

from graphcore.public.live_testing import Actor, Dsl, HttpError, strategy


def _post(url: str, token: str, payload: dict) -> tuple[int, dict]:
    request = urllib.request.Request(url, data=json.dumps(payload).encode(), method='POST', headers={
        'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'})
    try:
        with urllib.request.urlopen(request, timeout=60) as reply:
            return reply.status, json.loads(reply.read())
    except urllib.error.HTTPError as error:
        return error.code, {}


async def render_page_reads(how: dict, diagram: str, as_strategy: str = 'ReadDiagram', **params) -> tuple[int, dict]:
    """What the render page sends with `look`'s token: one strategy on the diagram, the token its only credential."""
    payload = {'await_response': True, 'strategy': [{'strategy_name': as_strategy, 'target_entity_id': diagram, 'param_config': params}]}
    return await asyncio.to_thread(_post, how['url'], how['token'], payload)


class Person(Actor):
    async def attempts(self, request: dict) -> dict:
        try:
            return await self.execute_one(request)
        except HttpError as error:
            return {'status': 'refused', 'error': error.body}

    async def agent_calls(self, at: str, tool: str, **params) -> dict:
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        text = result['content'][0]['text']
        return {'refused': text} if result.get('isError') else json.loads(text)

    async def agent_opens(self, at: str) -> str:
        result = await self.mcp_tool('open', at=at)
        assert not result.get('isError'), result
        return result['content'][0]['text']

    async def reads(self, diagram: str) -> dict:
        return await self.get(diagram)

    async def deletes_later(self, entity: str) -> None:
        self.dsl.cleanup(lambda: self.attempts(strategy('DeleteEntity', entity)))


class DiagramsDsl(Dsl):
    actor_class = Person
