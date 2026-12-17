from graphcore.public.errors import Conflict, Forbidden, InvalidRequest

from tracks.entities import Decision, Project, WorkItem
from tracks.strategies import CompleteWorkItem, DecideStage, MoveToStage, ReopenWorkItem, SubmitStage
from tracks.tests.support import PLAN, PR, REMOTE, TracksTestCase

DO, CHECK = {'name': 'Do'}, {'name': 'Check', 'kind': 'review'}
# The two artifacts a new project has, as a request keeps them.
KEPT = [{'id': 'pull_request', 'name': 'Pull request', 'form': 'text'}, {'id': 'document', 'name': 'Document', 'form': 'document'}]


def at(result: dict) -> tuple:
    """Where a strategy says it left the item: its stage and whether it is done."""
    return result['stage'], result['done']


class StagesTestCase(TracksTestCase):
    async def in_build(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        await self.decide(andrew, item_id)
        return andrew, project_id, agent_id, item_id

    async def in_code_review(self):
        andrew, project_id, agent_id, item_id = await self.in_build()
        await self.submit(andrew, item_id, PR)
        return andrew, project_id, agent_id, item_id

    async def custom(self, stages, agent=True, artifacts=None, **fields):
        """Andrew's started item of a type with these stages, with an agent unless told otherwise."""
        andrew, project_id, agent_id = await self.with_agent()
        if artifacts is not None:
            await self.artifacts(andrew, project_id, artifacts)
        await self.work_item_type(andrew, project_id, 'spike', 'Spike', stages=stages)
        item_id = await self.item(andrew, project_id, 'Try the gateway', 'spike',
                                  agent=agent_id if agent else None, **fields)
        await self.start(andrew, item_id)
        return andrew, project_id, agent_id, item_id


class StageTests(StagesTestCase):
    """A code task goes Plan (hands over a document) → Plan review → Build (hands over a pull request) →
    Code review."""

    # --- the whole way through ----------------------------------------------

    async def test_a_code_task_goes_through_its_stages_to_done(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        self.assertEqual(at(await self.submit(andrew, item_id, PLAN)), ('plan_review', False))
        self.assertEqual(at(await self.decide(andrew, item_id)), ('build', False))
        self.assertEqual(at(await self.submit(andrew, item_id, PR)), ('code_review', False))
        done = await self.decide(andrew, item_id)

        self.assertEqual(done, {'stage': None, 'run_id': None, 'done': True})
        item = await self.get(andrew, item_id)
        self.assertEqual((item.stage, item.run), (None, None))
        self.assertIsNotNone(item.done_at)
        self.assertEqual([(r.stage, r.kind, r.attempt, r.decision) for r in await self.runs(andrew, item_id)], [
            ('plan', 'work', 1, None), ('plan_review', 'review', 1, Decision.APPROVED),
            ('build', 'work', 1, None), ('code_review', 'review', 1, Decision.APPROVED)])

    async def test_a_bug_is_fixed_then_reviewed(self):
        andrew, project_id, agent_id = await self.with_agent()
        item_id = await self.item(andrew, project_id, 'Totals are off by a cent', 'bug', agent=agent_id)

        self.assertEqual((await self.start(andrew, item_id))['stage'], 'fix')
        self.assertEqual(at(await self.submit(andrew, item_id, PR)), ('review', False))
        self.assertEqual(at(await self.decide(andrew, item_id)), (None, True))

    async def test_each_stage_has_its_own_run_and_the_item_points_at_the_current_one(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        first = (await self.get(andrew, item_id)).run

        submitted = await self.submit(andrew, item_id, PLAN)

        plan, review = await self.runs(andrew, item_id)
        self.assertEqual((plan.entity_id, (await self.get(andrew, item_id)).run, submitted['run_id']),
                         (first, review.entity_id, review.entity_id))
        self.assertEqual((review.stage_name, review.kind, review.attempt, review.parent_id), ('Plan review', 'review', 1, item_id))
        self.assertEqual((review.submitted_at, review.decision), (None, None))

    async def test_a_work_run_says_what_its_stage_hands_over(self):
        andrew, project_id, agent_id, item_id = await self.in_build()

        plan, _, build = await self.runs(andrew, item_id)

        self.assertEqual((plan.kind, plan.doer, plan.hands_over, plan.hands_over_name, plan.form, plan.entity_type),
                         ('work', agent_id, 'document', 'Document', 'document', None))
        self.assertEqual((build.kind, build.doer, build.hands_over, build.hands_over_name, build.form, build.entity_type),
                         ('work', agent_id, 'pull_request', 'Pull request', 'text', None))

    async def test_a_review_run_is_the_owners_and_hands_over_nothing(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        review = (await self.runs(andrew, item_id))[-1]

        self.assertEqual((review.kind, review.doer, review.hands_over, review.hands_over_name, review.form, review.content),
                         ('review', andrew.principal_entity_id, None, '', None, ''))

    async def test_a_run_records_what_was_handed_over_by_whom(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now')

        await self.submit(carl, item_id, PLAN)

        run = (await self.runs(andrew, item_id))[0]
        self.assertEqual((run.content, run.submitted_by, run.decision), (PLAN, carl.principal_entity_id, None))
        self.assertIsNotNone(run.submitted_at)

    async def test_a_run_keeps_the_name_and_artifact_its_stage_had_when_it_began(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        code = (await self.types(andrew, project_id))['code']
        plan, *rest = code.stages

        await self.update_type(andrew, code.entity_id, stages=[{**plan, 'name': 'Design', 'hands_over': None}, *rest])
        await self.artifacts(andrew, project_id, [{'id': 'pull_request', 'name': 'Pull request', 'form': 'text'},
                                                     {'id': 'document', 'name': 'Write-up', 'form': 'text'}])

        [run] = await self.runs(andrew, item_id)
        self.assertEqual((run.stage_name, run.hands_over, run.hands_over_name, run.form), ('Plan', 'document', 'Document', 'document'))
        with self.assertRaises(InvalidRequest):
            await self.submit(andrew, item_id)

    async def test_a_run_begun_after_a_artifact_changed_takes_it_as_it_is_now(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        await self.artifacts(andrew, project_id, [
            {'id': 'pull_request', 'name': 'Merge request', 'form': 'entity', 'entity_type': Project.get_entity_type_id()},
            {'id': 'document', 'name': 'Document', 'form': 'document'}])

        await self.decide(andrew, item_id)

        build = (await self.runs(andrew, item_id))[-1]
        self.assertEqual((build.hands_over, build.hands_over_name, build.form, build.entity_type),
                         ('pull_request', 'Merge request', 'entity', Project.get_entity_type_id()))

    # --- what a stage hands over ---------------------------------------------

    async def test_a_stage_that_hands_over_a_document_needs_one(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        for content in (None, '', '  \n'):
            with self.assertRaises(InvalidRequest, msg=content):
                await self.submit(andrew, item_id, content)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))
        [run] = await self.runs(andrew, item_id)
        self.assertIsNone(run.submitted_at)

    async def test_a_document_is_kept_as_it_was_written(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        await self.submit(andrew, item_id, f'\n{PLAN}\n')

        self.assertEqual((await self.runs(andrew, item_id))[0].content, f'\n{PLAN}\n')

    async def test_a_text_artifact_is_any_text_that_is_not_blank(self):
        handed = [PR, '#42', 'http://example.com/pull/1', 'On the branch fix/proration, not pushed yet']
        andrew, project_id, agent_id, item_id = await self.custom([
            {'name': f'Step {n}', 'hands_over': 'pull_request'} for n in range(len(handed))])

        for content in handed:
            await self.submit(andrew, item_id, f'  {content} ')

        self.assertEqual([run.content for run in await self.runs(andrew, item_id)], handed)
        self.assertEqual(await self.progress(andrew, item_id), (None, True))

    async def test_a_text_artifact_is_not_left_blank(self):
        andrew, project_id, agent_id, item_id = await self.in_build()

        for content in (None, '', '   '):
            with self.assertRaises(InvalidRequest, msg=content):
                await self.submit(andrew, item_id, content)

        self.assertEqual(await self.progress(andrew, item_id), ('build', False))

    async def test_a_stage_that_hands_over_nothing_needs_no_content_and_keeps_what_it_is_given(self):
        andrew, project_id, agent_id, item_id = await self.custom([{'name': 'Try'}, {'name': 'Write up'}])

        await self.submit(andrew, item_id)
        await self.submit(andrew, item_id, 'Notes from the write-up')

        tried, written = await self.runs(andrew, item_id)
        self.assertEqual((tried.hands_over, tried.form, tried.content), (None, None, ''))
        self.assertEqual((written.stage, written.content), ('write_up', 'Notes from the write-up'))
        self.assertIsNotNone(tried.submitted_at)

    async def test_submit_takes_content_and_nothing_else(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        for fields in ({'content': PLAN, 'url': PR}, {'document': PLAN}, {'url': PR}, {'content': 7},
                       {'content': PLAN, 'stage': 'build'}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, SubmitStage, item_id, **fields)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

    # --- an artifact that is an entity ---------------------------------------

    async def entity_stage(self, entity_type=None):
        """A started item whose one stage hands over an entity, of `entity_type` when one is given."""
        return await self.custom([{'name': 'Draft', 'hands_over': 'brief'}], artifacts=[
            *KEPT, {'name': 'Brief', 'form': 'entity', 'entity_type': entity_type}])

    async def test_an_entity_artifact_is_the_identifier_of_something_the_submitter_can_read(self):
        andrew, project_id, agent_id, item_id = await self.entity_stage()

        submitted = await self.submit(andrew, item_id, f' {agent_id} ')

        self.assertEqual(at(submitted), (None, True))
        [run] = await self.runs(andrew, item_id)
        self.assertEqual((run.form, run.entity_type, run.content), ('entity', None, agent_id))

    async def test_an_entity_artifact_is_not_blank_unreadable_or_something_else_than_an_identifier(self):
        andrew, project_id, agent_id, item_id = await self.entity_stage()
        stranger = await self.create_user('stranger')
        hidden = await self.project(stranger, 'Hidden')

        for content in (None, '', '  ', hidden, REMOTE, 'the brief', PR, 'gc://nowhere/nothing'):
            with self.assertRaises(InvalidRequest, msg=content):
                await self.submit(andrew, item_id, content)

        self.assertEqual(await self.progress(andrew, item_id), ('draft', False))
        self.assertIsNone((await self.runs(andrew, item_id))[0].submitted_at)

    async def test_an_entity_artifact_of_a_named_type_is_an_entity_of_that_type(self):
        andrew, project_id, agent_id, item_id = await self.entity_stage(Project.get_entity_type_id())

        with self.assertRaises(InvalidRequest) as refused:
            await self.submit(andrew, item_id, item_id)
        self.assertIn(WorkItem.get_entity_type_id(), str(refused.exception))
        self.assertEqual(await self.progress(andrew, item_id), ('draft', False))

        self.assertEqual(at(await self.submit(andrew, item_id, project_id)), (None, True))
        self.assertEqual((await self.runs(andrew, item_id))[0].content, project_id)

    async def test_what_an_entity_artifact_must_be_is_what_the_run_took_when_it_began(self):
        andrew, project_id, agent_id, item_id = await self.entity_stage(Project.get_entity_type_id())

        await self.artifacts(andrew, project_id, [*KEPT, {'id': 'brief', 'name': 'Brief', 'form': 'entity', 'entity_type': None}])

        with self.assertRaises(InvalidRequest):
            await self.submit(andrew, item_id, item_id)

    # --- handing over always moves the item on ---------------------------------

    async def test_handing_over_moves_the_item_to_the_review_when_the_agent_did_the_work(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        submitted = await self.submit(andrew, item_id, PLAN)

        self.assertEqual(at(submitted), ('plan_review', False))
        self.assertEqual([r.doer for r in await self.runs(andrew, item_id)], [agent_id, andrew.principal_entity_id])

    async def test_handing_over_moves_the_item_to_the_review_when_the_owner_did_the_work(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now')

        submitted = await self.submit(andrew, item_id, PLAN)

        self.assertEqual(at(submitted), ('plan_review', False))
        plan, review = await self.runs(andrew, item_id)
        self.assertEqual((plan.doer, review.doer), (andrew.principal_entity_id, andrew.principal_entity_id))
        self.assertEqual((plan.decision, review.decision), (None, None))
        self.assertEqual(at(await self.decide(andrew, item_id)), ('build', False))

    async def test_the_way_through_is_the_same_whoever_hands_the_work_over(self):
        andrew, carl, _, project_id = await self.team()
        own = await self.item(andrew, project_id, 'Own work', 'code', horizon='now')
        agents = await self.item(andrew, project_id, "Agent's work", 'code', horizon='now', agent=project_id)

        by_editor = await self.submit(carl, own, PLAN)
        by_owner = await self.submit(andrew, agents, PLAN)

        self.assertEqual((at(by_editor), at(by_owner)), (('plan_review', False), ('plan_review', False)))

    async def test_an_owner_stage_falls_to_the_owner_even_when_the_item_has_an_agent(self):
        andrew, project_id, agent_id, item_id = await self.custom([{'name': 'Sign off', 'doer': 'owner'}, {'name': 'Try'}])

        sign_off = (await self.runs(andrew, item_id))[0]
        submitted = await self.submit(andrew, item_id)

        self.assertEqual(sign_off.doer, andrew.principal_entity_id)
        self.assertEqual(at(submitted), ('try', False))
        self.assertEqual((await self.runs(andrew, item_id))[1].doer, agent_id)

    async def test_an_agent_stage_falls_to_the_owner_when_the_item_has_no_agent(self):
        andrew, project_id, agent_id, item_id = await self.custom([{'name': 'Try'}], agent=False)

        self.assertEqual((await self.runs(andrew, item_id))[0].doer, andrew.principal_entity_id)

    async def test_a_work_stage_followed_by_a_work_stage_moves_straight_on(self):
        andrew, project_id, agent_id, item_id = await self.custom([{'name': 'Try'}, {'name': 'Write up'}])

        self.assertEqual(at(await self.submit(andrew, item_id)), ('write_up', False))

    async def test_handing_over_the_last_stage_finishes_the_item(self):
        andrew, project_id, agent_id, item_id = await self.custom([{'name': 'Try'}])

        submitted = await self.submit(andrew, item_id)

        self.assertEqual(submitted, {'stage': None, 'run_id': None, 'done': True})
        self.assertIsNone((await self.get(andrew, item_id)).run)

    async def test_a_review_is_decided_not_handed_over(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        for content in (None, 'Another plan'):
            with self.assertRaises(Conflict, msg=content):
                await self.submit(andrew, item_id, content)

        plan, review = await self.runs(andrew, item_id)
        self.assertEqual((plan.content, review.content, review.submitted_at), (PLAN, '', None))
        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))

    async def test_an_item_that_is_not_in_a_stage_has_nothing_to_hand_over_or_decide(self):
        andrew, project_id, agent_id, _ = await self.code_task()
        not_started = await self.item(andrew, project_id, 'Refunds', 'code')
        stageless = await self.item(andrew, project_id, 'Fix typo', 'task')
        done = await self.item(andrew, project_id, 'Shipped', 'code', horizon='now', agent=agent_id)
        await self.complete(andrew, done)
        done_in_review = await self.item(andrew, project_id, 'Shipped too', 'code', horizon='now', agent=agent_id)
        await self.submit(andrew, done_in_review, PLAN)
        await self.complete(andrew, done_in_review)

        for item_id in (not_started, stageless, done, done_in_review):
            with self.assertRaises(Conflict, msg=item_id):
                await self.submit(andrew, item_id, PLAN)
            with self.assertRaises(Conflict, msg=item_id):
                await self.decide(andrew, item_id)

    # --- the owner's decision --------------------------------------------------

    async def test_a_decision_is_made_only_in_a_review_stage(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', agent=project_id)

        for who in (andrew, carl):
            for decision in ('approved', 'changes_requested'):
                with self.assertRaises(Conflict, msg=decision):
                    await self.decide(who, item_id, decision, note='No')

        [run] = await self.runs(andrew, item_id)
        self.assertEqual((run.decision, run.note, await self.progress(andrew, item_id)), (None, '', ('plan', False)))

    async def test_approving_records_the_decision_on_the_review_and_moves_the_item_on(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        decided = await self.decide(andrew, item_id, note='Good plan')

        plan, review, build = await self.runs(andrew, item_id)
        self.assertEqual((review.decision, review.decided_by, review.note), (Decision.APPROVED, andrew.principal_entity_id, 'Good plan'))
        self.assertEqual((review.submitted_by, review.submitted_at), (review.decided_by, review.decided_at))
        self.assertIsNotNone(review.decided_at)
        self.assertEqual((plan.decision, plan.note, build.note), (None, '', ''))
        self.assertEqual((at(decided), decided['run_id']), (('build', False), build.entity_id))

    async def test_approving_the_last_stage_finishes_the_item(self):
        andrew, project_id, agent_id, item_id = await self.in_code_review()

        await self.decide(andrew, item_id)

        self.assertEqual(await self.progress(andrew, item_id), (None, True))

    async def test_only_the_owner_decides(self):
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', agent=project_id)
        await self.submit(carl, item_id, PLAN)

        with self.assertRaises(Forbidden):
            await self.decide(carl, item_id)
        with self.assertRaises(Forbidden):
            await self.decide(carl, item_id, 'changes_requested', note='No')

        review = (await self.runs(andrew, item_id))[-1]
        self.assertEqual((review.decision, await self.progress(andrew, item_id)), (None, ('plan_review', False)))
        await self.decide(andrew, item_id)

    async def test_the_owner_who_decides_is_whoever_owns_the_item_now(self):
        andrew, carl, _, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now', agent=project_id)
        await self.submit(andrew, item_id, PLAN)
        await self.update(andrew, item_id, owned_by=carl.principal_entity_id)

        with self.assertRaises(Forbidden):
            await self.decide(andrew, item_id)
        await self.decide(carl, item_id)

        self.assertEqual((await self.runs(andrew, item_id))[1].decided_by, carl.principal_entity_id)

    async def test_a_decision_is_approved_or_changes_requested(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        for fields in ({}, {'decision': 'rejected'}, {'note': 'Fine'}, {'decision': 'approved', 'reviewer': agent_id},
                       {'decision': 'approved', 'note': 'x' * 100_001}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, DecideStage, item_id, **fields)

        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))

    # --- changes requested -----------------------------------------------------

    async def test_requesting_changes_needs_a_note(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        for fields in ({}, {'note': ''}, {'note': '   '}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.decide(andrew, item_id, 'changes_requested', **fields)

        self.assertEqual(await self.progress(andrew, item_id), ('plan_review', False))
        self.assertEqual(len(await self.runs(andrew, item_id)), 2)

    async def test_requesting_changes_sends_the_item_back_to_the_work_stage_as_a_new_attempt_with_the_note(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        decided = await self.decide(andrew, item_id, 'changes_requested', note=' Credit downgrades too ')

        first, review, second = await self.runs(andrew, item_id)
        self.assertEqual((at(decided), decided['run_id']), (('plan', False), second.entity_id))
        self.assertEqual((first.content, first.decision, first.note), (PLAN, None, ''))
        self.assertEqual((review.decision, review.note, review.decided_by),
                         (Decision.CHANGES_REQUESTED, 'Credit downgrades too', andrew.principal_entity_id))
        self.assertEqual((second.stage, second.kind, second.attempt, second.doer, second.note),
                         ('plan', 'work', 2, agent_id, 'Credit downgrades too'))
        self.assertEqual((second.content, second.decision, second.submitted_at, second.hands_over), ('', None, None, 'document'))
        self.assertEqual((await self.get(andrew, item_id)).run, second.entity_id)

    async def test_a_revised_stage_is_handed_over_and_decided_like_the_first_attempt(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        await self.decide(andrew, item_id, 'changes_requested', note='Credit downgrades too')

        self.assertEqual((await self.submit(andrew, item_id, PLAN + ' v2'))['stage'], 'plan_review')
        await self.decide(andrew, item_id, 'changes_requested', note='And refunds')
        await self.submit(andrew, item_id, PLAN + ' v3')
        self.assertEqual((await self.decide(andrew, item_id))['stage'], 'build')

        self.assertEqual([(r.stage, r.attempt, r.decision, r.note) for r in await self.runs(andrew, item_id)], [
            ('plan', 1, None, ''), ('plan_review', 1, Decision.CHANGES_REQUESTED, 'Credit downgrades too'),
            ('plan', 2, None, 'Credit downgrades too'), ('plan_review', 2, Decision.CHANGES_REQUESTED, 'And refunds'),
            ('plan', 3, None, 'And refunds'), ('plan_review', 3, Decision.APPROVED, ''),
            ('build', 1, None, '')])

    async def test_a_stage_sent_back_needs_its_artifact_again(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        await self.decide(andrew, item_id, 'changes_requested', note='Credit downgrades too')

        with self.assertRaises(InvalidRequest):
            await self.submit(andrew, item_id)
        with self.assertRaises(Conflict):
            await self.decide(andrew, item_id)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

    async def test_changes_go_back_to_the_nearest_work_stage_before_the_review(self):
        andrew, project_id, agent_id, item_id = await self.custom([{'name': 'Try'}, {'name': 'Write up'}, CHECK])
        await self.submit(andrew, item_id)
        await self.submit(andrew, item_id)

        decided = await self.decide(andrew, item_id, 'changes_requested', note='Too thin')

        self.assertEqual(at(decided), ('write_up', False))
        self.assertEqual([(r.stage, r.attempt) for r in await self.runs(andrew, item_id)],
                         [('try', 1), ('write_up', 1), ('check', 1), ('write_up', 2)])

    async def test_the_second_of_two_reviews_sends_the_item_back_to_the_work_they_both_review(self):
        andrew, project_id, agent_id, item_id = await self.custom([DO, CHECK, {'name': 'Sign off', 'kind': 'review'}])
        await self.submit(andrew, item_id)
        await self.decide(andrew, item_id)

        decided = await self.decide(andrew, item_id, 'changes_requested', note='Not yet')

        self.assertEqual(at(decided), ('do', False))
        self.assertEqual(at(await self.submit(andrew, item_id)), ('check', False))
        self.assertEqual([(r.stage, r.attempt) for r in await self.runs(andrew, item_id)],
                         [('do', 1), ('check', 1), ('sign_off', 1), ('do', 2), ('check', 2)])

    async def test_the_attempts_of_one_stage_do_not_count_for_the_next(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        await self.decide(andrew, item_id, 'changes_requested', note='Again')
        await self.submit(andrew, item_id, PLAN)
        await self.decide(andrew, item_id)

        build = (await self.runs(andrew, item_id))[-1]

        self.assertEqual((build.stage, build.attempt, build.note), ('build', 1, ''))

    async def test_a_new_attempt_falls_to_whoever_does_the_stage_now(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        await self.update(andrew, item_id, agent=None)

        await self.decide(andrew, item_id, 'changes_requested', note='Do it yourself')

        self.assertEqual((await self.runs(andrew, item_id))[-1].doer, andrew.principal_entity_id)
        self.assertEqual((await self.submit(andrew, item_id, PLAN))['stage'], 'plan_review')


class MoveToStageTests(StagesTestCase):
    async def test_an_item_is_moved_forwards_past_stages_it_has_not_done(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        moved = await self.move_to(andrew, item_id, 'build')

        plan, build = await self.runs(andrew, item_id)
        self.assertEqual(moved, {'stage': 'build', 'run_id': build.entity_id, 'done': False})
        self.assertEqual((build.kind, build.attempt, build.doer, build.hands_over, build.note),
                         ('work', 1, agent_id, 'pull_request', ''))
        self.assertEqual((plan.submitted_at, plan.content, plan.decision), (None, '', None))
        self.assertEqual((await self.get(andrew, item_id)).run, build.entity_id)

    async def test_an_item_is_moved_back_and_the_stage_begins_again_as_another_attempt(self):
        andrew, project_id, agent_id, item_id = await self.in_build()

        moved = await self.move_to(andrew, item_id, 'plan')

        again = (await self.runs(andrew, item_id))[-1]
        self.assertEqual(at(moved), ('plan', False))
        self.assertEqual((again.stage, again.attempt, again.note, again.content, again.submitted_at), ('plan', 2, '', '', None))
        self.assertEqual(at(await self.submit(andrew, item_id, PLAN)), ('plan_review', False))
        self.assertEqual((await self.runs(andrew, item_id))[-1].attempt, 2)

    async def test_an_item_is_moved_into_a_review_and_decided_there(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        moved = await self.move_to(andrew, item_id, 'code_review')

        review = (await self.runs(andrew, item_id))[-1]
        self.assertEqual((at(moved), review.kind, review.doer), (('code_review', False), 'review', andrew.principal_entity_id))
        with self.assertRaises(Conflict):
            await self.submit(andrew, item_id, PR)
        sent_back = await self.decide(andrew, item_id, 'changes_requested', note='Nothing was built')
        self.assertEqual(at(sent_back), ('build', False))
        self.assertEqual((await self.runs(andrew, item_id))[-1].note, 'Nothing was built')

    async def test_an_item_moved_out_of_a_review_leaves_it_undecided(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()

        await self.move_to(andrew, item_id, 'build')

        plan, review, build = await self.runs(andrew, item_id)
        self.assertEqual((review.decision, review.decided_by, review.submitted_at, build.note), (None, None, None, ''))

    async def test_an_item_that_has_not_started_is_moved_into_a_stage(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', waits_for=[await self.item(andrew, project_id)])

        moved = await self.move_to(andrew, item_id, 'build')

        [run] = await self.runs(andrew, item_id)
        self.assertEqual((at(moved), run.stage, run.attempt), (('build', False), 'build', 1))

    async def test_an_item_is_not_moved_to_the_stage_it_is_in(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        with self.assertRaises(Conflict):
            await self.move_to(andrew, item_id, 'plan')

        self.assertEqual(len(await self.runs(andrew, item_id)), 1)

    async def test_a_done_item_is_not_moved_until_it_is_reopened(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        await self.complete(andrew, item_id)

        for stage in ('plan', 'build'):
            with self.assertRaises(Conflict, msg=stage):
                await self.move_to(andrew, item_id, stage)
        self.assertEqual(await self.progress(andrew, item_id), ('plan', True))

        await self.reopen(andrew, item_id)
        self.assertEqual(at(await self.move_to(andrew, item_id, 'build')), ('build', False))

    async def test_an_item_is_moved_only_to_a_stage_of_its_type(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        stageless = await self.item(andrew, project_id, 'Fix typo', 'task')

        with self.assertRaises(InvalidRequest) as refused:
            await self.move_to(andrew, item_id, 'fix')
        self.assertEqual((refused.exception.details.get('unknown'), refused.exception.details.get('known')),
                         (['fix'], ['plan', 'plan_review', 'build', 'code_review']))
        with self.assertRaises(InvalidRequest):
            await self.move_to(andrew, stageless, 'plan')
        for fields in ({}, {'stage': None}, {'stage': 'Build'}, {'stage': 'build', 'note': 'Skip the plan'}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, MoveToStage, item_id, **fields)

        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))
        self.assertEqual(await self.progress(andrew, stageless), (None, False))

    async def test_an_editor_moves_an_item_and_a_viewer_does_not(self):
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now')

        with self.assertRaises(Forbidden):
            await self.move_to(dana, item_id, 'build')
        self.assertEqual(await self.progress(andrew, item_id), ('plan', False))

        self.assertEqual(at(await self.move_to(carl, item_id, 'code_review')), ('code_review', False))
        with self.assertRaises(Forbidden):
            await self.decide(carl, item_id)

    async def test_moving_to_the_last_stage_and_handing_over_finishes_the_item_and_starts_what_waited(self):
        andrew, project_id, agent_id, blocker = await self.custom([{'name': 'Try'}, {'name': 'Write up'}])
        waiting = await self.item(andrew, project_id, 'Refunds', 'code', horizon='now', waits_for=[blocker])

        await self.move_to(andrew, blocker, 'write_up')
        self.assertEqual(await self.progress(andrew, waiting), (None, False))
        await self.submit(andrew, blocker)

        self.assertEqual(await self.progress(andrew, blocker), (None, True))
        self.assertEqual(await self.progress(andrew, waiting), ('plan', False))


class DoneAndReopenTests(TracksTestCase):
    async def test_an_item_without_stages_is_open_then_done(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)

        completed = await self.complete(andrew, item_id)

        self.assertEqual(completed, {'stage': None, 'run_id': None, 'done': True})
        self.assertIsNotNone((await self.get(andrew, item_id)).done_at)
        self.assertEqual(await self.runs(andrew, item_id), [])

    async def test_an_item_is_marked_done_from_any_stage_and_keeps_where_it_was(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        run_id = (await self.get(andrew, item_id)).run

        completed = await self.complete(andrew, item_id)

        self.assertEqual(completed, {'stage': 'plan_review', 'run_id': run_id, 'done': True})
        item = await self.get(andrew, item_id)
        self.assertEqual((item.stage, item.run), ('plan_review', run_id))
        self.assertIsNone((await self.runs(andrew, item_id))[-1].decision)

    async def test_an_item_that_never_started_is_marked_done(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id, 'Prorate', 'code')

        await self.complete(andrew, item_id)

        self.assertEqual(await self.progress(andrew, item_id), (None, True))

    async def test_marking_a_done_item_done_again_changes_nothing(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)
        await self.complete(andrew, item_id)
        before = await self.get(andrew, item_id)

        await self.complete(andrew, item_id)

        after = await self.get(andrew, item_id)
        self.assertEqual((after.done_at, after.version), (before.done_at, before.version))

    async def test_an_item_marked_done_part_way_reopens_in_the_stage_it_was_in(self):
        andrew, project_id, agent_id, item_id = await self.in_plan_review()
        run_id = (await self.get(andrew, item_id)).run
        await self.complete(andrew, item_id)

        reopened = await self.reopen(andrew, item_id)

        self.assertEqual(reopened, {'stage': 'plan_review', 'run_id': run_id, 'done': False})
        self.assertIsNone((await self.get(andrew, item_id)).done_at)
        self.assertEqual((await self.decide(andrew, item_id))['stage'], 'build')
        self.assertEqual(len(await self.runs(andrew, item_id)), 3)

    async def test_an_item_that_finished_its_last_stage_reopens_not_started(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.work_item_type(andrew, project_id, 'chore', 'Chore', stages=[DO], start_in='now')
        item_id = await self.item(andrew, project_id, 'Rotate keys', 'chore', horizon='now')
        await self.submit(andrew, item_id)

        reopened = await self.reopen(andrew, item_id)

        self.assertEqual(reopened, {'stage': None, 'run_id': None, 'done': False})
        self.assertEqual(len(await self.runs(andrew, item_id)), 1)
        await self.start(andrew, item_id)
        self.assertEqual([(r.stage, r.attempt) for r in await self.runs(andrew, item_id)], [('do', 1), ('do', 2)])

    async def test_an_item_whose_stage_was_removed_while_it_was_done_reopens_not_started(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        await self.complete(andrew, item_id)
        code = (await self.types(andrew, project_id))['code']
        await self.update_type(andrew, code.entity_id, stages=[s for s in code.stages if s['id'] in ('build', 'code_review')])

        reopened = await self.reopen(andrew, item_id)

        self.assertEqual(reopened, {'stage': None, 'run_id': None, 'done': False})
        item = await self.get(andrew, item_id)
        self.assertEqual((item.stage, item.run), (None, None))
        self.assertEqual((await self.start(andrew, item_id))['stage'], 'build')

    async def test_reopening_an_open_item_changes_nothing(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        before = await self.get(andrew, item_id)

        reopened = await self.reopen(andrew, item_id)

        self.assertEqual(reopened, {'stage': 'plan', 'run_id': before.run, 'done': False})
        self.assertEqual((await self.get(andrew, item_id)).version, before.version)

    async def test_marking_done_and_reopening_take_no_fields(self):
        andrew, project_id, agent_id, item_id = await self.code_task()

        for strategy in (CompleteWorkItem, ReopenWorkItem):
            with self.assertRaises(InvalidRequest):
                await self.run_as(andrew, strategy, item_id, reason='Because')

    async def test_marking_an_item_done_part_way_starts_what_waited_for_it(self):
        andrew, project_id, agent_id, blocker = await self.code_task()
        waiting = await self.item(andrew, project_id, 'Refunds', 'code', horizon='now', waits_for=[blocker])

        await self.complete(andrew, blocker)

        self.assertEqual(await self.progress(andrew, waiting), ('plan', False))
