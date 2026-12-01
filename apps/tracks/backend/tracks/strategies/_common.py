"""What Tracks' strategies share: finding an entity's project, resolving slugs, and the checks on
identifiers (TRACKS_TDD.md, F.1 to F.3)."""
import re
from typing import Optional
from urllib.parse import urlsplit

from graphcore.public.entities import Entity, ServiceAccount, User
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest, NotFound, TransientError
from graphcore.public.persistence import EntityFilter, Equal
from graphcore.public.strategies import Strategy, StrategyRequestPayload

from tracks.entities import ArtifactType, BuiltinSet, Project, Status, WorkItemType
from tracks.manifests import BUILTINS_KEY

ENTITY_ID_RE = re.compile(r'gc://([0-9A-Za-z]+)/[0-9A-Za-z]+')
KINDS = {WorkItemType: 'work item type', ArtifactType: 'artifact type', Status: 'status'}


class Targeted(Strategy):
    @classmethod
    def request_constructor(cls, target_entity_id: str, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)

    @property
    def given(self) -> dict:
        return self.strategy_request.param_config


def is_entity_id(value) -> bool:
    return isinstance(value, str) and ENTITY_ID_RE.fullmatch(value) is not None


def on_another_deployment(entity_id: str, here: str) -> bool:
    """Whether `entity_id` was minted by another deployment than the entity `here`."""
    theirs, ours = ENTITY_ID_RE.fullmatch(entity_id), ENTITY_ID_RE.fullmatch(here)
    return bool(theirs and ours) and theirs.group(1) != ours.group(1)


async def read_if_reachable(session, entity_id: str, here: str) -> Optional[Entity]:
    """The entity, or None when it is missing, unreadable, or on another deployment that cannot be reached
    now. Only a remote read's outage is swallowed: a local one is retried like any other."""
    try:
        return await session.get(entity_id)
    except (NotFound, Forbidden):
        return None
    except TransientError:
        if on_another_deployment(entity_id, here):
            return None
        raise


def is_https_url(value) -> bool:
    if not isinstance(value, str) or any(c.isspace() for c in value):
        return False
    try:
        parts = urlsplit(value)
    except ValueError:      # such as an unclosed `[` in the host
        return False
    return parts.scheme == 'https' and bool(parts.netloc)


def type_filter(cls, **fields) -> EntityFilter:
    return EntityFilter(type_ids=frozenset({cls.get_entity_type_id()}), **fields)


async def project_of(session, entity: Entity) -> Project:
    """The one project among an entity's ancestors, or the entity itself."""
    current = entity
    while current is not None:
        if isinstance(current, Project):
            return current
        if current.parent_id is None:
            break
        current = await session.get(current.parent_id)
    raise InvalidRequest(f"{entity.entity_id} is not in a project")


async def builtin_set(session) -> BuiltinSet:
    found = await session.list_all(type_filter(BuiltinSet, where=Equal('key', BUILTINS_KEY)))
    if not found:
        raise NotFound("The built-in types and statuses are missing: run `graphcore migrate`")
    return found[0]


async def vocabulary(session, project_id: str, cls, excluding: Optional[str] = None) -> dict:
    """A project's types or statuses of one kind, by slug: the built-in ones in declared order, then
    its own in sibling order. Its own wins over a built-in one with the same slug."""
    builtins = await session.list_all(type_filter(cls, parent_id=(await builtin_set(session)).entity_id))
    own = [e for e in await session.list_all(type_filter(cls, parent_id=project_id)) if e.entity_id != excluding]
    by_position = lambda e: e.sibling_position
    resolved = {e.slug: e for e in sorted(builtins, key=by_position)}
    for entity in sorted(own, key=by_position):
        resolved.pop(entity.slug, None)
        resolved[entity.slug] = entity
    return resolved


async def require_slugs(session, project_id: str, cls, slugs) -> None:
    """Refuses a slug that resolves to nothing in the project, naming the ones that do."""
    known = await vocabulary(session, project_id, cls)
    unknown = [slug for slug in slugs if slug not in known]
    if unknown:
        raise InvalidRequest(
            f"No {KINDS[cls]} {', '.join(repr(s) for s in unknown)} in this project. "
            f"It has: {', '.join(known) or 'none'}.",
            unknown=unknown, known=list(known),
        )


async def require_principal(session, principal_id: str, role: str, here: str) -> None:
    if on_another_deployment(principal_id, here):
        raise InvalidRequest(
            f"The {role} must be a person or a service account of this deployment; {principal_id!r} is on another one")
    principal = await read_if_reachable(session, principal_id, here)
    if not isinstance(principal, (User, ServiceAccount)):
        raise InvalidRequest(f"The {role} must be a person or a service account; {principal_id!r} is neither")


def require_references(references) -> list:
    bad = [r for r in references if not is_entity_id(r)]
    if bad:
        raise InvalidRequest(
            f"References are entity identifiers (gc://<backend>/<local>); a URL goes on an artifact. Not one: {bad[0]!r}")
    if len(set(references)) != len(references):
        raise InvalidRequest("A reference is listed once")
    return list(references)


def require_links(links) -> list:
    if not links:
        raise InvalidRequest("An artifact has at least one link")
    bad = [link for link in links if not (is_entity_id(link) or is_https_url(link))]
    if bad:
        raise InvalidRequest(f"A link is an entity identifier or an https URL. Not one: {bad[0]!r}")
    if len(set(links)) != len(links):
        raise InvalidRequest("A link is listed once")
    return list(links)


def require_current(given_version: Optional[int], entity: Entity, what: str) -> None:
    if given_version is not None and given_version != entity.version:
        raise Conflict(
            f"The {what} changed: you worked from version {given_version}, it is now version {entity.version}. "
            "Load it again and apply your change to what it now holds.",
            version=entity.version,
        )
