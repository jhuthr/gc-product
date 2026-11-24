from graphcore.public.testing import GraphCoreTestCase

from diagrams.strategies import CreateDiagram, UpdateDiagram

FLOW = "flowchart LR\n  Submit[Submit expense] --> Review{Under $500?}\n  Review -->|yes| Pay[Pay]\n  Review -->|no| Lead[Lead approves]\n"


class DiagramsTestCase(GraphCoreTestCase):
    async def create_diagram(self, principal, target=None, title='Approval flow', source=FLOW) -> str:
        done = await self.run_strategy(principal, CreateDiagram.request_constructor(target, title=title, source=source))
        return done.ret_val['diagram_id']

    async def update_diagram(self, principal, diagram_id, **fields) -> int:
        done = await self.run_strategy(principal, UpdateDiagram.request_constructor(diagram_id, **fields))
        return done.ret_val['version']
