"""Where a window or an app is (WORKSPACE_TDD.md, Addresses): a deployment's backend id and a
path there. An agent writes the two as one address, which the kernel splits and joins."""
from graphcore.agent_frontend import join_address, split_address
from graphcore.public.errors import InvalidRequest, NotFound
from graphcore.public.routes import resolve

from workspace.entities.workspace import Window, Workspace

# What a window never shows on this deployment: a workspace is never framed inside one (Invariant 5).
WORKSPACE_VIEWS = ('home', 'workspace.home')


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


async def frameable(session, address: str) -> tuple[str, str]:
    """The backend id and path of `address` when a window may show it: a place the caller can
    open, and not a workspace. On a connection only the deployment is checked: it decides the
    rest when the window loads, and one that does not answer now is accepted."""
    try:
        resolved = await resolve(session.principal, address)
    except NotFound as exc:
        raise InvalidRequest(f"{address} names no place: {exc.message}")
    workspace_types = (Workspace.get_entity_type_id(), Window.get_entity_type_id())
    if resolved.view_name in WORKSPACE_VIEWS or resolved.entity_type in workspace_types:
        raise InvalidRequest(f"{address} is a workspace; a window never shows one")
    return resolved.backend_id, resolved.path
