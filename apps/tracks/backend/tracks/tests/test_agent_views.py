"""Tracks' agent views (TRACKS_TDD.md, Agent views): what each place shows and what its tools do."""
from datetime import datetime, timedelta, timezone

from graphcore.agent_frontend import AgentError

from tracks.entities import BoardView, Catalog, Comment, Project, WorkItem, WorkItemType
from tracks.strategies import UpdateProject
from tracks.tests.support import PLAN, PR, TracksTestCase

PIPELINE = ("Plan (work, agent, hands over Document) → Plan review (review, owner decides) → "
            "Build (work, agent, hands over Pull request) → Code review (review, owner decides)")
BY_HAND = "`move_to_stage` puts it in any stage by hand."


class AgentViewTestCase(TracksTestCase):
    async def text(self, principal, at, **window) -> str:
        return (await self.open_place(principal, at, **window)).text

    async def tools(self, principal, at) -> tuple:
        return (await self.open_place(principal, at)).tools

    async def refused(self, code, principal, at, tool, params=None, **more) -> str:
        with self.assertRaises(AgentError) as raised:
            await self.call_tool(principal, at, tool, params, **more)
        self.assertEqual(raised.exception.code, code, str(raised.exception))
        return str(raised.exception)

    def assertInOrder(self, text: str, *expected):
        at = 0
        for piece in expected:
            found = text.find(piece, at)
            self.assertNotEqual(found, -1, f"{piece!r} is missing, or not after what should precede it, in:\n{text}")
            at = found + len(piece)

    async def code_task(self, title='Prorate charges', **fields):
        """The team's project with a code task Andrew owns and Carl does, as its agent, started in Now."""
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id, title, 'code', agent=carl.principal_entity_id, horizon='now', **fields)
        return andrew, carl, dana, project_id, item_id


class HomeTests(AgentViewTestCase):
    async def test_home_lists_the_projects_i_can_read_and_no_others(self):
        andrew, carl, _, project_id = await self.team()
        own = await self.project(carl, "Carl's own")
        hidden = await self.project(andrew, 'Private')

        place = await self.open_place(carl, '/tracks')

        self.assertInOrder(place.text, '## Projects (2)', f"Billing · tracks.Project · {project_id}", f"Carl's own · tracks.Project · {own}")
        self.assertNotIn(hidden, place.text)
        self.assertEqual(place.tools, ('create_project',))

    async def test_create_project_from_home(self):
        andrew = await self.create_user('andrew')

        out = await self.call_tool(andrew, '/tracks', 'create_project', {'name': 'Billing', 'prefix': 'BILL'})

        project = await self.get(andrew, out['result']['project_id'])
        self.assertEqual((project.name, project.prefix, project.owner), ('Billing', 'BILL', andrew.principal_entity_id))
        self.assertIn(project.entity_id, await self.text(andrew, '/tracks'))

    async def test_a_project_needs_a_name(self):
        andrew = await self.create_user('andrew')

        await self.refused('InvalidRequest', andrew, '/tracks', 'create_project', {'description': 'No name'})

        self.assertEqual(await self.listed(andrew, Project), [])

    async def test_home_says_what_waits_for_my_decision_and_what_is_mine_to_do(self):
        andrew, carl, _, project_id, item_id = await self.code_task()
        other = await self.item(andrew, project_id, 'Retry payments', 'code', agent=carl.principal_entity_id, horizon='now')
        await self.item(andrew, project_id, 'Not started', 'code', agent=carl.principal_entity_id)
        await self.submit(carl, item_id, PLAN)

        andrews, carls = await self.text(andrew, '/tracks'), await self.text(carl, '/tracks')

        # Carl is the agent of both, and Andrew owns them: the one still being worked on is his agent's.
        self.assertInOrder(andrews, '## Waiting for your decision (1)',
                           f"- BILL-1 Prorate charges · Plan review · in Billing · {item_id}", '`decide_stage`',
                           '## Yours to do (1)',
                           f"- BILL-2 Retry payments · Plan · working · doer your agent carl · in Billing · {other}",
                           '## Projects (1)')
        self.assertInOrder(carls, '## Waiting for your decision (0)', '## Yours to do (1)',
                           f"- BILL-2 Retry payments · Plan · working · doer you · in Billing · {other}", '`submit_stage` with `content`', '## Projects')
        self.assertNotIn(item_id, carls)

    async def test_a_stage_sent_back_is_mine_to_do_again_and_a_done_item_is_nobodys(self):
        andrew, carl, _, _, item_id = await self.code_task()
        await self.submit(carl, item_id, PLAN)
        await self.decide(andrew, item_id, 'changes_requested', note='Credit downgrades')

        self.assertIn(f"- BILL-1 Prorate charges · Plan · revising, attempt 2 · doer you · in Billing · {item_id}",
                      await self.text(carl, '/tracks'))

        await self.complete(andrew, item_id)
        self.assertIn('## Yours to do (0)', await self.text(carl, '/tracks'))

    async def test_work_that_falls_to_my_agent_is_listed_for_me_and_says_so(self):
        andrew, project_id, agent_id = await self.with_agent()
        agents = await self.item(andrew, project_id, 'Prorate charges', 'code', agent=agent_id, horizon='now')
        own = await self.item(andrew, project_id, 'Write the announcement', 'code', horizon='now')
        await self.item(andrew, project_id, 'Not started', 'code', agent=agent_id)

        text = await self.text(andrew, '/tracks')

        self.assertInOrder(text, '## Yours to do (2)',
                           f"- BILL-1 Prorate charges · Plan · working · doer your agent Atlas · in Billing · {agents}",
                           f"- BILL-2 Write the announcement · Plan · working · doer you · in Billing · {own}", '## Projects')
        await self.submit(andrew, agents, PLAN)
        waiting = await self.text(andrew, '/tracks')
        self.assertInOrder(waiting, 'decision (1)', agents, '## Yours to do (1)', own)

    async def test_home_shows_nothing_of_a_project_i_cannot_read(self):
        andrew, carl, _, _, item_id = await self.code_task()
        stranger = await self.create_user('stranger')
        await self.submit(carl, item_id, PLAN)

        text = await self.text(stranger, '/tracks')

        self.assertNotIn(item_id, text)
        self.assertInOrder(text, 'decision (0)', 'to do (0)', 'Projects (0)', 'create_project')


