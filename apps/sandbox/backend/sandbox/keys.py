"""Names the app derives from entity ids, so no entity stores a provider id.

A sandbox's key labels everything it has at the provider; a snapshot's name
carries it; a secret's provider name carries its owner."""
from __future__ import annotations

import re
from datetime import datetime
from typing import Optional

_ID = r'[0-9a-hjkmnp-tv-z]'
_ENTITY_ID = re.compile(rf'^gc://({_ID}{{10}})/({_ID}{{12}})$')
_KEY = re.compile(rf'^gc-({_ID}{{10}})-({_ID}{{12}})$')
_SNAPSHOT = re.compile(rf'^(gc-{_ID}{{10}}-{_ID}{{12}})-(\d{{14}})$')
_SECRET = re.compile(rf'^gcs_({_ID}{{10}})_({_ID}{{12}})__([A-Za-z_][A-Za-z0-9_]*)$')

# What a person may name a secret: it is the environment variable their sandboxes see.
SECRET_NAME = r'^[A-Za-z_][A-Za-z0-9_]{0,127}$'

# `agents` is the coding agents' window: the sessions in the machine, for a person.
WINDOWS = ('terminal', 'browser', 'agents', 'editor')
# The agents' way to the sandbox's browser: an MCP server, not a window a person opens.
MCP = 'mcp'
_HOST_LABEL = re.compile(rf'^(?:(terminal|browser|agents|editor|mcp)|p(\d{{1,5}}))-({_ID}{{12}})$')


def _parts(entity_id: str) -> tuple[str, str]:
    match = _ENTITY_ID.fullmatch(entity_id or '')
    if match is None:
        raise ValueError(f"{entity_id!r} is not an entity identifier")
    return match.group(1), match.group(2)


def backend_of(entity_id: str) -> str:
    return _parts(entity_id)[0]


def entity_id(backend_id: str, local_id: str) -> str:
    return f'gc://{backend_id}/{local_id}'


def key_of(sandbox_id: str) -> str:
    """`gc-<backend id>-<sandbox id>`: the label on everything a sandbox has at the provider."""
    backend_id, local_id = _parts(sandbox_id)
    return f'gc-{backend_id}-{local_id}'


def sandbox_of(key: str) -> Optional[str]:
    """The sandbox a key names, or None when it is not a key."""
    match = _KEY.fullmatch(key or '')
    return entity_id(*match.groups()) if match else None


def snapshot_name(key: str, at: datetime) -> str:
    return f'{key}-{at:%Y%m%d%H%M%S}'


def key_of_snapshot(name: str) -> Optional[str]:
    match = _SNAPSHOT.fullmatch(name or '')
    return match.group(1) if match else None


def secret_prefix(owner_id: str) -> str:
    backend_id, local_id = _parts(owner_id)
    return f'gcs_{backend_id}_{local_id}__'


def provider_secret(owner_id: str, name: str) -> str:
    """A secret's name in the provider's store, unique in the deployment's project."""
    return f'{secret_prefix(owner_id)}{name}'


def owner_and_name(provider_secret_name: str) -> Optional[tuple[str, str]]:
    """The owner and the name a provider secret was stored under, or None when it is not one of ours."""
    match = _SECRET.fullmatch(provider_secret_name or '')
    return (entity_id(match.group(1), match.group(2)), match.group(3)) if match else None


def host_label(sandbox_id: str, window: str = '', port: Optional[int] = None) -> str:
    """The first label of a window's host on the preview domain: `terminal-<id>`, `p3000-<id>`, `mcp-<id>`."""
    local_id = _parts(sandbox_id)[1]
    if port is not None:
        return f'p{int(port)}-{local_id}'
    if window not in WINDOWS and window != MCP:
        raise ValueError(f"{window!r} is not a window")
    return f'{window}-{local_id}'


def parse_host_label(label: str) -> Optional[tuple[str, Optional[int], str]]:
    """`(window, port, sandbox local id)` for a host label; window is `preview` for a port, `mcp` for the
    agents' address."""
    match = _HOST_LABEL.fullmatch(label or '')
    if match is None:
        return None
    window, port, local_id = match.groups()
    if port is not None:
        number = int(port)
        return ('preview', number, local_id) if 1 <= number <= 65535 else None
    return window, None, local_id
