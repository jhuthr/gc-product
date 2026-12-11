"""Where a sandbox's machine is reached, asked of the provider and remembered
for a moment so that one page load is one question."""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone
from typing import Optional

from sandbox import keys
from sandbox.providers import registry
from sandbox.providers.port import ProviderError, Upstream

# The machine's one outside port (image/PROTOCOL.md): everything goes to the router.
ROUTER_PORT = 7780
# How long an address is used before the provider is asked again. Nothing is decided from it:
# a machine that went away answers with an error, and the address is dropped.
REMEMBER_SECONDS = 30
# An address is not doubted again within this long of being asked for.
SUSPECT_SECONDS = 5
# A sandbox with no machine is asked about at most this often, however many requests an open tab sends.
ABSENT_SECONDS = 3
# Past this many remembered sandboxes, the ones whose time is up are dropped.
PRUNE_ABOVE = 512

STOPPED = 'stopped'
GONE = 'gone'


class NoMachine(Exception):
    """The sandbox has no machine now: it is `stopped` (start it) or `gone` (nothing to start)."""

    def __init__(self, state: str):
        super().__init__(state)
        self.state = state


class Machines:
    def __init__(self, backend_id: str, now=time.monotonic, provider=registry.provider):
        self.backend_id = backend_id
        self._now = now
        # The adapter for a provider's name.
        self._provider = provider
        self._known: dict[tuple[str, str], tuple[float, object]] = {}
        self._asking: dict[tuple[str, str], asyncio.Future] = {}

    async def upstream(self, provider_name: str, local_id: str) -> Upstream:
        """The router of the sandbox's machine. Raises `NoMachine`, or `ProviderError` when the provider cannot say."""
        at = (provider_name, local_id)
        known = self._known.get(at)
        if known is not None and known[0] > self._now():
            return self._answer(known[1])
        asking = self._asking.get(at)
        if asking is None:
            # Requests that arrive together share one question.
            asking = self._asking[at] = asyncio.ensure_future(self._ask(provider_name, local_id))
            asking.add_done_callback(lambda _done: self._asking.pop(at, None))
        return self._answer(await asyncio.shield(asking))

    def forget(self, provider_name: str, local_id: str) -> None:
        self._known.pop((provider_name, local_id), None)

    def suspect(self, provider_name: str, local_id: str) -> None:
        """The machine answered with an error that may be its provider's "no such machine": ask again
        next time, unless it was asked a moment ago (an app's own errors must not become questions)."""
        known = self._known.get((provider_name, local_id))
        if known is not None and known[0] - self._now() < REMEMBER_SECONDS - SUSPECT_SECONDS:
            self.forget(provider_name, local_id)

    @staticmethod
    def _answer(found):
        if isinstance(found, NoMachine):
            raise NoMachine(found.state)
        return found

    async def _ask(self, provider_name: str, local_id: str):
        if len(self._known) > PRUNE_ABOVE:
            now = self._now()
            self._known = {at: known for at, known in self._known.items() if known[0] > now}
        provider = self._provider(provider_name)
        found = await provider.find(keys.key_of(keys.entity_id(self.backend_id, local_id)))
        at = (provider_name, local_id)
        if found.machine is None:
            absent = NoMachine(STOPPED if found.snapshot is not None else GONE)
            self._known[at] = (self._now() + ABSENT_SECONDS, absent)
            return absent
        try:
            upstream = await provider.upstream(found.machine, ROUTER_PORT)
        except ProviderError as exc:
            if exc.code != 'not_found':
                raise
            return NoMachine(STOPPED)
        self._known[at] = (self._now() + min(REMEMBER_SECONDS, _seconds_left(upstream.expires_at)), upstream)
        return upstream


def _seconds_left(expires_at: Optional[datetime]) -> float:
    if expires_at is None:
        return REMEMBER_SECONDS
    return max(0.0, (expires_at - datetime.now(timezone.utc)).total_seconds() - 5)
