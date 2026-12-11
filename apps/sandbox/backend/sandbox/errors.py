"""How a provider's failure reaches whoever ran the strategy."""
from graphcore.public.errors import Conflict, KernelError, TransientError

from sandbox.providers.port import ProviderError


def refusal(exc: ProviderError, provider: str = 'The provider') -> KernelError:
    """An outage is retried by the executor; anything else is the caller's to read."""
    if exc.retryable:
        return TransientError(f"{provider} is not answering: {exc.message}", provider_code=exc.code)
    return Conflict(f"{provider} refused: {exc.message}", provider_code=exc.code)
