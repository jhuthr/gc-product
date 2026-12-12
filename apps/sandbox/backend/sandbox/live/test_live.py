"""The app on real Daytona machines: its strategies, the worker's visits and the
reconciler's passes, run as the unit tests run them on `fake` (docs/SANDBOX_TDD.md,
Testing).

Skipped unless DAYTONA_TEST_API_KEY is set; never run in CI. The project may be
shared with running deployments: each test is a deployment of its own, whose
names carry its backend id, and deletes everything it made when it ends, then
checks that nothing of it is left. Two machines at most at once. `DAYTONA_TEST_IMAGE` names
the image machines start from (the base image, built there with
`manage.py sandbox_image base --name … --provider daytona`). The times measured
are printed at the end, for the TDD's Appendix T.

The app's clock is the real one, moved forward when a test says so; a machine's
clock is not, so the idle rule's use of the machine's own record is checked as
it is, and a stop that needs the machine quiet for minutes is left to the unit
tests."""
import asyncio
import os
import statistics
import time
from datetime import datetime, timedelta, timezone
from unittest import skipUnless
from unittest.mock import patch

import aiohttp
from django.test import override_settings

from graphcore.public.errors import Conflict
from graphcore.public.strategies import DeleteEntity

from sandbox import conf, keys, runs
from sandbox.entities.sandbox import DesiredState, ObservedStatus
from sandbox.providers import registry
from sandbox.providers.port import MachineSpec, ProviderError
from sandbox.reconciler import actions
from sandbox.tests.support import SandboxTestCase

KEY = os.environ.get('DAYTONA_TEST_API_KEY')
IMAGE = os.environ.get('DAYTONA_TEST_IMAGE', 'gc-sandbox-base-6')
REGION = os.environ.get('DAYTONA_TEST_REGION') or os.environ.get('SANDBOX_DAYTONA_REGION') or 'us'
SPEC = MachineSpec(image=IMAGE, vcpu=2, memory_gib=1, disk_gib=10)
ROUTER_PORT = 7780

TIMES: dict[str, list[float]] = {}


def tearDownModule():
    if not TIMES:
        return
    print('\nMeasured on Daytona (seconds):')
    for what, values in TIMES.items():
        values = sorted(values)
        p95 = values[min(len(values) - 1, round(0.95 * (len(values) - 1)))]
        print(f'  {what}: n={len(values)} median={statistics.median(values):.3f} p95={p95:.3f} max={values[-1]:.3f}')


