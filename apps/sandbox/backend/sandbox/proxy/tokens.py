"""Tickets and sessions: signed by this deployment, read by nobody else.

A ticket is what the hand-off answers: good once, for half a minute, for one
window of one sandbox. A session is what a ticket becomes on a host that keeps
a cookie."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Optional

TICKET = 'ticket'
SESSION = 'session'
TICKET_SECONDS = 30
# How long a frame or a tab stays let in before it is handed over again. Access
# that is taken away ends an open preview within this long.
SESSION_SECONDS = 3600


class Denied(Exception):
    """The token is not one this proxy gave for this, or no longer."""

    def __init__(self, reason: str):
        super().__init__(reason)
        self.reason = reason


def signing_key(secret_key: str) -> bytes:
    """The proxy's own key, from the deployment's: nothing else signs with it."""
    return hmac.new(secret_key.encode(), b'sandbox.proxy.v1', hashlib.sha256).digest()


def _encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b'=').decode()


def _decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + '=' * (-len(text) % 4))


def mint(key: bytes, kind: str, *, sandbox: str, window: str, provider: str, seconds: int,
         owner: bool = False, now: Optional[float] = None) -> str:
    """`owner` is whether the viewer owns the sandbox. `sandbox` is the sandbox's own id on this deployment; `window` is `terminal`, `browser`, `agents`, `editor` or `preview`."""
    claims = {
        't': kind, 's': sandbox, 'w': window, 'p': provider,
        'e': int((time.time() if now is None else now) + seconds), 'j': secrets.token_urlsafe(12),
    }
    if owner:
        claims['o'] = 1
    body = _encode(json.dumps(claims, separators=(',', ':')).encode())
    return f'{body}.{_encode(hmac.new(key, body.encode(), hashlib.sha256).digest())}'


def verify(key: bytes, token: str, kind: str, *, sandbox: str, window: str, now: Optional[float] = None) -> dict:
    """The claims of a token this proxy gave for this window of this sandbox, or `Denied`."""
    body, dot, signature = (token or '').partition('.')
    if not dot or not body or not signature:
        raise Denied('not a token')
    expected = _encode(hmac.new(key, body.encode(), hashlib.sha256).digest())
    if not hmac.compare_digest(expected, signature):
        raise Denied('not signed by this deployment')
    try:
        claims = json.loads(_decode(body))
    except (ValueError, UnicodeDecodeError):
        raise Denied('not a token')
    if not isinstance(claims, dict) or claims.get('t') != kind:
        raise Denied('the wrong kind of token')
    if claims.get('s') != sandbox or claims.get('w') != window:
        raise Denied('given for something else')
    if not isinstance(claims.get('e'), int) or claims['e'] < (time.time() if now is None else now):
        raise Denied('expired')
    return claims


class Once:
    """Tickets already used, remembered until they would have expired anyway."""

    def __init__(self):
        self._used: dict[str, int] = {}

    def use(self, claims: dict, now: Optional[float] = None) -> None:
        """Mark a ticket used; `Denied` when it already was."""
        at = time.time() if now is None else now
        for jti, expires in list(self._used.items()):
            if expires < at:
                del self._used[jti]
        jti = str(claims.get('j') or '')
        if not jti or jti in self._used:
            raise Denied('already used')
        self._used[jti] = int(claims['e']) + 5
