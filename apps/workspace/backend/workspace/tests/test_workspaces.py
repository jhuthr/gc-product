from django.test import override_settings

from graphcore.public.errors import Forbidden, InvalidRequest, NotFound
from graphcore.public.strategies import DeleteEntity, SetAttributes

from workspace.entities.workspace import Window, Workspace
from workspace.strategies import FocusWindow, MoveWindow, NavigateWindow, OpenWindow, UpdateWorkspace
from workspace.tests.support import WorkspaceTestCase


class WorkspaceTests(WorkspaceTestCase):
    async def test_a_new_workspace_is_the_callers_and_shows_every_home_app(self):
        carl = await self.create_user('carl')

        workspace = await self.get_entity(carl, await self.create_workspace(carl, name=' Home '))

        self.assertIsInstance(workspace, Workspace)
        self.assertEqual((workspace.name, workspace.apps, workspace.owner), ('Home', None, carl.principal_entity_id))

    @override_settings(WORKSPACE_DEFAULT_APPS='/agents, /e/x76wwkne84/w642c62ncjkj')
    async def test_the_default_apps_setting_is_stored_with_each_deployment_named(self):
        carl = await self.create_user('carl')

        workspace = await self.get_entity(carl, await self.create_workspace(carl))

        self.assertEqual(workspace.apps, [f'/c/{self.own}/agents', 'gc://x76wwkne84/w642c62ncjkj'])

    async def test_update_names_each_address_and_keeps_order(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)

        await self.run_strategy(carl, UpdateWorkspace.request_constructor(
            workspace_id, apps=['/agents', f'/c/{self.own}/agents', '/c/7k2m9q4x1c/guests/'],
            shortcuts=[{'label': ' Mine ', 'address': '/e/7k2m9q4x1c/n7n7n7n7n7n7'}],
        ))

        workspace = await self.get_entity(carl, workspace_id)
        self.assertEqual(workspace.apps, [f'/c/{self.own}/agents', '/c/7k2m9q4x1c/guests'])
        self.assertEqual(workspace.shortcuts, [{'label': 'Mine', 'address': 'gc://7k2m9q4x1c/n7n7n7n7n7n7'}])
        await self.run_strategy(carl, UpdateWorkspace.request_constructor(workspace_id, apps=None))
        self.assertIsNone((await self.get_entity(carl, workspace_id)).apps)

    async def test_the_agent_mirror_is_off_until_update_turns_it_on(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        self.assertIs((await self.get_entity(carl, workspace_id)).agent_mirror, False)

        await self.run_strategy(carl, UpdateWorkspace.request_constructor(workspace_id, agent_mirror=True))
        self.assertIs((await self.get_entity(carl, workspace_id)).agent_mirror, True)
        await self.run_strategy(carl, UpdateWorkspace.request_constructor(workspace_id, name='Renamed'))
        self.assertIs((await self.get_entity(carl, workspace_id)).agent_mirror, True)
        await self.run_strategy(carl, UpdateWorkspace.request_constructor(workspace_id, agent_mirror=False))
        self.assertIs((await self.get_entity(carl, workspace_id)).agent_mirror, False)

    async def test_the_agent_mirror_takes_only_a_boolean(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)

        for wrong in ('true', 1, None):
            with self.assertRaises(InvalidRequest, msg=repr(wrong)):
                await self.run_strategy(carl, UpdateWorkspace.request_constructor(workspace_id, agent_mirror=wrong))

    async def test_an_address_must_have_the_form_of_one(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)

        for wrong in ('agents', 'gc://7k2m9q4x1c', 'https://example.test/agents'):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.run_strategy(carl, UpdateWorkspace.request_constructor(workspace_id, apps=[wrong]))

    async def test_a_workspace_is_personal(self):
        carl = await self.create_user('carl')
        dana = await self.create_user('dana')
        workspace_id = await self.create_workspace(carl)

        self.assertNotIsInstance(await self.get_entity(dana, workspace_id), Workspace)
        with self.assertRaises(Exception):
            await self.grant(carl, workspace_id, dana, 'viewer')
        with self.assertRaises((NotFound, Forbidden)):
            await self.run_strategy(dana, UpdateWorkspace.request_constructor(workspace_id, name='Ours'))

    async def test_only_the_listed_strategies_run_on_a_workspace(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)

        with self.assertRaises(Forbidden):
            await self.run_strategy(carl, SetAttributes.request_constructor(workspace_id, {'x': 1}))


class WindowTests(WorkspaceTestCase):
    async def test_opening_a_window_focuses_it_on_top_beside_the_last_one(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)

        first_id = await self.open_window(carl, workspace_id, x=10, y=20, width=400, height=300)
        second_id = await self.open_window(carl, workspace_id, address=f'/c/{self.own}/agents')

        first, second = await self.get_entity(carl, first_id), await self.get_entity(carl, second_id)
        self.assertIsInstance(second, Window)
        self.assertEqual([(w.backend_id, w.path) for w in (first, second)], [(self.own, '/agents')] * 2)
        self.assertEqual((second.x, second.y, second.width, second.height), (450, 20, 400, 300))
        self.assertGreater(second.z, first.z)
        self.assertEqual((await self.get_entity(carl, workspace_id)).focused_window_id, second_id)

    async def test_a_window_keeps_the_deployment_and_the_path(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id)

        for address in ('/agents/', f'/c/{self.own}/agents', f'/c/{self.own}/agents/'):
            done = await self.run_strategy(carl, NavigateWindow.request_constructor(window_id, address=address))
            window = await self.get_entity(carl, window_id)
            self.assertEqual((window.backend_id, window.path), (self.own, '/agents'), address)
            self.assertEqual(done.ret_val['address'], f'/c/{self.own}/agents', address)

    async def test_a_window_keeps_the_query_of_its_address(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id, address='/agents?tab=done')
        self.assertEqual((await self.get_entity(carl, window_id)).path, '/agents?tab=done')

        done = await self.run_strategy(carl, NavigateWindow.request_constructor(window_id, address='/agents?tab=open#last'))
        self.assertEqual((await self.get_entity(carl, window_id)).path, '/agents?tab=open#last')
        self.assertEqual(done.ret_val['address'], f'/c/{self.own}/agents?tab=open#last')

    async def test_a_window_never_shows_a_workspace(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id)
        page = '/e/' + workspace_id.removeprefix('gc://')

        for address in ('/', '/workspaces', f'/c/{self.own}', f'/c/{self.own}/workspaces', workspace_id, window_id,
                        '/?x=1', '/workspaces?x=1', f'/c/{self.own}/workspaces#top', f'{page}?tab=windows'):
            with self.assertRaises(InvalidRequest, msg=address):
                await self.open_window(carl, workspace_id, address=address)
            with self.assertRaises(InvalidRequest, msg=address):
                await self.run_strategy(carl, NavigateWindow.request_constructor(window_id, address=address))

    async def test_an_address_that_names_no_place_is_refused(self):
        carl = await self.create_user('carl')
        dana = await self.create_user('dana')
        workspace_id = await self.create_workspace(carl)
        theirs = await self.create_workspace(dana)

        for address in ('/no-such-page', '/no-such-page?tab=1', 'gc://nowhere1/nothing', f'/e/{self.own}/nothing',
                        '/c/7k2m9q4x1c/guests'):
            with self.assertRaises(InvalidRequest, msg=address):
                await self.open_window(carl, workspace_id, address=address)
        with self.assertRaises(InvalidRequest):
            await self.open_window(carl, workspace_id, address=theirs)

    async def test_move_navigate_and_close(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id)

        await self.run_strategy(carl, MoveWindow.request_constructor(window_id, x=-5, width=500))
        await self.run_strategy(carl, NavigateWindow.request_constructor(window_id, address='/agents?tab=open'))
        window = await self.get_entity(carl, window_id)
        self.assertEqual((window.x, window.width, window.path), (-5, 500, '/agents?tab=open'))
        with self.assertRaises(InvalidRequest):
            await self.run_strategy(carl, MoveWindow.request_constructor(window_id, width=10))

        await self.run_strategy(carl, DeleteEntity.request_constructor(window_id))
        self.assertNotIsInstance(await self.get_entity(carl, window_id), Window)

    async def test_focus_raises_a_window_and_records_it(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        first_id = await self.open_window(carl, workspace_id)
        second_id = await self.open_window(carl, workspace_id)

        await self.run_strategy(carl, FocusWindow.request_constructor(first_id))

        first, second = await self.get_entity(carl, first_id), await self.get_entity(carl, second_id)
        self.assertGreater(first.z, second.z)
        self.assertEqual((await self.get_entity(carl, workspace_id)).focused_window_id, first_id)

    async def test_deleting_a_workspace_closes_its_windows(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id)

        await self.run_strategy(carl, DeleteEntity.request_constructor(workspace_id))

        self.assertNotIsInstance(await self.get_entity(carl, window_id), Window)

    async def test_a_window_takes_no_title_it_is_named_after_what_it_shows(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id)

        with self.assertRaises(InvalidRequest):
            await self.open_window(carl, workspace_id, title='Mine')
        with self.assertRaises(InvalidRequest):
            await self.run_strategy(carl, NavigateWindow.request_constructor(window_id, address='/agents', title='Mine'))
