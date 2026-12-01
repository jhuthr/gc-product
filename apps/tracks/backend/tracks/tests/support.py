from graphcore.public.errors import Forbidden, InvalidRequest, NotFound
from graphcore.public.persistence import EntityFilter, Equal
from graphcore.public.strategies import CreateGrant, DeleteEntity, ReorderChild, ReparentChild
from graphcore.public.testing import GraphCoreTestCase

from tracks.entities import ArtifactType, BuiltinSet, Status, WorkItemType
from tracks.manifests import BUILTINS_KEY
from tracks.strategies import (
    AddComment, AttachArtifact, CreateArtifactType, CreateBoard, CreateProject, CreateStatus, CreateWorkItem,
    CreateWorkItemType, DecideReview, MoveWorkItem, RequestReview, UpdateWorkItem,
)

REFUSED = (Forbidden, NotFound, InvalidRequest)
PR = 'https://example.com/acme/app/pull/42'
# Well formed, of another deployment, which no test reaches: reading it fails as an outage would.
REMOTE = 'gc://zzzzzzzzzz/abcdefghjkmn'


class TracksTestCase(GraphCoreTestCase):
    async def run_as(self, principal, strategy, target=None, **fields):
        return (await self.run_strategy(principal, strategy.request_constructor(target, **fields))).ret_val

    async def project(self, principal, name='Tracks', target=None, **fields) -> str:
        return (await self.run_as(principal, CreateProject, target, name=name, **fields))['project_id']

    async def item(self, principal, parent_id, title='Review inbox', type='epic', **fields) -> str:
        return (await self.run_as(principal, CreateWorkItem, parent_id, title=title, type=type, **fields))['work_item_id']

    async def update(self, principal, item_id, **fields) -> int:
        return (await self.run_as(principal, UpdateWorkItem, item_id, **fields))['version']

    async def board(self, principal, project_id, name='Delivery', **fields) -> str:
        return (await self.run_as(principal, CreateBoard, project_id, name=name, **fields))['board_id']

    async def work_item_type(self, principal, project_id, slug='spike', name='Spike', level=3, **fields) -> str:
        return (await self.run_as(principal, CreateWorkItemType, project_id, slug=slug, name=name, level=level, **fields))['type_id']

    async def artifact_type(self, principal, project_id, slug='research', name='Research', **fields) -> str:
        return (await self.run_as(principal, CreateArtifactType, project_id, slug=slug, name=name, **fields))['type_id']

    async def status(self, principal, project_id, slug='in_qa', name='In QA') -> str:
        return (await self.run_as(principal, CreateStatus, project_id, slug=slug, name=name))['status_id']

    async def artifact(self, principal, item_id, type='pr', links=(PR,), title='Inbox PR', **fields) -> str:
        if title is not None:
            fields['title'] = title
        return (await self.run_as(principal, AttachArtifact, item_id, type=type, links=list(links), **fields))['artifact_id']

    async def request_review(self, principal, artifact_id, **fields) -> str:
        return (await self.run_as(principal, RequestReview, artifact_id, **fields))['review_id']

    async def decide(self, principal, review_id, decision='approved', **fields) -> str:
        return (await self.run_as(principal, DecideReview, review_id, decision=decision, **fields))['decision']

    async def comment(self, principal, target_id, body='Should the list group by project?') -> str:
        return (await self.run_as(principal, AddComment, target_id, body=body))['comment_id']

    async def move(self, principal, item_id, parent_id):
        return await self.run_as(principal, MoveWorkItem, item_id, parent_id=parent_id)

    async def reparent(self, principal, entity_id, parent_id):
        """The kernel's move, which artifacts and projects keep."""
        return await self.run_strategy(principal, ReparentChild.request_constructor(entity_id, parent_id))

    async def delete(self, principal, entity_id):
        return await self.run_strategy(principal, DeleteEntity.request_constructor(entity_id))

    async def listed(self, principal, cls, **filter_fields) -> list:
        page = await self.api.list_entities(
            principal, EntityFilter(type_ids=frozenset({cls.get_entity_type_id()}), **filter_fields), limit=100)
        return page.entities

    async def builtins(self, principal):
        """The built-in set and what it holds, by kind."""
        (builtin,) = await self.listed(principal, BuiltinSet, where=Equal('key', BUILTINS_KEY))
        held = {cls: await self.listed(principal, cls, parent_id=builtin.entity_id)
                for cls in (WorkItemType, ArtifactType, Status)}
        return builtin, held

    async def gone(self, principal, entity_id) -> bool:
        return type(await self.get_entity(principal, entity_id)).__name__ == 'Tombstone'

    async def team(self):
        """Andrew's project with Carl as editor and Dana as viewer."""
        andrew, carl, dana = [await self.create_user(name) for name in ('andrew', 'carl', 'dana')]
        project_id = await self.project(andrew)
        await self.grant(andrew, project_id, carl, 'editor')
        await self.grant(andrew, project_id, dana, 'viewer')
        return andrew, carl, dana, project_id

    async def story(self):
        """Andrew's project with an epic, a feature in it and a story in that."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        epic_id = await self.item(andrew, project_id)
        feature_id = await self.item(andrew, epic_id, 'Inbox view', 'feature')
        story_id = await self.item(andrew, feature_id, 'Needs my review list', 'story')
        return andrew, project_id, epic_id, feature_id, story_id
