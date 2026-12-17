"""The type catalog (TRACKS_TDD.md, Type catalog): the built-in types every deployment holds, readable by
anyone, which a project adds copies of."""
from graphcore.public.errors import Conflict, InvalidRequest

from tracks import catalog
from tracks.entities import Catalog, TypeColor, WorkItemType
from tracks.strategies import CreateWorkItemType
from tracks.tests.support import REFUSED, TracksTestCase


class CatalogTests(TracksTestCase):
    async def catalog(self, principal) -> dict:
        """The catalog's types, by slug, as `principal` reads them."""
        [root] = await self.listed(principal, Catalog)
        return {t.slug: t for t in await self.listed(principal, WorkItemType, parent_id=root.entity_id)}

    async def add(self, principal, project_id, copy_of, **fields) -> WorkItemType:
        made = await self.run_as(principal, CreateWorkItemType, project_id, copy_of=copy_of, **fields)
        return await self.get(principal, made['type_id'])

    async def drop(self, principal, project_id, slug):
        await self.delete_type(principal, (await self.types(principal, project_id))[slug].entity_id)

    async def test_the_catalog_holds_the_built_in_types_in_order_and_anyone_reads_it(self):
        stranger = await self.create_user('stranger')

        types = await self.catalog(stranger)

        self.assertEqual(sorted(types), sorted(d['slug'] for d in catalog.TYPES))
        self.assertEqual(sorted(types), ['bug', 'code', 'design_doc', 'epic', 'feature', 'research', 'task'])
        self.assertEqual(types['code'].name, 'Coding task')
        self.assertTrue(all(kind.description for kind in types.values()))
        [root] = await self.listed(stranger, Catalog)
        self.assertEqual([a['id'] for a in root.artifacts], ['pull_request', 'document'])

    async def test_no_one_adds_to_or_changes_the_catalog(self):
        andrew = await self.create_user('andrew')
        [root] = await self.listed(andrew, Catalog)
        bug = (await self.catalog(andrew))['bug']

        with self.assertRaises(REFUSED):
            await self.work_item_type(andrew, root.entity_id, 'spike', 'Spike')
        with self.assertRaises(REFUSED):
            await self.update_type(andrew, bug.entity_id, name='Defect')
        self.assertEqual((await self.catalog(andrew))['bug'].name, 'Bug')

    async def test_a_new_project_starts_with_a_copy_of_each_catalog_type(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        ours, theirs = await self.types(andrew, project_id), await self.catalog(andrew)

        fields = lambda t: (t.name, t.description, t.icon, t.color, t.stages, t.start_in, t.attaches)
        self.assertEqual({slug: fields(t) for slug, t in ours.items()}, {slug: fields(t) for slug, t in theirs.items()})
        self.assertFalse({t.entity_id for t in ours.values()} & {t.entity_id for t in theirs.values()})

    async def test_a_project_without_a_type_adds_it_from_the_catalog(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.drop(andrew, project_id, 'research')

        research = await self.add(andrew, project_id, (await self.catalog(andrew))['research'].entity_id)

        self.assertEqual((research.slug, research.name, research.icon, research.color, research.parent_id),
                         ('research', 'Research', 'flask', TypeColor.LAGOON, project_id))
        self.assertEqual([(s['id'], s['kind'], s['hands_over']) for s in research.stages],
                         [('investigate', 'work', 'document'), ('review', 'review', None)])
        self.assertEqual(research.attaches, ['sandbox'])
        item_id = await self.item(andrew, project_id, 'Which PDF library?', 'research')
        self.assertEqual((await self.start(andrew, item_id))['stage'], 'investigate')

    async def test_a_copy_of_a_type_the_project_has_takes_a_free_slug_and_name(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        bug_id = (await self.catalog(andrew))['bug'].entity_id

        second, third = await self.add(andrew, project_id, bug_id), await self.add(andrew, project_id, bug_id)

        self.assertEqual([(t.slug, t.name) for t in (second, third)], [('bug_2', 'Bug 2'), ('bug_3', 'Bug 3')])

    async def test_fields_given_with_a_copy_replace_the_copied_ones(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        kind = await self.add(andrew, project_id, (await self.catalog(andrew))['bug'].entity_id,
                              slug='defect', name='Defect', color='moss', attaches=[])

        self.assertEqual((kind.slug, kind.name, kind.color, kind.attaches, kind.icon),
                         ('defect', 'Defect', TypeColor.MOSS, [], 'bug'))
        with self.assertRaises(Conflict):
            await self.add(andrew, project_id, (await self.catalog(andrew))['bug'].entity_id, slug='task')

    async def test_a_copy_brings_the_artifacts_its_stages_hand_over(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        for slug in ('bug', 'code', 'research', 'design_doc'):
            await self.drop(andrew, project_id, slug)
        await self.artifacts(andrew, project_id, [])

        await self.add(andrew, project_id, (await self.catalog(andrew))['design_doc'].entity_id)

        self.assertEqual([a['id'] for a in (await self.get(andrew, project_id)).artifacts], ['document'])

    async def test_a_copy_hands_over_the_projects_own_artifact_however_it_is_named(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.drop(andrew, project_id, 'bug')
        await self.artifacts(andrew, project_id, [{'id': 'pull_request', 'name': 'Change', 'form': 'text'},
                                                  {'id': 'document', 'name': 'Document', 'form': 'document'}])

        bug = await self.add(andrew, project_id, (await self.catalog(andrew))['bug'].entity_id)

        self.assertEqual(bug.stages[0]['hands_over'], 'pull_request')
        self.assertEqual([a['name'] for a in (await self.get(andrew, project_id)).artifacts], ['Change', 'Document'])

    async def test_a_copy_starts_by_itself_only_in_a_horizon_the_project_has(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        code_id = (await self.catalog(andrew))['code'].entity_id
        await self.horizons(andrew, project_id, [{'id': 'later', 'name': 'Later'}, {'id': 'intake', 'name': 'Intake'}])

        kind = await self.add(andrew, project_id, code_id)

        self.assertIsNone(kind.start_in)

    async def test_a_type_of_another_readable_project_is_copied_too(self):
        andrew = await self.create_user('andrew')
        billing, growth = await self.project(andrew), await self.project(andrew, 'Growth')
        spike_id = await self.work_item_type(andrew, billing, 'spike', 'Spike', icon='flask',
                                             stages=[{'name': 'Try', 'hands_over': 'document'}])

        kind = await self.add(andrew, growth, spike_id)

        self.assertEqual((kind.slug, kind.name, kind.parent_id), ('spike', 'Spike', growth))
        self.assertEqual(kind.stages[0]['hands_over'], 'document')

    async def test_copy_of_names_a_readable_work_item_type(self):
        andrew, stranger = await self.create_user('andrew'), await self.create_user('stranger')
        project_id = await self.project(andrew)
        theirs = await self.work_item_type(stranger, await self.project(stranger), 'spike', 'Spike')

        for copy_of in (project_id, theirs):
            with self.assertRaises(InvalidRequest, msg=copy_of):
                await self.add(andrew, project_id, copy_of)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, CreateWorkItemType, project_id, slug='spike')
