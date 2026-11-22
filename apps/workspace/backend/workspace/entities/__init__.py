# Entity types for the workspace app. Every module in this package is
# imported at startup, so decorated classes register themselves.
#
#     from graphcore.public.entities import Entity, register_entity
#
#     @register_entity()
#     class Board(Entity):
#         pass
#
# Registers as 'workspace.Board' — namespaced by this app's
# graphcore_app_id, so it cannot collide with another app's Board.
