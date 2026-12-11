from datetime import timedelta

from graphcore.public.strategies import DeleteEntity

from sandbox import keys
from sandbox.providers import registry
from sandbox.reconciler import sweep
from sandbox.tests.support import SandboxTestCase

# Another deployment's sandbox, in the same project.
THEIRS = 'gc-zzzzzzzzzz-zzzzzzzzzzzz'


class SweepTests(SandboxTestCase):
    """Each row of the sweep's table (docs/SANDBOX_TDD.md, The sweep)."""

    async def arrange(self):
        self.ana = await self.creator()
        self.sandbox_id = await self.create_sandbox(self.ana)
        self.stopped_id = await self.create_sandbox(self.ana)
        await self.stop(self.ana, self.stopped_id)
        self.secret_id = await self.set_secret(self.ana, 'GH_TOKEN')
        return self.ana

    def gone_key(self) -> str:
        return f'gc-{self.backend_id}-zzzzzzzzzzzz'

    def owned(self) -> tuple:
        return (
            [m['key'] for m in self.cloud.machines()], [s['key'] for s in self.cloud.snapshots()],
            sorted(self.cloud.secrets()),
        )

    async def test_what_entities_own_is_kept(self):
        ana = await self.arrange()
        before = self.owned()

        passed = await self.run_pass()

        swept = passed.swept['fake']
        self.assertEqual((swept.machines, swept.snapshots, swept.secrets, swept.failed), ([], [], [], []))
        self.assertEqual(self.owned(), before)
        self.assertEqual(before[2], [keys.provider_secret(ana.principal_entity_id, 'GH_TOKEN')])

    async def test_a_machine_whose_sandbox_does_not_exist_is_destroyed(self):
        await self.arrange()
        before = self.owned()
        orphan = self.cloud.plant_machine(self.gone_key())

        passed = await self.run_pass()

        self.assertEqual(passed.swept['fake'].machines, [orphan])
        self.assertEqual(self.owned(), before)

    async def test_a_snapshot_whose_sandbox_does_not_exist_is_deleted(self):
        await self.arrange()
        before = self.owned()
        self.cloud.plant_snapshot(self.gone_key(), name=f'{self.gone_key()}-20270101000000')

        passed = await self.run_pass()

        self.assertEqual(passed.swept['fake'].snapshots, [f'{self.gone_key()}-20270101000000'])
        self.assertEqual(self.owned(), before)

    async def test_another_deployments_machines_snapshots_and_secrets_are_kept(self):
        await self.arrange()
        machine = self.cloud.plant_machine(THEIRS)
        snapshot = self.cloud.plant_snapshot(THEIRS, name=f'{THEIRS}-20270101000000')
        secret = keys.provider_secret('gc://zzzzzzzzzz/zzzzzzzzzzzz', 'GH_TOKEN')
        await registry.provider('fake').put_secret(secret, 'x', ['example.com'])
        before = self.owned()

        passed = await self.run_pass()

        swept = passed.swept['fake']
        self.assertEqual((swept.machines, swept.snapshots, swept.secrets, swept.failed), ([], [], [], []))
        self.assertEqual(self.owned(), before)
        self.assertIn(machine, [m['id'] for m in self.cloud.machines()])
        self.assertIn(snapshot, [s['id'] for s in self.cloud.snapshots()])

    async def test_anything_without_a_key_is_kept(self):
        # Made by hand, or by something other than this app: not this deployment's to delete.
        await self.arrange()
        self.cloud.plant_machine('')
        self.cloud.plant_snapshot('', name='by-hand')
        self.cloud.plant_machine('not-a-key')
        await registry.provider('fake').put_secret('SOMETHING_ELSE', 'x', ['example.com'])
        before = self.owned()

        passed = await self.run_pass()

        swept = passed.swept['fake']
        self.assertEqual((swept.machines, swept.snapshots, swept.secrets), ([], [], []))
        self.assertEqual(self.owned(), before)

    async def test_a_secret_its_owner_deleted_leaves_their_running_sandboxes_and_the_provider(self):
        ana = await self.arrange()
        await self.set_secret(ana, 'NPM_TOKEN', hosts=('registry.npmjs.org',))
        deleted = keys.provider_secret(ana.principal_entity_id, 'GH_TOKEN')
        kept = keys.provider_secret(ana.principal_entity_id, 'NPM_TOKEN')
        self.assertEqual(sorted(self.machines(self.sandbox_id)[0]['secrets']), sorted([deleted, kept]))
        await self.run_strategy(ana, DeleteEntity.request_constructor(self.secret_id))

        passed = await self.run_pass()

        self.assertEqual((passed.swept['fake'].secrets, passed.swept['fake'].failed), ([deleted], []))
        self.assertNotIn(deleted, self.cloud.secrets())
        machine = self.machines(self.sandbox_id)[0]
        self.assertEqual((machine['secrets'], machine['inside']['aliases']), ([kept], ['NPM_TOKEN']))

    async def test_a_stored_secret_no_entity_names_is_deleted(self):
        ana = await self.arrange()
        before = self.owned()
        provider = registry.provider('fake')
        orphans = [
            keys.provider_secret(ana.principal_entity_id, 'OLD_TOKEN'),
            keys.provider_secret(f'gc://{self.backend_id}/zzzzzzzzzzzz', 'GH_TOKEN'),
        ]
        for name in orphans:
            await provider.put_secret(name, 'x', ['example.com'])

        passed = await self.run_pass()

        self.assertEqual(sorted(passed.swept['fake'].secrets), sorted(orphans))
        self.assertEqual(self.owned(), before)

    async def test_a_sandbox_the_pass_did_not_list_is_asked_for_by_id_before_anything_is_deleted(self):
        await self.arrange()
        before = self.owned()
        provider = registry.provider('fake')

        swept = await sweep.sweep('fake', provider, await provider.inventory(), known=set())

        self.assertEqual((swept.machines, swept.snapshots, swept.secrets), ([], [], []))
        self.assertEqual(self.owned(), before)

    async def test_a_project_shared_with_another_deployment_is_swept_of_this_ones_leftovers(self):
        await self.arrange()
        theirs = self.cloud.plant_machine(THEIRS)
        orphan = self.cloud.plant_machine(self.gone_key())

        passed = await self.run_pass()

        self.assertEqual(passed.swept['fake'].machines, [orphan])
        self.assertIn(theirs, [m['id'] for m in self.cloud.machines()])

    async def test_a_delete_that_fails_is_tried_again_at_the_next_pass(self):
        await self.arrange()
        orphan = self.cloud.plant_machine(self.gone_key())
        self.cloud.fail('destroy', message='Daytona hiccup')

        first = await self.run_pass()
        second = await self.run_pass()

        self.assertEqual((first.swept['fake'].failed, first.swept['fake'].machines), ([orphan], []))
        self.assertEqual(second.swept['fake'].machines, [orphan])

    async def test_an_orphan_machine_and_the_snapshot_it_came_from_both_go(self):
        ana = await self.arrange()
        await self.start(ana, self.stopped_id)
        from graphcore.public.strategies import DeleteEntity
        await self.run_strategy(ana, DeleteEntity.request_constructor(self.stopped_id))

        await self.run_pass()

        self.assertEqual(self.cloud.machines(self.key(self.stopped_id)), [])
        self.assertEqual(self.cloud.snapshots(self.key(self.stopped_id)), [])

    async def test_a_sandboxs_own_expired_snapshot_is_left_to_its_visit(self):
        await self.arrange()
        self.cloud.age_snapshots(self.key(self.stopped_id), self.now - timedelta(days=15))

        passed = await self.run_pass()

        self.assertEqual(passed.swept['fake'].snapshots, [])
        self.assertEqual((passed.observed, self.snapshots(self.stopped_id)), ([self.stopped_id], []))
