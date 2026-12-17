from graphcore.public.errors import Conflict, InvalidRequest

from tracks.entities import BoardView, Project, WorkItem
from tracks.strategies import CreateProject, CreateWorkItem, SetArtifacts, SetHorizons, UpdateProject
from tracks.tests.support import REFUSED, TracksTestCase

INTAKE, NOW, NEXT, LATER = ({'id': 'intake', 'name': 'Intake'}, {'id': 'now', 'name': 'Now'},
                             {'id': 'next', 'name': 'Next'}, {'id': 'later', 'name': 'Later'})
DEFAULT = [INTAKE, NOW, NEXT, LATER]
PULL_REQUEST = {'id': 'pull_request', 'name': 'Pull request', 'form': 'text', 'entity_type': None}
DOCUMENT = {'id': 'document', 'name': 'Document', 'form': 'document', 'entity_type': None}


class ProjectTests(TracksTestCase):
    async def test_a_new_project_has_four_horizons_with_an_intake_seven_types_two_artifacts_and_three_boards(self):
        andrew = await self.create_user('andrew')

        project_id = await self.project(andrew, '  Billing  ', description='Invoices and payments')

        project = await self.get(andrew, project_id)
        self.assertEqual((project.name, project.description), ('Billing', 'Invoices and payments'))
        self.assertEqual((project.horizons, project.intake), (DEFAULT, 'intake'))
        self.assertEqual(project.artifacts, [PULL_REQUEST, DOCUMENT])
        self.assertIsNone(project.parent_id)
        types = await self.types(andrew, project_id)
        self.assertEqual(sorted(types), ['bug', 'code', 'design_doc', 'epic', 'feature', 'research', 'task'])
        boards = await self.listed(andrew, BoardView, parent_id=project_id)
        self.assertEqual(sorted(board.name for board in boards), ['All work', 'My reviews', 'Roadmap'])
        self.assertEqual({board.project for board in boards}, {project_id})

    async def test_bugs_and_code_tasks_have_stages_and_only_code_tasks_start_by_themselves(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        types = await self.types(andrew, project_id)

        for slug in ('epic', 'feature', 'task'):
            self.assertEqual((types[slug].stages, types[slug].start_in), ([], None), slug)
        self.assertEqual((types['bug'].start_in, types['code'].start_in), (None, 'now'))
        shape = lambda kind: [(s['id'], s['name'], s['kind'], s['doer'], s['hands_over']) for s in kind.stages]
        self.assertEqual(shape(types['bug']), [
            ('fix', 'Fix', 'work', 'agent', 'pull_request'), ('review', 'Review', 'review', 'owner', None)])
        self.assertEqual(shape(types['code']), [
            ('plan', 'Plan', 'work', 'agent', 'document'), ('plan_review', 'Plan review', 'review', 'owner', None),
            ('build', 'Build', 'work', 'agent', 'pull_request'), ('code_review', 'Code review', 'review', 'owner', None)])

    async def test_a_project_is_its_creators_alone(self):
        andrew = await self.create_user('andrew')
        stranger = await self.create_user('stranger')

        project_id = await self.project(andrew)

        self.assertEqual((await self.get(andrew, project_id)).owner, andrew.principal_entity_id)
        self.assertTrue(await self.gone(stranger, project_id))
        self.assertEqual(await self.listed(stranger, Project), [])

    async def test_two_projects_share_nothing(self):
        andrew = await self.create_user('andrew')
        billing, growth = await self.project(andrew), await self.project(andrew, 'Growth')

        await self.horizons(andrew, billing, [NOW])
        await self.update_type(andrew, (await self.types(andrew, billing))['code'].entity_id, name='Change')

        growing = await self.get(andrew, growth)
        self.assertEqual((growing.horizons, growing.intake), (DEFAULT, 'intake'))
        self.assertEqual((await self.types(andrew, growth))['code'].name, 'Coding task')

    async def test_the_prefix_comes_from_the_name_unless_given(self):
        andrew = await self.create_user('andrew')

        for name, prefix in (('Billing', 'BILL'), ('Customer billing portal', 'CBP'), ('web', 'WEB'),
                             ('2024 roadmap', 'R'), ('42', 'T')):
            project_id = await self.project(andrew, name)
            self.assertEqual((await self.get(andrew, project_id)).prefix, prefix, name)
        given = await self.project(andrew, 'Billing', prefix='PAY2')
        self.assertEqual((await self.get(andrew, given)).prefix, 'PAY2')

    async def test_a_prefix_is_capitals_and_digits_starting_with_a_letter(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        for prefix in ('bill', '1ST', 'TOOLONGXX', 'A-B', ''):
            with self.assertRaises(InvalidRequest, msg=prefix):
                await self.project(andrew, 'Other', prefix=prefix)
            with self.assertRaises(InvalidRequest, msg=prefix):
                await self.run_as(andrew, UpdateProject, project_id, prefix=prefix)

        self.assertEqual((await self.get(andrew, project_id)).prefix, 'BILL')

    async def test_a_project_needs_a_name(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        for fields in ({}, {'name': ''}, {'name': '   '}, {'name': 'x' * 256}, {'name': 'ok', 'colour': 'red'}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, CreateProject, **fields)
        for fields in ({}, {'name': '  '}, {'horizons': []}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, UpdateProject, project_id, **fields)

    async def test_an_update_sets_only_the_fields_it_names(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew, description='Invoices')

        await self.run_as(andrew, UpdateProject, project_id, name=' Payments ')
        await self.run_as(andrew, UpdateProject, project_id, prefix='PAY')

        project = await self.get(andrew, project_id)
        self.assertEqual((project.name, project.description, project.prefix), ('Payments', 'Invoices', 'PAY'))

    async def test_changing_the_prefix_relabels_the_items_without_renumbering(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        first = await self.run_as(andrew, CreateWorkItem, project_id, title='One', type='task')

        await self.run_as(andrew, UpdateProject, project_id, prefix='PAY')
        second = await self.run_as(andrew, CreateWorkItem, project_id, title='Two', type='task')

        self.assertEqual((first['label'], second['label']), ('BILL-1', 'PAY-2'))

    async def test_a_project_does_not_go_inside_a_project(self):
        andrew = await self.create_user('andrew')
        outer = await self.project(andrew, 'Outer')

        with self.assertRaises(REFUSED):
            await self.project(andrew, 'Inner', target=outer)

    async def test_deleting_a_project_deletes_everything_in_it(self):
        andrew, project_id, agent_id, item_id = await self.code_task()
        run_id = (await self.get(andrew, item_id)).run
        thread_id = await self.comment(andrew, item_id)
        view_id = await self.view(andrew, project_id)
        own_board = await self.view(andrew, project_id, 'Mine', personal=True)
        type_id = (await self.types(andrew, project_id))['code'].entity_id

        await self.delete(andrew, project_id)

        for entity_id in (project_id, item_id, run_id, thread_id, view_id, own_board, type_id):
            self.assertTrue(await self.gone(andrew, entity_id), entity_id)
        self.assertFalse(await self.gone(andrew, agent_id))


class ArtifactTests(TracksTestCase):
    """What a stage can hand over is a list on the project, replaced whole."""

    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def kept(self, principal, project_id) -> list:
        return (await self.get(principal, project_id)).artifacts

    async def test_a_artifact_kept_by_id_is_renamed_and_keeps_the_stages_that_hand_it_over(self):
        andrew, project_id = await self.board()
        code = (await self.types(andrew, project_id))['code']

        ids = await self.artifacts(andrew, project_id, [{'id': 'document', 'name': '  Write-up ', 'form': 'document'},
                                                           {'id': 'pull_request', 'name': 'Merge request', 'form': 'text'}])

        self.assertEqual(ids, ['document', 'pull_request'])
        self.assertEqual(await self.kept(andrew, project_id), [
            {**DOCUMENT, 'name': 'Write-up'}, {**PULL_REQUEST, 'name': 'Merge request'}])
        self.assertEqual((await self.get(andrew, code.entity_id)).stages, code.stages)
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='now')
        self.assertEqual((await self.runs(andrew, item_id))[0].hands_over_name, 'Write-up')

    async def test_a_artifact_kept_by_id_changes_its_form(self):
        andrew, project_id = await self.board()

        await self.artifacts(andrew, project_id, [
            {'id': 'pull_request', 'name': 'Pull request', 'form': 'entity', 'entity_type': 'code.PullRequest'}, DOCUMENT])

        self.assertEqual((await self.kept(andrew, project_id))[0],
                         {'id': 'pull_request', 'name': 'Pull request', 'form': 'entity', 'entity_type': 'code.PullRequest'})

    async def test_a_new_artifact_gets_an_id_made_from_its_name(self):
        andrew, project_id = await self.board()

        ids = await self.artifacts(andrew, project_id, [
            PULL_REQUEST, DOCUMENT, {'name': 'Design doc', 'form': 'entity', 'entity_type': 'stacks.Document'},
            {'name': 'Document 2', 'form': 'text'}, {'name': '3 screenshots', 'form': 'text'}])

        self.assertEqual(ids, ['pull_request', 'document', 'design_doc', 'document_2', 'd_3_screenshots'])
        self.assertEqual((await self.kept(andrew, project_id))[2],
                         {'id': 'design_doc', 'name': 'Design doc', 'form': 'entity', 'entity_type': 'stacks.Document'})

    async def test_a_new_artifact_never_takes_the_id_of_one_being_removed(self):
        andrew, project_id = await self.board()
        await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {'name': 'Report', 'form': 'text'}])

        ids = await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {'name': 'Report', 'form': 'document'}])

        self.assertEqual(ids, ['pull_request', 'document', 'report_2'])

    async def test_only_an_entity_artifact_names_an_entity_type(self):
        andrew, project_id = await self.board()

        await self.artifacts(andrew, project_id, [
            {**PULL_REQUEST, 'entity_type': 'code.PullRequest'}, {**DOCUMENT, 'entity_type': 'stacks.Document'},
            {'name': 'Anything', 'form': 'entity'}, {'name': 'Something', 'form': 'entity', 'entity_type': ''}])

        self.assertEqual([d['entity_type'] for d in await self.kept(andrew, project_id)], [None, None, None, None])

    async def test_a_artifact_no_stage_hands_over_is_removed(self):
        andrew, project_id = await self.board()
        await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {'name': 'Report', 'form': 'text'}])

        ids = await self.artifacts(andrew, project_id, [DOCUMENT, PULL_REQUEST])

        self.assertEqual(ids, ['document', 'pull_request'])
        self.assertEqual(await self.kept(andrew, project_id), [DOCUMENT, PULL_REQUEST])

    async def test_a_artifact_a_stage_hands_over_is_not_removed(self):
        andrew, project_id = await self.board()

        with self.assertRaises(Conflict) as refused:
            await self.artifacts(andrew, project_id, [PULL_REQUEST])
        details = refused.exception.details
        self.assertEqual((details.get('artifact'), details.get('type'), details.get('stage')), ('document', 'code', 'plan'))
        with self.assertRaises(Conflict):
            await self.artifacts(andrew, project_id, [])
        with self.assertRaises(Conflict):
            await self.artifacts(andrew, project_id, [DOCUMENT, {'name': 'Pull request', 'form': 'text'}])

        self.assertEqual(await self.kept(andrew, project_id), [PULL_REQUEST, DOCUMENT])

    async def test_a_artifact_is_removed_once_no_stage_hands_it_over(self):
        andrew, project_id = await self.board()
        types = await self.types(andrew, project_id)
        for slug in ('bug', 'code', 'research', 'design_doc'):
            await self.update_type(andrew, types[slug].entity_id, stages=[
                {**stage, 'hands_over': None} for stage in types[slug].stages])

        self.assertEqual(await self.artifacts(andrew, project_id, []), [])

        self.assertEqual(await self.kept(andrew, project_id), [])
        with self.assertRaises(InvalidRequest):
            await self.update_type(andrew, types['bug'].entity_id, stages=[{'name': 'Fix', 'hands_over': 'pull_request'}])

    async def test_a_run_that_began_before_its_artifact_was_removed_still_asks_for_it(self):
        andrew, project_id = await self.board()
        await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {'name': 'Report', 'form': 'text'}])
        type_id = await self.work_item_type(andrew, project_id, stages=[{'name': 'Try', 'hands_over': 'report'}])
        item_id = await self.item(andrew, project_id, 'Try the gateway', 'experiment')
        await self.start(andrew, item_id)
        await self.update_type(andrew, type_id, stages=[{'id': 'try', 'name': 'Try'}])

        await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT])

        with self.assertRaises(InvalidRequest):
            await self.submit(andrew, item_id)
        await self.submit(andrew, item_id, 'It works')
        [run] = await self.runs(andrew, item_id)
        self.assertEqual((run.hands_over, run.hands_over_name, run.content), ('report', 'Report', 'It works'))

    async def test_two_artifacts_do_not_share_a_name(self):
        andrew, project_id = await self.board()

        for added in ({'name': 'document', 'form': 'text'}, {'name': ' Pull Request ', 'form': 'entity'}):
            with self.assertRaises(InvalidRequest, msg=added):
                await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, added])
        with self.assertRaises(InvalidRequest):
            await self.artifacts(andrew, project_id, [PULL_REQUEST, {**DOCUMENT, 'name': 'Pull request'}])

        self.assertEqual(await self.kept(andrew, project_id), [PULL_REQUEST, DOCUMENT])

    async def test_an_id_given_must_be_a_artifact_the_project_has_listed_once(self):
        andrew, project_id = await self.board()

        with self.assertRaises(InvalidRequest) as refused:
            await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {'id': 'report', 'name': 'Report', 'form': 'text'}])
        self.assertEqual((refused.exception.details.get('unknown'), refused.exception.details.get('known')),
                         (['report'], ['pull_request', 'document']))
        with self.assertRaises(InvalidRequest):
            await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {**DOCUMENT, 'name': 'Document B'}])

        self.assertEqual(await self.kept(andrew, project_id), [PULL_REQUEST, DOCUMENT])

    async def test_a_artifact_has_a_name_and_a_known_form(self):
        andrew, project_id = await self.board()

        for added in ({}, {'name': 'Report'}, {'form': 'text'}, {'name': ' ', 'form': 'text'}, {'name': 'Report', 'form': 'file'},
                      {'name': 'Report', 'form': 'url'}, {'name': 'Report', 'form': 'text', 'required': True},
                      {'name': 'Report', 'form': 'entity', 'entity_type': 7}, {'id': 'Report', 'name': 'Report', 'form': 'text'}):
            with self.assertRaises(InvalidRequest, msg=added):
                await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, added])
        for fields in ({}, {'artifacts': None}, {'artifacts': [PULL_REQUEST, DOCUMENT], 'move_stages_to': 'document'},
                       {'artifacts': [{'name': f'D{n}', 'form': 'text'} for n in range(31)]}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, SetArtifacts, project_id, **fields)

        self.assertEqual(await self.kept(andrew, project_id), [PULL_REQUEST, DOCUMENT])

    async def test_only_someone_who_can_write_the_project_sets_its_artifacts(self):
        andrew, carl, dana, project_id = await self.team()
        added = [PULL_REQUEST, DOCUMENT, {'name': 'Report', 'form': 'text'}]

        with self.assertRaises(REFUSED):
            await self.artifacts(dana, project_id, added)
        self.assertEqual(await self.kept(andrew, project_id), [PULL_REQUEST, DOCUMENT])

        self.assertEqual(await self.artifacts(carl, project_id, added), ['pull_request', 'document', 'report'])

    async def test_two_projects_have_their_own_artifacts(self):
        andrew, project_id = await self.board()
        other = await self.project(andrew, 'Growth')

        await self.artifacts(andrew, project_id, [PULL_REQUEST, DOCUMENT, {'name': 'Report', 'form': 'text'}])

        self.assertEqual(await self.kept(andrew, other), [PULL_REQUEST, DOCUMENT])


