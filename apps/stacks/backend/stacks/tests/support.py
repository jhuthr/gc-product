from graphcore.public.persistence import EntityFilter
from graphcore.public.testing import GraphCoreTestCase

from stacks.entities import Folder
from stacks.strategies import (
    CreateComment, CreateDocument, CreateFolder, CreateStack, MoveDocument, MoveFolder, UpdateDocument,
)

EXPENSES = (
    "# Expenses\n\nTravel expenses are reimbursed within 30 days of submission.\n\n"
    "## Travel\n\nBook through the portal.\n"
)


class StacksTestCase(GraphCoreTestCase):
    async def create_stack(self, principal, name='Handbook', target=None, **fields) -> str:
        done = await self.run_strategy(principal, CreateStack.request_constructor(target, name=name, **fields))
        return done.ret_val['stack_id']

    async def create_folder(self, principal, parent_id, name='Policies') -> str:
        done = await self.run_strategy(principal, CreateFolder.request_constructor(parent_id, name=name))
        return done.ret_val['folder_id']

    async def create_document(self, principal, parent_id, title='Expenses', body=EXPENSES) -> str:
        done = await self.run_strategy(principal, CreateDocument.request_constructor(parent_id, title=title, body=body))
        return done.ret_val['document_id']

    async def comment(self, principal, target_id, body='Calendar or business days?', **fields) -> str:
        done = await self.run_strategy(principal, CreateComment.request_constructor(target_id, body=body, **fields))
        return done.ret_val['comment_id']

    async def update_document(self, principal, document_id, **fields) -> int:
        done = await self.run_strategy(principal, UpdateDocument.request_constructor(document_id, **fields))
        return done.ret_val['version']

    async def listed(self, principal, **filter_fields) -> list:
        page = await self.api.list_entities(principal, EntityFilter(**filter_fields), limit=100)
        return page.entities

    async def handbook(self):
        """Alice's stack with a folder and a document in it."""
        alice = await self.create_user('alice')
        stack_id = await self.create_stack(alice)
        folder_id = await self.create_folder(alice, stack_id)
        document_id = await self.create_document(alice, folder_id)
        return alice, stack_id, folder_id, document_id

    async def move(self, principal, entry_id, parent_id) -> None:
        entry = await self.get_entity(principal, entry_id)
        strategy = MoveFolder if isinstance(entry, Folder) else MoveDocument
        await self.run_strategy(principal, strategy.request_constructor(entry_id, parent_id=parent_id))
