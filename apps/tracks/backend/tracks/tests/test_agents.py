"""Agents on work items: what starts an agent, as whom, and in which conversation; what an item starts with.
(TRACKS_TDD.md, Agents on work items.)"""
from agents.entities.conversation import Conversation
from agents.providers.fake import FakeProvider, says
from agents.strategies.agents import CreateAgent
from agents.tests.support import TurnTestCase, unsent
from graphcore.public.errors import Forbidden, InvalidRequest
from graphcore.public.persistence import EntityFilter
from sandbox.entities import Sandbox
from sandbox.tests.support import SandboxTestCase

from tracks.entities import TracksSettings, WorkItemType
from tracks.strategies import CreateWorkItemType, SetDefaultAgent, StartAgent
from tracks.tests.support import PLAN, PR, TracksTestCase

PLAN_BUILD = [
    {'name': 'Plan', 'kind': 'work', 'doer': 'agent', 'hands_over': 'document'},
    {'name': 'Plan review', 'kind': 'review'},
    {'name': 'Build', 'kind': 'work', 'doer': 'agent', 'hands_over': 'pull_request'},
    {'name': 'Code review', 'kind': 'review'},
]


class AgentsOnItemsTests(TracksTestCase, TurnTestCase, SandboxTestCase):
    async def team(self):
        """Ana owns the project and has a default agent; Ben edits it and has an agent of his own."""
        ana, ben = await self.create_user('ana'), await self.create_user('ben')
        project_id = await self.project(ana)
        await self.grant(ana, project_id, ben, 'editor')
        await self.run_as(ana, CreateWorkItemType, project_id, slug='job', name='Job', stages=PLAN_BUILD)
        atlas = await self.agent(ana, 'Atlas')
        await self.run_as(ana, SetDefaultAgent, None, agent=atlas)
        return ana, ben, project_id, atlas

    async def agent(self, principal, name):
        return (await self.run_strategy(principal, CreateAgent.request_constructor(None, name=name))).ret_val['agent_id']

    async def conversations(self, principal, item_id):
        page = await self.api.list_entities(principal, EntityFilter(
            type_ids=frozenset({Conversation.get_entity_type_id()}), parent_id=item_id), limit=50)
        return sorted(page.entities, key=lambda each: (each.last_active_at or 0, each.entity_id))

    async def asked(self, principal, conversation_id):
        """What the agent was asked in the conversation, in order."""
        return [unsent(content) for role, content in await self.transcript(principal, conversation_id) if role == 'user']

    async def test_the_owner_starting_an_item_starts_their_default_agent_in_a_conversation_inside_it(self):
        ana, ben, project_id, atlas = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job')
        FakeProvider.play(says('On it.'))

        await self.start(ana, item_id)
        await self.settle()

        (conversation,) = await self.conversations(ana, item_id)
        self.assertEqual((conversation.agent_id, conversation.parent_id), (atlas, item_id))
        self.assertIn(item_id, conversation.context_ids)
        self.assertEqual((await self.get(ana, item_id)).agent, atlas)
        (first,) = await self.asked(ana, conversation.entity_id)
        self.assertIn('Please work on BILL-1', first)
        self.assertIn('submit_stage', first)
        # Whoever reads the item reads the conversation, without reaching the agent.
        self.assertEqual([c.entity_id for c in await self.conversations(ben, item_id)], [conversation.entity_id])

    async def test_moving_an_item_into_its_start_horizon_starts_the_agent_like_starting_it_by_hand(self):
        ana, _, project_id, atlas = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job', start_in='now')
        FakeProvider.play(says('On it.'))

        await self.place(ana, item_id, horizon='now')
        await self.settle()

        self.assertEqual([c.agent_id for c in await self.conversations(ana, item_id)], [atlas])

    async def test_someone_else_starting_the_owners_item_starts_no_agent(self):
        ana, ben, project_id, _ = await self.team()
        await self.run_as(ben, SetDefaultAgent, None, agent=await self.agent(ben, 'Bolt'))
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job')

        await self.start(ben, item_id)
        await self.settle()

        item = await self.get(ana, item_id)
        self.assertEqual((item.stage, item.agent), ('plan', None))
        self.assertEqual(await self.conversations(ana, item_id), [])

    async def test_only_the_owner_starts_an_agent_on_their_item(self):
        ana, ben, project_id, atlas = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job', continue_automatically=False)
        await self.start(ana, item_id)

        with self.assertRaises(Forbidden):
            await self.run_as(ben, StartAgent, item_id)
        FakeProvider.play(says('On it.'))
        started = await self.run_as(ana, StartAgent, item_id)
        await self.settle()

        self.assertEqual(started['agent'], atlas)
        self.assertEqual(len(await self.conversations(ana, item_id)), 1)

    async def test_an_approval_continues_in_the_latest_conversation_and_a_send_back_passes_on_the_note(self):
        ana, _, project_id, _ = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job')
        FakeProvider.play(says('Planning.'), says('Building.'), says('Fixing.'))
        await self.start(ana, item_id)
        await self.settle()

        await self.submit(ana, item_id, PLAN)
        await self.settle()
        await self.decide(ana, item_id)
        await self.settle()
        await self.submit(ana, item_id, PR)
        await self.decide(ana, item_id, 'changes_requested', note='Round to the cent')
        await self.settle()

        (conversation,) = await self.conversations(ana, item_id)
        asked = await self.asked(ana, conversation.entity_id)
        self.assertEqual(len(asked), 3, asked)        # a review stage is the owner's: nothing is sent for it
        self.assertIn('moved on to the stage Build', asked[1])
        self.assertIn('back in the stage Build', asked[2])
        self.assertIn('Round to the cent', asked[2])

    async def test_an_item_that_does_not_continue_automatically_starts_nothing_by_itself(self):
        ana, _, project_id, _ = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job', continue_automatically=False)

        await self.start(ana, item_id)
        await self.settle()

        self.assertEqual(await self.conversations(ana, item_id), [])

    async def test_with_no_agent_on_the_item_and_no_default_nothing_starts(self):
        _, ben, project_id, _ = await self.team()
        item_id = await self.item(ben, project_id, 'Prorate charges', 'job')

        await self.start(ben, item_id)
        await self.settle()

        self.assertEqual(await self.conversations(ben, item_id), [])
        with self.assertRaises(InvalidRequest):
            await self.run_as(ben, StartAgent, item_id)

    async def test_a_nudge_writes_in_the_latest_conversation(self):
        ana, _, project_id, _ = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job')
        FakeProvider.play(says('Planning.'), says('Still planning.'))
        await self.start(ana, item_id)
        await self.settle()

        await self.run_as(ana, StartAgent, item_id)
        await self.settle()

        (conversation,) = await self.conversations(ana, item_id)
        self.assertIn('Please carry on with the stage Plan', (await self.asked(ana, conversation.entity_id))[-1])

    async def test_a_fresh_start_opens_another_conversation_with_the_earlier_ones_as_context(self):
        ana, _, project_id, _ = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job')
        FakeProvider.play(says('Planning.'), says('Again.'))
        await self.start(ana, item_id)
        await self.settle()
        (first,) = await self.conversations(ana, item_id)

        await self.run_as(ana, StartAgent, item_id, fresh=True)
        await self.settle()

        second = next(c for c in await self.conversations(ana, item_id) if c.entity_id != first.entity_id)
        self.assertEqual(second.context_ids, [item_id, first.entity_id])

    async def test_a_default_agent_is_ones_own_and_must_be_usable(self):
        ana, ben, _, atlas = await self.team()

        with self.assertRaises(InvalidRequest):
            await self.run_as(ben, SetDefaultAgent, None, agent=atlas)        # Ana's agent, which Ben cannot read
        cleared = await self.run_as(ana, SetDefaultAgent, None, agent=None)

        self.assertIsNone(cleared['default_agent'])
        self.assertEqual(len(await self.listed(ana, TracksSettings)), 1)
        self.assertEqual(await self.listed(ben, TracksSettings), [])

    async def test_a_code_task_its_owner_starts_gets_a_sandbox_inside_it(self):
        ana, ben, project_id, _ = await self.team()
        await self.grant(await self.admin(), self.deployment_entity_id, ana, 'sandbox.creator')
        await self.run_as(ana, SetDefaultAgent, None, agent=None)
        mine = await self.item(ana, project_id, 'Prorate charges', 'code')
        theirs = await self.item(ana, project_id, 'Retry payments', 'code')

        await self.start(ana, mine)
        await self.start(ben, theirs)
        await self.settle()

        (sandbox,) = await self.listed(ana, Sandbox, parent_id=mine)
        self.assertEqual((sandbox.name, sandbox.owner), ('BILL-1 sandbox', ana.principal_entity_id))
        self.assertEqual(await self.listed(ana, Sandbox, parent_id=theirs), [])
        # Reopening and starting again does not make a second one.
        await self.complete(ana, mine)
        await self.reopen(ana, mine)
        await self.move_to(ana, mine, 'build')
        await self.settle()
        self.assertEqual(len(await self.listed(ana, Sandbox, parent_id=mine)), 1)

    async def test_the_items_place_lists_its_conversations_and_offers_its_owner_start_agent(self):
        ana, ben, project_id, _ = await self.team()
        item_id = await self.item(ana, project_id, 'Prorate charges', 'job')
        FakeProvider.play(says('On it.'))
        await self.start(ana, item_id)
        await self.settle()

        owners, editors = await self.open_place(ana, item_id), await self.open_place(ben, item_id)

        self.assertIn('Conversations (1)', owners.text)
        self.assertIn('Tracks asks the agent to do it', owners.text)
        self.assertIn('start_agent', owners.tools)
        self.assertNotIn('start_agent', editors.tools)

    async def test_a_layout_keeps_one_overview_each_kind_once_and_a_linked_tab_per_key(self):
        from tracks.strategies import UpdateWorkItemType
        ana, _, project_id, _ = await self.team()
        kind = next(each for each in await self.listed(ana, WorkItemType, parent_id=project_id) if each.slug == 'job')
        doc = {'kind': 'linked', 'key': 'design_doc', 'name': 'Design doc', 'accepts': 'stacks.Document'}

        for bad in ({'tabs': [{'kind': 'agent'}]},                                   # no overview
                    {'tabs': [{'kind': 'overview'}, {'kind': 'overview'}]},
                    {'tabs': [{'kind': 'overview'}, {'kind': 'agent'}, {'kind': 'agent'}]},
                    {'tabs': [{'kind': 'stages'}, {'kind': 'overview'}, {'kind': 'stages'}]},
                    {'tabs': [{'kind': 'overview'}, {'kind': 'handed'}]},             # what the artifacts tab was
                    {'tabs': [{'kind': 'overview'}, {'kind': 'linked'}]},            # a linked tab names its key
                    {'tabs': [{'kind': 'overview'}, doc, {**doc, 'name': 'Again'}]},  # one tab per key
                    {'tabs': [{'kind': 'overview', 'key': 'brief'}]},                # only a linked tab has a key
                    {'tabs': [{'kind': 'overview'}, {**doc, 'accepts': 'not a type'}]}):
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.run_as(ana, UpdateWorkItemType, kind.entity_id, layout=bad)
        await self.run_as(ana, UpdateWorkItemType, kind.entity_id, layout={
            'tabs': [{'kind': 'stages'}, doc, {'kind': 'overview', 'name': ' Brief '}, {'kind': 'agent'}, {'kind': 'artifacts'}],
            'sections': ['description', 'comments']})

        self.assertEqual((await self.get(ana, kind.entity_id)).layout, {
            'tabs': [{'kind': 'stages', 'name': ''},
                     {'kind': 'linked', 'name': 'Design doc', 'key': 'design_doc', 'accepts': 'stacks.Document'},
                     {'kind': 'overview', 'name': 'Brief'}, {'kind': 'agent', 'name': ''}, {'kind': 'artifacts', 'name': ''}],
            'sections': ['description', 'comments']})
        await self.run_as(ana, UpdateWorkItemType, kind.entity_id, layout={})
        self.assertEqual((await self.get(ana, kind.entity_id)).layout, {})