class HorizonTests(TracksTestCase):
    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def test_a_horizon_is_renamed_and_keeps_its_id_and_its_items(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, horizon='now')

        ids = await self.horizons(andrew, project_id, [{'id': 'now', 'name': ' This week '}, NEXT, LATER])

        self.assertEqual(ids, ['now', 'next', 'later'])
        self.assertEqual((await self.get(andrew, project_id)).horizons[0], {'id': 'now', 'name': 'This week'})
        self.assertEqual((await self.get(andrew, item_id)).horizon, 'now')

    async def test_horizons_are_reordered(self):
        andrew, project_id = await self.board()

        await self.horizons(andrew, project_id, [LATER, NOW, NEXT])

        self.assertEqual([h['id'] for h in (await self.get(andrew, project_id)).horizons], ['later', 'now', 'next'])

    async def test_a_new_horizon_gets_an_id_made_from_its_name(self):
        andrew, project_id = await self.board()

        ids = await self.horizons(andrew, project_id, [NOW, {'name': 'This quarter'}, NEXT, LATER, {'name': '2027'}])

        self.assertEqual(ids, ['now', 'this_quarter', 'next', 'later', 'h_2027'])
        await self.item(andrew, project_id, horizon='this_quarter')

    async def test_a_new_horizon_never_takes_the_id_of_one_being_removed(self):
        andrew, project_id = await self.board()

        ids = await self.horizons(andrew, project_id, [NOW, NEXT, {'name': 'Later!'}])

        self.assertEqual(ids, ['now', 'next', 'later_2'])

    async def test_an_empty_horizon_is_removed(self):
        andrew, project_id = await self.board()
        await self.item(andrew, project_id, horizon='now')

        await self.horizons(andrew, project_id, [NOW, LATER])

        self.assertEqual((await self.get(andrew, project_id)).horizons, [NOW, LATER])

    async def test_removing_a_horizon_with_items_needs_somewhere_to_move_them(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, horizon='next')
        await self.complete(andrew, await self.item(andrew, project_id, 'Shipped', horizon='next'))

        with self.assertRaises(Conflict) as refused:
            await self.horizons(andrew, project_id, [NOW, LATER])

        self.assertEqual((refused.exception.details.get('horizon'), refused.exception.details.get('count')), ('next', 2))
        self.assertEqual((await self.get(andrew, project_id)).horizons, DEFAULT)
        self.assertEqual((await self.get(andrew, item_id)).horizon, 'next')

    async def test_items_of_removed_horizons_move_where_the_request_says(self):
        andrew, project_id = await self.board()
        in_next = await self.item(andrew, project_id, 'A', horizon='next')
        in_later = await self.item(andrew, project_id, 'B', horizon='later')
        in_now = await self.item(andrew, project_id, 'C', horizon='now')

        await self.horizons(andrew, project_id, [NOW, {'name': 'Someday'}], move_items_to='someday')

        self.assertEqual([(await self.get(andrew, i)).horizon for i in (in_next, in_later, in_now)],
                         ['someday', 'someday', 'now'])

    async def test_items_move_only_to_a_horizon_that_stays(self):
        andrew, project_id = await self.board()
        await self.item(andrew, project_id, horizon='next')

        for move_to in ('next', 'someday'):
            with self.assertRaises(InvalidRequest, msg=move_to):
                await self.horizons(andrew, project_id, [NOW, LATER], move_items_to=move_to)

        self.assertEqual((await self.get(andrew, project_id)).horizons, DEFAULT)

    async def test_an_id_given_must_be_a_horizon_the_project_has_listed_once(self):
        andrew, project_id = await self.board()

        with self.assertRaises(InvalidRequest) as refused:
            await self.horizons(andrew, project_id, [NOW, {'id': 'someday', 'name': 'Someday'}])
        self.assertEqual(refused.exception.details.get('unknown'), ['someday'])
        with self.assertRaises(InvalidRequest):
            await self.horizons(andrew, project_id, [NOW, {'id': 'now', 'name': 'Also now'}])

    async def test_two_horizons_do_not_share_a_name(self):
        andrew, project_id = await self.board()

        with self.assertRaises(InvalidRequest):
            await self.horizons(andrew, project_id, [NOW, {'id': 'next', 'name': 'now'}])
        with self.assertRaises(InvalidRequest):
            await self.horizons(andrew, project_id, [NOW, NEXT, LATER, {'name': 'Later'}])

    async def test_a_project_has_between_one_and_twelve_named_horizons(self):
        andrew, project_id = await self.board()

        for horizons in ([], [{'name': f'H{n}'} for n in range(13)], [{'name': ' '}], [{'id': 'now'}],
                         [{'id': 'Now', 'name': 'Now'}], [{'name': 'Now', 'wip_limit': 3}]):
            with self.assertRaises(InvalidRequest, msg=horizons):
                await self.run_as(andrew, SetHorizons, project_id, horizons=horizons)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, SetHorizons, project_id)

        await self.horizons(andrew, project_id, [NOW])
        self.assertEqual((await self.get(andrew, project_id)).horizons, [NOW])

    async def test_a_type_that_started_items_in_a_removed_horizon_leaves_them_to_be_started_by_hand(self):
        andrew, project_id = await self.board()
        spike = await self.work_item_type(andrew, project_id, 'spike', 'Spike', stages=[{'name': 'Try'}], start_in='next')

        await self.horizons(andrew, project_id, [NEXT, LATER])

        types = await self.types(andrew, project_id)
        self.assertIsNone(types['code'].start_in)
        self.assertEqual((await self.get(andrew, spike)).start_in, 'next')

    async def test_renaming_or_reordering_horizons_starts_and_stops_nothing(self):
        andrew, project_id, agent_id, started = await self.code_task()
        waiting = await self.item(andrew, project_id, 'Waiting', 'code', horizon='next')
        versions = [(await self.get(andrew, i)).version for i in (started, waiting)]

        await self.horizons(andrew, project_id, [NEXT, {'id': 'now', 'name': 'Doing'}, LATER])

        self.assertEqual([(await self.get(andrew, i)).version for i in (started, waiting)], versions)
        self.assertEqual(await self.progress(andrew, waiting), (None, False))

    async def test_an_item_moved_out_of_a_removed_horizon_does_not_start_by_that(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, 'Prorate', 'code', horizon='next')

        await self.horizons(andrew, project_id, [NOW, LATER], move_items_to='now')

        item = await self.get(andrew, item_id)
        self.assertEqual((item.horizon, item.start_in, item.stage), ('now', 'now', None))
        self.assertEqual(len(await self.listed(andrew, WorkItem, parent_id=project_id)), 1)


