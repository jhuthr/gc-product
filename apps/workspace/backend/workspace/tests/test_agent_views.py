from agents.strategies.agents import CreateAgent, UpdateAgent
from graphcore.execution.strategy_context import kernel_internal_context

from workspace.tests.support import WorkspaceTestCase


class AgentViewTests(WorkspaceTestCase):
    async def test_the_front_page_lists_my_workspaces_then_the_deployment(self):
        carl = await self.create_user('carl')
        dana = await self.create_user('dana')
        workspace_id = await self.create_workspace(carl, name='Research')
        await self.create_workspace(dana, name='Hidden')

        place = await self.open_place(carl, '/')

        self.assertIn('## My workspaces', place.text)
        self.assertIn(workspace_id, place.text)
        self.assertNotIn('Hidden', place.text)
        self.assertIn('## Routes', place.text)
        self.assertIn('create_workspace', place.tools)

    async def test_an_agent_creates_a_workspace_and_opens_a_window_there(self):
        carl = await self.create_user('carl')

        created = await self.call_tool(carl, '/workspaces', 'create_workspace', {'name': 'Desk'})
        workspace_id = (await self.open_place(carl, '/workspaces')).text.split('## My workspaces', 1)[1]
        self.assertIn('Desk', workspace_id)
        self.assertTrue(created)

    async def test_the_workspace_shows_its_windows_and_the_focused_one_in_full(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl, name='Desk')
        await self.open_window(carl, workspace_id, address='/agents?tab=open')
        front_id = await self.open_window(carl, workspace_id, address='/agents')

        place = await self.open_place(carl, workspace_id)

        self.assertIn('Workspace: Desk', place.text)
        self.assertRegex(place.text, rf"- Agents · /c/{self.own}/agents · window {front_id} · focused")
        self.assertIn(f'- /agents?tab=open · /c/{self.own}/agents?tab=open · ', place.text)
        self.assertIn('## In the focused window', place.text)
        self.assertIn('## My agents', place.text)
        self.assertEqual(place.tools[:2], ('open_window', 'update'))

    async def test_open_window_as_a_tool_returns_the_window_and_its_address(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)

        result = await self.call_tool(carl, workspace_id, 'open_window', {'address': '/agents'})

        self.assertIn(f'/c/{self.own}/agents', str(result))
        self.assertIn('window_id', str(result))

    async def test_a_window_shows_where_it_is_and_what_it_shows(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id, x=1, y=2, width=300, height=200)

        place = await self.open_place(carl, window_id)

        self.assertIn('Window: Agents', place.text)
        self.assertIn('At (1, 2), 300 × 200', place.text)
        self.assertIn('## My agents', place.text)
        self.assertEqual(place.tools, ('navigate', 'move', 'focus', 'close'))

    async def test_an_agent_turns_the_agent_mirror_on_and_off_with_update(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl, name='Desk')
        self.assertIn('Agent mirror: off', (await self.open_place(carl, workspace_id)).text)

        await self.call_tool(carl, workspace_id, 'update', {'agent_mirror': True})

        self.assertIs((await self.get_entity(carl, workspace_id)).agent_mirror, True)
        self.assertIn('Agent mirror: on', (await self.open_place(carl, workspace_id)).text)
        await self.call_tool(carl, workspace_id, 'update', {'agent_mirror': False})
        self.assertIs((await self.get_entity(carl, workspace_id)).agent_mirror, False)


class WindowTitleTests(WorkspaceTestCase):
    async def agent(self, principal, name) -> str:
        done = await self.run_strategy(principal, CreateAgent.request_constructor(name=name))
        return done.ret_val['agent_id']

    async def test_a_window_on_an_entity_is_named_after_it_and_follows_a_rename(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl, name='Desk')
        agent_id = await self.agent(carl, 'Researcher')
        window_id = await self.open_window(carl, workspace_id, address=agent_id)

        self.assertIn(f'- Researcher · {agent_id} · window {window_id}', (await self.open_place(carl, workspace_id)).text)
        self.assertIn('Window: Researcher', (await self.open_place(carl, window_id)).text)

        await self.run_strategy(carl, UpdateAgent.request_constructor(agent_id, name='Reviewer'))

        self.assertIn(f'- Reviewer · {agent_id}', (await self.open_place(carl, workspace_id)).text)
        self.assertIn('Window: Reviewer', (await self.open_place(carl, window_id)).text)

    async def test_a_title_stored_on_an_old_window_is_ignored(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        agent_id = await self.agent(carl, 'Researcher')
        window_id = await self.open_window(carl, workspace_id, address=agent_id)
        window = await self.get_entity(carl, window_id)
        window.title = 'GraphCore dev shell'
        with kernel_internal_context():
            await self.runtime.entity_service.save_entity(window, carl)

        self.assertIn('Window: Researcher', (await self.open_place(carl, window_id)).text)

    async def test_a_window_at_an_apps_home_is_named_after_the_app(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        window_id = await self.open_window(carl, workspace_id, address='/agents')

        self.assertIn(f'- Agents · /c/{self.own}/agents · window {window_id}', (await self.open_place(carl, workspace_id)).text)

    async def test_a_window_on_a_page_with_no_name_is_called_by_its_path(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        await self.open_window(carl, workspace_id, address='/agents?tab=open')

        self.assertIn(f'- /agents?tab=open · /c/{self.own}/agents?tab=open', (await self.open_place(carl, workspace_id)).text)

    async def test_a_window_is_named_after_the_entity_its_shows_parameter_names(self):
        carl = await self.create_user('carl')
        workspace_id = await self.create_workspace(carl)
        team_id = await self.agent(carl, 'Team')
        member_id = await self.agent(carl, 'Researcher')
        shows = member_id.removeprefix('gc://')
        window_id = await self.open_window(carl, workspace_id, address=f"/e/{team_id.removeprefix('gc://')}?shows={shows.replace('/', '%2F')}")

        self.assertIn('Window: Researcher', (await self.open_place(carl, window_id)).text)

    async def test_a_shows_parameter_naming_what_the_reader_cannot_read_names_nothing(self):
        carl = await self.create_user('carl')
        dana = await self.create_user('dana')
        workspace_id = await self.create_workspace(carl)
        team_id = await self.agent(carl, 'Team')
        secret = (await self.agent(dana, 'Secret project')).removeprefix('gc://')
        window_id = await self.open_window(carl, workspace_id, address=f"/e/{team_id.removeprefix('gc://')}?shows={secret}")

        text = (await self.open_place(carl, window_id)).text
        self.assertNotIn('Secret project', text)
        self.assertIn(f"Window: /e/{team_id.removeprefix('gc://')}?shows={secret}", text)
