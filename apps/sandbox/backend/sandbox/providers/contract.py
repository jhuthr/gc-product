"""The contract every provider adapter passes (docs/SANDBOX_TDD.md, Provider port).

    class DaytonaContractTests(ProviderContract, IsolatedAsyncioTestCase):
        def make_provider(self):
            return DaytonaProvider(key, {'region': 'us'})

It uses nothing but the port and `gc-run`, so the same tests run on `fake` and
on a real provider with the base image. Everything a test makes is labelled
with a key of its own and deleted when the test ends."""
from __future__ import annotations

import asyncio
import secrets
from datetime import timedelta

from sandbox import conf, keys, runs
from sandbox.providers.port import MachineSpec, ProviderError, SandboxProvider

_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'


def _random(length: int) -> str:
    return ''.join(secrets.choice(_ALPHABET) for _ in range(length))


class ProviderContract:
    # How long a provider takes to show what was just made or deleted. An adapter is
    # expected to hide that, so this stays 0 unless a provider cannot.
    settle_seconds: float = 0
    # How often to ask again while the provider still holds a snapshot its machine came from, or while its
    # lists have yet to show a change.
    poll_seconds: float = 0
    # How long a provider's lists may take to show a change. A list is a view the provider updates later
    # (Daytona's can answer older than it just did), so a test asks again until this has passed.
    list_seconds: float = 0

    def make_provider(self) -> SandboxProvider:
        raise NotImplementedError

    def spec(self) -> MachineSpec:
        return MachineSpec(image='gc-sandbox-base:dev', vcpu=2, memory_gib=1, disk_gib=10)

    async def asyncSetUp(self):
        await super().asyncSetUp()
        self.provider = self.make_provider()
        self.backend_id = _random(10)
        self._keys: list[str] = []
        self._secrets: list[str] = []

    async def asyncTearDown(self):
        # Everything is tried, whatever fails: a real provider bills for what is left behind.
        left = []
        for key in self._keys:
            try:
                found = await self.provider.find(key)
                for machine in found.machines:
                    await self.provider.destroy(machine)
                for snapshot in found.snapshots:
                    await self._eventually(lambda s=snapshot: self.provider.delete_snapshot(s))
            except Exception as exc:
                left.append(f'{key}: {exc}')
        for name in self._secrets:
            try:
                await self._eventually(lambda n=name: self.provider.delete_secret(n))
            except Exception as exc:
                left.append(f'{name}: {exc}')
        try:
            left.extend(await self._delete_what_is_listed())
        except Exception as exc:
            left.append(f'listing what is left: {exc}')
        await self.provider.close()
        await super().asyncTearDown()
        self.assertEqual(left, [], 'not everything the test made could be deleted')

    def _made_here(self, name: str) -> bool:
        return name.startswith((f'gc-{self.backend_id}-', f'gcs_{self.backend_id}_'))

    async def _delete_what_is_listed(self) -> list[str]:
        """Delete anything the provider lists under this test's names that a lookup by key missed. Done once
        two lists `list_seconds` apart show nothing."""
        clean, tries, left = 0, 0, []
        while clean < 2 and tries < 20:
            tries += 1
            inventory = await self.provider.inventory()
            found = [(self.provider.destroy, m) for m in inventory.machines if self._made_here(m.key)]
            found += [(self.provider.delete_snapshot, s) for s in inventory.snapshots if self._made_here(s.key)]
            found += [(self.provider.delete_secret, n) for n in inventory.secrets if self._made_here(n)]
            left = [str(getattr(thing, 'key', thing)) for _, thing in found]
            clean = 0 if found else clean + 1
            for delete, thing in found:
                try:
                    await delete(thing)
                except ProviderError as exc:
                    if exc.code not in ('in_use', 'not_found'):
                        raise
            if clean < 2 and self.list_seconds:
                await asyncio.sleep(max(self.poll_seconds, self.list_seconds / 5))
        return [] if clean == 2 else left

    async def _listed(self, listed) -> bool:
        """Whether `listed()` comes to be true within `list_seconds`."""
        deadline = asyncio.get_running_loop().time() + self.list_seconds
        while not await listed():
            if asyncio.get_running_loop().time() >= deadline:
                return False
            await asyncio.sleep(self.poll_seconds)
        return True

    async def _secret_listed(self, name: str, want: bool = True) -> bool:
        async def listed() -> bool:
            return (name in await self.provider.secret_names()) == want

        return await self._listed(listed)

    def new_key(self) -> str:
        key = keys.key_of(keys.entity_id(self.backend_id, _random(12)))
        self._keys.append(key)
        return key

    def new_secret(self, name: str = 'TOKEN') -> str:
        stored = keys.provider_secret(keys.entity_id(self.backend_id, _random(12)), name)
        self._secrets.append(stored)
        return stored

    async def _eventually(self, action, timeout: float = 30):
        """Run `action` until the provider stops answering `in_use`."""
        deadline = asyncio.get_running_loop().time() + max(timeout, self.settle_seconds)
        while True:
            try:
                return await action()
            except ProviderError as exc:
                if exc.code != 'in_use' or asyncio.get_running_loop().time() > deadline:
                    raise
                await asyncio.sleep(self.poll_seconds)

    async def _settled(self) -> None:
        if self.settle_seconds:
            await asyncio.sleep(self.settle_seconds)

    async def test_create_starts_a_machine_labelled_with_its_key(self):
        key = self.new_key()

        machine = await self.provider.create(self.spec(), key)

        self.assertEqual(machine.key, key)
        self.assertIsNotNone(machine.expires_at)
        self.assertLessEqual(machine.expires_at - machine.created_at, conf.MACHINE_LIFETIME + timedelta(minutes=5))
        result = await self.provider.exec(machine, 'echo hello')
        self.assertEqual((result.exit_code, result.output.strip()), (0, 'hello'))

    async def test_create_twice_with_one_key_makes_one_machine(self):
        key = self.new_key()

        first = await self.provider.create(self.spec(), key)
        second = await self.provider.create(self.spec(), key)

        self.assertEqual(first.id, second.id)
        await self._settled()
        self.assertEqual([m.id for m in (await self.provider.find(key)).machines], [first.id])

    async def test_find_returns_only_what_the_key_has(self):
        key, other = self.new_key(), self.new_key()
        machine = await self.provider.create(self.spec(), key)
        await self.provider.create(self.spec(), other)
        await self._settled()

        found = await self.provider.find(key)

        self.assertEqual(([m.id for m in found.machines], found.snapshots), ([machine.id], ()))
        self.assertEqual(found.machine.id, machine.id)
        nothing = await self.provider.find(self.new_key())
        self.assertEqual((nothing.machine, nothing.snapshot), (None, None))

    async def test_exec_returns_the_commands_exit_code(self):
        machine = await self.provider.create(self.spec(), self.new_key())

        result = await self.provider.exec(machine, 'exit 7')

        self.assertEqual(result.exit_code, 7)

    async def test_a_snapshot_keeps_the_machine_and_carries_its_key_and_name(self):
        key = self.new_key()
        machine = await self.provider.create(self.spec(), key)
        name = keys.snapshot_name(key, conf.now())

        snapshot = await self.provider.snapshot(machine, name)
        again = await self.provider.snapshot(machine, name)

        self.assertEqual((snapshot.key, snapshot.name, again.id), (key, name, snapshot.id))
        await self._settled()
        found = await self.provider.find(key)
        self.assertEqual(([m.id for m in found.machines], [s.id for s in found.snapshots]), ([machine.id], [snapshot.id]))

    async def test_restore_makes_a_new_machine_that_carries_on(self):
        key = self.new_key()
        machine = await self.provider.create(self.spec(), key)
        await runs.start(self.provider, machine, 'contract', 'sleep 600', hold=True)
        snapshot = await self.provider.snapshot(machine, keys.snapshot_name(key, conf.now()))
        await self.provider.destroy(machine)
        await self._settled()

        restored = await self.provider.restore(snapshot, key)
        again = await self.provider.restore(snapshot, key)

        self.assertNotEqual(restored.id, machine.id)
        self.assertEqual((restored.key, again.id), (key, restored.id))
        self.assertIn('contract', (await runs.status(self.provider, restored)).runs)

    async def test_a_snapshot_cannot_be_deleted_while_its_machine_exists(self):
        key = self.new_key()
        machine = await self.provider.create(self.spec(), key)
        snapshot = await self.provider.snapshot(machine, keys.snapshot_name(key, conf.now()))
        await self.provider.destroy(machine)
        await self._settled()
        restored = await self.provider.restore(snapshot, key)

        with self.assertRaises(ProviderError) as refused:
            await self.provider.delete_snapshot(snapshot)
        self.assertEqual((refused.exception.code, refused.exception.retryable), ('in_use', True))

        await self.provider.destroy(restored)
        await self._eventually(lambda: self.provider.delete_snapshot(snapshot))
        await self._settled()
        self.assertEqual((await self.provider.find(key)).snapshots, ())

    async def test_a_snapshot_is_restored_again_once_its_machine_is_gone(self):
        key = self.new_key()
        machine = await self.provider.create(self.spec(), key)
        snapshot = await self.provider.snapshot(machine, keys.snapshot_name(key, conf.now()))
        await self.provider.destroy(machine)
        first = await self.provider.restore(snapshot, key)
        await self.provider.destroy(first)
        await self._settled()

        second = await self.provider.restore(snapshot, key)

        self.assertNotIn(second.id, (machine.id, first.id))
        self.assertEqual([m.id for m in (await self.provider.find(key)).machines], [second.id])

    async def test_destroy_and_delete_are_safe_to_repeat(self):
        key = self.new_key()
        machine = await self.provider.create(self.spec(), key)
        snapshot = await self.provider.snapshot(machine, keys.snapshot_name(key, conf.now()))

        await self.provider.destroy(machine)
        await self.provider.destroy(machine)
        await self._eventually(lambda: self.provider.delete_snapshot(snapshot))
        await self.provider.delete_snapshot(snapshot)

        await self._settled()
        found = await self.provider.find(key)
        self.assertEqual((found.machines, found.snapshots), ((), ()))

    async def test_renew_moves_the_end_of_a_machines_lifetime(self):
        machine = await self.provider.create(self.spec(), self.new_key())

        renewed = await self.provider.renew(machine)

        self.assertEqual(renewed.id, machine.id)
        self.assertGreaterEqual(renewed.expires_at, machine.expires_at)

    async def test_the_inventory_lists_everything_in_the_project(self):
        key = self.new_key()
        machine = await self.provider.create(self.spec(), key)
        snapshot = await self.provider.snapshot(machine, keys.snapshot_name(key, conf.now()))
        secret = self.new_secret()
        await self.provider.put_secret(secret, 'value', ['api.example.com'])
        await self._settled()

        async def everything_listed() -> bool:
            nonlocal inventory
            inventory = await self.provider.inventory()
            return (machine.id in [m.id for m in inventory.machines]
                    and snapshot.id in [s.id for s in inventory.snapshots] and secret in inventory.secrets)

        inventory = None
        self.assertTrue(await self._listed(everything_listed), inventory)
        self.assertEqual(inventory.of(key).machine.id, machine.id)

    async def test_secrets_are_stored_replaced_listed_and_deleted_by_name(self):
        secret = self.new_secret()

        await self.provider.put_secret(secret, 'first', ['api.example.com'])
        await self.provider.put_secret(secret, 'second', ['api.example.com', 'example.org'])
        self.assertTrue(await self._secret_listed(secret))

        await self.provider.delete_secret(secret)
        await self.provider.delete_secret(secret)
        self.assertTrue(await self._secret_listed(secret, want=False))

    async def test_a_machine_gets_the_secrets_it_is_created_with_and_those_attached_later(self):
        first, second = self.new_secret('FIRST'), self.new_secret('SECOND')
        await self.provider.put_secret(first, 'one', ['api.example.com'])
        await self.provider.put_secret(second, 'two', ['api.example.com'])

        machine = await self.provider.create(self.spec(), self.new_key(), secrets=[first])
        self.assertEqual(await runs.sync_secrets(self.provider, machine), ['FIRST'])

        # What the machine sees once the call returns, straight after: Daytona applies a change a moment later.
        await self.provider.attach_secrets(machine, [first, second])
        self.assertEqual(await runs.sync_secrets(self.provider, machine), ['FIRST', 'SECOND'])
        await self.provider.attach_secrets(machine, [second])
        self.assertEqual(await runs.sync_secrets(self.provider, machine), ['SECOND'])

    async def test_a_machine_is_told_which_api_keys_its_coding_agents_may_use(self):
        machine = await self.provider.create(self.spec(), self.new_key())

        self.assertTrue(await runs.allow_keys(self.provider, machine, {'codex': ['OPENAI_API_KEY']}))
        self.assertTrue(await runs.allow_keys(self.provider, machine, {}))

    async def test_a_secret_cannot_be_deleted_while_a_machine_has_it(self):
        secret = self.new_secret()
        await self.provider.put_secret(secret, 'value', ['api.example.com'])
        machine = await self.provider.create(self.spec(), self.new_key(), secrets=[secret])

        with self.assertRaises(ProviderError) as refused:
            await self.provider.delete_secret(secret)
        self.assertEqual((refused.exception.code, refused.exception.retryable), ('in_use', True))

        await self.provider.attach_secrets(machine, [])
        await self._eventually(lambda: self.provider.delete_secret(secret))
        self.assertTrue(await self._secret_listed(secret, want=False))

    async def test_upstream_says_where_a_port_is_reached(self):
        machine = await self.provider.create(self.spec(), self.new_key())

        upstream = await self.provider.upstream(machine, 7780)

        self.assertRegex(upstream.url, r'^https?://')

    async def test_a_machine_that_is_gone_is_not_found(self):
        machine = await self.provider.create(self.spec(), self.new_key())
        await self.provider.destroy(machine)
        await self._settled()

        with self.assertRaises(ProviderError) as missing:
            await self.provider.exec(machine, 'echo hello')
        self.assertEqual(missing.exception.code, 'not_found')