@skipUnless(KEY, 'DAYTONA_TEST_API_KEY is not set')
class LiveTestCase(SandboxTestCase):
    """A sandbox test on Daytona."""

    def setUp(self):
        super().setUp()
        settings = override_settings(
            SANDBOX_PROVIDERS={'daytona': {'region': REGION}},
            SANDBOX_IMAGES={'base': {'image': IMAGE}},
            SANDBOX_SIZES={'small': {'vcpu': 2, 'memory_gib': 1, 'disk_gib': 10}},
            DAYTONA_API_KEY=KEY,
        )
        settings.enable()
        self.addCleanup(settings.disable)
        self.offset = timedelta()

        async def sleep(seconds: float) -> None:
            await asyncio.sleep(seconds)

        # The base case's clock stands still and its pauses are skipped: here both are real.
        for target, name, replacement in (
            (conf, 'now', lambda: datetime.now(timezone.utc) + self.offset), (actions, 'pause', sleep),
        ):
            patcher = patch.object(target, name, replacement)
            patcher.start()
            self.addCleanup(patcher.stop)
        registry.reset()
        # Added last, so it runs first of the cleanups.
        self.addCleanup(lambda: asyncio.run(self.clean_up()))

    def advance(self, **delta) -> None:
        self.offset += timedelta(**delta)

    @property
    def provider(self):
        return registry.provider('daytona')

    def mine(self, name: str) -> bool:
        ours = self.backend_id
        return name.startswith((f'gc-{ours}-', f'gcs_{ours}_'))

    async def clean_up(self) -> None:
        """Delete everything this test made at Daytona, and fail if any of it is left. Daytona's lists lag and
        can answer older than they just did, so it is done only when two lists a few seconds apart are clean."""
        from sandbox.providers.daytona import DaytonaProvider

        provider = DaytonaProvider(KEY, {'region': REGION})
        left: list = []
        clean = 0
        try:
            for _ in range(40):
                inventory = await provider.inventory()
                machines = [m for m in inventory.machines if self.mine(m.key)]
                snapshots = [s for s in inventory.snapshots if self.mine(s.name)]
                secrets = [n for n in inventory.secrets if self.mine(n)]
                left = [*(m.key for m in machines), *(s.name for s in snapshots), *secrets]
                clean = 0 if left else clean + 1
                if clean == 2:
                    return
                for machine in machines:
                    await provider.destroy(machine)
                # A snapshot or a secret is held while the machine using it is still being deleted.
                for delete, thing in [*((provider.delete_snapshot, s) for s in snapshots),
                                      *((provider.delete_secret, n) for n in secrets)]:
                    try:
                        await delete(thing)
                    except ProviderError as error:
                        if error.code not in ('in_use', 'not_found'):
                            raise
                await asyncio.sleep(3)
            self.fail(f'Left at Daytona: {left}')
        finally:
            await provider.close()

    async def listed(self, name: str, want: bool = True, within: float = 30) -> bool:
        """Whether Daytona's list of secrets comes to show `name` (or, `want` False, not to) within `within`
        seconds: it lags a store or a delete, and can answer older than it just did."""
        deadline = time.monotonic() + within
        while (name in await self.provider.secret_names()) != want:
            if time.monotonic() >= deadline:
                return False
            await asyncio.sleep(1)
        return True

    async def timed(self, what: str, action):
        started = time.monotonic()
        result = await action
        TIMES.setdefault(what, []).append(time.monotonic() - started)
        return result

    async def found(self, sandbox_id: str):
        return await self.provider.find(self.key(sandbox_id))

    async def machine(self, sandbox_id: str):
        machine = (await self.found(sandbox_id)).machine
        self.assertIsNotNone(machine, 'the sandbox has no machine')
        return machine

    async def status(self, sandbox_id: str) -> runs.MachineStatus:
        return await runs.status(self.provider, await self.machine(sandbox_id))

    async def output(self, principal, sandbox_id: str, command: str) -> str:
        done = await self.run_command(principal, sandbox_id, command)
        self.assertEqual(done.get('exit_code'), 0, done)
        return done['output'].strip()

    async def router(self, sandbox_id: str, target: str) -> tuple[str, dict]:
        """The machine's router as the proxy reaches it: Daytona's address for it, and the headers to send."""
        upstream = await self.provider.upstream(await self.machine(sandbox_id), ROUTER_PORT)
        return upstream.url.rstrip('/'), {**upstream.headers, 'X-GC-Target': target}

    async def terminal(self, session: aiohttp.ClientSession, sandbox_id: str, name: str = '1'):
        """A terminal session's WebSocket, once its scrollback has come."""
        url, headers = await self.router(sandbox_id, 'terminal')
        socket = await session.ws_connect(url.replace('https://', 'wss://', 1) + f'/?s={name}', headers=headers)
        await socket.receive(timeout=30)
        return socket

    async def get(self, session: aiohttp.ClientSession, sandbox_id: str, target: str, **headers) -> int:
        url, sent = await self.router(sandbox_id, target)
        async with session.get(url + '/', headers={**sent, **headers}) as answer:
            await answer.read()
            return answer.status


