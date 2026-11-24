from graphcore.public.apps import GraphCoreAppConfig


class WorkspaceConfig(GraphCoreAppConfig):
    # Django picks this config for the app package.
    default = True
    name = 'workspace'
    # Django app label. Must be unique across the deployment.
    label = 'workspace'
    # Stable graphcore identity: namespaces this app's entity type ids and keys
    # its per-user mount folder. Safe to move the package; never change this.
    graphcore_app_id = 'workspace'
    graphcore_routes = 'workspace.routes.configure'
    graphcore_authorization = 'workspace.authorization.configure'
    graphcore_persistence = 'workspace.persistence.configure'
    graphcore_manifests = 'workspace.manifests.configure'
