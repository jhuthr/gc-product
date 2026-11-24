from graphcore.public.apps import GraphCoreAppConfig


class DiagramsConfig(GraphCoreAppConfig):
    # Django picks this config for the app package.
    default = True
    name = 'diagrams'
    # Django app label. Must be unique across the deployment.
    label = 'diagrams'
    # Stable graphcore identity: namespaces this app's entity type ids and keys
    # its per-user mount folder. Safe to move the package; never change this.
    graphcore_app_id = 'diagrams'
    # Uncomment to give this app addresses; see routes.py.
    # graphcore_routes = 'diagrams.routes.configure'
    graphcore_authorization = 'diagrams.authorization.configure'
    graphcore_persistence = 'diagrams.persistence.configure'
    graphcore_routes = 'diagrams.routes.configure'

    def ready(self):
        super().ready()
        from diagrams import checks  # noqa: F401  registers the syntax check's system check
    # Uncomment once this app has typed entities with their own columns.
    # graphcore_persistence = 'diagrams.persistence.configure'