class StopAndStartTests(LiveTestCase):
    """L2: what a stop and a start keep."""

    async def test_a_started_sandbox_has_its_files_its_processes_and_its_containers(self):
        ana = await self.creator()
        sandbox_id = await self.timed('create', self.create_sandbox(ana, name='kept', settle=False))
        await self.settle()
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)

        await self.output(ana, sandbox_id, 'echo kept > /workspace/kept.txt')
        await self.run_command(ana, sandbox_id, 'i=0; while true; do i=$((i+1)); echo $i > /tmp/count; sleep 1; done',
                               wait=False)
        await self.output(ana, sandbox_id, "docker run -d --name counter busybox sh -c "
                                           "'i=0; while true; do i=$((i+1)); echo $i > /n; sleep 1; done'")
        await asyncio.sleep(3)
        count = int(await self.output(ana, sandbox_id, 'cat /tmp/count'))
        inside = int(await self.output(ana, sandbox_id, 'docker exec counter cat /n'))

        await self.stop(ana, sandbox_id, settle=False)
        await self.timed('stop (saved and deleted)', self.settle())
        found = await self.found(sandbox_id)
        self.assertEqual((len(found.machines), len(found.snapshots)), (0, 1))
        stopped = await self.sandbox(sandbox_id)
        self.assertEqual(stopped.observed_status, ObservedStatus.STOPPED)
        self.assertIsNotNone(stopped.saved_at)

        await self.timed('start (from saved state)', self.start(ana, sandbox_id, settle=False))
        await self.settle()
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)
        self.assertEqual(await self.output(ana, sandbox_id, 'cat /workspace/kept.txt'), 'kept')
        await asyncio.sleep(3)
        # The processes carried on from where they were, in the machine and in its container.
        self.assertGreater(int(await self.output(ana, sandbox_id, 'cat /tmp/count')), count)
        self.assertGreater(int(await self.output(ana, sandbox_id, 'docker exec counter cat /n')), inside)
        self.assertEqual(await self.output(ana, sandbox_id, "docker ps --format '{{.Names}}'"), 'counter')


class IdleTests(LiveTestCase):
    """L5: the idle rule against the machine's own record of use."""

    async def test_open_but_untouched_windows_let_a_sandbox_stop_and_typing_keeps_it_on(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='idle', ports=[3000])
        self.assertIsNone((await self.status(sandbox_id)).last_activity)
        # An app serving, started as a person's own process would be: not a run, which is use.
        await self.provider.exec(
            await self.machine(sandbox_id),
            'cd /tmp && (nohup python3 -m http.server 3000 >/dev/null 2>&1 &) && sleep 1')

        async with aiohttp.ClientSession() as session:
            # A terminal opened and left, the editor's page loaded, and an app polled: none of it is use.
            terminal = await self.timed('open a terminal window', self.terminal(session, sandbox_id))
            await self.get(session, sandbox_id, 'editor', **{'Sec-Fetch-Dest': 'iframe'})
            self.assertEqual(await self.get(session, sandbox_id, 'port:3000', **{'Sec-Fetch-Dest': 'empty'}), 200)
            await asyncio.sleep(2)
            self.assertIsNone((await self.status(sandbox_id)).last_activity)
            await terminal.close()

            self.advance(minutes=11)
            await self.run_pass()
            stopped = await self.sandbox(sandbox_id)
            self.assertEqual(stopped.desired_state, DesiredState.STOPPED)
            self.assertEqual(stopped.observed_status, ObservedStatus.STOPPED)

            # Started again and typed in, it stays on however long ago the app's own record says it started.
            await self.start(ana, sandbox_id)
            terminal = await self.terminal(session, sandbox_id)
            await terminal.send_bytes(b'echo typed\r')
            await asyncio.sleep(2)
            self.assertIsNotNone((await self.status(sandbox_id)).last_activity)
            await terminal.close()

            self.advance(minutes=11)
            result = await self.run_pass()
            self.assertIn(sandbox_id, result.heartbeats)
            used = await self.sandbox(sandbox_id)
            self.assertEqual(used.desired_state, DesiredState.RUNNING)
            self.assertIsNotNone(used.last_active_at)
            self.assertIsNotNone((await self.found(sandbox_id)).machine)

    async def test_an_agent_run_is_held_while_it_runs_and_its_end_is_recorded(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='agent')
        started = await self.run_command(ana, sandbox_id, 'sleep 6; exit 3', wait=False, hold=True)
        self.assertTrue((await self.status(sandbox_id)).held)

        await asyncio.sleep(8)
        self.assertFalse((await self.status(sandbox_id)).held)
        await self.run_pass()
        run = await self.run_of(started['run_id'])
        self.assertIsNotNone(run.ended_at)
        self.assertEqual(run.exit_code, 3)


