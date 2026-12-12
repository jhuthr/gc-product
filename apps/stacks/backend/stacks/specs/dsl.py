"""Stacks' vocabulary for spec tests: the only module that knows strategy
names, request shapes and type ids. Scenarios reach the app the way its
clients do: the HTTP API, the WebSocket and `/mcp`."""
import asyncio
import json
import urllib.request

from graphcore.public.live_testing import Actor, Dsl, HttpError, strategy

DOCUMENT = 'stacks.Document'


def succeeded(outcome: dict) -> dict:
    assert outcome['status'] == 'succeeded', outcome
    return outcome['ret_val']


class Person(Actor):
    async def attempts(self, request: dict) -> dict:
        """A strategy run's outcome, with `status: refused` when the API turns it away before it runs."""
        try:
            return await self.execute_one(request)
        except HttpError as error:
            return {'status': 'refused', 'error': error.body}

    # --- stacks, folders, documents ---------------------------------------

    async def creates_a_stack(self, name: str, inside: str = None) -> str:
        stack = succeeded(await self.execute_one(strategy('CreateStack', inside, name=name)))['stack_id']
        self.dsl.cleanup(lambda: self.attempts(strategy('DeleteEntity', stack)))
        return stack

    async def creates_a_folder(self, name: str, inside: str) -> str:
        return succeeded(await self.execute_one(strategy('CreateFolder', inside, name=name)))['folder_id']

    async def writes_a_document(self, title: str, inside: str, body: str = '') -> str:
        done = succeeded(await self.execute_one(strategy('CreateDocument', inside, title=title, body=body)))
        return done['document_id']

    async def moves(self, entity: str, into: str) -> None:
        succeeded(await self.execute_one(strategy('ReparentChild', entity, parent_id=into)))

    async def moves_into(self, entity: str, into: str, folder: bool = False) -> None:
        succeeded(await self.execute_one(strategy('MoveFolder' if folder else 'MoveDocument', entity, parent_id=into)))

    async def tries_to_move_folder(self, folder: str, into: str) -> dict:
        return await self.attempts(strategy('MoveFolder', folder, parent_id=into))

    async def deletes(self, entity: str) -> None:
        succeeded(await self.execute_one(strategy('DeleteEntity', entity)))

    async def shares(self, entity: str, with_: 'Person', as_: str = 'viewer') -> None:
        succeeded(await self.execute_one(strategy(
            'CreateGrant', entity, subject_id=await with_.entity_id(), role_name=as_)))

    # --- reading ----------------------------------------------------------

    async def can_read(self, entity: str) -> bool:
        try:
            found = await self.get(entity)
        except HttpError:
            return False
        return not found.get('forbidden') and not found.get('deleted')

    async def opens(self, document: str) -> dict:
        """The document as the web editor loads it: its fields and version."""
        return await self.get(document)

    async def documents_in(self, folder: str) -> list[str]:
        return [d['entity_id'] for d in await self.find(DOCUMENT, parent_id=folder)]

    # --- editing ----------------------------------------------------------

    async def saves(self, document: str, body: str, read_at: int) -> dict:
        """The web editor's save: the whole body, against the version it loaded."""
        return await self.attempts(strategy('UpdateDocument', document, body=body, base_version=read_at))

    async def patches(self, document: str, *edits: tuple) -> dict:
        return await self.attempts(strategy(
            'UpdateDocument', document, edits=[{'old': old, 'new': new} for old, new in edits]))

    # --- comments ---------------------------------------------------------

    async def comments_on(self, document: str, quote: str, body: str) -> str:
        return succeeded(await self.execute_one(strategy('CreateComment', document, body=body, quote=quote)))['comment_id']

    async def replies_to(self, comment: str, body: str) -> str:
        return succeeded(await self.execute_one(strategy('CreateComment', comment, body=body)))['comment_id']

    async def resolves(self, thread: str) -> None:
        succeeded(await self.execute_one(strategy('UpdateComment', thread, resolved=True)))

    # --- an agent acting for this person over MCP -------------------------

    async def agent_opens(self, at: str) -> str:
        result = await self.mcp_tool('open', at=at)
        assert not result.get('isError'), result
        return result['content'][0]['text']

    async def agent_calls(self, at: str, tool: str, **params) -> dict:
        """The call's JSON, or `{'refused': text}` when the agent is told no."""
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        text = result['content'][0]['text']
        if result.get('isError'):
            return {'refused': text}
        return json.loads(text)


def _post(url: str, token: str, payload: dict) -> dict:
    request = urllib.request.Request(url, data=json.dumps(payload).encode(), method='POST', headers={
        'Authorization': f'Bearer {token}', 'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=60) as reply:
        return json.loads(reply.read())


async def shell_uploads(how: dict, filename: str, body: str) -> dict:
    """What an agent's shell does with `upload_document`'s answer: read the file into the
    request and POST it with the token, so the file never passes through the conversation."""
    payload = json.loads(json.dumps(how['request']))
    payload['strategy']['param_config'] = {'filename': filename, 'body': body}
    reply = await asyncio.to_thread(_post, how['url'], how['token'], payload)
    [outcome] = reply['results']
    return outcome


class StacksDsl(Dsl):
    actor_class = Person
