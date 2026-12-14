from sandbox.entities.sandbox import Environment, Run, Sandbox, Secret
from sandbox.models import EnvironmentModel, RunModel, SandboxModel, SecretModel


def configure(entities) -> None:
    entities.bind_storage(Sandbox, SandboxModel)
    entities.bind_storage(Run, RunModel)
    entities.bind_storage(Secret, SecretModel)
    entities.bind_storage(Environment, EnvironmentModel)