class LifetimeTests(LiveTestCase):
    """L6: a running machine is renewed, and saved state expires."""

    async def test_a_running_machine_is_renewed_and_a_stopped_ones_state_expires(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='lifetime', stop_after=1440,
                                               keep_saved_for=1)
        before = await self.machine(sandbox_id)
        self.assertIsNotNone(before.expires_at)

        self.advance(hours=13)
        await self.timed('renew', self.run_pass())
        after = await self.machine(sandbox_id)
        # The same machine, given longer: not stopped and started.
        self.assertEqual(after.id, before.id)
        self.assertGreater(after.expires_at, before.expires_at)
        self.assertEqual((await self.sandbox(sandbox_id)).desired_state, DesiredState.RUNNING)

        await self.stop(ana, sandbox_id)
        self.assertEqual(len((await self.found(sandbox_id)).snapshots), 1)
        self.advance(days=2)
        await self.run_pass()
        found = await self.found(sandbox_id)
        self.assertEqual((found.machines, found.snapshots), ((), ()))
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.GONE)


class DeleteTests(LiveTestCase):
    """L7: deleting a sandbox, or what it is in, deletes what it had at Daytona within a pass or two."""

    async def test_deleting_a_sandbox_or_its_container_deletes_its_machine_and_saved_state(self):
        ana = await self.creator()
        alone = await self.create_sandbox(ana, name='alone')
        await self.stop(ana, alone)
        await self.start(ana, alone)
        found = await self.found(alone)
        self.assertEqual((len(found.machines), len(found.snapshots)), (1, 1))
        task = await self.container(ana)
        inside = await self.create_sandbox(ana, target=task, name='inside')

        await self.run_strategy(ana, DeleteEntity.request_constructor(alone))
        await self.run_strategy(ana, DeleteEntity.request_constructor(task))
        for _ in range(6):
            await self.run_pass()
            leftovers = [await self.found(each) for each in (alone, inside)]
            if not any(each.machines or each.snapshots for each in leftovers):
                break
            await asyncio.sleep(3)
        for gone in (alone, inside):
            found = await self.found(gone)
            self.assertEqual((found.machines, found.snapshots), ((), ()), gone)


class SweepTests(LiveTestCase):
    """L8: the sweep deletes what this deployment made and nobody owns any more, and nothing else."""

    async def test_the_sweep_deletes_only_what_nobody_owns(self):
        ana = await self.creator()
        owned = await self.create_sandbox(ana, name='owned')
        await self.set_secret(ana, name='KEPT', value='made-up-kept-value', hosts=['example.com'])

        orphan_key = f'gc-{self.backend_id}-zzzzzzzzzzzz'
        orphan = await self.provider.create(SPEC, orphan_key)
        await self.provider.snapshot(orphan, keys.snapshot_name(orphan_key, conf.now()))
        orphan_secret = keys.provider_secret(ana.principal_entity_id, 'GONE')
        await self.provider.put_secret(orphan_secret, 'made-up-gone-value', ['example.com'])

        for _ in range(8):
            await self.run_pass()
            inventory = await self.provider.inventory()
            if orphan_key not in inventory.keys() and orphan_secret not in inventory.secrets:
                break
            await asyncio.sleep(3)
        self.assertNotIn(orphan_key, inventory.keys())
        self.assertNotIn(orphan_secret, inventory.secrets)
        self.assertTrue(await self.listed(keys.provider_secret(ana.principal_entity_id, 'KEPT')))
        self.assertIsNotNone((await self.found(owned)).machine)

    async def test_another_deployments_things_in_the_project_are_kept(self):
        ana = await self.creator()
        await self.create_sandbox(ana, name='shared')
        ours = self.backend_id
        other = ours[:-1] + ('0' if ours[-1] != '0' else '1')
        theirs = keys.provider_secret(f'gc://{other}/zzzzzzzzzzzz', 'THEIRS')
        await self.provider.put_secret(theirs, 'made-up-theirs-value', ['example.com'])
        try:
            self.assertTrue(await self.listed(theirs))
            result = await self.run_pass()
            self.assertEqual(result.swept['daytona'].secrets, [])
            self.assertTrue(await self.listed(theirs))
        finally:
            await self.provider.delete_secret(theirs)


