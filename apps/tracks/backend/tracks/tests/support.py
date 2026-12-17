from datetime import datetime, timedelta, timezone

from graphcore.public.errors import Forbidden, InvalidRequest, NotFound
from graphcore.public.persistence import EntityFilter
from graphcore.public.strategies import DeleteEntity, ReparentChild
from graphcore.public.testing import GraphCoreTestCase

from tracks.entities import StageRun, WorkItem, WorkItemType
from tracks.strategies import (
    AddComment, CompleteWorkItem, CreateBoardView, CreateProject, CreateWorkItem, CreateWorkItemType, DecideStage,
    DeleteWorkItemType, MoveToStage, PlaceWorkItem, ReopenWorkItem, SetArtifacts, SetHorizons, StartWorkItem, SubmitStage,
    UpdateBoardView, UpdateWorkItem, UpdateWorkItemType,
)

REFUSED = (Forbidden, NotFound, InvalidRequest)
PR = 'https://example.com/acme/app/pull/42'
PLAN = '**Goal.** Prorate charges.\n\n1. Add a proration line.'
# Well formed, of another deployment, which no test reaches: reading it fails as an outage would.
REMOTE = 'gc://zzzzzzzzzz/abcdefghjkmn'


def from_now(**delta) -> str:
    """A moment that far from now (negative for the past), as a request gives it."""
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


class TracksTestCase(GraphCoreTestCase):
    async def run_as(self, principal, strategy, target=None, **fields):
        return (await self.run_strategy(principal, strategy.request_constructor(target, **fields))).ret_val

    async def project(self, principal, name='Billing', target=None, **fields) -> str:
        return (await self.run_as(principal, CreateProject, target, name=name, **fields))['project_id']

    async def item(self, principal, project_id, title='Render invoices as PDF', type='task', **fields) -> str:
        return (await self.run_as(principal, CreateWorkItem, project_id, title=title, type=type, **fields))['work_item_id']

    async def update(self, principal, item_id, **fields) -> dict:
        return await self.run_as(principal, UpdateWorkItem, item_id, **fields)

    async def place(self, principal, item_id, **fields) -> dict:
        return await self.run_as(principal, PlaceWorkItem, item_id, **fields)

    async def start(self, principal, item_id, **fields) -> dict:
        return await self.run_as(principal, StartWorkItem, item_id, **fields)

    async def submit(self, principal, item_id, content=None) -> dict:
        """Hands over `content` for the work stage the item is in; nothing when it is left out."""
        fields = {} if content is None else {'content': content}
        return await self.run_as(principal, SubmitStage, item_id, **fields)

    async def move_to(self, principal, item_id, stage) -> dict:
        return await self.run_as(principal, MoveToStage, item_id, stage=stage)

    async def artifacts(self, principal, project_id, artifacts) -> list:
        return (await self.run_as(principal, SetArtifacts, project_id, artifacts=artifacts))['artifacts']

    async def decide(self, principal, item_id, decision='approved', **fields) -> dict:
        return await self.run_as(principal, DecideStage, item_id, decision=decision, **fields)

    async def complete(self, principal, item_id) -> dict:
        return await self.run_as(principal, CompleteWorkItem, item_id)

    async def reopen(self, principal, item_id) -> dict:
        return await self.run_as(principal, ReopenWorkItem, item_id)

    async def horizons(self, principal, project_id, horizons, **fields) -> list:
        return (await self.run_as(principal, SetHorizons, project_id, horizons=horizons, **fields))['horizons']

    async def work_item_type(self, principal, project_id, slug='experiment', name='Experiment', **fields) -> str:
        return (await self.run_as(principal, CreateWorkItemType, project_id, slug=slug, name=name, **fields))['type_id']

    async def update_type(self, principal, type_id, **fields):
        return await self.run_as(principal, UpdateWorkItemType, type_id, **fields)

    async def delete_type(self, principal, type_id):
        return await self.run_as(principal, DeleteWorkItemType, type_id)

    async def update_view(self, principal, view_id, **fields):
        return await self.run_as(principal, UpdateBoardView, view_id, **fields)

    async def reparent(self, principal, entity_id, parent_id):
        return await self.run_strategy(principal, ReparentChild.request_constructor(entity_id, parent_id))

    async def progress(self, principal, item_id) -> tuple:
        """How far along an item is: its stage and whether it is done."""
        item = await self.get(principal, item_id)
        return item.stage, item.done_at is not None

    async def view(self, principal, project_id, name='Bugs', **fields) -> str:
        return (await self.run_as(principal, CreateBoardView, project_id, name=name, **fields))['view_id']

    async def comment(self, principal, target_id, body='Should downgrades credit?') -> str:
        return (await self.run_as(principal, AddComment, target_id, body=body))['comment_id']

    async def delete(self, principal, entity_id):
        return await self.run_strategy(principal, DeleteEntity.request_constructor(entity_id))

    async def listed(self, principal, cls, **filter_fields) -> list:
        page = await self.api.list_entities(
            principal, EntityFilter(type_ids=frozenset({cls.get_entity_type_id()}), **filter_fields), limit=100)
        return page.entities

    async def get(self, principal, entity_id):
        return await self.get_entity(principal, entity_id)

    async def types(self, principal, project_id) -> dict:
        return {t.slug: t for t in await self.listed(principal, WorkItemType, parent_id=project_id)}

    async def runs(self, principal, item_id) -> list:
        """An item's stage runs, oldest first."""
        return sorted(await self.listed(principal, StageRun, parent_id=item_id), key=lambda run: run.sibling_position)

    async def order(self, principal, project_id, horizon) -> list:
        """The titles in a horizon, top to bottom."""
        project = await self.get(principal, project_id)
        items = {item.entity_id: item for item in await self.listed(principal, WorkItem, parent_id=project_id)}
        return [items[child].title for child in project.children_ids if child in items and items[child].horizon == horizon]

    async def gone(self, principal, entity_id) -> bool:
        return type(await self.get_entity(principal, entity_id)).__name__ == 'Tombstone'

    async def team(self):
        """Andrew's project with Carl as editor and Dana as viewer."""
        andrew, carl, dana = [await self.create_user(name) for name in ('andrew', 'carl', 'dana')]
        project_id = await self.project(andrew)
        await self.grant(andrew, project_id, carl, 'editor')
        await self.grant(andrew, project_id, dana, 'viewer')
        return andrew, carl, dana, project_id

    async def with_agent(self):
        """Andrew's project and an agent: any entity he can read stands for one."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        agent_id = await self.project(andrew, 'Atlas')
        return andrew, project_id, agent_id

    async def code_task(self, title='Prorate upgrades', **fields):
        """Andrew's project with an agent, and a code task of his that has started: it is in Plan."""
        andrew, project_id, agent_id = await self.with_agent()
        item_id = await self.item(andrew, project_id, title, 'code', horizon='now', agent=agent_id, **fields)
        return andrew, project_id, agent_id, item_id

    async def in_plan_review(self, title='Prorate upgrades', **fields):
        """A started code task whose plan is handed over: it is in Plan review, waiting for Andrew."""
        andrew, project_id, agent_id, item_id = await self.code_task(title, **fields)
        await self.submit(andrew, item_id, PLAN)
        return andrew, project_id, agent_id, item_id
