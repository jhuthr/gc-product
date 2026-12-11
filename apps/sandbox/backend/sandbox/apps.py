from graphcore.public.apps import GraphCoreAppConfig


class SandboxConfig(GraphCoreAppConfig):
    # Django picks this config for the app package.
    default = True
    name = 'sandbox'
    # Django app label. Must be unique across the deployment.
    label = 'sandbox'
    # Stable graphcore identity: namespaces this app's entity type ids and keys
    # its per-user mount folder. Safe to move the package; never change this.
    graphcore_app_id = 'sandbox'
    graphcore_routes = 'sandbox.routes.configure'
    graphcore_authorization = 'sandbox.authorization.configure'
    graphcore_persistence = 'sandbox.persistence.configure'
    # The reconciler's pass: makes every sandbox's machine match what the sandbox should be.
    graphcore_periodic_tasks = {'reconcile': {'run': 'sandbox.upkeep.reconcile', 'every': 30}}
    # A provider's client belongs to the event loop it was made on.
    graphcore_loop_teardown = 'sandbox.providers.registry.close'

    def ready(self):
        super().ready()
        from django.core import checks

        from sandbox import conf

        checks.register(conf.check_settings)