class FailureTests(LiveTestCase):
    """L10: Daytona failing at a step of a stop or a start: the error shows, and the next pass finishes the job."""

    def fail_once(self, method: str, times: int = 1, code: str = 'unavailable', retryable: bool = True) -> None:
        """The provider's next `times` calls of `method` fail as Daytona's would: an outage, or a refusal."""
        provider = self.provider
        real = getattr(provider, method)
        calls = {'n': 0}

        async def failing(*args, **kwargs):
            calls['n'] += 1
            if calls['n'] <= times:
                raise ProviderError(code, f'Injected: Daytona failed ({method})', retryable=retryable)
            return await real(*args, **kwargs)

        patcher = patch.object(provider, method, failing)
        patcher.start()
        self.addCleanup(patcher.stop)

    async def settled_stopped(self, sandbox_id: str) -> None:
        """Passes until the sandbox is stopped with one saved state: an older one goes once Daytona lets it."""
        for _ in range(6):
            found = await self.found(sandbox_id)
            if (len(found.machines), len(found.snapshots)) == (0, 1):
                return
            await asyncio.sleep(3)
            await self.run_pass()
        self.assertEqual((len(found.machines), len(found.snapshots)), (0, 1))

    async def test_a_stop_that_fails_at_any_step_is_finished_by_the_next_pass(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='failing')
        for method in ('snapshot', 'destroy'):
            await self.start(ana, sandbox_id)
            self.fail_once(method)
            await self.stop(ana, sandbox_id)
            failed = await self.sandbox(sandbox_id)
            self.assertIn('Injected', failed.error or '', method)
            await self.run_pass()
            done = await self.sandbox(sandbox_id)
            self.assertEqual(done.observed_status, ObservedStatus.STOPPED, method)
            self.assertIsNone(done.error, method)
            await self.settled_stopped(sandbox_id)

    async def test_a_start_that_fails_is_tried_again_or_finished_by_the_next_pass(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='failing')

        # An outage is tried again by the executor: the person's Start still starts it.
        await self.stop(ana, sandbox_id)
        self.fail_once('restore')
        await self.start(ana, sandbox_id)
        self.assertEqual((await self.sandbox(sandbox_id)).observed_status, ObservedStatus.RUNNING)

        # A refusal is the person's to read, and shown on the sandbox until a pass gets it started.
        await self.stop(ana, sandbox_id)
        self.fail_once('restore', times=2, code='refused', retryable=False)
        with self.assertRaises(Conflict):
            await self.start(ana, sandbox_id, settle=False)
        await self.settle()
        refused = await self.sandbox(sandbox_id)
        self.assertEqual((refused.desired_state, refused.observed_status), (DesiredState.RUNNING, ObservedStatus.STOPPED))
        self.assertIn('Injected', refused.error or '')
        await self.run_pass()
        done = await self.sandbox(sandbox_id)
        self.assertEqual(done.observed_status, ObservedStatus.RUNNING)
        self.assertIsNone(done.error)
        self.assertIsNotNone((await self.found(sandbox_id)).machine)


class TimingTests(LiveTestCase):
    """L11: how long a keystroke takes to come back, through Daytona's hop to the machine's router."""

    async def test_keystrokes_round_trip(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana, name='timing')
        async with aiohttp.ClientSession() as session:
            terminal = await self.terminal(session, sandbox_id, 'timing')
            await asyncio.sleep(1)
            while True:
                try:
                    await terminal.receive(timeout=1)
                except asyncio.TimeoutError:
                    break
            for letter in b'abcdefghijklmnopqrstuvwxyz' * 2:
                started = time.monotonic()
                await terminal.send_bytes(bytes([letter]))
                while bytes([letter]) not in (await terminal.receive(timeout=10)).data:
                    pass
                TIMES.setdefault('keystroke echoed', []).append(time.monotonic() - started)
            await terminal.send_bytes(b'\x15')
            await terminal.close()
