"""The Daytona adapter against a stand-in for Daytona's client: what it does
with a lagging list, a stale state, a repeated request and each kind of
failure. The same adapter against real machines is `sandbox/live`."""
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

from daytona.v2 import errors as daytona_errors

from sandbox.providers import daytona as adapter
from sandbox.providers.daytona import DaytonaProvider
from sandbox.providers.port import Machine, MachineSpec, ProviderError, Snapshot
from sandbox.tests.support import AsyncTestCase

KEY = 'gc-8dgz5jc2fy-dy4es0hc560f'
OTHER = 'gc-8dgz5jc2fy-zzzzzzzzzzzz'
NOW = datetime(2027, 1, 4, 12, 0, tzinfo=timezone.utc)
SPEC = MachineSpec(image='gc-sandbox-base', vcpu=2, memory_gib=2, disk_gib=10)


def a_sandbox(sandbox_id='sbx_1', name=KEY, state='started', error=None):
    sandbox = MagicMock()
    sandbox.id, sandbox.name, sandbox.state, sandbox.error = sandbox_id, name, state, error
    sandbox.labels = {adapter.KEY_LABEL: name}
    sandbox.lifecycle_policy = SimpleNamespace(
        timeout_seconds=86400, timeout_at=NOW + timedelta(hours=24), last_activity_at=None)
    for method in ('wait', 'start', 'refresh_data', 'update_lifecycle_policy', 'create_snapshot', 'get_secrets',
                   'replace_secrets'):
        setattr(sandbox, method, AsyncMock())
    sandbox.process.run = AsyncMock()
    sandbox.ports.preview_link = AsyncMock()
    return sandbox


def a_snapshot(snapshot_id='snap_1', name=f'{KEY}-20270104120000', status='ready', error=None):
    return SimpleNamespace(id=snapshot_id, name=name, status=status, error=error, created_at=NOW)


def secrets_info(secrets, *, revision=1, applied=None, status=None, error=None, etag='"sv"'):
    """What Daytona says of a machine's secrets: applied up to `applied` (all of them unless given)."""
    applied = revision if applied is None else applied
    return SimpleNamespace(
        secrets=tuple(secrets), etag=etag, desired_revision=revision, applied_revision=applied,
        status=status or ('applied' if applied >= revision else 'pending'), error=error)


def machine(sandbox_id='sbx_1') -> Machine:
    return Machine(id=sandbox_id, key=KEY, created_at=NOW, expires_at=NOW + timedelta(hours=24))


