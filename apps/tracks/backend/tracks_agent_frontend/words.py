"""What Tracks' agent views share: the type ids, and how entities are read and put into words. Every tool
is a strategy bound to the place's entity, so an agent changes work with the same strategies the web client runs.
A tool is named after its strategy, so one a place does not list in the item's present state still reaches
the strategy, and its refusal, by the same name (TRACKS_TDD.md, Agent views)."""
from datetime import datetime, timezone

PROJECT, WORK_ITEM_TYPE, WORK_ITEM = 'tracks.Project', 'tracks.WorkItemType', 'tracks.WorkItem'
STAGE_RUN, BOARD_VIEW, COMMENT = 'tracks.StageRun', 'tracks.BoardView', 'tracks.Comment'
CONVERSATION, SANDBOX, CATALOG = 'agents.Conversation', 'sandbox.Sandbox', 'tracks.Catalog'
RECENT_DONE = 5
NOTE_SHOWN = 300

ABOUT = (
    "Tracks plans work in projects. A work item's horizon says when the project means to do it; its stage says "
    "how far along it is. A work stage is done by the item's agent or its owner, who hands something over; a "
    "review stage is the owner's decision on what the work stage before it handed over: approve it, or send "
    "the item back there. Each time an item is in a stage is a run."
)


def value_of(field):
    return getattr(field, 'value', field)


def parse_moment(moment):
    if isinstance(moment, str):
        try:
            moment = datetime.fromisoformat(moment.replace('Z', '+00:00'))
        except ValueError:
            return None
    if moment is not None and moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment


def when(moment) -> str:
    parsed = parse_moment(moment)
    if parsed is None:
        return moment if isinstance(moment, str) and moment else 'an unknown time'
    return parsed.astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M UTC')


def in_order(entities) -> list:
    return sorted(entities, key=lambda e: (e.sibling_position, e.entity_id))


def ref(entity) -> str:
    """An entity as a link inside a line, in the form a placement renders."""
    return f"{entity.display_name or entity.entity_id} · {entity.entity_id}"


def plural(count: int, one: str, many: str = '') -> str:
    return f"{count} {one if count == 1 else many or one + 's'}"


async def name_of(ctx, entity_id) -> str:
    """A person or an agent by name: `you` for the reader, the identifier when it cannot be read."""
    if not entity_id:
        return 'nobody'
    if entity_id == ctx.principal.principal_entity_id:
        return 'you'
    found = await ctx.get(entity_id)
    return getattr(found, 'display_name', None) or entity_id


async def names_of(ctx, entity_ids) -> dict:
    return {entity_id: await name_of(ctx, entity_id) for entity_id in dict.fromkeys(entity_ids) if entity_id}


def whose(name: str) -> str:
    return 'your' if name == 'you' else f"{name}'s"


async def types_of(ctx, project_id) -> dict:
    """A project's work item types by slug, in their order."""
    return {t.slug: t for t in in_order(await ctx.query(WORK_ITEM_TYPE, parent_id=project_id))}


def label_of(project, item) -> str:
    return f"{project.prefix if project is not None else '?'}-{item.number}"


def stage_of(kind, stage_id):
    return next((s for s in (kind.stages if kind is not None else []) if s['id'] == stage_id), None)


def doer_of(item, stage):
    """Who a stage's work falls to: the item's agent when the stage is the agent's and the item has one, else
    its owner."""
    return item.agent if stage and stage.get('doer') == 'agent' and item.agent else item.owned_by


def is_open(item) -> bool:
    return item.done_at is None


def waits_to_start(item) -> bool:
    """Whether the item's own rule would start it at `not_before`, which has not come."""
    moment = parse_moment(item.not_before)
    return bool(item.start_in and item.horizon == item.start_in and moment and moment > datetime.now(timezone.utc))


def is_review(stage, run=None) -> bool:
    """Whether a stage is a review: as its type says now, or as its run began when the type no longer has it."""
    if stage is not None:
        return stage.get('kind') == 'review'
    return run is not None and run.kind == 'review'


