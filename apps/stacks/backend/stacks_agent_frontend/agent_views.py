# Agent views of the stacks app. Every module-level `@agent_view` in this package is
# registered at startup; there is nothing to wire up. Test them from
# `backend/stacks/tests/` with `GraphCoreTestCase.open_place` and `call_tool`.
#
#     from graphcore.agent_frontend import agent_view, operation, strategy_tool
#
#     async def board_tools(ctx, board):
#         return [strategy_tool('ArchiveBoard', bind=board.entity_id)]
#
#     @agent_view('stacks.board', default_for=['stacks.Board'], tools=board_tools)
#     async def board(ctx, entity):
#         return [f"Board {entity.entity_id}", *[ctx.place(c.entity_id) for c in await ctx.children(entity)]]
