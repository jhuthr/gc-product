"""A sandbox test: the `fake` provider on a project of the test's own, a clock
the test moves, and the worker's visits run when the test says so."""
import contextvars
import os
import tempfile
from datetime import datetime, timedelta, timezone
from unittest import IsolatedAsyncioTestCase
from unittest.mock import patch

from django.test import override_settings

from graphcore.public.entities import Entity
from graphcore.public.testing import GraphCoreTestCase

from sandbox import conf, keys, upkeep
from sandbox.entities.sandbox import Environment, Run, Sandbox, Secret
from sandbox.providers import registry
from sandbox.providers.fake import FakeCloud
from sandbox.reconciler import actions, passes
from sandbox.strategies import CreateEnvironment, CreateSandbox, RunCommand, SetSecret, Start, Stop

class AsyncTestCase(IsolatedAsyncioTestCase):
    """An `IsolatedAsyncioTestCase` that `manage.py test --parallel` can hand to a
    worker process: the context it keeps cannot be pickled, so the worker takes its own."""

    def __getstate__(self):
        state = self.__dict__.copy()
        state.pop('_asyncioTestContext', None)
        return state

    def __setstate__(self, state):
        self.__dict__.update(state)
        self._asyncioTestContext = contextvars.copy_context()


START = datetime(2027, 1, 4, 12, 0, tzinfo=timezone.utc)

SETTINGS = dict(
    SANDBOX_PROVIDERS={'fake': {}},
    SANDBOX_IMAGES={
        'standard': {'image': 'gc-sandbox-standard:test'},
        'base': {'image': 'gc-sandbox-base:test'},
    },
    SANDBOX_SIZES={
        'standard': {'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20},
        'large': {'vcpu': 4, 'memory_gib': 8, 'disk_gib': 40},
    },
    SANDBOX_PREVIEW_DOMAIN='sbx.localhost:8144',
    SANDBOX_MAX_KEEP_SAVED_FOR_DAYS=30,
    SANDBOX_HOLD_MAX_SECONDS=1800,
)


class SandboxTestCase(GraphCoreTestCase):
    def setUp(self):
        super().setUp()
        settings = override_settings(**SETTINGS)
        settings.enable()
        self.addCleanup(settings.disable)
        handle, self.path = tempfile.mkstemp(suffix='.json')
        os.close(handle)
        self.addCleanup(FakeCloud(self.path).remove)
        self.now = START
        self.queued: list[str] = []
        self.pauses: list[float] = []

        async def visit_soon(sandbox_id: str) -> None:
            self.queued.append(sandbox_id)

        async def pause(seconds: float) -> None:
            self.pauses.append(seconds)

        for target, name, replacement in (
            (conf, 'fake_state_path', lambda: self.path), (conf, 'now', lambda: self.now),
            (upkeep, 'visit_soon', visit_soon), (actions, 'pause', pause),
        ):
            patcher = patch.object(target, name, replacement)
            patcher.start()
            self.addCleanup(patcher.stop)
        registry.reset()
        self.addCleanup(registry.reset)
        self.cloud = FakeCloud()

    def advance(self, **delta) -> None:
        self.now += timedelta(**delta)

    @property
    def backend_id(self) -> str:
        return keys.backend_of(self.deployment_entity_id)

    async def admin(self, username='root'):
        principal = await self.create_user(username)
        await self.make_admin(principal)
        return principal

    async def creator(self, username='ana'):
        """A person who may create sandboxes."""
        principal = await self.create_user(username)
        root = getattr(self, '_root', None)
        if root is None:
            root = self._root = await self.admin('root-of-tests')
        await self.grant(root, self.deployment_entity_id, principal, 'sandbox.creator')
        return principal

    async def container(self, owner):
        """Something a sandbox can be placed in."""
        return (await self.create_entity(Entity, owner)).entity_id

    async def create_sandbox(self, principal, target=None, settle=True, **fields) -> str:
        done = await self.run_strategy(principal, CreateSandbox.request_constructor(target, **fields))
        if settle:
            await self.settle()
        return done.ret_val['sandbox_id']

    async def create_environment(self, principal, target=None, **fields) -> str:
        done = await self.run_strategy(principal, CreateEnvironment.request_constructor(target, **fields))
        return done.ret_val['environment_id']

    async def environment(self, environment_id: str) -> Environment:
        """The environment as stored, whoever asks."""
        return await passes.one(Environment, environment_id)

    async def start(self, principal, sandbox_id, settle=True):
        done = await self.run_strategy(principal, Start.request_constructor(sandbox_id))
        if settle:
            await self.settle()
        return done.ret_val

    async def stop(self, principal, sandbox_id, settle=True, **fields):
        done = await self.run_strategy(principal, Stop.request_constructor(sandbox_id, **fields))
        if settle:
            await self.settle()
        return done.ret_val

    async def run_command(self, principal, sandbox_id, command='true', **fields) -> dict:
        done = await self.run_strategy(principal, RunCommand.request_constructor(sandbox_id, command=command, **fields))
        return done.ret_val

    async def set_secret(self, principal, name='GH_TOKEN', value='ghp_secret-value', hosts=('api.github.com',),
                         **fields) -> str:
        done = await self.run_strategy(principal, SetSecret.request_constructor(
            name=name, value=value, hosts=list(hosts), **fields))
        return done.ret_val['secret_id']

    async def settle(self) -> None:
        """What a worker does with the visits strategies asked for."""
        while self.queued:
            await passes.visit_one(self.queued.pop(0))

    async def run_pass(self) -> passes.PassResult:
        """One reconciler pass, and the visits it leads to."""
        result = await passes.run_pass()
        await self.settle()
        return result

    async def sandbox(self, sandbox_id: str) -> Sandbox:
        """The sandbox as stored, whoever asks."""
        return await passes.one(Sandbox, sandbox_id)

    async def every_sandbox(self) -> list[Sandbox]:
        return await passes.every(Sandbox)

    async def every_secret(self) -> list[Secret]:
        return await passes.every(Secret)

    async def runs_of(self, sandbox_id: str) -> list[Run]:
        return [run for run in await passes.every(Run) if run.parent_id == sandbox_id]

    async def run_of(self, run_id: str) -> Run:
        return await passes.one(Run, run_id)

    async def secret(self, secret_id: str) -> Secret:
        return await passes.one(Secret, secret_id)

    def key(self, sandbox_id: str) -> str:
        return keys.key_of(sandbox_id)

    def machines(self, sandbox_id: str) -> list[dict]:
        return self.cloud.machines(self.key(sandbox_id))

    def snapshots(self, sandbox_id: str) -> list[dict]:
        return self.cloud.snapshots(self.key(sandbox_id))
