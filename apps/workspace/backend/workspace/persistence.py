# Optional. Only needed for entity types with their own columns (see models.py).
# Bind each such type to its storage model; the kernel resolves everything
# else through the base `Entity` binding, and `column_order`/etc. round-trip
# automatically through the fields the entity class declares.
#
#     from workspace.entities.board import Board
#     from workspace.models import BoardModel
#
#     def configure(entities):
#         entities.bind_storage(Board, BoardModel)
#
# Then point the app config at it:
#     graphcore_persistence = 'workspace.persistence.configure'
