"""What Tracks' strategies share: the base class, finding a project's types, and the checks on what a
request names (TRACKS_TDD.md, Strategies)."""
import re
from datetime import datetime, timezone
from typing import Optional

from graphcore.public.entities import Entity, User
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest, NotFound, TransientError
from graphcore.public.persistence import EntityFilter
from graphcore.public.strategies import Strategy, StrategyRequestPayload

from tracks.entities import Project, WorkItem, WorkItemType

ENTITY_ID_RE = re.compile(r'gc://([0-9A-Za-z]+)/[0-9A-Za-z]+')


class TracksStrategy(Strategy):
    """A Tracks strategy: built with the target's identifier and its params as keywords (no target for one
    that makes something top-level), and reading its params as `self.given`."""

    @classmethod
    def request_constructor(cls, target_entity_id: Optional[str] = None, **fields) -> StrategyRequestPayload:
        return cls._build_request(target_entity_id=target_entity_id, param_config=fields)

    @property
    def given(self) -> dict:
        return self.strategy_request.param_config


def now() -> datetime:
    return datetime.now(timezone.utc)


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


def type_filter(cls, **fields) -> EntityFilter:
    return EntityFilter(type_ids=frozenset({cls.get_entity_type_id()}), **fields)


def slugify(text: str, taken=(), fallback: str = 'x') -> str:
    """A slug made from `text` that is not in `taken`: the same text and the same `taken` always give the
    same slug, so a retried request names things as its first attempt did."""
    base = re.sub(r'[^a-z0-9]+', '_', text.lower()).strip('_')[:28]
    if not base or not base[0].isalpha():
        base = f'{fallback}_{base}'.strip('_')[:28]
    slug, n = base, 2
    while slug in taken:
        slug, n = f'{base}_{n}', n + 1
    return slug


async def types_of(session, project_id: str) -> dict:
    """A project's work item types by slug, in their order."""
    found = await session.list_all(type_filter(WorkItemType, parent_id=project_id))
    return {t.slug: t for t in sorted(found, key=lambda t: t.sibling_position)}


async def require_type(session, project_id: str, slug: str) -> WorkItemType:
    known = await types_of(session, project_id)
    if slug not in known:
        raise InvalidRequest(
            f"No work item type {slug!r} in this project. It has: {', '.join(known) or 'none'}.",
            unknown=[slug], known=list(known))
    return known[slug]


def require_horizon(project: Project, horizon_id: str, what: str = 'horizon') -> str:
    known = project.horizon_ids()
    if horizon_id not in known:
        raise InvalidRequest(
            f"No {what} {horizon_id!r} in this project. It has: {', '.join(known) or 'none'}.",
            unknown=[horizon_id], known=known)
    return horizon_id


async def require_person(session, principal_id: str, role: str, here: str) -> None:
    if on_another_deployment(principal_id, here):
        raise InvalidRequest(f"The {role} must be a person of this deployment; {principal_id!r} is on another one")
    if not isinstance(await read_if_reachable(session, principal_id, here), User):
        raise InvalidRequest(f"The {role} must be a person; {principal_id!r} is not one you can see")


async def require_agent(session, agent_id: str, here: str) -> None:
    """An agent is named by its entity identifier. Tracks does not know what an agent is beyond that, so any
    entity the caller can read may be named; one that cannot be read is refused."""
    if await read_if_reachable(session, agent_id, here) is None:
        raise InvalidRequest(f"The agent {agent_id!r} is not something you can see")


async def require_items(session, project_id: str, item_ids, what: str) -> list:
    """The work items named, which must all be in this project."""
    found = await session.get_many(list(item_ids))
    for item_id in item_ids:
        item = found.get(item_id)
        if not isinstance(item, WorkItem) or item.parent_id != project_id:
            raise InvalidRequest(f"{what} must be a work item of this project; {item_id!r} is not")
    return [found[item_id] for item_id in item_ids]


def require_current(given_version: Optional[int], entity: Entity, what: str) -> None:
    if given_version is not None and given_version != entity.version:
        raise Conflict(
            f"The {what} changed: you worked from version {given_version}, it is now version {entity.version}. "
            "Load it again and apply your change to what it now holds.",
            version=entity.version,
        )
