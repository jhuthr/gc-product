import re
from typing import Optional

from graphcore.public.entities import Deployment
from graphcore.public.errors import DuplicateEntity, InvalidRequest
from graphcore.public.persistence import AllOf, EntityFilter, Equal
from graphcore.public.strategies import Strategy, StrategyRequestPayload, register_strategy

from sandbox import conf, errors, keys
from sandbox.entities.sandbox import DesiredState, ProviderName, Sandbox, Secret
from sandbox.providers import registry
from sandbox.providers.port import ProviderError
from sandbox.reconciler import actions
from sandbox.strategies._schema import params

_HOST = re.compile(r'^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$')
# Names that would break every shell in a sandbox if a secret took them.
_RESERVED = frozenset({
    'PATH', 'HOME', 'USER', 'SHELL', 'PWD', 'TERM', 'LANG', 'IFS', 'IS_SANDBOX', 'SSL_CERT_FILE',
    'NODE_EXTRA_CA_CERTS', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
})
_RESERVED_PREFIXES = ('gcs_', 'GC_', 'LD_', 'DAYTONA_')
# The Daytona keys this app reads itself (DAYTONA_API_KEY, and the live tests' DAYTONA_TEST_API_KEY), so a sandbox
# can run it against real Daytona. Nothing on a machine reads them: Daytona injects other DAYTONA_ names, and a
# secret reaches the provider only as gcs_<owner>__<NAME>, never as NAME.
_ALLOWED = frozenset({'DAYTONA_API_KEY', 'DAYTONA_TEST_API_KEY'})


def _name(name: str) -> str:
    if name not in _ALLOWED and (name in _RESERVED or name.startswith(_RESERVED_PREFIXES)):
        raise InvalidRequest(f"{name} is a name the sandbox itself uses")
    return name


def _value(given: str) -> str:
    """The value without the spaces and line breaks around it. Within it, any is a mistake: a provider puts the
    value into a request header, where a token holds none, and a wrapped token copied from a terminal carries one.
    The value is never in the message."""
    value = given.strip()
    if not value:
        raise InvalidRequest("The value is empty")
    if any(char.isspace() or not char.isprintable() for char in value):
        raise InvalidRequest(
            "The value has a space or a line break in it, which a token never has. If it was copied from a "
            "terminal that wrapped it, join the lines and store it again",
        )
    return value


def _hosts(given: list) -> list[str]:
    hosts = list(dict.fromkeys(host.strip().lower() for host in given))
    wrong = [host for host in hosts if not _HOST.fullmatch(host)]
    if wrong:
        raise InvalidRequest(
            f"{wrong[0]!r} is not a host name. Name each host the secret is sent to, such as api.github.com",
            hosts=wrong,
        )
    return hosts


def _provider(given: dict) -> str:
    """The provider named, else the deployment's."""
    name = given.get('provider') or conf.default_provider()
    if name is None or name not in conf.providers():
        raise InvalidRequest(
            f"The provider {name!r} is not configured here" if name else "No sandbox provider is configured here",
        )
    return name


@register_strategy(Deployment)
class SetSecret(Strategy):
    strategy_description = (
        "Stores a credential at a provider for the caller's own sandboxes there, or replaces it. The value goes "
        "straight to the provider's store and is kept nowhere else; a sandbox can use it in requests to the "
        "named hosts and cannot read it"
    )
    transient_params = frozenset({'value'})

    @classmethod
    def get_request_schema(cls) -> dict:
        provider = {"type": "string", "description": "The provider that stores it; the deployment's when omitted"}
        if conf.providers():
            provider["enum"] = sorted(conf.providers())
        return params({
            "name": {
                "type": "string", "pattern": keys.SECRET_NAME,
                "description": "The environment variable a sandbox sees it as, such as CLAUDE_CODE_OAUTH_TOKEN or GH_TOKEN",
            },
            "value": {"type": "string", "minLength": 1, "maxLength": 65536, "description": "The credential. Never stored here"},
            "hosts": {
                "type": "array", "minItems": 1, "maxItems": 20, "items": {"type": "string", "minLength": 1, "maxLength": 253},
                "description": "The hosts it may be sent to, such as api.anthropic.com. It is swapped into HTTPS requests to these only",
            },
            "provider": provider,
        }, required=('name', 'value', 'hosts'))

    async def apply(self) -> tuple:
        given = self.strategy_request.param_config
        name, value, hosts = _name(given['name']), _value(given['value']), _hosts(given['hosts'])
        provider_name = _provider(given)
        owner = self.principal_entity_id
        # Created first on every attempt, so a retried attempt names the same secret.
        secret = self.session.create(Secret)
        existing = await self._mine(owner, provider_name, name)
        if existing is None:
            # Saved before the value is stored, so the sweep never finds a stored secret nobody owns.
            secret.name, secret.provider, secret.hosts, secret.holder = name, ProviderName(provider_name), hosts, owner
            try:
                secret = await self.save_entity(secret)
            except DuplicateEntity:
                existing = await self._mine(owner, provider_name, name)
                if existing is None:
                    raise
        created = existing is None
        if existing is not None:
            secret = existing
        try:
            provider = registry.provider(provider_name)
            await provider.put_secret(keys.provider_secret(owner, name), value, hosts)
        except ProviderError as exc:
            if created:
                await self.session.delete_tree(secret.entity_id)
            raise errors.refusal(exc, provider_name.title())
        if secret.hosts != hosts:
            secret.hosts = hosts
            secret = await self.save_entity(secret)
        await self._reach_running(provider, owner, provider_name)
        self.strategy_request.ret_val['secret_id'] = secret.entity_id
        return self.strategy_request, self.entity

    async def _reach_running(self, provider, owner: str, provider_name: str) -> None:
        """Give the caller's running sandboxes the secret: new shells and runs in them see it."""
        mine = await self.session.list_all(EntityFilter(
            type_ids=frozenset({Sandbox.get_entity_type_id()}),
            where=AllOf((Equal('owner', owner), Equal('provider', provider_name),
                         Equal('desired_state', DesiredState.RUNNING.value))),
        ))
        for sandbox in mine:
            try:
                machine = (await provider.find(keys.key_of(sandbox.entity_id))).machine
            except ProviderError:
                continue
            if machine is not None:
                await actions.sync_secrets(provider, machine, owner)

    async def _mine(self, owner: str, provider_name: str, name: str) -> Optional[Secret]:
        found = await self.session.list_all(EntityFilter(
            type_ids=frozenset({Secret.get_entity_type_id()}),
            where=AllOf((Equal('holder', owner), Equal('provider', provider_name), Equal('name', name))),
        ))
        return next((secret for secret in found if isinstance(secret, Secret)), None)

    @classmethod
    def request_constructor(cls, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=None, param_config=fields)
