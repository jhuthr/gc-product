from graphcore.public.testing import GraphCoreTestCase

from workspace.strategies import CreateWorkspace, OpenWindow


class WorkspaceTestCase(GraphCoreTestCase):
    @property
    def own(self) -> str:
        return self.deployment_entity_id.removeprefix('gc://').split('/', 1)[0]

    async def create_workspace(self, principal, name='Mine', **fields) -> str:
        done = await self.run_strategy(principal, CreateWorkspace.request_constructor(name=name, **fields))
        return done.ret_val['workspace_id']

    async def open_window(self, principal, workspace_id, address='/agents', **fields) -> str:
        done = await self.run_strategy(principal, OpenWindow.request_constructor(workspace_id, address=address, **fields))
        return done.ret_val['window_id']
