from importlib import import_module

from sandbox import conf
from sandbox.providers.port import ProviderError, SandboxProvider

_ADAPTERS = {
    'fake': 'sandbox.providers.fake.FakeProvider',
    'daytona': 'sandbox.providers.daytona.DaytonaProvider',
}
_built: dict[str, SandboxProvider] = {}


def provider(name: str) -> SandboxProvider:
    """The adapter for a configured provider, built once per process and imported only when used."""
    name = str(name)
    if name not in conf.providers():
        raise ProviderError('refused', f"The provider {name!r} is not configured here", retryable=False)
    if name not in _built:
        path = _ADAPTERS.get(name)
        if path is None:
            raise ProviderError('refused', f"No provider named {name!r}", retryable=False)
        module, _, cls_name = path.rpartition('.')
        adapter_cls = getattr(import_module(module), cls_name)
        key = conf.provider_key(name)
        if adapter_cls.needs_key and not key:
            raise ProviderError('no_key', f"{name.upper()}_API_KEY is not set", retryable=False)
        _built[name] = adapter_cls(key, conf.provider_settings(name))
    return _built[name]


async def close() -> None:
    """Let go of what each adapter holds for the running event loop. The app's
    `graphcore_loop_teardown`: the kernel awaits it before a loop it opened
    for a worker's task closes."""
    for adapter in list(_built.values()):
        await adapter.close()


def reset() -> None:
    _built.clear()
