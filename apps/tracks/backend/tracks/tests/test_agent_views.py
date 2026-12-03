"""Tracks' agent views (TRACKS_TDD.md, H.3): what each place shows and what its tools do."""
from graphcore.agent_frontend import AgentError

from tracks.entities import Artifact, Comment, Project, WorkItem
from tracks.tests.support import PR, TracksTestCase


class AgentViewTests(TracksTestCase):
    async def reviewable(self):
        """The team's project with a story Andrew attached a PR to."""
        andrew, carl, dana, project_id = await self.team()
        epic_id = await self.item(andrew, project_id)
        story_id = await self.item(andrew, epic_id, 'Needs my review list', 'story')
        artifact_id = await self.artifact(andrew, story_id)
        return andrew, carl, dana, project_id, epic_id, story_id, artifact_id

    # --- home and inbox ---

    async def test_home_lists_my_projects_and_the_ones_shared_with_me(self):
        andrew, carl, _, project_id = await self.team()
        own = await self.project(carl, "Carl's own")

        place = await self.open_place(carl, '/tracks')

        mine, shared = place.text.split('## Shared with me')
        self.assertIn(own, mine)
        self.assertIn(project_id, shared)
        self.assertNotIn(project_id, mine)
        self.assertIn('create_project', place.tools)

    async def test_home_says_how_many_artifacts_need_my_review(self):
        andrew, carl, _, _, _, _, artifact_id = await self.reviewable()
        self.assertIn('0 artifacts need your review', (await self.open_place(carl, '/tracks')).text)

        await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)

        place = await self.open_place(carl, '/tracks')
        self.assertIn('1 artifact needs your review', place.text)
        self.assertIn('/tracks/inbox', place.text)

    async def test_create_project_from_home(self):
        andrew = await self.create_user('andrew')

        out = await self.call_tool(andrew, '/tracks', 'create_project', {'name': 'Tracks'})

        project = await self.get_entity(andrew, out['result']['project_id'])
        self.assertEqual((project.name, project.owner), ('Tracks', andrew.principal_entity_id))

    async def test_the_inbox_sorts_reviews_into_its_three_sections(self):
        andrew, carl, _, _, _, story_id, artifact_id = await self.reviewable()
        other = await self.artifact(andrew, story_id, type='document', title='Inbox design')
        decided = await self.artifact(andrew, story_id, type='pr', title='Inbox scope')
        await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.request_review(andrew, other, reviewer=andrew.principal_entity_id)
        await self.decide(carl, await self.request_review(andrew, decided, reviewer=carl.principal_entity_id))

        carls = (await self.open_place(carl, '/tracks/inbox')).text
        andrews = (await self.open_place(andrew, '/tracks/inbox')).text

        needs, rest = carls.split('## Waiting on others')
        self.assertIn(artifact_id, needs)
        self.assertIn('Needs my review (1)', needs)
        self.assertIn('requested by andrew', needs)
        self.assertNotIn(other, needs)
        waiting, recent = andrews.split('## Waiting on others')[1].split('## Recently decided')
        self.assertIn(artifact_id, waiting)
        self.assertIn('waiting on carl', waiting)
        self.assertNotIn(other, waiting)
        self.assertIn(other, andrews.split('## Waiting on others')[0])
        self.assertIn(decided, recent)
        self.assertIn('approved by carl', recent)

    async def test_a_change_request_waits_on_the_requester_until_they_ask_again(self):
        andrew, carl, _, _, _, _, artifact_id = await self.reviewable()
        review_id = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.decide(carl, review_id, 'changes_requested', note='Group by project')

        waiting = (await self.open_place(carl, '/tracks/inbox')).text.split('## Waiting on others')[1].split('## Recently')[0]
        self.assertIn(artifact_id, waiting)
        self.assertIn('you requested changes', waiting)

        await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        text = (await self.open_place(carl, '/tracks/inbox')).text
        self.assertIn(artifact_id, text.split('## Waiting on others')[0])
        self.assertNotIn(artifact_id, text.split('## Waiting on others')[1].split('## Recently')[0])

    async def test_the_inbox_shows_nothing_of_a_project_i_cannot_read(self):
        andrew, carl, _, _, _, _, artifact_id = await self.reviewable()
        stranger = await self.create_user('stranger')
        await self.request_review(andrew, artifact_id, reviewer=stranger.principal_entity_id)

        text = (await self.open_place(stranger, '/tracks/inbox')).text

        self.assertNotIn(artifact_id, text)
        self.assertIn('Needs my review (0)', text)

    # --- project ---

    async def test_a_project_lists_its_vocabulary_boards_outline_and_pipeline(self):
        andrew, carl, _, project_id, epic_id, story_id, artifact_id = await self.reviewable()
        await self.work_item_type(andrew, project_id, custom_fields=[{'name': 'question', 'label': 'Question'}])
        await self.status(andrew, project_id)
        board_id = await self.board(andrew, project_id)
        task_id = await self.item(andrew, story_id, 'Query', 'task')
        await self.request_review(andrew, artifact_id)

        place = await self.open_place(andrew, project_id)

        for expected in ('`epic` · Epic · level 1', '`spike` · Spike · level 3 · fields: question (Question) · custom',
                         '`pr` · PR', '`in_qa` · In QA · custom', '`blocked` · Blocked',
                         board_id, epic_id, story_id, '1 more under it', '0 draft · 1 in review · 0 approved'):
            self.assertIn(expected, place.text)
        self.assertNotIn(task_id, place.text)
        self.assertEqual(set(place.tools), {'create_work_item', 'create_board', 'update_project',
                                            'create_work_item_type', 'create_artifact_type', 'create_status'})

    async def test_project_tools_create_in_the_project(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        item = await self.call_tool(andrew, project_id, 'create_work_item', {'title': 'Review inbox', 'type': 'epic'})
        board = await self.call_tool(andrew, project_id, 'create_board', {'name': 'Delivery'})
        await self.call_tool(andrew, project_id, 'create_status', {'slug': 'in_qa', 'name': 'In QA'})

        self.assertEqual((await self.get_entity(andrew, item['result']['work_item_id'])).parent_id, project_id)
        self.assertEqual((await self.get_entity(andrew, board['result']['board_id'])).parent_id, project_id)
        self.assertIn('`in_qa`', (await self.open_place(andrew, project_id)).text)

    async def test_an_unknown_slug_is_refused_with_the_ones_that_exist(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        with self.assertRaises(AgentError) as refused:
            await self.call_tool(andrew, project_id, 'create_work_item', {'title': 'X', 'type': 'saga'})

        self.assertIn('epic', str(refused.exception))
        self.assertEqual(await self.listed(andrew, WorkItem), [])

    # --- board ---

    async def test_a_board_shows_a_column_per_status_and_what_it_leaves_out(self):
        andrew, _, _, project_id, epic_id, story_id, _ = await self.reviewable()
        await self.update(andrew, story_id, status='started')
        bug_id = await self.item(andrew, project_id, 'Crash', 'bug', status='blocked')
        board_id = await self.board(andrew, project_id, types=['story', 'bug'], statuses=['not_started', 'started'])

        place = await self.open_place(andrew, board_id)

        started = place.text.split('## Started')[1].split('##')[0]
        self.assertIn(story_id, started)
        self.assertNotIn(epic_id, place.text)
        self.assertNotIn(bug_id, place.text)
        self.assertIn('Blocked (`blocked`): 1 work item', place.text)
        self.assertIn('Shows: Story, Bug', place.text)
        self.assertEqual(set(place.tools), {'update_board', 'delete'})

    async def test_moving_a_card_is_updating_the_items_status(self):
        andrew, _, _, project_id, epic_id, _, _ = await self.reviewable()
        board_id = await self.board(andrew, project_id)

        await self.call_tool(andrew, epic_id, 'update_work_item', {'status': 'completed'})

        completed = (await self.open_place(andrew, board_id)).text.split('## Completed')[1]
        self.assertIn(epic_id, completed)

    # --- work item ---

    async def test_a_work_item_shows_its_path_fields_children_artifacts_and_threads(self):
        andrew, carl, _, project_id, epic_id, story_id, artifact_id = await self.reviewable()
        await self.work_item_type(andrew, project_id, custom_fields=[{'name': 'question', 'label': 'Question'}])
        spike_id = await self.item(andrew, epic_id, 'Try it', 'spike', description='Find out.',
                                   fields={'question': 'Is it fast?'}, refs=[story_id, 'gc://elsewhere/9Zz'],
                                   assignee=carl.principal_entity_id)
        child_id = await self.item(andrew, spike_id, 'Measure', 'task')
        spike_artifact = await self.artifact(andrew, spike_id, title='Benchmark PR')
        thread_id = await self.comment(carl, spike_id, 'Which dataset?')
        await self.comment(andrew, thread_id, 'Production sample')
        resolved = await self.comment(carl, spike_id, 'Old question')
        from tracks.strategies import EditComment
        await self.run_as(andrew, EditComment, resolved, resolved=True)

        place = await self.open_place(andrew, spike_id)

        for expected in ('Work item: Try it', 'Type: Spike (`spike`)', 'Status: Not started (`not_started`)',
                         'Assigned to: carl', project_id, epic_id, 'Find out.', 'Question (`question`): Is it fast?',
                         child_id, spike_artifact, 'Benchmark PR · draft', story_id,
                         'gc://elsewhere/9Zz: not available', 'Open threads (1)', 'Which dataset?',
                         'Production sample', '1 resolved thread'):
            self.assertIn(expected, place.text)
        self.assertNotIn('Old question', place.text)
        self.assertIn(f"Version {(await self.get_entity(andrew, spike_id)).version}", place.text)
        self.assertIn('description', place.parts)
        self.assertEqual(set(place.tools), {'update_work_item', 'create_work_item', 'attach_artifact', 'comment',
                                            'move', 'delete'})

    async def test_work_item_tools_act_on_the_item(self):
        andrew, _, _, project_id, epic_id, story_id, _ = await self.reviewable()

        child = await self.call_tool(andrew, story_id, 'create_work_item', {'title': 'Query', 'type': 'task'})
        attached = await self.call_tool(andrew, story_id, 'attach_artifact',
                                        {'type': 'document', 'links': [epic_id], })
        thread = await self.call_tool(andrew, story_id, 'comment', {'body': 'Group by project?'})
        await self.call_tool(andrew, story_id, 'move', {'parent_id': project_id})

        self.assertEqual((await self.get_entity(andrew, child['result']['work_item_id'])).parent_id, story_id)
        self.assertEqual((await self.get_entity(andrew, attached['result']['artifact_id'])).title, 'Review inbox')
        self.assertEqual((await self.get_entity(andrew, thread['result']['comment_id'])).parent_id, story_id)
        self.assertEqual((await self.get_entity(andrew, story_id)).parent_id, project_id)

    async def test_a_stale_description_is_refused_and_says_the_current_version(self):
        andrew, carl, _, _, epic_id, _, _ = await self.reviewable()
        version = (await self.get_entity(andrew, epic_id)).version
        await self.update(andrew, epic_id, description="Andrew's", base_version=version)

        with self.assertRaises(AgentError) as refused:
            await self.call_tool(carl, epic_id, 'update_work_item', {'description': "Carl's", 'base_version': version})

        self.assertIn(f"version {version + 1}", str(refused.exception))
        self.assertEqual((await self.get_entity(andrew, epic_id)).description, "Andrew's")

    async def test_a_viewer_sees_the_tools_and_is_refused_by_the_strategy(self):
        andrew, _, dana, _, epic_id, _, _ = await self.reviewable()

        place = await self.open_place(dana, epic_id)
        self.assertIn('update_work_item', place.tools)
        with self.assertRaises(AgentError):
            await self.call_tool(dana, epic_id, 'update_work_item', {'status': 'started'})
        await self.call_tool(dana, epic_id, 'comment', {'body': 'Looks right'})

        self.assertEqual((await self.get_entity(andrew, epic_id)).status, 'not_started')

    async def test_a_stranger_cannot_open_a_work_item(self):
        andrew, _, _, _, epic_id, _, _ = await self.reviewable()
        stranger = await self.create_user('stranger')

        with self.assertRaises(AgentError):
            await self.open_place(stranger, epic_id)

    # --- artifact ---

    async def test_an_artifact_places_what_it_links_to_in_full(self):
        andrew, _, _, _, epic_id, story_id, _ = await self.reviewable()
        await self.update(andrew, epic_id, description='The epic, in full.',
                          base_version=(await self.get_entity(andrew, epic_id)).version)
        artifact_id = await self.artifact(andrew, story_id, type='document', links=[epic_id, PR, 'gc://elsewhere/9Zz'],
                                          title='Design')

        place = await self.open_place(andrew, artifact_id)

        for expected in ('Artifact: Design', 'Type: Document (`document`) · Review status: draft', story_id,
                         'The epic, in full.', f'2. {PR}', '3. gc://elsewhere/9Zz: not available', 'Links (3)',
                         'Reviews (0)'):
            self.assertIn(expected, place.text)

    async def test_decide_review_is_listed_only_while_a_review_is_open(self):
        andrew, carl, _, _, _, _, artifact_id = await self.reviewable()
        self.assertNotIn('decide_review', (await self.open_place(carl, artifact_id)).tools)

        await self.call_tool(andrew, artifact_id, 'request_review', {'reviewer': carl.principal_entity_id})
        place = await self.open_place(carl, artifact_id)
        self.assertIn('decide_review', place.tools)
        self.assertIn('Review status: in review', place.text)
        self.assertIn('andrew asked you', place.text)

        out = await self.call_tool(carl, artifact_id, 'decide_review',
                                   {'decision': 'changes_requested', 'note': 'Group by project'})

        self.assertEqual(out['result']['decision'], 'changes_requested')
        place = await self.open_place(andrew, artifact_id)
        self.assertNotIn('decide_review', place.tools)
        for expected in ('Review status: draft', 'changes requested by carl', 'Note: Group by project'):
            self.assertIn(expected, place.text)

    async def test_a_viewer_asked_to_review_decides_with_decide_review(self):
        andrew, _, dana, _, _, _, artifact_id = await self.reviewable()
        self.assertNotIn('decide_review', (await self.open_place(dana, artifact_id)).tools)
        await self.request_review(andrew, artifact_id, reviewer=dana.principal_entity_id)

        self.assertIn('decide_review', (await self.open_place(dana, artifact_id)).tools)
        out = await self.call_tool(dana, artifact_id, 'decide_review', {'decision': 'approved'})

        self.assertEqual(out['result']['decision'], 'approved')
        self.assertIn('approved by dana', (await self.open_place(andrew, artifact_id)).text)

    async def test_an_artifact_shows_every_round_newest_first(self):
        andrew, carl, _, _, _, _, artifact_id = await self.reviewable()
        first = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.decide(carl, first, 'changes_requested', note='Group by project')
        second = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.decide(carl, second, note='Good now')

        text = (await self.open_place(andrew, artifact_id)).text

        self.assertIn('Reviews (2)', text)
        self.assertLess(text.index('Good now'), text.index('Group by project'))
        self.assertIn('Review status: approved', text)

    async def test_deciding_twice_is_refused_with_the_decision_made(self):
        andrew, carl, _, _, _, _, artifact_id = await self.reviewable()
        review_id = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.decide(carl, review_id)

        with self.assertRaises(AgentError) as refused:
            await self.call_tool(andrew, review_id, 'DecideReview', {'decision': 'changes_requested', 'note': 'Late'})

        self.assertIn('already decided: approved', str(refused.exception))

    # --- types, statuses and threads ---

    async def test_a_built_in_type_or_status_offers_no_tools(self):
        andrew = await self.create_user('andrew')
        _, held = await self.builtins(andrew)
        from tracks.entities import ArtifactType, Status, WorkItemType

        for cls in (WorkItemType, ArtifactType, Status):
            place = await self.open_place(andrew, held[cls][0].entity_id)
            self.assertIn('Built in', place.text)
            self.assertEqual(place.tools, ())

    async def test_a_custom_type_and_status_are_changed_from_their_places(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        type_id = await self.work_item_type(andrew, project_id)
        artifact_type_id = await self.artifact_type(andrew, project_id)
        status_id = await self.status(andrew, project_id)

        place = await self.open_place(andrew, type_id)
        self.assertIn('Slug: `spike`', place.text)
        self.assertIn(project_id, place.text)
        self.assertEqual(set(place.tools), {'update_work_item_type', 'delete_type'})
        self.assertEqual(set((await self.open_place(andrew, artifact_type_id)).tools), {'update_artifact_type', 'delete_type'})
        await self.call_tool(andrew, type_id, 'update_work_item_type', {'name': 'Research spike'})
        await self.call_tool(andrew, status_id, 'update_status', {'name': 'Testing'})
        await self.call_tool(andrew, artifact_type_id, 'delete_type', {})

        self.assertEqual((await self.get_entity(andrew, type_id)).name, 'Research spike')
        self.assertIn('Status: Testing', (await self.open_place(andrew, status_id)).text)
        self.assertTrue(await self.gone(andrew, artifact_type_id))

    async def test_a_thread_shows_its_replies_and_is_replied_to_and_resolved(self):
        andrew, carl, _, _, epic_id, _, _ = await self.reviewable()
        thread_id = await self.comment(carl, epic_id, 'Group by project?')

        await self.call_tool(andrew, thread_id, 'reply', {'body': 'Yes'})
        reply_id = (await self.listed(andrew, Comment, parent_id=thread_id))[0].entity_id
        place = await self.open_place(andrew, reply_id)

        for expected in ('Thread (open)', epic_id, 'carl', 'Group by project?', 'you', 'Yes'):
            self.assertIn(expected, place.text)
        self.assertEqual(set(place.tools), {'reply', 'update_comment', 'delete'})
        await self.call_tool(andrew, thread_id, 'update_comment', {'resolved': True})
        self.assertIn('Thread (resolved)', (await self.open_place(andrew, thread_id)).text)
        self.assertIn('Open threads (0)', (await self.open_place(andrew, epic_id)).text)
