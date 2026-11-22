"""Addresses as a workspace stores them (WORKSPACE_TDD.md, Addresses): every
one names its deployment, as `/c/<backend id><route>` or `/e/<backend id>/<local id>`."""
from typing import Optional

from graphcore.public.agent_frontend import connect
from graphcore.public.errors import Forbidden, InvalidRequest, NotFound

from workspace.entities.workspace import Window, Workspace

# Routes a window never shows: a workspace is never framed inside one (Invariant 5).
WORKSPACE_ROUTES = ('/', '/workspaces')


def backend_of(entity_id: str) -> str:
    return entity_id.removeprefix('gc://').split('/', 1)[0]


def canonical(address: str, own_backend: str) -> str:
    """`address` with its deployment named. A bare route is on the home connection."""
    if not isinstance(address, str) or not address.strip():
        raise InvalidRequest('An address is required')
    address = address.strip()
    if address.startswith('gc://'):
        backend, _, local = address.removeprefix('gc://').partition('/')
        if not backend or not local:
            raise InvalidRequest(f"{address!r} is not an entity id")
        return f'/e/{backend}/{local}'
    if not address.startswith('/'):
        raise InvalidRequest(f"{address!r} is not an address: it starts with / or gc://")
    if address.startswith(('/c/', '/e/')):
        stripped = address.rstrip('/')
        parts = stripped.split('/')
        if len(parts) < 3 or not parts[2] or (parts[1] == 'e' and len(parts) != 4):
            raise InvalidRequest(f"{address!r} names no deployment, or no entity")
        return stripped
    return f'/c/{own_backend}' + ('' if address == '/' else address.rstrip('/'))


def home_route(address: str, own_backend: str) -> Optional[str]:
    """The route of a page on the home connection, or None for anything else."""
    prefix = f'/c/{own_backend}'
    if address == prefix:
        return '/'
    if address.startswith(prefix + '/'):
        return address[len(prefix):]
    return None


def entity_of(address: str) -> Optional[str]:
    if address.startswith('/e/'):
        backend, _, local = address.removeprefix('/e/').partition('/')
        return f'gc://{backend}/{local}' if backend and local else None
    return None


async def frameable(session, address: str, own_backend: str) -> str:
    """`address`, canonical, when a window may show it: one `open` finds as the
    caller, and not a workspace. A place that is there but cannot be shown now,
    such as a connection that does not answer, is accepted."""
    address = canonical(address, own_backend)
    if home_route(address, own_backend) in WORKSPACE_ROUTES:
        raise InvalidRequest(f"{address} is a workspace; a window never shows one")
    entity_id = entity_of(address)
    if entity_id and backend_of(entity_id) == own_backend:
        try:
            shown = await session.get(entity_id)
        except (NotFound, Forbidden):
            shown = None
        if isinstance(shown, (Workspace, Window)):
            raise InvalidRequest(f"{address} is a workspace; a window never shows one")
    # Opened as this deployment's own route or entity id where it is one, so it
    # resolves here whatever this deployment's mount is called.
    local = home_route(address, own_backend) or (entity_id if entity_id and backend_of(entity_id) == own_backend else address)
    async with connect(session.principal) as client:
        result = await client.call_tool('open', {'at': local})
    text = ' '.join(getattr(part, 'text', '') for part in result.content)
    if result.is_error and 'NotFound:' in text:
        raise InvalidRequest(f"{address} names no place: {text.split('NotFound:', 1)[1].strip()}")
    return address


def checked(address: str, own_backend: str) -> str:
    """`address`, canonical, for a list a workspace keeps (its apps, its shortcuts):
    its form only. One with no catalog entry is skipped when the workspace renders."""
    return canonical(address, own_backend)
