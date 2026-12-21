"""The hand-off's questions to the backend, asked as the viewer.

The proxy holds no opinion about access. It runs, with the viewer's own token,
the strategies the window needs them to be allowed: `Start` (which needs Read,
and starts a stopped sandbox) and, for the terminal, the browser, the coding
agents, the editor and an agent's way to the browser, `Observe` (which needs Write and changes
nothing a person set).

A window that is already open asks again by itself, when its socket dropped or
its session is about to end. That is not a person's act: it runs no `Start`,
so it neither starts a sandbox someone stopped nor counts as use of it."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Optional

from aiohttp import ClientError, ClientSession, ClientTimeout
from yarl import URL

# The only type of entity the proxy opens (a test holds it to the entity's own).
SANDBOX_TYPE = 'sandbox.Sandbox'

# The backend's own answer to "where do I sign in" (RFC 9728), for its MCP endpoint.
RESOURCE_METADATA = '/.well-known/oauth-protected-resource/mcp'

# A stopped sandbox starts inside this call: a restore takes seconds, a cold one longer.
START_TIMEOUT = 180
READ_TIMEOUT = 20
# Windows that reach into the machine as its owner would, and the agents' address, which does the same.
WRITING_WINDOWS = frozenset({'terminal', 'browser', 'agents', 'editor', 'mcp'})

# The kernel's error codes (graphcore.public.errors), as the HTTP status the app page is answered with.
_STATUS_OF = {
    'forbidden': 403, 'not_found': 404, 'conflict': 409, 'precondition_failed': 409, 'invalid_request': 400,
    'transient': 503, 'remote_unavailable': 503, 'issuer_unavailable': 503,
}


class Refused(Exception):
    """Why the viewer is not let in, as the app page shows it."""

    def __init__(self, status: int, message: str, code: str = ''):
        super().__init__(message)
        self.status, self.message, self.code = status, message, code


@dataclass(frozen=True)
class Admitted:
    """A sandbox the viewer may open this window of, running."""
    provider: str
    name: str
    # The viewer owns it. Asked for its coding agents alone, whose sign-ins are the owner's to make.
    owner: bool = False


class Backend:
    def __init__(self, session: ClientSession, base_url: str):
        self.session = session
        self.base = base_url.rstrip('/')
        self.api = f"{self.base}/graphcore/api"

    async def admit(self, bearer: str, sandbox_id: str, window: str, port: Optional[int] = None, *,
                    renew: bool = False) -> Admitted:
        """Let the viewer into a window, or a preview port, of a sandbox: started if it was stopped, unless
        the window is only carrying on (`renew`). `Refused` otherwise."""
        entity = await self._read(bearer, sandbox_id)
        if port is not None and port not in (entity.get('ports') or []):
            # Only the ports the sandbox names are served: its owner decides what a viewer can reach.
            raise Refused(
                404, f"Port {port} is not one of this sandbox's preview ports. Add it in the sandbox's settings.",
                'not_found',
            )
        if not renew:
            await self._run(bearer, 'Start', sandbox_id, timeout=START_TIMEOUT)
        elif entity.get('desired_state') != 'running':
            raise Refused(409, "The sandbox is stopped. Start it to carry on where it was left.", 'stopped')
        if window in WRITING_WINDOWS:
            try:
                await self._run(bearer, 'Observe', sandbox_id, timeout=READ_TIMEOUT)
            except Refused as refused:
                if refused.status != 403:
                    raise
                doing = ('driving its browser' if window == 'mcp' else 'opening its coding agents'
                         if window == 'agents' else f'opening its {window}')
                raise Refused(
                    403, f"You can see this sandbox, but {doing} needs permission to change it.", 'forbidden')
        owner = window == 'agents' and await self._owns(bearer, entity)
        return Admitted(provider=str(entity.get('provider') or ''), name=str(entity.get('name') or ''), owner=owner)

    async def _owns(self, bearer: str, entity: dict) -> bool:
        """Whether the viewer is the sandbox's owner: no, when the deployment does not say who they are."""
        status, body = await self._call('GET', 'auth/me/', bearer, timeout=READ_TIMEOUT)
        me = body.get('principal_entity_id') if status == 200 and isinstance(body, dict) else None
        return bool(me) and me == entity.get('owner')

    async def see(self, bearer: str, sandbox_id: str) -> dict:
        """The sandbox as the viewer reads it: `Refused` when they cannot see it. Starts nothing."""
        return await self._read(bearer, sandbox_id)

    async def sign_in(self) -> Optional[dict]:
        """Where a client signs in for this deployment: the issuers, and the scopes to ask for, of the
        backend's own protected-resource metadata. None when it cannot be read."""
        try:
            async with self.session.get(
                URL(f'{self.base}{RESOURCE_METADATA}', encoded=True), headers={'Accept': 'application/json'},
                timeout=ClientTimeout(total=READ_TIMEOUT), allow_redirects=False,
            ) as response:
                body = await response.json(content_type=None) if response.status == 200 else None
        except (ClientError, asyncio.TimeoutError, ValueError):
            return None
        issuers = body.get('authorization_servers') if isinstance(body, dict) else None
        if not isinstance(issuers, list) or not issuers:
            return None
        found = {'authorization_servers': [str(issuer) for issuer in issuers]}
        scopes = body.get('scopes_supported')
        if isinstance(scopes, list) and scopes:
            found['scopes_supported'] = [str(scope) for scope in scopes]
        return found

    async def _read(self, bearer: str, sandbox_id: str) -> dict:
        status, body = await self._call('GET', f'get_entity/{sandbox_id}/', bearer, timeout=READ_TIMEOUT)
        if status == 200 and isinstance(body, dict) and body.get('entity_type_id') == SANDBOX_TYPE:
            return body
        if status in (403, 404) or status == 200:
            # One answer for "not yours" and "no such sandbox": the address says nothing either way.
            raise Refused(404, "There is no sandbox here that you can open.", 'not_found')
        raise self._unexpected(status, body)

    async def _run(self, bearer: str, strategy: str, sandbox_id: str, *, timeout: float) -> dict:
        request = {'strategy_name': strategy, 'target_entity_id': sandbox_id, 'param_config': {}}
        status, body = await self._call(
            'POST', 'execute_strategy_req/', bearer, {'strategy': [request], 'await_response': True}, timeout=timeout)
        if status == 403:
            raise Refused(403, _message(body) or "You may not do that to this sandbox.", 'forbidden')
        if status != 200 or not isinstance(body, dict) or not body.get('results'):
            raise self._unexpected(status, body)
        outcome = body['results'][0]
        if outcome.get('status') == 'succeeded':
            return outcome.get('ret_val') or {}
        if outcome.get('status') == 'failed':
            code = str(outcome.get('error_code') or '')
            raise Refused(_STATUS_OF.get(code, 502), str(outcome.get('error') or 'The sandbox could not be started.'), code)
        raise Refused(503, "The sandbox is still starting. Try again in a moment.", 'transient')

    async def _call(self, method: str, path: str, bearer: str, body: Optional[dict] = None, *,
                    timeout: float) -> tuple[int, object]:
        try:
            async with self.session.request(
                method, URL(f'{self.api}/{path}', encoded=True), json=body,
                headers={'Authorization': f'Bearer {bearer}', 'Accept': 'application/json'},
                timeout=ClientTimeout(total=timeout), allow_redirects=False,
            ) as response:
                if response.status == 401:
                    raise Refused(401, "Sign in again to open this sandbox.", 'unauthenticated')
                try:
                    return response.status, await response.json(content_type=None)
                except ValueError:
                    return response.status, None
        except asyncio.TimeoutError:
            raise Refused(504, "The sandbox did not start in time. Try again in a moment.", 'transient')
        except ClientError:
            raise Refused(502, "The deployment is not answering. Try again in a moment.", 'transient')

    @staticmethod
    def _unexpected(status: int, body: object) -> Refused:
        return Refused(502, _message(body) or f"The deployment answered {status}.", 'transient')


def _message(body: object) -> str:
    return str(body.get('error') or '') if isinstance(body, dict) else ''
