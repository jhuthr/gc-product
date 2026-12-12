import json
import logging
from unittest.mock import patch

from graphcore.public.errors import Conflict, InvalidRequest
from graphcore.public.strategies import DeleteEntity

from sandbox import keys
from sandbox.entities.sandbox import ProviderName, Secret
from sandbox.providers.fake import FakeProvider
from sandbox.strategies import SetSecret
from sandbox.tests.support import SandboxTestCase

VALUE = 'sk-ant-oat01-NEVER-STORED-0123456789'


class _Everything(logging.Handler):
    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.lines: list[str] = []

    def emit(self, record):
        self.lines.append(self.format(record))


class SecretTests(SandboxTestCase):
    def stored(self, principal, name='CLAUDE_CODE_OAUTH_TOKEN') -> dict:
        return self.cloud.secrets().get(keys.provider_secret(principal.principal_entity_id, name))

    async def test_the_value_goes_to_the_providers_store_and_the_entity_holds_the_name(self):
        carl = await self.create_user('carl')

        secret_id = await self.set_secret(carl, 'CLAUDE_CODE_OAUTH_TOKEN', VALUE, ['api.anthropic.com'])

        secret = await self.secret(secret_id)
        self.assertEqual(self.stored(carl), {'value': VALUE, 'hosts': ['api.anthropic.com']})
        self.assertEqual(
            (secret.name, secret.provider, secret.hosts, secret.holder, secret.owner),
            ('CLAUDE_CODE_OAUTH_TOKEN', ProviderName.FAKE, ['api.anthropic.com'], carl.principal_entity_id,
             carl.principal_entity_id),
        )
        self.assertNotIn(VALUE, json.dumps(secret.to_dict(), default=str))

    async def test_the_value_is_in_no_stored_request_and_no_log_line(self):
        carl = await self.create_user('carl')
        everything = _Everything()
        logging.getLogger().addHandler(everything)
        level = logging.getLogger().level
        logging.getLogger().setLevel(logging.DEBUG)
        self.addCleanup(logging.getLogger().setLevel, level)
        self.addCleanup(logging.getLogger().removeHandler, everything)

        done = await self.run_strategy(carl, SetSecret.request_constructor(
            name='CLAUDE_CODE_OAUTH_TOKEN', value=VALUE, hosts=['api.anthropic.com']))

        stored = await self.get_entity(carl, done.entity_id)
        self.assertNotIn(VALUE, json.dumps(done.to_dict(), default=str))
        self.assertNotIn(VALUE, json.dumps(stored.to_dict(), default=str))
        self.assertEqual([line for line in everything.lines if VALUE in line], [])
        self.assertEqual([call for call in self.cloud.calls() if VALUE in json.dumps(call)], [])
        self.assertIn('value', SetSecret.transient_params)

    async def test_a_refused_request_keeps_no_value_either(self):
        carl = await self.create_user('carl')
        self.cloud.fail('put_secret', code='refused', retryable=False, message='Store is full')

        with self.assertRaises(Conflict):
            await self.set_secret(carl, 'CLAUDE_CODE_OAUTH_TOKEN', VALUE, ['api.anthropic.com'])

        self.assertEqual(await self.every_secret(), [])
        self.assertIsNone(self.stored(carl))

    async def test_setting_it_again_replaces_the_value_and_the_hosts(self):
        carl = await self.create_user('carl')
        first = await self.set_secret(carl, 'GH_TOKEN', 'one', ['api.github.com'])

        again = await self.set_secret(carl, 'GH_TOKEN', 'two', ['github.com', 'api.github.com'])

        self.assertEqual(again, first)
        self.assertEqual(self.stored(carl, 'GH_TOKEN'), {'value': 'two', 'hosts': ['github.com', 'api.github.com']})
        self.assertEqual((await self.secret(first)).hosts, ['github.com', 'api.github.com'])
        self.assertEqual(len(await self.every_secret()), 1)

    async def test_each_person_has_their_own_secret_of_a_name(self):
        carl, dana = await self.create_user('carl'), await self.create_user('dana')

        mine = await self.set_secret(carl, 'GH_TOKEN', 'carls', ['api.github.com'])
        theirs = await self.set_secret(dana, 'GH_TOKEN', 'danas', ['api.github.com'])

        self.assertNotEqual(mine, theirs)
        self.assertEqual((self.stored(carl, 'GH_TOKEN')['value'], self.stored(dana, 'GH_TOKEN')['value']), ('carls', 'danas'))

    async def test_the_store_keeps_one_secret_per_name_per_owner_per_provider_and_one_run_per_request_id(self):
        from sandbox.models import RunModel, SecretModel

        unique = {
            constraint.name: tuple(constraint.fields)
            for model in (SecretModel, RunModel) for constraint in model._meta.constraints
        }

        self.assertEqual(unique, {
            'sandbox_one_secret_per_name_owner_provider': ('holder', 'provider', 'name'),
            'sandbox_one_run_per_request': ('sandbox_id', 'request_id'),
        })

    async def test_hosts_are_required_and_must_be_plain_host_names(self):
        carl = await self.create_user('carl')

        for wrong in ([], ['https://api.github.com'], ['*.github.com'], ['api.github.com/path'], ['localhost'],
                      ['api.github.com:443'], ['has space.com'], [''], ['a.com'] * 21 + [f'h{i}.com' for i in range(21)]):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.set_secret(carl, 'GH_TOKEN', 'x', wrong)

        self.assertEqual((await self.every_secret(), self.cloud.secrets()), ([], {}))

    async def test_a_value_is_stored_without_the_spaces_and_line_breaks_around_it(self):
        carl = await self.create_user('carl')

        await self.set_secret(carl, 'CLAUDE_CODE_OAUTH_TOKEN', f'  {VALUE}\n', ['api.anthropic.com'])

        self.assertEqual(self.stored(carl)['value'], VALUE)

    async def test_a_value_with_a_space_or_line_break_inside_is_refused_without_repeating_it(self):
        # What a token copied from a terminal that wrapped it looks like: a provider would send it as it is.
        carl = await self.create_user('carl')
        head, tail = VALUE[:20], VALUE[20:]

        for wrong in (f'{head}\n {tail}', f'{head} {tail}', f'{head}\t{tail}', f'{head}\r\n{tail}', f'{head}\x7f{tail}', f'{head} {tail}',
                      ' \n '):
            with self.assertRaises(InvalidRequest, msg=repr(wrong)) as refused:
                await self.set_secret(carl, 'CLAUDE_CODE_OAUTH_TOKEN', wrong, ['api.anthropic.com'])
            self.assertNotIn(head, str(refused.exception))
            self.assertNotIn(tail, str(refused.exception))

        self.assertEqual((await self.every_secret(), self.cloud.secrets()), ([], {}))

    async def test_hosts_are_kept_lower_case_and_once_each(self):
        carl = await self.create_user('carl')

        secret = await self.secret(await self.set_secret(carl, 'GH_TOKEN', 'x', ['API.GitHub.com', 'api.github.com ', 'github.com']))

        self.assertEqual(secret.hosts, ['api.github.com', 'github.com'])

    async def test_a_name_must_be_an_environment_variable_the_sandbox_does_not_use_itself(self):
        carl = await self.create_user('carl')

        for wrong in ('1TOKEN', 'has-dash', 'has space', '', 'PATH', 'HOME', 'IS_SANDBOX', 'gcs_abc', 'gcs_x', 'LD_PRELOAD',
                      'GC_x', 'GC_RUN_ID', 'NODE_EXTRA_CA_CERTS', 'DAYTONA_SANDBOX_ID', 'DAYTONA_OTEL_ENDPOINT', 'X' * 129):
            with self.assertRaises(InvalidRequest, msg=wrong):
                await self.set_secret(carl, wrong, 'x', ['api.github.com'])

        self.assertEqual(await self.every_secret(), [])

    async def test_the_daytona_keys_the_app_reads_can_be_secrets(self):
        carl = await self.create_user('carl')

        for name in ('DAYTONA_API_KEY', 'DAYTONA_TEST_API_KEY'):
            await self.set_secret(carl, name, 'dtn_key', ['api.daytona.com'])

        self.assertEqual(sorted(secret.name for secret in await self.every_secret()),
                         ['DAYTONA_API_KEY', 'DAYTONA_TEST_API_KEY'])

    async def test_a_provider_that_is_not_configured_is_refused(self):
        carl = await self.create_user('carl')

        with self.assertRaises(InvalidRequest):
            await self.set_secret(carl, provider='daytona')

    async def test_a_new_sandbox_gets_its_owners_secrets_under_the_names_the_owner_chose(self):
        ana = await self.creator()
        await self.set_secret(ana, 'GH_TOKEN')
        await self.set_secret(ana, 'CLAUDE_CODE_OAUTH_TOKEN', VALUE, ['api.anthropic.com'])

        sandbox_id = await self.create_sandbox(ana)

        (machine,) = self.machines(sandbox_id)
        self.assertEqual(sorted(machine['secrets']), sorted(
            keys.provider_secret(ana.principal_entity_id, name) for name in ('GH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN')))
        self.assertEqual(machine['inside']['aliases'], ['CLAUDE_CODE_OAUTH_TOKEN', 'GH_TOKEN'])
        self.assertNotIn(VALUE, json.dumps(machine))

    async def test_a_secret_set_later_reaches_the_owners_running_sandboxes(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)

        await self.set_secret(ana, 'GH_TOKEN')

        self.assertEqual(self.machines(sandbox_id)[0]['inside']['aliases'], ['GH_TOKEN'])

    async def test_machines_get_the_owners_secrets_while_the_providers_list_lags(self):
        # Daytona's list of secrets answers seconds behind a store, and sometimes older than it just did.
        ana = await self.creator()
        await self.set_secret(ana, 'GH_TOKEN')
        with patch.object(FakeProvider, 'secret_names', return_value=[]):
            running = await self.create_sandbox(ana)
            await self.set_secret(ana, 'CLAUDE_CODE_OAUTH_TOKEN', VALUE, ['api.anthropic.com'])
            await self.run_pass()

        self.assertEqual(self.machines(running)[0]['inside']['aliases'], ['CLAUDE_CODE_OAUTH_TOKEN', 'GH_TOKEN'])

    async def test_a_secret_set_while_stopped_is_there_when_it_starts(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        await self.stop(ana, sandbox_id)

        await self.set_secret(ana, 'GH_TOKEN')
        await self.start(ana, sandbox_id)

        self.assertEqual(self.machines(sandbox_id)[0]['inside']['aliases'], ['GH_TOKEN'])

    async def test_a_sandbox_only_ever_gets_its_owners_secrets(self):
        ana, carl = await self.creator(), await self.create_user('carl')
        sandbox_id = await self.create_sandbox(ana)
        await self.grant(ana, sandbox_id, carl, 'editor')
        await self.stop(ana, sandbox_id)
        await self.set_secret(ana, 'GH_TOKEN', 'anas', ['api.github.com'])
        await self.set_secret(carl, 'NPM_TOKEN', 'carls', ['registry.npmjs.org'])

        await self.start(carl, sandbox_id)

        (machine,) = self.machines(sandbox_id)
        self.assertEqual(machine['secrets'], [keys.provider_secret(ana.principal_entity_id, 'GH_TOKEN')])
        self.assertEqual(machine['inside']['aliases'], ['GH_TOKEN'])

    async def test_a_deleted_secret_is_removed_from_the_providers_store_within_a_pass(self):
        ana = await self.creator()
        sandbox_id = await self.create_sandbox(ana)
        secret_id = await self.set_secret(ana, 'GH_TOKEN')
        kept = await self.set_secret(ana, 'NPM_TOKEN', 'x', ['registry.npmjs.org'])

        await self.run_strategy(ana, DeleteEntity.request_constructor(secret_id))
        passed = await self.run_pass()

        self.assertIsNone(await self.secret(secret_id))
        self.assertEqual(passed.swept['fake'].secrets, [keys.provider_secret(ana.principal_entity_id, 'GH_TOKEN')])
        self.assertIsNone(self.stored(ana, 'GH_TOKEN'))
        self.assertIsNotNone(self.stored(ana, 'NPM_TOKEN'))
        self.assertIsInstance(await self.secret(kept), Secret)
        self.assertEqual(len(self.machines(sandbox_id)), 1)

