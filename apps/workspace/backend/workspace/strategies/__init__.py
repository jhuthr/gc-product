# Strategies for the workspace app. Every module in this package is
# imported at startup, so decorated classes register themselves.
#
#     from graphcore.public.strategies import Strategy, register_strategy
#
#     from workspace.entities.board import Board
#
#     @register_strategy(Board)
#     class ArchiveBoard(Strategy):
#         async def apply(self):
#             return self.strategy_request, self.entity