def work_before(kind, stage_id):
    """The work stage a review stage reviews: the nearest one before it."""
    found = None
    for stage in (kind.stages if kind is not None else []):
        if stage['id'] == stage_id:
            return found
        if stage.get('kind') != 'review':
            found = stage
    return None


def state_words(item, kind, names: dict, blockers: list) -> str:
    """How far along an item is, in words. `blockers` are the labels of the open items it waits for."""
    if not is_open(item):
        return f"done {when(item.done_at)}"
    if item.stage is None:
        if kind is not None and not kind.stages:
            return 'open'
        if blockers:
            return f"waits for {', '.join(blockers)}"
        return f"starts {when(item.not_before)}" if waits_to_start(item) else 'not started'
    stage = stage_of(kind, item.stage)
    name = stage['name'] if stage else item.stage
    if is_review(stage):
        return f"{name} · waiting for {whose(names.get(item.owned_by, 'the owner'))} decision"
    doer = doer_of(item, stage)
    return f"{name} · working ({names.get(doer, doer)})"


def artifacts_of(project) -> dict:
    """A project's artifacts by id."""
    return {d['id']: d for d in (project.artifacts if project is not None else [])}


def stage_words(stage: dict, artifacts: dict) -> str:
    """`Plan (work, agent, hands over Document)`, `Plan review (review, owner decides)`."""
    if stage.get('kind') == 'review':
        return f"{stage['name']} (review, owner decides)"
    facts = ['work', stage.get('doer') or 'agent']
    handed = stage.get('hands_over')
    if handed:
        facts.append(f"hands over {artifacts[handed]['name'] if handed in artifacts else f'`{handed}`'}")
    return f"{stage['name']} ({', '.join(facts)})"


def pipeline(kind, artifacts: dict) -> str:
    return ' → '.join(stage_words(stage, artifacts) for stage in kind.stages) or 'no stages: open, then done'


def form_words(form, entity_type) -> str:
    """How an artifact is given in `content`."""
    if form == 'document':
        return 'Markdown'
    if form == 'entity':
        return f"the identifier of {'a ' + entity_type if entity_type else 'an entity you can read'}"
    return 'one line of any text, such as a link or a number'


def horizon_name(project, horizon_id) -> str:
    known = {h['id']: h['name'] for h in getattr(project, 'horizons', None) or []}
    return f"{known[horizon_id]} (`{horizon_id}`)" if horizon_id in known else f"`{horizon_id}`"


def for_whom(board, me) -> str:
    """Who sees a board: one inside its project is everyone's, one with no parent is its creator's alone."""
    if board.parent_id is not None:
        return "everyone's"
    return 'yours only' if board.owner == me else "its creator's only"


def filter_words(view_filter: dict, names: dict = None) -> str:
    """A board's filter, each part with the values `update_board_view` takes."""
    names = names or {}
    parts = []
    for part in ('types', 'owners', 'agents', 'labels', 'states'):
        values = view_filter.get(part) or []
        if values:
            parts.append(f"{part}: " + ', '.join(
                f"{names[v]} ({v})" if names.get(v) not in (None, v) else str(v) for v in values))
    if view_filter.get('scope'):
        scope = view_filter['scope']
        parts.append(f"scope: under {names[scope] + ' · ' if scope in names else ''}{scope}")
    return ' · '.join(parts) or 'every open item'


async def thread_lines(ctx, subject) -> list:
    """The subject's open threads with their replies, oldest first, and a count of the resolved ones."""
    threads = await ctx.children(subject, COMMENT, limit=200)
    still_open = [t for t in threads if not t.resolved]
    lines = []
    for thread in still_open:
        lines.append(f"- {await name_of(ctx, thread.owner)} ({when(thread.posted_at)}): {thread.body} · {thread.entity_id}")
        for reply in await ctx.children(thread, COMMENT, limit=100):
            lines.append(f"  - {await name_of(ctx, reply.owner)} ({when(reply.posted_at)}): {reply.body}")
    resolved = len(threads) - len(still_open)
    return [
        f"## Open threads ({len(still_open)})",
        '\n'.join(lines) or "None. Start one with `comment`.",
        *([f"{plural(resolved, 'resolved thread')}; `find` tracks.Comment under this id to read them."]
          if resolved else []),
    ]