class ProjectPlaceTests(AgentViewTestCase):
    async def test_a_project_leads_with_its_summary_then_types_boards_and_horizons(self):
        andrew, carl, _, project_id, item_id = await self.code_task()
        await self.run_as(andrew, UpdateProject, project_id, description='Invoices and payments')
        await self.submit(carl, item_id, PLAN)
        types = await self.types(andrew, project_id)

        place = await self.open_place(andrew, project_id)

        self.assertInOrder(
            place.text, 'Project: Billing · prefix BILL', 'Invoices and payments',
            '1 open, 0 done. Waiting for your decision: BILL-1.',
            'Intake: Intake (`intake`). New items land there until someone places them',
            '## Work item types', f"- `epic` · Epic · no stages: open, then done · {types['epic'].entity_id}",
            f"- `code` · Coding task · {PIPELINE} · new items start in `now` · {types['code'].entity_id}",
            '## Artifacts (2)', '`set_artifacts` replaces the list',
            '- `pull_request` · Pull request · text: one line of any text, such as a link or a number',
            '- `document` · Document · document: Markdown',
            '## Boards (3)', "- All work · everyone's · types: task, code, bug, research, design_doc · gc://",
            "- My reviews · everyone's · owners: me · states: in_review · gc://",
            "- Roadmap · everyone's · types: epic, feature · gc://",
            '## Horizon: Intake (`intake`) · the intake · 0 open, waiting to be placed',
            '## Horizon: Now (`now`) · 1 open', '## Horizon: Next (`next`) · 0 open', '## Horizon: Later (`later`) · 0 open',
            '## Done (0)')
        self.assertEqual(place.tools, ('create_work_item', 'update_project', 'set_horizons', 'set_artifacts',
                                       'create_work_item_type', 'create_board_view'))

    async def test_each_open_item_is_one_line_under_its_horizon_in_board_order(self):
        andrew, carl, _, project_id = await self.team()
        agent_id = await self.project(andrew, 'Atlas')
        epic = await self.item(andrew, project_id, 'Billing v2', 'epic', horizon='next')
        first = await self.item(andrew, project_id, 'Schema', 'task', horizon='now', parent_item=epic)
        second = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', agent=agent_id, waits_for=[first])
        third = await self.item(carl, project_id, 'Refunds', 'code', horizon='now', parent_item=epic)
        await self.place(andrew, third, before=first)

        text = await self.text(andrew, project_id)

        self.assertInOrder(
            text, '## Horizon: Now (`now`) · 3 open',
            f"- BILL-4 Refunds · code · Plan · working (carl) · owner carl · under BILL-1 · {third}",
            f"- BILL-2 Schema · task · open · owner you · under BILL-1 · {first}",
            f"- BILL-3 Prorate · code · waits for BILL-2 · owner you · agent Atlas · {second}",
            '## Horizon: Next (`next`) · 1 open', f"- BILL-1 Billing v2 · epic · open · owner you · {epic}",
            '## Horizon: Later')

    async def test_an_items_state_is_said_in_words(self):
        andrew, carl, _, project_id = await self.team()
        agent_id = await self.project(andrew, 'Atlas')
        soon = datetime.now(timezone.utc) + timedelta(days=2)
        await self.item(andrew, project_id, 'By hand', 'code')
        await self.item(andrew, project_id, 'Held', 'code', horizon='now', not_before=soon.isoformat())
        await self.item(andrew, project_id, 'Working', 'code', horizon='now', agent=agent_id)
        deciding = await self.item(andrew, project_id, 'Deciding', 'code', horizon='now', agent=agent_id)
        revising = await self.item(andrew, project_id, 'Revising', 'code', horizon='now', agent=agent_id)
        own = await self.item(andrew, project_id, 'Own work', 'code', horizon='now')
        for item_id in (deciding, revising):
            await self.submit(andrew, item_id, PLAN)
        await self.decide(andrew, revising, 'changes_requested', note='Shorter')

        mine, carls = await self.text(andrew, project_id), await self.text(carl, project_id)

        for expected in ('BILL-1 By hand · code · not started · ',
                         f"BILL-2 Held · code · starts {soon:%Y-%m-%d %H:%M} UTC · ",
                         'BILL-3 Working · code · Plan · working (Atlas) · owner you · agent Atlas · ',
                         'BILL-4 Deciding · code · Plan review · waiting for your decision · ',
                         'BILL-5 Revising · code · Plan · working (Atlas) · ',
                         'BILL-6 Own work · code · Plan · working (you) · owner you · gc://',
                         "Waiting for your decision: BILL-4. Yours to do: BILL-6. Your agents' to do: BILL-3, BILL-5."):
            self.assertIn(expected, mine)
        # Carl cannot read Andrew's agent, so it is named by its identifier.
        self.assertIn(f"BILL-4 Deciding · code · Plan review · waiting for andrew's decision · owner andrew · agent {agent_id} · ", carls)
        self.assertIn(f"BILL-3 Working · code · Plan · working ({agent_id}) · ", carls)
        self.assertIn('6 open, 0 done. 1 item in the intake, waiting to be placed.\n', carls)

    async def test_done_items_are_a_count_and_the_most_recent_few(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        for number in range(1, 8):
            await self.complete(andrew, await self.item(andrew, project_id, f"Chore {number}"))

        text = await self.text(andrew, project_id)

        done = text.split('## Done (7)')[1]
        self.assertInOrder(done, 'BILL-7 Chore 7 · task · done ', 'BILL-6', 'BILL-5', 'BILL-4', 'BILL-3 Chore 3', '2 older')
        self.assertNotIn('Chore 2', text)
        self.assertIn('0 open, 7 done.', text)
        self.assertIn('· 0 open', text.split('## Done')[0])

    async def test_a_long_board_is_read_a_window_at_a_time(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        for number in range(1, 31):
            await self.item(andrew, project_id, f"Chore {number}")

        first = await self.text(andrew, project_id, limit=8)
        found = await self.text(andrew, project_id, search='BILL-27 ')

        self.assertInOrder(first, 'reading: lines 1–8 of', '30 open, 0 done.', '## Work item types', 'read on: open(')
        self.assertNotIn('Chore 1 ', first)
        self.assertIn('BILL-27 Chore 27 · task · open', found)
        self.assertNotIn('Chore 26', found)

    async def test_project_tools_create_and_change_the_project(self):
        andrew, carl, _, project_id = await self.team()

        item = await self.call_tool(carl, project_id, 'create_work_item', {
            'title': 'Prorate charges', 'type': 'code', 'owned_by': andrew.principal_entity_id, 'horizon': 'next'})
        kind = await self.call_tool(carl, project_id, 'create_work_item_type', {
            'slug': 'spike', 'name': 'Spike', 'start_in': 'now',
            'stages': [{'name': 'Explore', 'doer': 'owner', 'hands_over': 'document'}, {'name': 'Look', 'kind': 'review'}]})
        view = await self.call_tool(carl, project_id, 'create_board_view', {'name': 'Bugs', 'filter': {'types': ['bug']}})
        await self.call_tool(carl, project_id, 'update_project', {'name': 'Payments', 'prefix': 'PAY'})
        horizons = await self.call_tool(carl, project_id, 'set_horizons', {'horizons': [
            {'id': 'now', 'name': 'This week'}, {'id': 'next', 'name': 'Next'}, {'name': 'Someday'}], 'move_items_to': 'next'})

        self.assertEqual({k: item['result'][k] for k in ('label', 'started')}, {'label': 'BILL-1', 'started': False})
        self.assertIn(item['result']['work_item_id'], item['created'])
        created = await self.get(andrew, item['result']['work_item_id'])
        self.assertEqual((created.owner, created.owned_by, created.parent_id),
                         (carl.principal_entity_id, andrew.principal_entity_id, project_id))
        self.assertEqual(horizons['result']['horizons'], ['now', 'next', 'someday'])
        self.assertInOrder(
            await self.text(andrew, project_id), 'Project: Payments · prefix PAY',
            f"- `spike` · Spike · Explore (work, owner, hands over Document) → Look (review, owner decides) · new items start in `now` · "
            f"{kind['result']['type_id']}",
            f"- Bugs · everyone's · types: bug · {view['result']['view_id']}",
            '## Horizon: This week (`now`) · 0 open', '## Horizon: Next (`next`) · 1 open', '- PAY-1 Prorate charges',
            '## Horizon: Someday (`someday`) · 0 open')

    async def test_items_in_the_intake_are_listed_as_waiting_to_be_placed(self):
        andrew, carl, _, project_id = await self.team()
        first = (await self.call_tool(carl, project_id, 'create_work_item', {'title': 'Came in', 'type': 'bug'}))['result']
        second = await self.item(andrew, project_id, 'Also came in', 'code')
        await self.item(andrew, project_id, 'Placed', horizon='next')

        text = await self.text(andrew, project_id)

        self.assertInOrder(
            text, '3 open, 0 done. 2 items in the intake, waiting to be placed.',
            'Intake: Intake (`intake`). New items land there until someone places them in another horizon (`place_work_item`).',
            '## Horizon: Intake (`intake`) · the intake · 2 open, waiting to be placed',
            f"- BILL-1 Came in · bug · not started · owner carl · {first['work_item_id']}",
            f"- BILL-2 Also came in · code · not started · owner you · {second}",
            '## Horizon: Now (`now`) · 0 open', '## Horizon: Next (`next`) · 1 open', '- BILL-3 Placed')

        await self.call_tool(carl, second, 'place_work_item', {'horizon': 'now'})
        self.assertInOrder(await self.text(andrew, project_id), '1 item in the intake, waiting to be placed.',
                           '· the intake · 1 open, waiting to be placed', '## Horizon: Now (`now`) · 1 open', '- BILL-2 Also came in')

    async def test_set_horizons_names_the_intake_and_the_project_says_where_new_items_land(self):
        andrew, carl, _, project_id = await self.team()
        kept = [{'id': horizon_id, 'name': name} for horizon_id, name in (
            ('intake', 'Intake'), ('now', 'Now'), ('next', 'Next'), ('later', 'Later'))]

        moved = await self.call_tool(carl, project_id, 'set_horizons', {'horizons': kept, 'intake': 'next'})

        self.assertEqual(moved['result'], {'horizons': ['intake', 'now', 'next', 'later'], 'intake': 'next'})
        text = await self.text(andrew, project_id)
        self.assertInOrder(text, 'Intake: Next (`next`). New items land there', '## Horizon: Intake (`intake`) · 0 open',
                           '## Horizon: Next (`next`) · the intake · 0 open, waiting to be placed')
        self.assertEqual(text.count('the intake'), 1)

        unknown = await self.refused('Refused', carl, project_id, 'set_horizons', {'horizons': kept, 'intake': 'someday'})
        await self.refused('InvalidRequest', carl, project_id, 'set_horizons', {'horizons': kept, 'intake': 7})
        self.assertIn('a horizon that stays', unknown)
        none = await self.call_tool(carl, project_id, 'set_horizons', {'horizons': kept, 'intake': None})

        self.assertIsNone(none['result']['intake'])
        text = await self.text(andrew, project_id)
        self.assertIn('No intake: new items land in the last horizon, Later (`later`).', text)
        self.assertNotIn('waiting to be placed', text)
        created = await self.call_tool(carl, project_id, 'create_work_item', {'title': 'Lands last', 'type': 'task'})
        self.assertEqual((await self.get(andrew, created['result']['work_item_id'])).horizon, 'later')

    async def test_a_project_lists_everyones_boards_and_the_readers_own(self):
        andrew, carl, dana, project_id = await self.team()

        own = await self.call_tool(carl, project_id, 'create_board_view', {
            'name': "Carl's bugs", 'personal': True, 'filter': {'types': ['bug'], 'owners': ['me']}})
        shared = await self.call_tool(carl, project_id, 'create_board_view', {'name': 'Urgent', 'filter': {'labels': ['urgent']}})
        own_id, shared_id = own['result']['view_id'], shared['result']['view_id']

        self.assertInOrder(
            await self.text(carl, project_id), '## Boards (5)', "- All work · everyone's ·", "- Roadmap · everyone's ·",
            f"- Urgent · everyone's · labels: urgent · {shared_id}",
            f"- Carl's bugs · yours only · types: bug · owners: me · {own_id}", '## Horizon')
        for other in (andrew, dana):
            text = await self.text(other, project_id)
            self.assertInOrder(text, '## Boards (4)', f"- Urgent · everyone's · labels: urgent · {shared_id}")
            self.assertNotIn(own_id, text)
            self.assertNotIn('yours only', text)
        board = await self.get(carl, own_id)
        self.assertEqual((board.parent_id, board.project, board.owner), (None, project_id, carl.principal_entity_id))
        await self.refused('Refused', dana, project_id, 'create_board_view', {'name': 'Mine', 'personal': True})
        await self.refused('InvalidRequest', carl, project_id, 'create_board_view', {'name': 'Mine', 'personal': 'yes'})

    async def test_a_refusal_says_what_would_work(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.item(andrew, project_id)

        unknown = await self.refused('Refused', andrew, project_id, 'create_work_item', {'title': 'X', 'type': 'saga'})
        await self.refused('InvalidRequest', andrew, project_id, 'create_work_item', {'type': 'task'})
        await self.refused('InvalidRequest', andrew, project_id, 'create_work_item_type', {'slug': 'Not A Slug', 'name': 'X'})
        occupied = await self.refused('Refused', andrew, project_id, 'set_horizons', {'horizons': [{'id': 'now', 'name': 'Now'}]})
        await self.refused('UnknownTool', andrew, project_id, 'submit_stage', {})

        self.assertIn('epic, feature, task, code, bug, research, design_doc', unknown)
        self.assertIn('move_items_to', occupied)
        self.assertEqual(len(await self.listed(andrew, WorkItem)), 1)

    async def test_a_viewer_reads_a_project_and_changes_nothing_and_a_stranger_cannot_open_it(self):
        andrew, carl, dana, project_id = await self.team()
        stranger = await self.create_user('stranger')
        item_id = await self.item(andrew, project_id)

        self.assertIn(item_id, await self.text(dana, project_id))
        await self.refused('Refused', dana, project_id, 'create_work_item', {'title': 'X', 'type': 'task'})
        await self.refused('Refused', dana, project_id, 'update_project', {'name': 'Mine'})
        await self.refused('Refused', dana, project_id, 'set_horizons', {'horizons': [{'name': 'Only'}]})
        await self.refused('NotFound', stranger, project_id, 'update_project', {'name': 'Mine'})
        with self.assertRaises(AgentError) as raised:
            await self.open_place(stranger, project_id)

        self.assertEqual(raised.exception.code, 'NotFound')
        self.assertTrue((await self.call_tool(carl, project_id, 'update_project', {'description': 'Editors can'}))['ok'])
        self.assertEqual((await self.get(andrew, project_id)).name, 'Billing')
        self.assertEqual(len(await self.listed(andrew, WorkItem)), 1)

    async def test_a_write_against_a_board_that_changed_is_stale(self):
        andrew, carl, _, project_id = await self.team()
        seen = (await self.open_place(carl, project_id)).version
        await self.item(andrew, project_id, 'Came in meanwhile')

        await self.refused('Stale', carl, project_id, 'create_work_item', {'title': 'X', 'type': 'task'}, seen_version=seen)

        current = (await self.open_place(carl, project_id)).version
        out = await self.call_tool(carl, project_id, 'create_work_item', {'title': 'X', 'type': 'task'}, seen_version=current)
        self.assertEqual(out['result']['label'], 'BILL-2')


class WorkItemPlaceTests(AgentViewTestCase):
    async def test_a_work_item_says_whose_move_it_is_then_its_facts_lifecycle_and_text(self):
        andrew, carl, _, project_id = await self.team()
        agent_id = await self.project(andrew, 'Atlas')
        epic = await self.item(andrew, project_id, 'Billing v2', 'epic')
        schema = await self.item(andrew, project_id, 'Schema', 'task')
        rates = await self.item(andrew, project_id, 'Rates', 'task')
        item_id = await self.item(andrew, project_id, 'Prorate charges', 'code', agent=agent_id, parent_item=epic,
                                  waits_for=[schema, rates], labels=['q3', 'money'], description='Charge by the day.')
        child = await self.item(andrew, project_id, 'Round half up', 'task', parent_item=item_id)
        later = await self.item(andrew, project_id, 'Invoices', 'code', waits_for=[item_id])
        await self.complete(andrew, schema)
        thread = await self.comment(carl, item_id)
        await self.comment(andrew, thread, 'Yes, as credit.')

        place = await self.open_place(andrew, item_id)

        self.assertInOrder(
            place.text, 'BILL-4 · Prorate charges',
            'Not started; it starts by itself when placed in Now (`now`) (`place_work_item`). `start_work_item` starts it now.',
            f"Type: Coding task (`code`) · Horizon: Intake (`intake`) · Owner: you · Agent: Atlas · {agent_id} · Labels: q3, money",
            f"In: Billing · {project_id} · Under: BILL-1 Billing v2 (open) · {epic}",
            'Items under it (1):', f"- BILL-5 Round half up (open) · {child}",
            'Waits for:', f"- BILL-2 Schema (done) · {schema}", f"- BILL-3 Rates (open) · {rates}",
            'Blocks:', f"- BILL-6 Invoices (open) · {later}",
            'Start rule: starts by itself in Now (`now`), once what it waits for is done',
            '## Stages', '1. `plan` · Plan (work, agent, hands over Document): not reached',
            '2. `plan_review` · Plan review (review, owner decides): not reached',
            '3. `build` · Build (work, agent, hands over Pull request): not reached',
            '4. `code_review` · Code review (review, owner decides): not reached',
            '## Description', 'pass it as `base_version`', 'Charge by the day.',
            '## Open threads (1)', f"- carl (", f"Should downgrades credit? · {thread}", '  - you (', 'Yes, as credit.')
        self.assertNotIn('## Runs', place.text)
        self.assertEqual(place.tools, ('start_work_item', 'move_to_stage', 'complete_work_item', 'update_work_item',
                                       'place_work_item', 'set_link', 'comment', 'delete'))
        self.assertEqual(place.parts, ('description',))

    async def test_what_holds_an_item_back_is_said_first(self):
        andrew, _, _, project_id = await self.team()
        soon = datetime.now(timezone.utc) + timedelta(days=2)
        first = await self.item(andrew, project_id, 'Schema')
        blocked = await self.item(andrew, project_id, 'Blocked', 'code', horizon='now', waits_for=[first])
        held = await self.item(andrew, project_id, 'Held', 'code', horizon='now', not_before=soon.isoformat())
        by_hand = await self.item(andrew, project_id, 'By hand', 'code', horizon='now', start_in=None)

        self.assertIn('\nNot started; waits for BILL-1. `start_work_item` starts it now.\n', await self.text(andrew, blocked))
        held_text = await self.text(andrew, held)
        self.assertIn(f"\nNot started; starts by itself {soon:%Y-%m-%d %H:%M} UTC. `start_work_item`", held_text)
        self.assertIn(f"Start rule: starts by itself in Now (`now`), not before {soon:%Y-%m-%d %H:%M} UTC", held_text)
        by_hand_text = await self.text(andrew, by_hand)
        self.assertIn('\nNot started; it is started by hand. `start_work_item` starts it now.\n', by_hand_text)
        self.assertIn('Start rule: started by hand', by_hand_text)
        open_text = await self.open_place(andrew, first)
        self.assertIn('\nOpen; its type has no stages. `complete_work_item` marks it done.\n', open_text.text)
        self.assertNotIn('Start rule', open_text.text)
        self.assertNotIn('## Stages', open_text.text)
        self.assertEqual(open_text.tools, ('complete_work_item', 'update_work_item', 'place_work_item', 'set_link', 'comment', 'delete'))

    async def test_the_lifecycle_lists_every_stage_and_every_run(self):
        andrew, carl, _, _, item_id = await self.code_task()
        await self.submit(carl, item_id, PLAN)
        await self.decide(andrew, item_id, 'changes_requested', note='Credit downgrades too')
        first, review, second = await self.runs(andrew, item_id)

        revising = await self.open_place(carl, item_id)

        self.assertInOrder(
            revising.text, 'BILL-1 · Prorate charges',
            'Your move: do Plan (attempt 2), answering the note under Changes asked for, then call `submit_stage` with the '
            f"Document in `content`: Markdown. {BY_HAND}",
            'Owner: andrew · Agent: you',
            '## Changes asked for (Plan, attempt 2)', 'Credit downgrades too',
            '## Stages', '1. `plan` · Plan (work, agent, hands over Document): working (you), attempt 2',
            '2. `plan_review` · Plan review (review, owner decides): changes requested',
            '3. `build` · Build (work, agent, hands over Pull request): not reached',
            '## Runs (3)', '- Plan · work · attempt 1 · you · started ', ' · handed over Document ', f" by you · {first.entity_id}",
            '- Plan review · review · attempt 1 · andrew · started ', ' · changes requested by andrew (',
            f"): Credit downgrades too · {review.entity_id}",
            '- Plan · work · attempt 2 · you · asked to change: Credit downgrades too · started ', f" UTC · {second.entity_id}",
            '## Document (Plan, attempt 1)', '**Goal.** Prorate charges.', '## Description')
        self.assertEqual(revising.tools[:3], ('submit_stage', 'move_to_stage', 'complete_work_item'))
        self.assertEqual(revising.parts, ('note', 'document'))
        self.assertIn("carl's move: working on Plan (attempt 2), answering the note under Changes asked for. It is handed over "
                      "with `submit_stage` with the Document in `content`: Markdown.", await self.text(andrew, item_id))

        await self.submit(carl, item_id, PLAN + '\n\n2. Credit downgrades.')
        await self.decide(andrew, item_id)
        working = await self.text(carl, item_id)
        self.assertInOrder(
            working, 'Your move: do Build (attempt 1), then call `submit_stage` with the Pull request in `content`: '
            'one line of any text, such as a link or a number.',
            '1. `plan` · Plan (work, agent, hands over Document): done in 2 attempts',
            '2. `plan_review` · Plan review (review, owner decides): approved in 2 attempts',
            '3. `build` · Build (work, agent, hands over Pull request): working (you), attempt 1',
            '4. `code_review` · Code review (review, owner decides): not reached',
            '## Runs (5)', '- Plan · work · attempt 2 · you', '- Plan review · review · attempt 2 · andrew', 'approved by andrew (',
            '- Build · work · attempt 1 · you', '## Document (Plan, attempt 2)', '2. Credit downgrades.')
        self.assertNotIn('## Changes asked for', working)

        await self.submit(carl, item_id, PR)
        self.assertIn(f" · handed over Pull request: {PR} ", await self.text(carl, item_id))

    async def test_a_review_shows_what_is_being_reviewed(self):
        andrew, carl, _, _, item_id = await self.code_task()
        await self.submit(carl, item_id, PLAN)

        plan_review = await self.open_place(andrew, item_id)

        self.assertInOrder(
            plan_review.text, 'Your decision: Plan review reviews Plan (attempt 1). Call `decide_stage` with `approved`, or with '
            f"`changes_requested` and a `note`, which sends the item back to Plan. {BY_HAND}",
            '2. `plan_review` · Plan review (review, owner decides): waiting for your decision, attempt 1',
            '## Runs (2)', '## Under review: Plan, attempt 1 · Document', '**Goal.** Prorate charges.', '## Description')
        self.assertNotIn('## Document', plan_review.text)
        self.assertEqual(plan_review.parts, ('document',))
        self.assertIn("\nWaiting for andrew's decision: Plan review reviews Plan (attempt 1). Only the owner calls `decide_stage`. "
                      f"{BY_HAND}\n", await self.text(carl, item_id))

        await self.decide(andrew, item_id, 'changes_requested', note='Shorter')
        await self.submit(carl, item_id, 'A shorter plan.')
        again = await self.text(andrew, item_id)
        self.assertInOrder(again, 'Plan review reviews Plan (attempt 2)', 'waiting for your decision, attempt 2',
                           '## Under review: Plan, attempt 2 · Document', 'A shorter plan.')
        self.assertNotIn('**Goal.**', again)

        await self.decide(andrew, item_id)
        await self.submit(carl, item_id, PR)
        code_review = await self.text(andrew, item_id)
        self.assertInOrder(code_review, 'Your decision: Code review reviews Build (attempt 1).', 'sends the item back to Build',
                           '## Under review: Build, attempt 1 · Pull request', f"Pull request: {PR}", '## Description')

    async def test_a_review_reached_by_hand_says_nothing_was_handed_over(self):
        andrew, carl, _, _, item_id = await self.code_task()

        moved = await self.call_tool(carl, item_id, 'move_to_stage', {'stage': 'code_review'})

        self.assertEqual((moved['result']['stage'], moved['result']['done']), ('code_review', False))
        text = await self.text(andrew, item_id)
        self.assertInOrder(text, 'Your decision: Code review reviews Build, which has handed nothing over.',
                           '1. `plan` · Plan (work, agent, hands over Document): left unfinished',
                           '3. `build` · Build (work, agent, hands over Pull request): not reached',
                           '## Under review', 'Build has handed nothing over: the item was moved here by hand.')

    async def test_move_to_stage_moves_an_item_forwards_and_back_and_says_why_it_cannot(self):
        andrew, carl, dana, project_id, item_id = await self.code_task()
        plain = await self.item(andrew, project_id, 'Fix typo')

        forwards = await self.call_tool(carl, item_id, 'move_to_stage', {'stage': 'build'})
        back = await self.call_tool(carl, item_id, 'move_to_stage', {'stage': 'plan'})
        there = await self.refused('Refused', carl, item_id, 'move_to_stage', {'stage': 'plan'})
        unknown = await self.refused('Refused', carl, item_id, 'move_to_stage', {'stage': 'ship'})
        await self.refused('InvalidRequest', carl, item_id, 'move_to_stage', {})
        await self.refused('Refused', dana, item_id, 'move_to_stage', {'stage': 'build'})
        stageless = await self.refused('Refused', carl, plain, 'move_to_stage', {'stage': 'plan'})

        self.assertEqual((forwards['result']['stage'], back['result']['stage']), ('build', 'plan'))
        self.assertIn('already in Plan', there)
        self.assertIn('plan, plan_review, build, code_review', unknown)
        self.assertIn('It has: none', stageless)
        self.assertInOrder(await self.text(carl, item_id), 'Your move: do Plan (attempt 2), then call `submit_stage`',
                           '1. `plan` · Plan (work, agent, hands over Document): working (you), attempt 2',
                           '3. `build` · Build (work, agent, hands over Pull request): left unfinished', '## Runs (3)')
        self.assertNotIn('move_to_stage', await self.tools(carl, plain))
        await self.complete(andrew, item_id)
        done = await self.refused('Refused', carl, item_id, 'move_to_stage', {'stage': 'build'})
        self.assertIn('Reopen it first', done)

    async def test_the_tools_listed_follow_the_items_state(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate charges', 'code', agent=carl.principal_entity_id)
        always = ('update_work_item', 'place_work_item', 'set_link', 'comment', 'delete')
        open_tools = ('move_to_stage', 'complete_work_item', *always)

        self.assertEqual(await self.tools(carl, item_id), ('start_work_item', *open_tools))
        await self.start(carl, item_id)
        self.assertEqual(await self.tools(carl, item_id), ('submit_stage', *open_tools))
        # The owner alone may also start an agent on a started item.
        owners = lambda first: (first, 'move_to_stage', 'start_agent', *open_tools[1:])
        self.assertEqual(await self.tools(andrew, item_id), owners('submit_stage'))
        await self.submit(carl, item_id, PLAN)
        self.assertEqual(await self.tools(carl, item_id), open_tools)
        self.assertEqual(await self.tools(andrew, item_id), owners('decide_stage'))
        await self.complete(andrew, item_id)
        done = await self.open_place(carl, item_id)
        self.assertEqual(done.tools, ('reopen_work_item', *always))
        self.assertInOrder(done.text, '\nDone 2', '`reopen_work_item` opens it again.',
                           '1. `plan` · Plan (work, agent, hands over Document): done',
                           '2. `plan_review` · Plan review (review, owner decides): left unfinished',
                           '3. `build` · Build (work, agent, hands over Pull request): skipped',
                           '4. `code_review` · Code review (review, owner decides): skipped')

    async def test_the_way_through_reads_the_same_when_the_owner_does_the_work(self):
        andrew, _, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate charges', 'code', horizon='now')

        self.assertIn('Your move: do Plan (attempt 1), then call `submit_stage` with the Document in `content`', await self.text(andrew, item_id))
        submitted = await self.call_tool(andrew, item_id, 'submit_stage', {'content': PLAN})

        self.assertEqual(submitted['result']['stage'], 'plan_review')
        place = await self.open_place(andrew, item_id)
        self.assertInOrder(place.text, 'Your decision: Plan review reviews Plan (attempt 1).', '## Under review: Plan, attempt 1 · Document')
        self.assertEqual(place.tools[0], 'decide_stage')

    async def test_a_tool_the_place_does_not_list_still_gets_the_strategys_answer(self):
        andrew, carl, _, _, item_id = await self.code_task()

        nothing_to_decide = await self.refused('Refused', andrew, item_id, 'decide_stage', {'decision': 'approved'})
        already = await self.refused('Refused', carl, item_id, 'start_work_item')
        await self.submit(carl, item_id, PLAN)
        not_owner = await self.refused('Refused', carl, item_id, 'decide_stage', {'decision': 'approved'})
        waiting = await self.refused('Refused', carl, item_id, 'submit_stage', {'content': PLAN})

        self.assertIn('not in a review stage', nothing_to_decide)
        self.assertIn('already started', already)
        self.assertIn("Only the item's owner decides", not_owner)
        self.assertIn('Plan review is a review: its owner decides it, with decide_stage', waiting)
        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))

    async def test_submitting_and_deciding_need_what_the_stage_asks_for(self):
        andrew, carl, _, _, item_id = await self.code_task()

        no_document = await self.refused('Refused', carl, item_id, 'submit_stage', {})
        await self.refused('InvalidRequest', carl, item_id, 'submit_stage', {'content': 7})
        await self.refused('InvalidRequest', carl, item_id, 'submit_stage', {'document': PLAN})
        await self.call_tool(carl, item_id, 'submit_stage', {'content': PLAN})
        no_note = await self.refused('Refused', andrew, item_id, 'decide_stage', {'decision': 'changes_requested'})
        await self.refused('InvalidRequest', andrew, item_id, 'decide_stage', {'decision': 'rejected'})
        await self.refused('InvalidRequest', andrew, item_id, 'decide_stage', {})

        self.assertIn('Plan hands over Document: give it in `content`', no_document)
        self.assertIn('Say what should change in `note`', no_note)
        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))

    async def test_update_place_start_complete_and_reopen(self):
        andrew, carl, _, project_id = await self.team()
        first = await self.item(andrew, project_id, 'First')
        await self.item(andrew, project_id, 'Second')
        item_id = await self.item(andrew, project_id, 'Prorate charges', 'code')

        updated = await self.call_tool(carl, item_id, 'update_work_item', {
            'title': 'Prorate upgrades', 'labels': ['q3'], 'agent': carl.principal_entity_id, 'parent_item': first})
        placed = await self.call_tool(carl, item_id, 'place_work_item', {'after': first})
        started = await self.call_tool(carl, item_id, 'start_work_item')
        completed = await self.call_tool(carl, item_id, 'complete_work_item')
        self.assertEqual((await self.tools(carl, item_id))[0], 'reopen_work_item')
        reopened = await self.call_tool(carl, item_id, 'reopen_work_item')

        self.assertEqual(updated['changed'][item_id]['title'], 'Prorate upgrades')
        self.assertEqual(placed['result'], {'horizon': 'intake', 'started': False})
        self.assertEqual(await self.order(andrew, project_id, 'intake'), ['First', 'Prorate upgrades', 'Second'])
        self.assertEqual((started['result']['stage'], started['result']['started']), ('plan', True))
        self.assertTrue(completed['result']['done'])
        self.assertEqual((reopened['result']['stage'], reopened['result']['done']), ('plan', False))
        self.assertInOrder(await self.text(carl, item_id), 'BILL-3 · Prorate upgrades', 'Your move: do Plan (attempt 1)',
                           'Agent: you', 'Labels: q3', 'Under: BILL-1 First (open)')

    async def test_placing_an_item_in_its_start_horizon_starts_it(self):
        andrew, carl, _, project_id = await self.team()
        # An earlier item, so the one Carl moves does not land next to a Grant, which an editor cannot read
        # and the kernel's ReorderChild would refuse to order against.
        await self.item(andrew, project_id, 'Schema')
        item_id = await self.item(andrew, project_id, 'Prorate charges', 'code')

        placed = await self.call_tool(carl, item_id, 'place_work_item', {'horizon': 'now'})

        self.assertEqual(placed['result'], {'horizon': 'now', 'started': True})
        self.assertEqual(placed['changed'][item_id]['stage'], 'plan')
        await self.refused('Refused', carl, item_id, 'place_work_item', {'horizon': 'someday'})
        await self.refused('InvalidRequest', carl, item_id, 'place_work_item', {})

    async def test_replacing_the_description_needs_the_version_read(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, description='Old text')
        version = (await self.get(andrew, item_id)).version
        self.assertIn(f"Version {version}: pass it as `base_version`", await self.text(carl, item_id))

        missing = await self.refused('Refused', carl, item_id, 'update_work_item', {'description': 'New text'})
        await self.update(andrew, item_id, title='Renamed meanwhile')
        behind = await self.refused('Refused', carl, item_id, 'update_work_item', {'description': 'New text', 'base_version': version})
        out = await self.call_tool(carl, item_id, 'update_work_item', {'description': 'New text', 'base_version': version + 1})

        self.assertIn('base_version', missing)
        self.assertIn(f"it is now version {version + 1}", behind)
        self.assertEqual(out['result']['version'], version + 2)
        self.assertEqual((await self.get(andrew, item_id)).description, 'New text')

    async def test_a_long_document_and_description_are_parts(self):
        andrew, carl, _, _, item_id = await self.code_task(description='\n'.join(f"Requirement {n}" for n in range(1, 101)))
        await self.submit(carl, item_id, '\n'.join(f"Step {n}" for n in range(1, 201)))

        place = await self.open_place(andrew, item_id)
        rest = await self.text(andrew, item_id, part='document', offset=120, limit=5)

        self.assertEqual(place.parts, ('document', 'description'))
        self.assertInOrder(place.text, 'Your decision', '## Under review: Plan, attempt 1 · Document', 'Step 40\n', 'part="document", offset=41',
                           '## Description', 'Requirement 40\n', 'part="description", offset=41', '## Open threads')
        self.assertNotIn('Step 41', place.text)
        self.assertInOrder(rest, 'reading: part document, lines 120–124 of 200', 'Step 120', 'Step 124')

    async def test_a_viewer_reads_and_comments_and_changes_nothing_else(self):
        andrew, carl, dana, _, item_id = await self.code_task()
        stranger = await self.create_user('stranger')

        comment = await self.call_tool(dana, item_id, 'comment', {'body': 'Does this cover refunds?'})

        self.assertIn(f"- you (", await self.text(dana, item_id))
        self.assertEqual((await self.get(andrew, comment['result']['comment_id'])).owner, dana.principal_entity_id)
        for tool, params in (('update_work_item', {'title': 'Mine'}), ('place_work_item', {'horizon': 'later'}),
                             ('submit_stage', {'content': PLAN}), ('move_to_stage', {'stage': 'build'}), ('complete_work_item', {}),
                             ('delete', {})):
            await self.refused('Refused', dana, item_id, tool, params)
        await self.refused('NotFound', stranger, item_id, 'comment', {'body': 'Hello'})
        await self.refused('InvalidRequest', dana, item_id, 'comment', {'body': ''})
        item = await self.get(andrew, item_id)
        self.assertEqual((item.title, item.horizon, item.stage, item.done_at), ('Prorate charges', 'now', 'plan', None))

    async def test_delete_removes_the_item_and_stale_writes_are_refused(self):
        andrew, carl, _, project_id, item_id = await self.code_task()
        seen = (await self.open_place(carl, item_id)).version
        await self.comment(andrew, item_id)

        await self.refused('Stale', carl, item_id, 'delete', seen_version=seen)
        out = await self.call_tool(carl, item_id, 'delete')

        self.assertIsNone(out['address'])
        self.assertTrue(await self.gone(andrew, item_id))
        self.assertNotIn(item_id, await self.text(andrew, project_id))