class IntakeTests(TracksTestCase):
    """The intake is the horizon new items land in until someone places them, and nothing more."""

    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def set(self, principal, project_id, horizons, **fields) -> dict:
        return await self.run_as(principal, SetHorizons, project_id, horizons=horizons, **fields)

    async def lands_in(self, principal, project_id) -> str:
        return (await self.get(principal, await self.item(principal, project_id, 'New'))).horizon

    async def test_a_new_item_lands_in_the_intake_unless_it_names_a_horizon(self):
        andrew, project_id = await self.board()

        landed = await self.item(andrew, project_id, 'Landed')
        placed = await self.item(andrew, project_id, 'Placed', horizon='next')

        self.assertEqual([(await self.get(andrew, i)).horizon for i in (landed, placed)], ['intake', 'next'])

    async def test_another_horizon_is_made_the_intake(self):
        andrew, project_id = await self.board()

        result = await self.set(andrew, project_id, DEFAULT, intake='next')

        self.assertEqual(result, {'horizons': ['intake', 'now', 'next', 'later'], 'intake': 'next'})
        self.assertEqual((await self.get(andrew, project_id)).intake, 'next')
        self.assertEqual(await self.lands_in(andrew, project_id), 'next')

    async def test_without_an_intake_a_new_item_lands_in_the_last_horizon(self):
        andrew, project_id = await self.board()

        result = await self.set(andrew, project_id, [INTAKE, NOW, LATER, NEXT], intake=None)

        self.assertIsNone(result['intake'])
        self.assertIsNone((await self.get(andrew, project_id)).intake)
        self.assertEqual(await self.lands_in(andrew, project_id), 'next')

    async def test_the_intake_stays_when_a_request_leaves_it_out(self):
        andrew, project_id = await self.board()

        result = await self.set(andrew, project_id, [LATER, NOW, {'id': 'intake', 'name': 'Triage'}, {'name': 'Someday'}])

        self.assertEqual(result, {'horizons': ['later', 'now', 'intake', 'someday'], 'intake': 'intake'})
        self.assertEqual(await self.lands_in(andrew, project_id), 'intake')

    async def test_removing_the_intake_horizon_clears_the_intake(self):
        andrew, project_id = await self.board()

        result = await self.set(andrew, project_id, [NOW, NEXT, LATER])

        self.assertEqual(result, {'horizons': ['now', 'next', 'later'], 'intake': None})
        self.assertIsNone((await self.get(andrew, project_id)).intake)
        self.assertEqual(await self.lands_in(andrew, project_id), 'later')

    async def test_removing_an_intake_with_items_asks_where_they_go_and_then_clears_it(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)

        with self.assertRaises(Conflict) as refused:
            await self.set(andrew, project_id, [NOW, NEXT, LATER])
        self.assertEqual((refused.exception.details.get('horizon'), refused.exception.details.get('count')), ('intake', 1))
        self.assertEqual((await self.get(andrew, project_id)).intake, 'intake')

        result = await self.set(andrew, project_id, [NOW, NEXT, LATER], move_items_to='next')

        self.assertIsNone(result['intake'])
        self.assertEqual((await self.get(andrew, item_id)).horizon, 'next')

    async def test_removing_the_intake_horizon_and_naming_a_new_intake_in_one_request(self):
        andrew, project_id = await self.board()

        result = await self.set(andrew, project_id, [NOW, NEXT, LATER], intake='later')

        self.assertEqual(result['intake'], 'later')
        self.assertEqual(await self.lands_in(andrew, project_id), 'later')

    async def test_a_horizon_added_by_the_request_can_be_its_intake(self):
        andrew, project_id = await self.board()

        result = await self.set(andrew, project_id, [{'name': 'Triage'}, NOW, NEXT, LATER], intake='triage')

        self.assertEqual(result, {'horizons': ['triage', 'now', 'next', 'later'], 'intake': 'triage'})

    async def test_the_intake_is_a_horizon_that_stays_or_null(self):
        andrew, project_id = await self.board()

        for horizons, intake in ((DEFAULT, 'someday'), ([INTAKE, NOW, LATER], 'next'), (DEFAULT, 'Now'), (DEFAULT, ''),
                                 (DEFAULT, 3), (DEFAULT, ['now'])):
            with self.assertRaises(InvalidRequest, msg=intake):
                await self.set(andrew, project_id, horizons, intake=intake)

        project = await self.get(andrew, project_id)
        self.assertEqual((project.horizons, project.intake), (DEFAULT, 'intake'))

    async def test_the_intake_carries_no_behaviour_beyond_where_new_items_land(self):
        andrew, project_id = await self.board()

        waiting = await self.item(andrew, project_id, 'Prorate', 'code')
        starting = await self.item(andrew, project_id, 'Refunds', 'code', start_in='intake')

        self.assertEqual(await self.progress(andrew, waiting), (None, False))
        self.assertEqual(await self.progress(andrew, starting), ('plan', False))
        await self.place(andrew, waiting, horizon='now')
        await self.place(andrew, waiting, horizon='intake')
        self.assertEqual(((await self.get(andrew, waiting)).horizon, (await self.get(andrew, waiting)).stage), ('intake', 'plan'))

    async def test_only_someone_who_can_write_the_project_sets_its_intake(self):
        andrew, carl, dana, project_id = await self.team()

        with self.assertRaises(REFUSED):
            await self.set(dana, project_id, DEFAULT, intake='now')
        await self.set(carl, project_id, DEFAULT, intake='now')

        self.assertEqual((await self.get(dana, project_id)).intake, 'now')
