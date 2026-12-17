from graphcore.public.apps import GraphCoreAppConfig


class TracksConfig(GraphCoreAppConfig):
    # Django picks this config for the app package.
    default = True
    name = 'tracks'
    # Django app label. Must be unique across the deployment.
    label = 'tracks'
    # Stable graphcore identity: namespaces this app's entity type ids and keys
    # its per-user mount folder. Safe to move the package; never change this.
    graphcore_app_id = 'tracks'
    graphcore_authorization = 'tracks.authorization.configure'
    graphcore_persistence = 'tracks.persistence.configure'
    graphcore_routes = 'tracks.routes.configure'
    # The type catalog: the built-in work item types, which any project adds copies of.
    graphcore_manifests = 'tracks.manifests.configure'
    # Starts items whose `not_before` has passed: nothing else happens at that moment to start them.
    graphcore_periodic_tasks = {'start_due': {'run': 'tracks.upkeep.start_due', 'every': 60}}