class WalkTests(AgentViewTestCase):
    async def test_an_agent_takes_a_code_task_from_created_to_done(self):
        """Carl works as the item's agent and Andrew owns it; every step is a tool call at a place."""
        andrew, carl, _, project_id = await self.team()
        me, owner = carl.principal_entity_id, andrew.principal_entity_id
        # An earlier item: see test_placing_an_item_in_its_start_horizon_starts_it.
        await self.complete(andrew, await self.item(andrew, project_id, 'Schema'))

        created = await self.call_tool(carl, project_id, 'create_work_item', {
            'title': 'Prorate charges', 'type': 'code', 'owned_by': owner, 'agent': me})
        item_id = created['result']['work_item_id']
        self.assertEqual((created['result']['label'], created['result']['started']), ('BILL-2', False))
        self.assertIn(f"- BILL-2 Prorate charges · code · not started · owner andrew · agent you · {item_id}",
                      (await self.text(carl, project_id)).split('## Horizon: Intake')[1].split('## Horizon: Now')[0])

        placed = await self.call_tool(carl, item_id, 'place_work_item', {'horizon': 'now'})
        self.assertTrue(placed['result']['started'])
        self.assertIn(f"- BILL-2 Prorate charges · Plan · working · doer you · in Billing · {item_id}", await self.text(carl, '/tracks'))
        self.assertIn('Your move: do Plan (attempt 1), then call `submit_stage` with the Document in `content`: Markdown.',
                      await self.text(carl, item_id))

        submitted = await self.call_tool(carl, item_id, 'submit_stage', {'content': PLAN})
        self.assertEqual((submitted['result']['stage'], submitted['result']['done']), ('plan_review', False))
        self.assertIn(item_id, (await self.text(andrew, '/tracks')).split('## Yours to do')[0])
        self.assertInOrder(await self.text(andrew, item_id), 'Your decision: Plan review reviews Plan (attempt 1).',
                           '## Under review: Plan, attempt 1 · Document', '**Goal.** Prorate charges.')

        sent_back = await self.call_tool(andrew, item_id, 'decide_stage', {
            'decision': 'changes_requested', 'note': 'Say what happens on a downgrade.'})
        self.assertEqual((sent_back['result']['stage'], sent_back['result']['done']), ('plan', False))
        revising = await self.text(carl, item_id)
        self.assertInOrder(revising, 'Your move: do Plan (attempt 2), answering the note under Changes asked for',
                           '## Changes asked for (Plan, attempt 2)', 'Say what happens on a downgrade.',
                           'changes requested by andrew')
        self.assertIn(f"revising, attempt 2 · doer you · in Billing · {item_id}", await self.text(carl, '/tracks'))

        await self.call_tool(carl, item_id, 'submit_stage', {'content': PLAN + '\n\n2. A downgrade is credited.'})
        approved = await self.call_tool(andrew, item_id, 'decide_stage', {'decision': 'approved'})
        self.assertEqual((approved['result']['stage'], approved['result']['done']), ('build', False))
        self.assertIn('Your move: do Build (attempt 1), then call `submit_stage` with the Pull request in `content`',
                      await self.text(carl, item_id))

        await self.refused('Refused', carl, item_id, 'submit_stage', {'content': '  '})
        opened = await self.call_tool(carl, item_id, 'submit_stage', {'content': '#42 on acme/app'})
        self.assertEqual(opened['result']['stage'], 'code_review')
        self.assertIn('Pull request: #42 on acme/app', await self.text(andrew, item_id))
        finished = await self.call_tool(andrew, item_id, 'decide_stage', {'decision': 'approved'})
        self.assertEqual(finished['result'], {'stage': None, 'run_id': None, 'done': True})

        done = await self.open_place(carl, item_id)
        self.assertInOrder(
            done.text, 'Done 2', '1. `plan` · Plan (work, agent, hands over Document): done in 2 attempts',
            '2. `plan_review` · Plan review (review, owner decides): approved in 2 attempts',
            '3. `build` · Build (work, agent, hands over Pull request): done',
            '4. `code_review` · Code review (review, owner decides): approved', '## Runs (6)',
            'handed over Pull request: #42 on acme/app ', 'approved by andrew',
            '## Document (Plan, attempt 2)', '2. A downgrade is credited.')
        self.assertEqual(done.tools[0], 'reopen_work_item')
        self.assertInOrder(await self.text(carl, project_id), '0 open, 2 done.', '## Done (2)', f"- BILL-2 Prorate charges · code · done ")
        home = await self.text(andrew, '/tracks')
        self.assertInOrder(home, 'decision (0)', 'to do (0)')
        self.assertEqual([(r.stage, r.attempt) for r in await self.runs(andrew, item_id)],
                         [('plan', 1), ('plan_review', 1), ('plan', 2), ('plan_review', 2), ('build', 1), ('code_review', 1)])


