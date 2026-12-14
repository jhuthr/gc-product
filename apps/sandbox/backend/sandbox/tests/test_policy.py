from graphcore.public.auth.perms import CreatePermission
from graphcore.public.errors import Forbidden, NotFound
from graphcore.public.strategies import CreateEntity, DeleteEntity, SetAttributes

from sandbox.authorization import CreateSandboxes
from sandbox.entities.sandbox import DesiredState, Run, Sandbox, Secret
from sandbox.strategies import (
    Heartbeat, ListCodingSessions, ListOptions, Observe, RunCommand, Start, Stop, UpdateSandbox,
)
from sandbox.tests.support import SandboxTestCase

REFUSED = (Forbidden, NotFound)


class CreatePermissionTests(SandboxTestCase):
    async def test_a_member_without_the_role_cannot_create_a_sandbox(self):
        carl = await self.create_user('carl')

        with self.assertRaises(Forbidden):
            await self.create_sandbox(carl)

        self.assertEqual(self.cloud.machines(), [])

    async def test_the_role_lets_a_member_create_one(self):
        ana = await self.creator()

        sandbox = await self.sandbox(await self.create_sandbox(ana))

        self.assertEqual((sandbox.owner, sandbox.parent_id), (ana.principal_entity_id, None))

    async def test_a_deployment_admin_creates_one_without_being_given_the_role(self):
        root = await self.admin()

        self.assertIsInstance(await self.sandbox(await self.create_sandbox(root)), Sandbox)

    async def test_owning_the_container_is_not_permission_to_create_a_sandbox_in_it(self):
        carl = await self.create_user('carl')
        container = await self.container(carl)

        with self.assertRaises(Forbidden):
            await self.create_sandbox(carl, container)

        self.assertEqual(self.cloud.machines(), [])

    async def test_a_creator_places_a_sandbox_in_a_container_they_can_create_in(self):
        ana = await self.creator()
        container = await self.container(ana)

        sandbox = await self.sandbox(await self.create_sandbox(ana, container))

        self.assertEqual(sandbox.parent_id, container)

    async def test_a_creator_cannot_place_a_sandbox_in_someone_elses_container(self):
        ana, carl = await self.creator(), await self.create_user('carl')
        container = await self.container(carl)

        with self.assertRaises(REFUSED):
            await self.create_sandbox(ana, container)

        self.assertEqual(self.cloud.machines(), [])

    async def test_the_permission_is_never_implied_by_owning_or_administering(self):
        self.assertTrue(issubclass(CreateSandboxes, CreatePermission))
        self.assertFalse(CreateSandboxes.admin_implied)

    async def test_the_kernels_generic_create_cannot_make_a_sandbox_a_run_or_a_secret(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        for entity_type, target in ((Sandbox, None), (Run, sandbox_id), (Secret, None)):
            with self.assertRaises(Forbidden, msg=entity_type.__name__):
                await self.run_strategy(ana, CreateEntity.request_constructor(
                    target, entity_type.get_entity_type_id()))


class RoleTests(SandboxTestCase):
    """What a viewer, an editor and an admin of a sandbox may run on it."""

    async def arrange(self):
        self.ana = await self.creator()
        self.sandbox_id = await self.create_sandbox(self.ana, ports=[3000])
        self.people = {}
        for role in ('viewer', 'editor', 'admin'):
            self.people[role] = await self.create_user(role)
            await self.grant(self.ana, self.sandbox_id, self.people[role], role)
        self.stranger = await self.create_user('stranger')

    def requests(self):
        return {
            'Start': Start.request_constructor(self.sandbox_id),
            'Stop': Stop.request_constructor(self.sandbox_id),
            'UpdateSandbox': UpdateSandbox.request_constructor(self.sandbox_id, name='Renamed'),
            'Heartbeat': Heartbeat.request_constructor(self.sandbox_id),
            'Observe': Observe.request_constructor(self.sandbox_id),
            'RunCommand': RunCommand.request_constructor(self.sandbox_id, command='true'),
            # A session shows files and command output, as a terminal does: a viewer has nothing of them.
            'ListCodingSessions': ListCodingSessions.request_constructor(self.sandbox_id),
        }

    async def allowed(self, principal) -> set[str]:
        allowed = set()
        for name, request in self.requests().items():
            # Each is tried on a running sandbox.
            await self.start(self.ana, self.sandbox_id)
            try:
                await self.run_strategy(principal, request)
                allowed.add(name)
            except REFUSED:
                pass
            await self.settle()
        return allowed

    async def test_a_viewer_can_only_start_it(self):
        await self.arrange()

        self.assertEqual(await self.allowed(self.people['viewer']), {'Start'})

    async def test_an_editor_and_an_admin_run_everything(self):
        await self.arrange()

        for role in ('editor', 'admin'):
            self.assertEqual(await self.allowed(self.people[role]), set(self.requests()), role)

    async def test_someone_it_is_not_shared_with_runs_nothing_and_cannot_see_it(self):
        await self.arrange()

        self.assertEqual(await self.allowed(self.stranger), set())
        self.assertNotIsInstance(await self.get_entity(self.stranger, self.sandbox_id), Sandbox)

    async def test_a_viewer_sees_it_and_its_runs(self):
        await self.arrange()
        run_id = (await self.run_command(self.ana, self.sandbox_id))['run_id']

        self.assertIsInstance(await self.get_entity(self.people['viewer'], self.sandbox_id), Sandbox)
        self.assertIsInstance(await self.get_entity(self.people['viewer'], run_id), Run)

    async def test_a_viewers_start_wakes_a_stopped_sandbox(self):
        await self.arrange()
        await self.stop(self.ana, self.sandbox_id)

        await self.start(self.people['viewer'], self.sandbox_id)

        self.assertEqual((await self.sandbox(self.sandbox_id)).desired_state, DesiredState.RUNNING)
        self.assertEqual(len(self.machines(self.sandbox_id)), 1)

    async def test_only_an_admin_shares_it(self):
        await self.arrange()
        dana = await self.create_user('dana')

        for role in ('viewer', 'editor'):
            with self.assertRaises(REFUSED, msg=role):
                await self.grant(self.people[role], self.sandbox_id, dana, 'viewer')
        await self.grant(self.people['admin'], self.sandbox_id, dana, 'viewer')

        self.assertIsInstance(await self.get_entity(dana, self.sandbox_id), Sandbox)

    async def test_a_viewer_cannot_delete_it_and_an_editor_can(self):
        await self.arrange()

        with self.assertRaises(REFUSED):
            await self.run_strategy(self.people['viewer'], DeleteEntity.request_constructor(self.sandbox_id))
        await self.run_strategy(self.people['editor'], DeleteEntity.request_constructor(self.sandbox_id))

        self.assertIsNone(await self.sandbox(self.sandbox_id))

    async def test_a_grant_on_the_container_reaches_the_sandbox_in_the_same_terms(self):
        ana = await self.creator('bea')
        container = await self.container(ana)
        sandbox_id = await self.create_sandbox(ana, container)

        self.assertEqual((await self.sandbox(sandbox_id)).parent_id, container)
        self.assertIsInstance(await self.get_entity(ana, sandbox_id), Sandbox)


class AllowlistTests(SandboxTestCase):
    async def test_only_the_listed_strategies_run_on_a_sandbox_a_run_or_a_secret(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        run_id = (await self.run_command(ana, sandbox_id))['run_id']
        secret_id = await self.set_secret(ana)

        for entity_id in (sandbox_id, run_id, secret_id):
            with self.assertRaises(Forbidden, msg=entity_id):
                await self.run_strategy(ana, SetAttributes.request_constructor(entity_id, {'observed_status': 'running'}))

    async def test_a_run_is_made_only_by_running_a_command(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        with self.assertRaises(Forbidden):
            await self.run_strategy(ana, CreateEntity.request_constructor(sandbox_id, Run.get_entity_type_id()))

    async def test_a_secret_is_personal(self):
        ana, carl = await self.creator(), await self.create_user('carl')
        secret_id = await self.set_secret(ana)

        self.assertNotIsInstance(await self.get_entity(carl, secret_id), Secret)
        with self.assertRaises(Exception):
            await self.grant(ana, secret_id, carl, 'viewer')
        with self.assertRaises(REFUSED):
            await self.run_strategy(carl, DeleteEntity.request_constructor(secret_id))

    async def test_any_member_stores_a_secret_and_lists_the_options(self):
        carl = await self.create_user('carl')

        secret = await self.secret(await self.set_secret(carl))
        listed = (await self.run_strategy(carl, ListOptions.request_constructor())).ret_val

        self.assertEqual(secret.owner, carl.principal_entity_id)
        self.assertEqual((listed['default_image'], listed['default_size']), ('standard', 'standard'))
