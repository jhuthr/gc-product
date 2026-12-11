"""What the proxy remembers for the agents' address, `mcp-<id>.<preview domain>/mcp`.

An agent sends its bearer token with every request, and a run of tool calls
is many requests a second. Asking the backend three questions for each would
be the proxy's whole load, so an answer is remembered for a minute: for that
token, for that sandbox, and never past the token's own end."""
from __future__ import annotations

import base64
import binascii
import hashlib
import json
import time
from typing import Optional

# How long one answer of the backend's lets a token in. A permission taken away is felt within this long.
ADMITTED_SECONDS = 60
# How long the backend's word on where to sign in is repeated.
SIGN_IN_SECONDS = 300
# Past this many remembered tokens, the ones whose time is up are dropped.
PRUNE_ABOVE = 1024


def token_ends(bearer: str) -> Optional[float]:
    """When a JWT says it ends, in wall-clock seconds; None for a token that does not say. Nothing is
    trusted from it: the backend checks the token, and this only shortens what is remembered."""
    parts = bearer.split('.')
    if len(parts) != 3:
        return None
    try:
        claims = json.loads(base64.urlsafe_b64decode(parts[1] + '=' * (-len(parts[1]) % 4)))
    except (ValueError, binascii.Error):
        return None
    ends = claims.get('exp') if isinstance(claims, dict) else None
    return float(ends) if isinstance(ends, (int, float)) and not isinstance(ends, bool) else None


class Admissions:
    """Tokens the backend let into a sandbox's browser a moment ago, and the provider it named."""

    def __init__(self, now=time.monotonic, wall=time.time):
        self._now, self._wall = now, wall
        # (token digest, sandbox) -> (until, provider, started): `started` is whether `Start` was run for it.
        self._known: dict[tuple[str, str], tuple[float, str, bool]] = {}

    @staticmethod
    def _at(bearer: str, local_id: str) -> tuple[str, str]:
        # The token itself is never kept.
        return hashlib.sha256(bearer.encode()).hexdigest(), local_id

    def provider(self, bearer: str, local_id: str, *, acting: bool) -> Optional[str]:
        """The provider of a sandbox this token was let into; None when the backend must be asked. An
        answer that started nothing does not cover an act."""
        known = self._known.get(self._at(bearer, local_id))
        if known is None or known[0] <= self._now() or (acting and not known[2]):
            return None
        return known[1]

    def remember(self, bearer: str, local_id: str, provider: str, *, acting: bool) -> None:
        if len(self._known) > PRUNE_ABOVE:
            now = self._now()
            self._known = {at: known for at, known in self._known.items() if known[0] > now}
        seconds, ends = ADMITTED_SECONDS, token_ends(bearer)
        if ends is not None:
            seconds = min(seconds, ends - self._wall())
        if seconds > 0:
            self._known[self._at(bearer, local_id)] = (self._now() + seconds, provider, acting)

    def forget(self, bearer: str, local_id: str) -> None:
        self._known.pop(self._at(bearer, local_id), None)


class SignIn:
    """Where an agent signs in for this deployment, as the backend's own metadata says (RFC 9728)."""

    def __init__(self, backend, now=time.monotonic):
        self._backend, self._now = backend, now
        self._known: Optional[tuple[float, dict]] = None

    async def metadata(self) -> Optional[dict]:
        """The issuers and scopes of the backend's metadata; None when it cannot be read."""
        if self._known is not None and self._known[0] > self._now():
            return self._known[1]
        found = await self._backend.sign_in()
        if found is not None:
            self._known = (self._now() + SIGN_IN_SECONDS, found)
        return found