class TypeViewAndRunPlaceTests(AgentViewTestCase):
    async def test_a_type_lists_its_stages_and_is_changed_and_deleted_there(self):
        andrew, carl, dana, project_id = await self.team()
        types = await self.types(andrew, project_id)
        code, bug = types['code'].entity_id, types['bug'].entity_id

        place = await self.open_place(dana, code)

        self.assertInOrder(
            place.text, 'Work item type: Coding task', 'Slug: `code` (never changes) · Icon: wrench · Colour: cobalt',
            f"In: Billing · {project_id}", 'New items: start by themselves in Now (`now`)', '## Stages (4)',
            '1. `plan` · Plan · work · doer: agent · hands over: Document (`document`)',
            '2. `plan_review` · Plan review · review · the owner decides; changes go back to Plan',
            '3. `build` · Build · work · doer: agent · hands over: Pull request (`pull_request`)',
            '4. `code_review` · Code review · review · the owner decides; changes go back to Build',
            "A work stage hands over one of the project's artifacts")
        self.assertEqual(place.tools, ('update_work_item_type', 'delete_work_item_type'))
        task_text = await self.text(dana, types['task'].entity_id)
        self.assertIn('None: an item of this type is open, then done.', task_text)
        self.assertNotIn('New items', task_text)
        self.assertInOrder(await self.text(dana, bug), 'New items: are started by hand', '## Stages (2)',
                           '1. `fix` · Fix · work · doer: agent · hands over: Pull request (`pull_request`)',
                           '2. `review` · Review · review · the owner decides; changes go back to Fix')

        await self.refused('Refused', dana, code, 'update_work_item_type', {'name': 'Mine'})
        await self.refused('InvalidRequest', carl, code, 'update_work_item_type', {'color': 'pink'})
        await self.call_tool(carl, code, 'update_work_item_type', {'start_in': None, 'stages': [
            {'id': 'plan', 'name': 'Design', 'doer': 'owner', 'hands_over': 'document'},
            {'id': 'plan_review', 'name': 'Design review', 'kind': 'review'}, {'name': 'Ship'}]})
        self.assertInOrder(await self.text(carl, code), 'New items: are started by hand', '## Stages (3)',
                           '1. `plan` · Design · work · doer: owner · hands over: Document (`document`)',
                           '2. `plan_review` · Design review · review · the owner decides; changes go back to Design',
                           '3. `ship` · Ship · work · doer: agent · hands over: nothing')
        first = await self.refused('Refused', carl, code, 'update_work_item_type', {'stages': [{'name': 'Look', 'kind': 'review'}]})
        unknown = await self.refused('Refused', carl, code, 'update_work_item_type', {'stages': [{'name': 'Ship', 'hands_over': 'report'}]})
        self.assertIn('a review comes after the work stage it reviews', first)
        self.assertIn('It has: pull_request, document', unknown)

        await self.item(andrew, project_id, 'Crash', 'bug')
        in_use = await self.refused('Refused', carl, bug, 'delete_work_item_type')
        deleted = await self.call_tool(carl, code, 'delete_work_item_type')
        self.assertIn('1 work item has this type', in_use)
        self.assertIsNone(deleted['address'])
        self.assertEqual(sorted(await self.types(andrew, project_id)), ['bug', 'design_doc', 'epic', 'feature', 'research', 'task'])

    async def test_a_board_says_what_it_shows_and_is_changed_and_deleted_there(self):
        andrew, carl, dana, project_id = await self.team()
        epic = await self.item(andrew, project_id, 'Billing v2', 'epic')
        view_id = await self.view(andrew, project_id, 'Carl on billing', show_count=True, filter={
            'types': ['code'], 'scope': epic, 'owners': ['me', carl.principal_entity_id], 'agents': ['none'],
            'labels': ['q3'], 'states': ['in_progress', 'blocked']})

        place = await self.open_place(dana, view_id)

        self.assertInOrder(
            place.text, 'Board: Carl on billing', f"Of: Billing · {project_id}", 'For: everyone on the project',
            f"Shows: types: code · owners: me, carl ({carl.principal_entity_id}) · agents: none · labels: q3 · "
            f"states: in_progress, blocked · scope: under BILL-1 Billing v2 · {epic}",
            'Its tab shows how many open items match.')
        self.assertEqual(place.tools, ('update_board_view', 'delete'))

        await self.refused('Refused', dana, view_id, 'update_board_view', {'name': 'Mine'})
        await self.refused('InvalidRequest', carl, view_id, 'update_board_view', {'filter': {'states': ['stuck']}})
        await self.call_tool(carl, view_id, 'update_board_view', {'name': 'Everything', 'filter': {}, 'show_count': False})
        self.assertInOrder(await self.text(carl, view_id), 'Board: Everything', 'Shows: every open item', 'does not show')
        self.assertIn(f"- Everything · everyone's · every open item · {view_id}", await self.text(carl, project_id))

        await self.refused('Refused', dana, view_id, 'delete')
        self.assertIsNone((await self.call_tool(carl, view_id, 'delete'))['address'])
        self.assertEqual(len(await self.listed(andrew, BoardView, parent_id=project_id)), 3)

    async def test_a_personal_board_is_a_place_for_its_creator_alone(self):
        andrew, carl, _, project_id = await self.team()
        board_id = await self.view(carl, project_id, "Carl's bugs", personal=True, filter={'types': ['bug']})

        place = await self.open_place(carl, board_id)

        self.assertInOrder(place.text, "Board: Carl's bugs", f"Of: Billing · {project_id}", 'For: you only', 'Shows: types: bug')
        self.assertEqual(place.tools, ('update_board_view', 'delete'))
        with self.assertRaises(AgentError) as raised:
            await self.open_place(andrew, board_id)
        self.assertEqual(raised.exception.code, 'NotFound')
        await self.refused('NotFound', andrew, board_id, 'update_board_view', {'name': 'Taken'})
        await self.call_tool(carl, board_id, 'update_board_view', {'name': 'Mine'})
        self.assertIn(f"- Mine · yours only · types: bug · {board_id}", await self.text(carl, project_id))
        self.assertIsNone((await self.call_tool(carl, board_id, 'delete'))['address'])
        self.assertNotIn('yours only', await self.text(carl, project_id))

    async def test_a_work_run_shows_who_did_it_and_what_it_handed_over(self):
        andrew, carl, dana, _, item_id = await self.code_task()
        await self.submit(carl, item_id, '\n'.join(f"Step {n}" for n in range(1, 101)))
        first = (await self.runs(andrew, item_id))[0]

        place = await self.open_place(dana, first.entity_id)

        self.assertInOrder(
            place.text, 'Run: Plan, attempt 1 · work', f"Of: BILL-1 Prorate charges · {item_id}",
            'Doer: carl · Hands over: Document (document: Markdown)', 'Started: 2', ' · Handed over: 2', ' by carl',
            '## Document', 'Step 40\n', 'part="document", offset=41', '`submit_stage`, `decide_stage` and `move_to_stage`')
        self.assertEqual((place.tools, place.parts), ((), ('document',)))
        self.assertNotIn('Decision', place.text)
        self.assertNotIn('the run its item is in now', place.text)
        self.assertIn('Step 99', await self.text(dana, first.entity_id, part='document', search='Step 99'))

    async def test_a_review_run_shows_the_decision_and_the_run_it_began_shows_the_note(self):
        andrew, carl, dana, _, item_id = await self.code_task()
        await self.submit(carl, item_id, PLAN)
        waiting = await self.text(carl, (await self.runs(andrew, item_id))[1].entity_id)
        await self.decide(andrew, item_id, 'changes_requested', note='Too long.\nCut it to ten steps.')
        first, review, second = await self.runs(andrew, item_id)

        decided = await self.open_place(dana, review.entity_id)

        self.assertInOrder(waiting, 'Run: Plan review, attempt 1 · review', f"{item_id} · the run its item is in now",
                           "Doer: andrew · A review: the owner's decision on what the work stage before it handed over",
                           'Started: 2', ' · Not decided')
        self.assertInOrder(decided.text, 'Run: Plan review, attempt 1 · review', 'Doer: andrew', 'Started: 2',
                           'Decision: changes requested by andrew (', '## Note', 'Too long.\nCut it to ten steps.')
        self.assertEqual((decided.tools, decided.parts), ((), ('note',)))
        self.assertNotIn('## Document', decided.text)
        current = await self.open_place(carl, second.entity_id)
        self.assertInOrder(current.text, 'Run: Plan, attempt 2 · work', f"{item_id} · the run its item is in now", 'Doer: you',
                           'Not handed over', '## Changes asked for', 'This run began when a review sent the item back with this note.',
                           'Too long.\nCut it to ten steps.')
        self.assertEqual(current.parts, ('note',))
        self.assertNotIn('## Document', current.text)
        self.assertNotIn('Decision', current.text)
        self.assertIn('asked to change: Too long. Cut it to ten steps.', await self.text(carl, item_id))

    async def test_a_text_run_shows_what_was_handed_over_on_one_line(self):
        andrew, carl, _, _, item_id = await self.code_task()
        await self.submit(carl, item_id, PLAN)
        await self.decide(andrew, item_id)
        await self.submit(carl, item_id, PR)

        place = await self.open_place(andrew, (await self.runs(andrew, item_id))[2].entity_id)

        self.assertInOrder(place.text, 'Run: Build, attempt 1 · work',
                           'Hands over: Pull request (text: one line of any text, such as a link or a number)', f"Pull request: {PR}")
        self.assertEqual(place.parts, ())

    async def test_set_artifacts_changes_what_stages_can_hand_over(self):
        andrew, carl, dana, project_id = await self.team()
        kept = [{'id': 'pull_request', 'name': 'Pull request', 'form': 'text'}, {'id': 'document', 'name': 'Plan', 'form': 'document'}]

        out = await self.call_tool(carl, project_id, 'set_artifacts', {'artifacts': [
            *kept, {'name': 'Brief', 'form': 'entity', 'entity_type': 'tracks.Project'}, {'name': 'Demo', 'form': 'entity'}]})
        in_use = await self.refused('Refused', carl, project_id, 'set_artifacts', {'artifacts': kept[:1]})
        same_name = await self.refused('Refused', carl, project_id, 'set_artifacts', {'artifacts': [
            *kept, {'name': 'plan', 'form': 'text'}]})
        await self.refused('InvalidRequest', carl, project_id, 'set_artifacts', {'artifacts': [{'name': 'Report', 'form': 'file'}]})
        await self.refused('Refused', dana, project_id, 'set_artifacts', {'artifacts': kept})

        self.assertEqual(out['result'], {'artifacts': ['pull_request', 'document', 'brief', 'demo']})
        self.assertIn("Coding task's stage 'Plan' hands over 'Plan'. Change the stage first.", in_use)
        self.assertIn("Two artifacts can't have the same name", same_name)
        self.assertInOrder(
            await self.text(dana, project_id), 'Plan (work, agent, hands over Plan) → Plan review (review, owner decides)',
            '## Artifacts (4)', '- `pull_request` · Pull request · text:', '- `document` · Plan · document: Markdown',
            '- `brief` · Brief · entity: the identifier of a tracks.Project',
            '- `demo` · Demo · entity: the identifier of an entity you can read', '## Boards')

    async def test_a_stage_that_hands_over_an_entity_says_what_to_give_and_shows_what_was_given(self):
        andrew, carl, _, project_id = await self.team()
        await self.call_tool(andrew, project_id, 'set_artifacts', {'artifacts': [
            {'id': 'pull_request', 'name': 'Pull request', 'form': 'text'}, {'id': 'document', 'name': 'Document', 'form': 'document'},
            {'name': 'Brief', 'form': 'entity', 'entity_type': 'tracks.Project'}]})
        await self.work_item_type(andrew, project_id, 'spike', 'Spike', stages=[
            {'name': 'Draft', 'hands_over': 'brief'}, {'name': 'Check', 'kind': 'review'}, {'name': 'Tidy'}])
        item_id = await self.item(andrew, project_id, 'Try the gateway', 'spike', agent=carl.principal_entity_id)
        await self.start(andrew, item_id)

        self.assertIn('Your move: do Draft (attempt 1), then call `submit_stage` with the Brief in `content`: '
                      'the identifier of a tracks.Project.', await self.text(carl, item_id))
        wrong = await self.refused('Refused', carl, item_id, 'submit_stage', {'content': item_id})
        await self.call_tool(carl, item_id, 'submit_stage', {'content': project_id})

        self.assertIn('a tracks.Project', wrong)
        self.assertInOrder(await self.text(andrew, item_id), 'Your decision: Check reviews Draft (attempt 1).',
                           f"handed over Brief: {project_id} ", '## Under review: Draft, attempt 1 · Brief', f"Brief: {project_id}")
        await self.decide(andrew, item_id)
        self.assertIn('Your move: do Tidy (attempt 1), then call `submit_stage`; the stage hands over nothing, so `content` is optional.',
                      await self.text(carl, item_id))

    async def test_a_thread_is_replied_to_resolved_and_deleted_at_its_place(self):
        andrew, carl, dana, _, item_id = await self.code_task()
        thread = await self.comment(carl, item_id)

        reply = await self.call_tool(dana, thread, 'reply', {'body': 'I think so.'})
        place = await self.open_place(andrew, thread)

        self.assertInOrder(place.text, f"Thread (open) on Prorate charges · {item_id}", 'carl (', f"Should downgrades credit? · {thread}",
                           '- dana (', f"I think so. · {reply['result']['comment_id']}")
        self.assertEqual(place.tools, ('reply', 'update_comment', 'delete'))
        await self.refused('Refused', andrew, thread, 'update_comment', {'body': "Someone else's words"})
        await self.call_tool(andrew, thread, 'update_comment', {'resolved': True})
        self.assertInOrder(await self.text(andrew, item_id), '## Open threads (0)', '1 resolved thread')
        self.assertIn('Thread (resolved)', await self.text(andrew, thread))
        await self.call_tool(carl, thread, 'delete')
        self.assertEqual(await self.listed(andrew, Comment), [])


