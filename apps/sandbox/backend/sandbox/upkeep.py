"""The reconciler's background functions, which the kernel runs: the pass
every thirty seconds, and a visit to one sandbox that a strategy asks for
when it changes what the sandbox should be."""
from __future__ import annotations

from graphcore.public.background import enqueue


async def reconcile() -> None:
    from sandbox.reconciler import passes

    await passes.run_pass()


async def visit(sandbox_id: str) -> None:
    from sandbox.reconciler import passes

    await passes.visit_one(sandbox_id)


async def visit_soon(sandbox_id: str) -> None:
    """Have the reconciler bring the provider and the sandbox's observed fields up to date now, not at the next
    pass."""
    await enqueue(visit, sandbox_id)
