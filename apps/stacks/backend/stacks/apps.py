from graphcore.public.apps import GraphCoreAppConfig


class StacksConfig(GraphCoreAppConfig):
    # Django picks this config for the app package.
    default = True
    name = 'stacks'
    # Django app label. Must be unique across the deployment.
    label = 'stacks'
    # Stable graphcore identity: namespaces this app's entity type ids and keys
    # its per-user mount folder. Safe to move the package; never change this.
    graphcore_app_id = 'stacks'
    # Uncomment to give this app addresses; see routes.py.
    # graphcore_routes = 'stacks.routes.configure'
    graphcore_authorization = 'stacks.authorization.configure'
    graphcore_persistence = 'stacks.persistence.configure'
    graphcore_routes = 'stacks.routes.configure'
    # Uncomment once this app has typed entities with their own columns.
    # graphcore_persistence = 'stacks.persistence.configure'
