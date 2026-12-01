"""Where a window or an app is (WORKSPACE_TDD.md, Addresses): a deployment's backend id and a
path there. An agent writes the two as one address, which the kernel splits and joins."""
from graphcore.agent_frontend import join_address, split_address
from graphcore.public.agent_frontend import connect
from graphcore.public.errors import Forbidden, InvalidRequest, NotFound

from workspace.entities.workspace import Window, Workspace

# Paths a window never shows on this deployment: a workspace is never framed inside one (Invariant 5).
WORKSPACE_PATHS = ('/', '/workspaces')


def backend_of(entity_id: str) -> str:
    return split_address(entity_id)[0]


def place(address: str, own_backend: str) -> tuple[str, str]:
    """The backend id and path `address` names; one with no deployment is on this one."""
    try:
        backend_id, path = split_address(address)
    except ValueError as exc:
        raise InvalidRequest(str(exc))
    return backend_id or own_backend, path


def checked(address: str, own_backend: str) -> str:
    """`address` with its deployment named, for a list a workspace keeps (its apps, its
    shortcuts): its form only. One with no catalog entry is skipped when the workspace renders."""
    return join_address(*place(address, own_backend))


async def frameable(session, address: str, own_backend: str) -> tuple[str, str]:
    """The backend id and path of `address` when a window may show it: one `open` finds as the
    caller, and not a workspace. A place that is there but cannot be shown now, such as a
    connection that does not answer, is accepted."""
    backend_id, path = place(address, own_backend)
    joined = join_address(backend_id, path)
    if backend_id == own_backend:
        if path in WORKSPACE_PATHS:
            raise InvalidRequest(f"{joined} is a workspace; a window never shows one")
        if joined.startswith('gc://'):
            try:
                shown = await session.get(joined)
            except (NotFound, Forbidden):
                shown = None
            if isinstance(shown, (Workspace, Window)):
                raise InvalidRequest(f"{joined} is a workspace; a window never shows one")
    # This deployment's own places are opened by their own path, whatever its mount is called.
    local = path if backend_id == own_backend and not joined.startswith('gc://') else joined
    async with connect(session.principal) as client:
        result = await client.call_tool('open', {'at': local})
    text = ' '.join(getattr(part, 'text', '') for part in result.content)
    if result.is_error and 'NotFound:' in text:
        raise InvalidRequest(f"{joined} names no place: {text.split('NotFound:', 1)[1].strip()}")
    return backend_id, path