class CatalogPlaceTests(AgentViewTestCase):
    async def built_in(self, principal) -> tuple:
        [root] = await self.listed(principal, Catalog)
        kinds = {t.slug: t for t in await self.listed(principal, WorkItemType, parent_id=root.entity_id)}
        return root.entity_id, kinds

    async def test_the_catalog_lists_each_built_in_type_and_how_to_add_it(self):
        stranger = await self.create_user('stranger')
        catalog_id, kinds = await self.built_in(stranger)

        place = await self.open_place(stranger, catalog_id)

        self.assertEqual(place.tools, ())
        self.assertIn('`copy_of`', place.text)
        self.assertInOrder(
            place.text, '## Types (7)', '- `epic` · Epic', '- `feature` · Feature', '- `task` · Task',
            f"- `code` · Coding task · {kinds['code'].description} · Plan (work, agent, hands over Document) → "
            f"Plan review (review, owner decides) → Build (work, agent, hands over Pull request) → "
            f"Code review (review, owner decides) · {kinds['code'].entity_id}",
            '- `bug` · Bug', '- `research` · Research', '- `design_doc` · Design doc')

    async def test_a_built_in_type_says_how_to_copy_it_and_has_no_tools(self):
        stranger = await self.create_user('stranger')
        _, kinds = await self.built_in(stranger)

        place = await self.open_place(stranger, kinds['code'].entity_id)

        self.assertEqual(place.tools, ())
        self.assertInOrder(place.text, 'Work item type: Coding task', kinds['code'].description,
                           f"`copy_of` {kinds['code'].entity_id}", 'start by themselves in `now`')

    async def test_a_project_points_at_the_catalog_and_adds_a_type_from_it(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        catalog_id, kinds = await self.built_in(andrew)
        self.assertIn(f"a built-in one from the type catalog ({catalog_id}) with `copy_of`", await self.text(andrew, project_id))

        added = await self.call_tool(andrew, project_id, 'create_work_item_type', {'copy_of': kinds['research'].entity_id})

        self.assertEqual(added['result']['slug'], 'research_2')
        self.assertIn(f"- `research_2` · Research 2 · Investigate", await self.text(andrew, project_id))


class VocabularyTests(AgentViewTestCase):
    async def test_no_place_uses_a_word_tracks_dropped(self):
        andrew, carl, _, project_id, item_id = await self.code_task(description='Charge by the day.')
        await self.submit(carl, item_id, PLAN)
        await self.decide(andrew, item_id, 'changes_requested', note='Shorter')
        thread = await self.comment(carl, item_id)
        first, review, run = [r.entity_id for r in await self.runs(andrew, item_id)]
        kind = (await self.types(andrew, project_id))['code'].entity_id
        view = (await self.listed(andrew, BoardView, parent_id=project_id))[0].entity_id
        own = await self.view(andrew, project_id, 'Mine', personal=True)
        [built_in] = await self.listed(andrew, Catalog)
        bug = next(t for t in await self.listed(andrew, WorkItemType, parent_id=built_in.entity_id) if t.slug == 'bug')

        for at in ('/tracks', project_id, item_id, first, review, run, kind, view, own, thread, built_in.entity_id,
                   bug.entity_id):
            text = (await self.text(andrew, at)).lower()
            for dropped in ('status', 'column', 'inbox', 'reviewer', 'board view', 'a view', 'phase', 'produces',
                            'approval', 'approves'):
                self.assertNotIn(dropped, text, at)