class DaytonaCase(AsyncTestCase):
    """A Daytona whose list (`indexed`, `snapshots`, `secrets`) and reads by id (`sandboxes`, `stored`) a test sets apart."""

    def setUp(self):
        self.indexed: list = []
        self.sandboxes: dict = {}
        self.snapshots: list = []
        self.stored: dict = {}
        self.secrets: list = []
        v2 = self.v2 = MagicMock()

        async def get(sandbox_id):
            if sandbox_id not in self.sandboxes:
                raise daytona_errors.NotFoundError('not found', status_code=404)
            return self.sandboxes[sandbox_id]

        async def get_snapshot(snapshot_id, **_waiting):
            if snapshot_id not in self.stored:
                raise daytona_errors.NotFoundError('not found', status_code=404)
            return self.stored[snapshot_id]

        async def listed(items):
            for item in list(items):
                yield item

        v2.find_by_name = AsyncMock(side_effect=lambda name, region=None: tuple(
            each for each in self.indexed if each.name == name))
        v2.get = AsyncMock(side_effect=get)
        v2.create = AsyncMock()
        v2.create_from_snapshot = AsyncMock()
        v2.delete = AsyncMock()
        v2.list = AsyncMock(side_effect=lambda **_page: SimpleNamespace(items=tuple(self.indexed), next_cursor=None))
        v2.snapshots.iter = lambda **_page: listed(self.snapshots)
        v2.snapshots.list = AsyncMock(side_effect=lambda name=None, **_page: SimpleNamespace(
            items=tuple(each for each in self.snapshots if each.name == name), next_cursor=None))
        v2.snapshots.get = AsyncMock(side_effect=get_snapshot)
        v2.snapshots.delete = AsyncMock()
        v2.secrets.iter = lambda **_page: listed(SimpleNamespace(name=name) for name in self.secrets)
        v2.secrets.set = AsyncMock()
        v2.secrets.delete = AsyncMock()
        self.provider = DaytonaProvider('key', {'region': 'us'})
        self.provider._v2 = lambda: v2
        for name, value in (('INDEX_POLL', 0), ('INDEX_TIMEOUT', 0.05), ('FIND_AGAIN_TIMEOUT', 0.05)):
            patcher = patch.object(adapter, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def has(self, sandbox, listed=True):
        """Daytona has this sandbox; `listed` is whether its list shows it yet."""
        self.sandboxes[sandbox.id] = sandbox
        if listed:
            self.indexed.append(sandbox)
        return sandbox

    def saved(self, snapshot, listed=True, readable=True):
        if readable:
            self.stored[snapshot.id] = snapshot
        if listed:
            self.snapshots.append(snapshot)
        return snapshot


class ErrorTests(AsyncTestCase):
    async def test_each_failure_becomes_the_ports_error(self):
        E = daytona_errors
        rows = [
            (E.NotFoundError('gone', status_code=404), ('not_found', False)),
            (E.GoneError('gone', status_code=410), ('not_found', False)),
            (E.SandboxTerminalStateError('sbx_1', 'destroyed'), ('not_found', False)),
            (E.SandboxNotRunningError('stopped', status_code=409), ('unavailable', True)),
            (E.ConflictError('2 sandbox(es) still reference this snapshot', status_code=409), ('in_use', True)),
            (E.ConflictError('secret is still referenced by 1 sandbox(es)', status_code=409), ('in_use', True)),
            (E.ConflictError('1 sandbox(es) that reference this snapshot are still being deleted', status_code=409),
             ('in_use', True)),
            (E.ConflictError('this idempotency key is bound to a different create request', status_code=409),
             ('refused', False)),
            (E.LimitExceededError('too many sandboxes', status_code=429), ('refused', False)),
            (E.RateLimitError('slow down', status_code=429), ('unavailable', True)),
            (E.InternalServerError('oops', status_code=500), ('unavailable', True)),
            (E.ConnectionError('no route'), ('unavailable', True)),
            (E.ClientTimeoutError('timed out'), ('unavailable', True)),
            (E.BadRequestError('bad name', status_code=400), ('refused', False)),
            (E.ForbiddenError('not yours', status_code=403), ('refused', False)),
            (OSError('reset'), ('unavailable', True)),
        ]
        for raised, expected in rows:
            mapped = adapter._error(raised, 'Doing it')
            self.assertEqual((mapped.code, mapped.retryable), expected, type(raised).__name__)
            self.assertTrue(mapped.message.startswith('Doing it: '))

    async def test_a_ports_error_passes_through(self):
        error = ProviderError('refused', 'no', retryable=False)

        self.assertIs(adapter._error(error, 'Doing it'), error)


class RequestKeyTests(AsyncTestCase):
    async def test_the_same_request_has_the_same_key_and_any_other_has_another(self):
        first = adapter._request_key(KEY, image='a', secrets=['x'])

        self.assertEqual(first, adapter._request_key(KEY, secrets=['x'], image='a'))
        self.assertNotEqual(first, adapter._request_key(KEY, image='a', secrets=['x', 'y']))
        self.assertNotEqual(first, adapter._request_key(OTHER, image='a', secrets=['x']))
        self.assertTrue(first.startswith(f'{KEY}-'))


class MachineTests(DaytonaCase):
    async def test_a_machine_is_dated_from_when_its_lifetime_was_set(self):
        made = adapter._as_machine(a_sandbox())

        self.assertEqual((made.key, made.created_at, made.expires_at, made.broken),
                         (KEY, NOW, NOW + timedelta(hours=24), False))

    async def test_a_sandbox_daytona_reports_failed_is_a_broken_machine(self):
        self.assertTrue(adapter._as_machine(a_sandbox(state='error')).broken)

    async def test_find_leaves_out_what_the_list_still_shows_and_a_read_says_is_gone(self):
        kept = self.has(a_sandbox('sbx_1'))
        self.has(a_sandbox('sbx_2', state='destroyed'))
        self.indexed.append(a_sandbox('sbx_3'))    # listed, and a read by id finds nothing

        found = await self.provider.find(KEY)

        self.assertEqual([each.id for each in found.machines], [kept.id])

    async def test_find_asks_again_when_the_list_leaves_out_a_machine_it_showed_before(self):
        # Daytona's search can answer older than it just did: nothing at all is not taken from one answer.
        kept = self.has(a_sandbox('sbx_1'))
        answers = iter([(), (), (kept,)])
        self.v2.find_by_name.side_effect = lambda name, region=None: next(answers)

        found = await self.provider.find(KEY)

        self.assertEqual([each.id for each in found.machines], [kept.id])

    async def test_find_says_nothing_once_the_list_keeps_showing_nothing(self):
        found = await self.provider.find(KEY)

        self.assertEqual((found.machines, found.snapshots), ((), ()))
        self.assertGreater(self.v2.find_by_name.await_count, 1)

    async def test_find_reads_each_machine_again_for_its_state(self):
        self.indexed.append(a_sandbox('sbx_1', state='creating'))
        self.sandboxes['sbx_1'] = a_sandbox('sbx_1', state='error')

        found = await self.provider.find(KEY)

        self.assertEqual(([each.broken for each in found.machines], found.machine), ([True], None))

    async def test_find_returns_only_saved_state_a_machine_can_start_from(self):
        ready = self.saved(a_snapshot('snap_1'))
        self.saved(a_snapshot('snap_2', name=f'{KEY}-20270104130000', status='pending'))
        self.saved(a_snapshot('snap_3', name=f'{KEY}-20270104140000'), readable=False)    # deleted, still listed
        self.saved(a_snapshot('snap_4', name=f'{OTHER}-20270104120000'))

        found = await self.provider.find(KEY)

        self.assertEqual([each.id for each in found.snapshots], [ready.id])

    async def test_create_returns_the_machine_the_key_has(self):
        existing = self.has(a_sandbox())

        made = await self.provider.create(SPEC, KEY)

        self.assertEqual(made.id, existing.id)
        self.v2.create.assert_not_awaited()

    async def test_create_names_labels_and_keys_the_machine_and_gives_it_a_days_lifetime(self):
        self.v2.create.side_effect = lambda *args, **request: self.has(a_sandbox())

        made = await self.provider.create(SPEC, KEY, secrets=['b', 'a'])

        image, = self.v2.create.await_args.args
        sent = self.v2.create.await_args.kwargs
        self.assertEqual((made.id, image), ('sbx_1', 'gc-sandbox-base'))
        self.assertEqual(
            (sent['name'], sent['labels'], sent['region'], sent['secrets'], sent['lifecycle_policy']),
            (KEY, {'gc-key': KEY}, 'us', ['a', 'b'], {'timeout_seconds': 86400, 'on_timeout': 'delete'}),
        )
        self.assertEqual((sent['resources'].cpu, sent['resources'].memory, sent['resources'].disk), (1, 2, 10))
        self.assertTrue(sent['idempotency_key'].startswith(f'{KEY}-'))

    async def test_create_asks_for_a_fixed_shape_in_cores_each_limit_its_request(self):
        # With requests alone, Daytona boots the machine at its cap (32 vCPUs, 251 GB of disk) and bills use above.
        self.v2.create.side_effect = lambda *args, **request: self.has(a_sandbox())

        await self.provider.create(MachineSpec(image='gc-sandbox-base', vcpu=4, memory_gib=8, disk_gib=40), KEY)

        sent = self.v2.create.await_args.kwargs['resources']
        self.assertEqual((sent.cpu, sent.cpu_max), (2, 2))
        self.assertEqual((sent.memory, sent.memory_max, sent.disk, sent.disk_max), (8, 8, 40, 40))

    async def test_create_returns_once_the_list_shows_the_machine(self):
        looks = []

        def find_by_name(name, region=None):
            looks.append(name)
            if len(looks) == 3:    # the first look is create's own; the list has it on the third
                self.indexed.append(self.sandboxes['sbx_1'])
            return tuple(each for each in self.indexed if each.name == name)

        self.v2.find_by_name.side_effect = find_by_name
        self.v2.create.side_effect = lambda *args, **request: self.has(a_sandbox(), listed=False)
        with patch.object(adapter, 'INDEX_TIMEOUT', 5):
            await self.provider.create(SPEC, KEY)

        self.assertEqual(len(looks), 3)

    async def test_a_repeated_restore_is_sent_under_the_same_key_and_another_snapshots_under_another(self):
        self.v2.create_from_snapshot.side_effect = lambda *args, **request: self.has(a_sandbox())
        self.v2.find_by_name.side_effect = [(), self.indexed, (), self.indexed, (), self.indexed]
        first = Snapshot(id='snap_1', key=KEY, name='n1', created_at=NOW)
        second = Snapshot(id='snap_2', key=KEY, name='n2', created_at=NOW)

        for snapshot in (first, first, second):
            await self.provider.restore(snapshot, KEY)

        sent = [call.kwargs['idempotency_key'] for call in self.v2.create_from_snapshot.await_args_list]
        self.assertEqual(sent[0], sent[1])
        self.assertNotEqual(sent[0], sent[2])

    async def test_a_state_read_just_after_a_create_is_not_taken_as_final(self):
        sandbox = a_sandbox(state='creating')
        states = iter(['creating', 'started'])

        async def refresh():
            sandbox.state = next(states, 'started')

        sandbox.refresh_data.side_effect = refresh
        self.v2.create.side_effect = lambda *args, **request: self.has(sandbox)

        made = await self.provider.create(SPEC, KEY)

        self.assertEqual(made.id, sandbox.id)
        self.v2.delete.assert_not_awaited()

    async def test_a_machine_that_fails_to_start_is_deleted_and_the_reason_given(self):
        sandbox = a_sandbox(state='creating')
        sandbox.wait.side_effect = daytona_errors.SandboxTerminalStateError('sbx_1', 'error')

        async def refresh():
            sandbox.state, sandbox.error = 'error', 'no capacity'

        sandbox.refresh_data.side_effect = refresh
        self.v2.create.side_effect = lambda *args, **request: self.has(sandbox)

        with self.assertRaises(ProviderError) as failed:
            await self.provider.create(SPEC, KEY)

        self.assertEqual((failed.exception.code, failed.exception.retryable), ('refused', False))
        self.assertIn('no capacity', failed.exception.message)
        self.v2.delete.assert_awaited_once()

    async def test_an_image_daytona_does_not_have_is_named_in_the_refusal(self):
        self.v2.create.side_effect = daytona_errors.ImageNotFoundError('image not found', status_code=404)

        with self.assertRaises(ProviderError) as failed:
            await self.provider.create(SPEC, KEY)

        self.assertEqual(failed.exception.code, 'refused')
        self.assertIn("'gc-sandbox-base'", failed.exception.message)

    async def test_destroying_a_machine_that_is_gone_is_not_an_error(self):
        self.v2.delete.side_effect = daytona_errors.NotFoundError('not found', status_code=404)

        await self.provider.destroy(machine())

    async def test_renew_sets_a_days_lifetime_again(self):
        sandbox = self.has(a_sandbox())

        await self.provider.renew(machine())

        sandbox.update_lifecycle_policy.assert_awaited_once_with(timeout_seconds=86400)

    async def test_the_inventory_leaves_out_machines_being_deleted(self):
        self.has(a_sandbox('sbx_1'))
        self.has(a_sandbox('sbx_2', name=OTHER, state='destroying'))
        self.saved(a_snapshot())
        self.secrets.append('gcs_8dgz5jc2fy_dy4es0hc560f__TOKEN')

        inventory = await self.provider.inventory()

        self.assertEqual(([each.id for each in inventory.machines], [each.id for each in inventory.snapshots],
                          inventory.secrets), (['sbx_1'], ['snap_1'], ('gcs_8dgz5jc2fy_dy4es0hc560f__TOKEN',)))


class InsideTests(DaytonaCase):
    async def test_exec_returns_the_exit_code_and_the_output(self):
        sandbox = self.has(a_sandbox())
        sandbox.process.run.return_value = SimpleNamespace(exit_code=7, output='hello\n', reason='exited')

        result = await self.provider.exec(machine(), 'echo hello; exit 7', timeout=20)

        self.assertEqual((result.exit_code, result.output), (7, 'hello\n'))
        sandbox.process.run.assert_awaited_once_with('echo hello; exit 7', timeout=30, execution_timeout=20)

    async def test_a_command_that_did_not_finish_is_not_an_exit_code(self):
        sandbox = self.has(a_sandbox())
        sandbox.process.run.return_value = SimpleNamespace(exit_code=None, output='', reason='timed_out')

        with self.assertRaises(ProviderError) as failed:
            await self.provider.exec(machine(), 'sleep 100', timeout=1)

        self.assertEqual((failed.exception.code, failed.exception.retryable), ('unavailable', True))

    async def test_a_machine_that_is_gone_is_not_found(self):
        for sandbox in (None, a_sandbox(state='destroyed'), a_sandbox(state='error')):
            self.sandboxes.clear()
            if sandbox is not None:
                self.sandboxes[sandbox.id] = sandbox

            with self.assertRaises(ProviderError) as failed:
                await self.provider.exec(machine(), 'true')

            self.assertEqual(failed.exception.code, 'not_found')

    async def test_a_machine_daytona_has_stopped_is_started_before_it_is_used(self):
        sandbox = self.has(a_sandbox(state='stopped'))

        async def refresh():
            sandbox.state = 'started'

        sandbox.refresh_data.side_effect = refresh
        sandbox.process.run.return_value = SimpleNamespace(exit_code=0, output='', reason='exited')

        await self.provider.exec(machine(), 'true')

        sandbox.start.assert_awaited_once()

    async def test_upstream_is_the_ports_address_and_the_header_that_opens_it(self):
        sandbox = self.has(a_sandbox())
        sandbox.ports.preview_link.return_value = SimpleNamespace(
            url='https://7780-sbx.example', token='t0ken', expires_at=NOW)

        upstream = await self.provider.upstream(machine(), 7780)

        self.assertEqual((upstream.url, dict(upstream.headers), upstream.expires_at),
                         ('https://7780-sbx.example',
                          {'X-Daytona-Preview-Token': 't0ken', 'X-Daytona-Skip-Preview-Warning': 'true'}, NOW))


class SnapshotTests(DaytonaCase):
    async def test_a_snapshot_is_returned_once_it_is_ready_and_listed(self):
        sandbox = self.has(a_sandbox())
        name = f'{KEY}-20270104120000'
        sandbox.create_snapshot.side_effect = lambda _name: self.saved(a_snapshot(name=name))

        taken = await self.provider.snapshot(machine(), name)

        self.assertEqual((taken.id, taken.key, taken.name), ('snap_1', KEY, name))
        self.v2.snapshots.get.assert_awaited_once_with('snap_1', wait='ready', timeout=adapter.SNAPSHOT_TIMEOUT)

    async def test_a_name_that_is_taken_answers_with_the_snapshot_that_has_it(self):
        sandbox = self.has(a_sandbox())
        existing = self.saved(a_snapshot())
        sandbox.create_snapshot.side_effect = daytona_errors.ConflictError('name taken', status_code=409)

        taken = await self.provider.snapshot(machine(), existing.name)

        self.assertEqual(taken.id, existing.id)

    async def test_a_snapshot_that_fails_is_deleted_and_the_reason_given(self):
        sandbox = self.has(a_sandbox())
        sandbox.create_snapshot.side_effect = lambda _name: self.saved(a_snapshot(status='failed', error='disk full'))

        with self.assertRaises(ProviderError) as failed:
            await self.provider.snapshot(machine(), f'{KEY}-20270104120000')

        self.assertEqual(failed.exception.code, 'refused')
        self.assertIn('disk full', failed.exception.message)
        self.v2.snapshots.delete.assert_awaited_once_with('snap_1')

    async def test_a_snapshot_a_machine_was_started_from_is_in_use(self):
        self.v2.snapshots.delete.side_effect = daytona_errors.ConflictError(
            '1 sandbox(es) still reference this snapshot', status_code=409)

        with self.assertRaises(ProviderError) as failed:
            await self.provider.delete_snapshot(Snapshot(id='snap_1', key=KEY, name='n', created_at=NOW))

        self.assertEqual((failed.exception.code, failed.exception.retryable), ('in_use', True))

    async def test_deleting_a_snapshot_that_is_gone_is_not_an_error(self):
        self.v2.snapshots.delete.side_effect = daytona_errors.NotFoundError('not found', status_code=404)

        await self.provider.delete_snapshot(Snapshot(id='snap_1', key=KEY, name='n', created_at=NOW))


class SecretTests(DaytonaCase):
    async def test_a_stored_secret_is_listed_before_put_returns(self):
        async def stored(name, value, allowed_domains):
            self.secrets.append(name)

        self.v2.secrets.set.side_effect = stored

        await self.provider.put_secret('gcs_a_b__TOKEN', 'value', ['api.example.com'])

        self.v2.secrets.set.assert_awaited_once_with('gcs_a_b__TOKEN', 'value', allowed_domains=['api.example.com'])
        self.assertEqual(await self.provider.secret_names(), ['gcs_a_b__TOKEN'])

    async def test_a_secret_a_machine_has_is_in_use(self):
        self.v2.secrets.delete.side_effect = daytona_errors.ConflictError(
            'secret is still referenced by 1 sandbox(es): sbx_1', status_code=409)

        with self.assertRaises(ProviderError) as failed:
            await self.provider.delete_secret('gcs_a_b__TOKEN')

        self.assertEqual((failed.exception.code, failed.exception.retryable), ('in_use', True))

    async def test_deleting_a_secret_that_is_gone_is_not_an_error(self):
        self.v2.secrets.delete.side_effect = daytona_errors.NotFoundError('not found', status_code=404)

        await self.provider.delete_secret('gcs_a_b__TOKEN')

    async def test_a_machine_is_given_exactly_the_secrets_named(self):
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.return_value = secrets_info(('a',), etag='"sv-1"')
        sandbox.replace_secrets.return_value = secrets_info(('a', 'b'), revision=2)

        await self.provider.attach_secrets(machine(), ['b', 'a'])

        sandbox.replace_secrets.assert_awaited_once_with(secrets=['a', 'b'], if_match='"sv-1"')

    async def test_a_machine_that_has_them_already_is_not_written_to(self):
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.return_value = secrets_info(('b', 'a'), etag='"sv-1"')

        await self.provider.attach_secrets(machine(), ['a', 'b'])

        sandbox.replace_secrets.assert_not_awaited()

    async def test_a_write_another_change_overtook_is_read_again_and_retried(self):
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.side_effect = [secrets_info((), etag='"sv-1"'), secrets_info(('x',), etag='"sv-2"')]
        sandbox.replace_secrets.side_effect = [
            daytona_errors.PreconditionFailedError('stale', status_code=412), secrets_info(('a',), revision=3)]

        await self.provider.attach_secrets(machine(), ['a'])

        self.assertEqual(sandbox.replace_secrets.await_args.kwargs, {'secrets': ['a'], 'if_match': '"sv-2"'})

    async def test_it_returns_once_the_machine_has_the_change_not_when_daytona_takes_it(self):
        # Daytona answers at once and applies the set about half a second later: a process started before then
        # still has the old set, and the machine would be told the owner has no such secret.
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.side_effect = [
            secrets_info((), revision=4),
            secrets_info(('a',), revision=5, applied=4), secrets_info(('a',), revision=5, applied=5)]
        sandbox.replace_secrets.return_value = secrets_info(('a',), revision=5, applied=4)

        await self.provider.attach_secrets(machine(), ['a'])

        self.assertEqual(sandbox.get_secrets.await_count, 3)

    async def test_a_machine_still_applying_an_earlier_change_is_waited_for_too(self):
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.side_effect = [
            secrets_info(('a',), revision=5, applied=4), secrets_info(('a',), revision=5, applied=5)]

        await self.provider.attach_secrets(machine(), ['a'])

        sandbox.replace_secrets.assert_not_awaited()
        self.assertEqual(sandbox.get_secrets.await_count, 2)

    async def test_a_machine_never_given_a_secret_is_not_waited_for(self):
        # What Daytona says of a restored machine whose owner has no secrets: nothing desired, nothing applied.
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.return_value = SimpleNamespace(
            secrets=(), etag='"sv"', desired_revision=0, applied_revision=None, status='applied', error=None)

        with patch.object(adapter, 'SECRETS_TIMEOUT', 0.05), patch.object(adapter, 'SECRETS_POLL', 0.01):
            await self.provider.attach_secrets(machine(), [])

        sandbox.replace_secrets.assert_not_awaited()
        self.assertEqual(sandbox.get_secrets.await_count, 1)

    async def test_a_first_change_not_applied_yet_is_waited_for(self):
        sandbox = self.has(a_sandbox())
        pending = SimpleNamespace(
            secrets=('a',), etag='"sv"', desired_revision=1, applied_revision=None, status='pending', error=None)
        sandbox.get_secrets.side_effect = [secrets_info((), revision=0), secrets_info(('a',), revision=1)]
        sandbox.replace_secrets.return_value = pending

        await self.provider.attach_secrets(machine(), ['a'])

        self.assertEqual(sandbox.get_secrets.await_count, 2)

        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.return_value = secrets_info((), revision=4)
        sandbox.replace_secrets.return_value = secrets_info(
            ('a',), revision=5, applied=4, status='failed', error='runtime update failed')

        with self.assertRaises(ProviderError) as failed:
            await self.provider.attach_secrets(machine(), ['a'])

        self.assertEqual((failed.exception.code, failed.exception.retryable), ('unavailable', True))
        self.assertIn('runtime update failed', failed.exception.message)

    async def test_a_change_never_applied_is_an_error_after_a_while(self):
        sandbox = self.has(a_sandbox())
        sandbox.get_secrets.return_value = secrets_info(('a',), revision=5, applied=4)

        with patch.object(adapter, 'SECRETS_TIMEOUT', 0.05), patch.object(adapter, 'SECRETS_POLL', 0.01):
            with self.assertRaises(ProviderError) as failed:
                await self.provider.attach_secrets(machine(), ['a'])

        self.assertEqual(failed.exception.code, 'unavailable')


class ClientTests(AsyncTestCase):
    async def test_a_client_is_made_once_for_an_event_loop_and_closed_with_it(self):
        made = []

        def client(_config):
            made.append(MagicMock(close=AsyncMock()))
            return made[-1]

        provider = DaytonaProvider('key', {})
        with patch.object(adapter, 'AsyncDaytona', client):
            first, second = provider._v2(), provider._v2()
            await provider.close()
            await provider.close()
            provider._v2()

        self.assertIs(first, second)
        self.assertEqual(len(made), 2)
        made[0].close.assert_awaited_once()

    async def test_the_region_is_us_unless_the_settings_name_another(self):
        self.assertEqual((DaytonaProvider('key', {}).region, DaytonaProvider('key', {'region': 'eu'}).region),
                         ('us', 'eu'))

    async def test_the_image_region_is_the_region_unless_the_settings_name_another(self):
        self.assertEqual(
            (DaytonaProvider('key', {'region': 'us-east-ash-1'}).image_region,
             DaytonaProvider('key', {'region': 'us', 'image_region': 'us-east-iad-2'}).image_region,
             DaytonaProvider('key', {'region': 'us', 'image_region': ''}).image_region),
            ('us-east-ash-1', 'us-east-iad-2', 'us'))


class ImageTests(DaytonaCase):
    async def test_machines_are_made_found_and_restored_by_the_group_and_images_are_built_in_one_region(self):
        self.provider = DaytonaProvider('key', {'region': 'us', 'image_region': 'us-east-ash-1'})
        self.provider._v2 = lambda: self.v2
        self.v2.create.side_effect = lambda *args, **request: self.has(a_sandbox())
        self.v2.images.build_from_context = AsyncMock(return_value=SimpleNamespace(id='img_1', status='ready'))
        self.v2.images.get = AsyncMock(return_value=SimpleNamespace(id='img_1', status='ready', error=None))

        await self.provider.create(SPEC, KEY)
        other = 'gc-8dgz5jc2fy-aaaaaaaaaaaa'
        self.v2.create_from_snapshot.side_effect = lambda *args, **request: self.has(a_sandbox('sbx_2', name=other))
        await self.provider.restore(Snapshot(id='snap_1', key=other, name=f'{other}-20260101000000',
                                             created_at=datetime.now(timezone.utc)), other)
        await self.provider.find(KEY)
        await self.provider.build_image('/context', 'Dockerfile', 'gc-sandbox-standard-0123456789ab')

        self.assertEqual(self.v2.create.await_args.kwargs['region'], 'us')
        self.assertEqual(self.v2.create_from_snapshot.await_args.kwargs['region'], 'us')
        self.assertEqual({call.kwargs['region'] for call in self.v2.find_by_name.await_args_list}, {'us'})
        self.assertEqual(self.v2.images.build_from_context.await_args.kwargs['region'], 'us-east-ash-1')

    async def test_an_image_is_looked_up_by_name(self):
        self.v2.images.get = AsyncMock(return_value=SimpleNamespace(status='ready'))

        self.assertEqual(await self.provider.image_status('gc-sandbox-standard-0123456789ab'), 'ready')
        self.v2.images.get.assert_awaited_once_with('gc-sandbox-standard-0123456789ab')

    async def test_an_image_the_project_does_not_have_has_no_status(self):
        self.v2.images.get = AsyncMock(side_effect=daytona_errors.NotFoundError('not found', status_code=404))

        self.assertIsNone(await self.provider.image_status('gc-sandbox-standard-0123456789ab'))

    async def test_an_image_is_deleted_by_name_and_one_already_gone_is_fine(self):
        self.v2.images.delete = AsyncMock()

        await self.provider.delete_image('gc-sandbox-standard-0123456789ab')
        self.v2.images.delete.assert_awaited_once_with('gc-sandbox-standard-0123456789ab')

        self.v2.images.delete = AsyncMock(side_effect=daytona_errors.NotFoundError('not found', status_code=404))
        await self.provider.delete_image('gc-sandbox-standard-0123456789ab')

    async def test_an_image_a_machine_still_uses_is_not_deleted(self):
        self.v2.images.delete = AsyncMock(side_effect=daytona_errors.ConflictError(
            'image is in use by 1 sandbox(es)', status_code=409))

        with self.assertRaises(ProviderError):
            await self.provider.delete_image('gc-sandbox-standard-0123456789ab')

    async def test_a_build_under_way_can_be_waited_for(self):
        self.v2.images.get = AsyncMock(return_value=SimpleNamespace(status='ready'))

        await self.provider.image_status('gc-sandbox-standard-0123456789ab', wait=True, timeout=5)

        self.v2.images.get.assert_awaited_once_with('gc-sandbox-standard-0123456789ab', wait='ready', timeout=5)
