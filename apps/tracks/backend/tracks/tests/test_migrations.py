"""The stored shape: the models need no migration that is not written, and the one that rewrote stages saved in
the earlier shape turns each into a work stage, with a review after it where it needed approval."""
import importlib

from asgiref.sync import sync_to_async
from django.apps import apps
from django.core.management import call_command

from tracks.models import ProjectModel, WorkItemTypeModel
from tracks.tests.support import TracksTestCase

convert = importlib.import_module('tracks.migrations.0006_convert_stages').convert
tabs_now = importlib.import_module('tracks.migrations.0009_stages_tab_and_list_boards').tabs_now
EARLIER = [
    {'id': 'plan', 'name': 'Plan', 'doer': 'agent', 'produces': 'document', 'approval': True},
    {'id': 'implement', 'name': 'Implement', 'doer': 'owner', 'produces': 'nothing', 'approval': False},
    {'id': 'pr', 'name': 'PR', 'doer': 'agent', 'produces': 'pull_request', 'approval': True},
    {'id': 'pr_review', 'name': 'Sign off', 'produces': 'nothing', 'approval': True},
]


class MigrationTests(TracksTestCase):
    async def test_the_models_need_no_new_migration(self):
        # Exits with an error when a model differs from what the migrations build.
        await sync_to_async(call_command)('makemigrations', 'tracks', check=True, dry_run=True, verbosity=0)

    async def test_stages_saved_in_the_earlier_shape_become_work_stages_with_reviews(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        types = await self.types(andrew, project_id)
        code, bug = types['code'], types['bug']

        def rewrite():
            WorkItemTypeModel.objects.filter(stages=code.stages).update(stages=EARLIER)
            ProjectModel.objects.update(artifacts=[])
            convert(apps, None)

        await sync_to_async(rewrite)()

        self.assertEqual((await self.get(andrew, code.entity_id)).stages, [
            {'id': 'plan', 'name': 'Plan', 'kind': 'work', 'doer': 'agent', 'hands_over': 'document'},
            {'id': 'plan_review', 'name': 'Plan review', 'kind': 'review', 'doer': 'owner', 'hands_over': None},
            {'id': 'implement', 'name': 'Implement', 'kind': 'work', 'doer': 'owner', 'hands_over': None},
            {'id': 'pr', 'name': 'PR', 'kind': 'work', 'doer': 'agent', 'hands_over': 'pull_request'},
            {'id': 'r_pr_review', 'name': 'PR review', 'kind': 'review', 'doer': 'owner', 'hands_over': None},
            {'id': 'pr_review', 'name': 'Sign off', 'kind': 'work', 'doer': 'agent', 'hands_over': None},
            {'id': 'pr_review_review', 'name': 'Sign off review', 'kind': 'review', 'doer': 'owner', 'hands_over': None}])
        self.assertEqual((await self.get(andrew, bug.entity_id)).stages, bug.stages)
        self.assertEqual([d['id'] for d in (await self.get(andrew, project_id)).artifacts], ['pull_request', 'document'])

    async def test_a_saved_layout_gets_a_stages_tab_first_and_its_artifacts_tab_by_todays_name(self):
        saved = {'tabs': [{'kind': 'overview', 'name': ''}, {'kind': 'handed', 'name': 'Handed over'},
                          {'kind': 'linked', 'name': 'Doc', 'key': 'doc', 'accepts': None}],
                 'sections': ['stages', 'description', 'comments']}
        now = tabs_now(saved, has_stages=True)
        self.assertEqual(now, {'tabs': [{'kind': 'stages', 'name': ''}, {'kind': 'overview', 'name': ''},
                                        {'kind': 'artifacts', 'name': ''},
                                        {'kind': 'linked', 'name': 'Doc', 'key': 'doc', 'accepts': None}],
                               'sections': ['description', 'comments']})
        self.assertEqual(tabs_now(now, has_stages=True), now)
        self.assertEqual([tab['kind'] for tab in tabs_now(saved, has_stages=False)['tabs']], ['overview', 'artifacts', 'linked'])
        self.assertEqual(tabs_now({}, has_stages=True), {})
