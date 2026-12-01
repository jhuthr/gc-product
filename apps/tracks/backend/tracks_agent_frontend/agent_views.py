"""Tracks' agent views (TRACKS_TDD.md, H.3). Every tool is a strategy bound to the place's entity, so an
agent changes work with the same strategies the web client runs."""
from datetime import datetime, timedelta, timezone

from graphcore.agent_frontend import agent_view, strategy_tool
from graphcore.public.persistence import AllOf, AnyOf, ContainsValue, Equal, InValues, Range

PROJECT, BUILTIN_SET = 'tracks.Project', 'tracks.BuiltinSet'
WORK_ITEM_TYPE, ARTIFACT_TYPE, STATUS = 'tracks.WorkItemType', 'tracks.ArtifactType', 'tracks.Status'
WORK_ITEM, BOARD, ARTIFACT, REVIEW, COMMENT = (
    'tracks.WorkItem', 'tracks.Board', 'tracks.Artifact', 'tracks.Review', 'tracks.Comment')
BUILTINS_KEY = 'tracks.builtins'
INBOX = '/tracks/inbox'
REVIEW_LABELS = {'draft': 'draft', 'in_review': 'in review', 'approved': 'approved'}

ABOUT = (
    "Tracks tracks work in projects. A project holds work items, nested to any depth; a work item carries "
    "artifacts, which link to the real thing (a document, a pull request) and are reviewed: someone is asked, and "
    "approves or requests changes. Boards show a project's work items in one column per status."
)
SLUG_HINT = (
    "`type` and `status` take the slugs listed above. To move a work item between a board's columns, call "
    "`update_work_item` with `status` at the item's place."
)


def _ref(entity) -> str:
    """An entity as a link inside a line, in the form a placement renders."""
    return f"{entity.display_name or entity.entity_id} · {entity.entity_id}"


def _when(moment) -> str:
    if isinstance(moment, str):
        try:
            moment = datetime.fromisoformat(moment.replace('Z', '+00:00'))
        except ValueError:
            return moment
    return moment.astimezone(timezone.utc).strftime('%Y-%m-%d %H:%M UTC') if moment else 'an unknown time'


def _decision(review) -> str:
    value = getattr(review, 'decision', None)
    return getattr(value, 'value', value) or ''


def _review_status(latest) -> str:
    """An artifact's review status, read from its latest review (TRACKS_TDD.md, F.6)."""
    decision = _decision(latest) if latest is not None else 'changes_requested'
    return {'approved': 'approved', 'changes_requested': 'draft'}.get(decision, 'in_review')


def _in_order(entities) -> list:
    return sorted(entities, key=lambda e: (e.sibling_position, e.entity_id))


async def _who(ctx, principal_id) -> str:
    if not principal_id:
        return 'nobody'
    if principal_id == ctx.principal.principal_entity_id:
        return 'you'
    person = await ctx.get(principal_id)
    return getattr(person, 'display_name', None) or 'someone'


async def _path(ctx, entity) -> list:
    """The entity's readable ancestors, outermost first."""
    path, current = [], entity
    while current is not None and current.parent_id:
        current = await ctx.get(current.parent_id)
        if current is not None:
            path.append(current)
    return path[::-1]


async def _project(ctx, entity):
    if entity.entity_type_id == PROJECT:
        return entity
    return next((e for e in await _path(ctx, entity) if e.entity_type_id == PROJECT), None)


async def _vocabulary(ctx, project_id, type_id) -> list:
    """`(entity, built_in)` for a project's types or statuses of one kind: built-in first, then its own."""
    found = await ctx.find(BUILTIN_SET, where={'key': BUILTINS_KEY}, limit=1)
    builtins = _in_order(await ctx.query(type_id, parent_id=found[0].entity_id)) if found else []
    own = _in_order(await ctx.query(type_id, parent_id=project_id)) if project_id else []
    taken = {e.slug for e in own}
    return [(e, True) for e in builtins if e.slug not in taken] + [(e, False) for e in own]


async def _names(ctx, project_id, type_id) -> dict:
    return {e.slug: e.name for e, _ in await _vocabulary(ctx, project_id, type_id)}


async def _latest(ctx, artifact):
    return await ctx.get(artifact.latest_review) if artifact.latest_review else None


async def _open_review(ctx, artifact):
    latest = await _latest(ctx, artifact)
    return latest if latest is not None and not _decision(latest) else None


async def _threads(ctx, subject) -> list:
    """The subject's open threads with their replies, oldest first, and a count of the resolved ones."""
    threads = await ctx.children(subject, COMMENT, limit=200)
    still_open = [t for t in threads if not t.resolved]
    lines = []
    for thread in still_open:
        lines.append(f"- {await _who(ctx, thread.owner)} ({_when(thread.posted_at)}): {thread.body} · {thread.entity_id}")
        for reply in await ctx.children(thread, COMMENT, limit=100):
            lines.append(f"  - {await _who(ctx, reply.owner)} ({_when(reply.posted_at)}): {reply.body}")
    resolved = len(threads) - len(still_open)
    return [
        f"## Open threads ({len(still_open)})",
        '\n'.join(lines) or "None. Start one with `comment`.",
        *([f"{resolved} resolved thread{'' if resolved == 1 else 's'}; `find` tracks.Comment under this id to read them."]
          if resolved else []),
    ]


# --- home and inbox -----------------------------------------------------

async def home_tools(ctx, entity=None) -> list:
    return [strategy_tool('CreateProject', takes_target=False, name='create_project',
                          description='Creates a personal project, owned by you')]


async def _needs_my_review(ctx) -> list:
    """`(review, artifact)` for each open review asking the reader, that its artifact still names."""
    me = ctx.principal.principal_entity_id
    reviews = await ctx.query(REVIEW, where=AllOf((Equal('reviewer', me), Equal('decision', None))))
    return await _current(ctx, reviews)


async def _current(ctx, reviews) -> list:
    rows = []
    for review in reviews:
        artifact = await ctx.get(review.parent_id)
        if artifact is not None and artifact.latest_review == review.entity_id:
            rows.append((review, artifact))
    return rows


@agent_view('tracks.home', tools=home_tools)
async def home(ctx) -> list:
    me = ctx.principal.principal_entity_id
    mine = await ctx.query(PROJECT, where=AllOf((Equal('parent_id', None), Equal('owner', me))))
    shared = await ctx.find(PROJECT, granted_to_me=True, limit=200)
    more = ctx.more
    waiting = len(await _needs_my_review(ctx))
    by_name = lambda projects: sorted(projects, key=lambda p: (p.name.lower(), p.entity_id))
    return [
        ABOUT,
        f"{waiting} artifact{'' if waiting == 1 else 's'} need{'s' if waiting == 1 else ''} your review: open `{INBOX}`.",
        "## My projects",
        *([ctx.place(p.entity_id) for p in by_name(mine)] or ["None yet. Create one with `create_project`."]),
        "## Shared with me",
        *([ctx.place(p.entity_id) for p in by_name(shared)] or ["No project has been shared with you."]),
        *(["More are shared with you than are listed; `find` tracks.Project to see them all."] if more else []),
    ]


async def _review_row(ctx, review, artifact, who: str, when) -> str:
    item = await ctx.get(artifact.parent_id)
    status = REVIEW_LABELS[_review_status(await _latest(ctx, artifact))]
    return (f"- [{artifact.type}] {artifact.title} · {status} · on {item.title if item else 'a work item you cannot open'} "
            f"· {who} · {_when(when)} · {artifact.entity_id}")


@agent_view('tracks.inbox')
async def inbox(ctx) -> list:
    me = ctx.principal.principal_entity_id
    needs = sorted(await _needs_my_review(ctx), key=lambda row: _when(row[0].requested_at))
    mine = {review.entity_id for review, _ in needs}
    waiting = await _current(ctx, await ctx.query(REVIEW, where=AnyOf((
        AllOf((Equal('requested_by', me), Equal('decision', None))),
        AllOf((Equal('decision', 'changes_requested'), Equal('decided_by', me))),
    ))))
    waiting = sorted((row for row in waiting if row[0].entity_id not in mine), key=lambda row: _when(row[0].requested_at))
    week_ago = datetime.now(timezone.utc) - timedelta(days=7)
    decided = []
    for review in await ctx.query(REVIEW, where=Range('decided_at', gte=week_ago.isoformat())):
        artifact = await ctx.get(review.parent_id)
        if artifact is not None:
            decided.append((review, artifact))
    decided.sort(key=lambda row: _when(row[0].decided_at), reverse=True)
    more = ctx.more

    parts = [f"## Needs my review ({len(needs)})"]
    for review, artifact in needs:
        parts.append(await _review_row(ctx, review, artifact, f"requested by {await _who(ctx, review.requested_by)}", review.requested_at))
    if not needs:
        parts.append("Nothing is waiting for your decision.")
    else:
        parts.append("Open an artifact by its id to read what it links to and call `decide_review` there.")
    parts.append(f"## Waiting on others ({len(waiting)})")
    for review, artifact in waiting:
        if _decision(review):
            who = f"you requested changes; waiting on {await _who(ctx, review.requested_by)}"
        else:
            who = f"waiting on {await _who(ctx, review.reviewer)}"
        parts.append(await _review_row(ctx, review, artifact, who, review.decided_at or review.requested_at))
    if not waiting:
        parts.append("Nothing of yours is waiting on someone else.")
    parts.append(f"## Recently decided ({len(decided)})")
    for review, artifact in decided:
        verdict = 'approved' if _decision(review) == 'approved' else 'changes requested'
        parts.append(await _review_row(ctx, review, artifact, f"{verdict} by {await _who(ctx, review.decided_by)}", review.decided_at))
    if not decided:
        parts.append("No decision in the last seven days.")
    if more:
        parts.append("There are more reviews than are listed; narrow with `find` tracks.Review by `reviewer` or `requested_by`.")
    return ['\n'.join(part for part in parts[i:j]) for i, j in _sections(parts)]


def _sections(parts: list) -> list:
    """Index ranges of `parts`, one per `## ` heading, so each section renders as one block."""
    starts = [i for i, part in enumerate(parts) if part.startswith('## ')] + [len(parts)]
    return list(zip(starts, starts[1:]))


# --- project ------------------------------------------------------------

async def project_tools(ctx, project) -> list:
    bound = lambda strategy, name: strategy_tool(strategy, name=name, bind=project.entity_id)
    return [
        bound('CreateWorkItem', 'create_work_item'), bound('CreateBoard', 'create_board'),
        bound('UpdateProject', 'update_project'), bound('CreateWorkItemType', 'create_work_item_type'),
        bound('CreateArtifactType', 'create_artifact_type'), bound('CreateStatus', 'create_status'),
    ]


def _type_line(entity, built_in: bool) -> str:
    fields = ', '.join(f"{f['name']} ({f['label']})" for f in (getattr(entity, 'custom_fields', None) or []))
    level = f" · level {entity.level}" if hasattr(entity, 'level') else ''
    return (f"- `{entity.slug}` · {entity.name}{level}{' · fields: ' + fields if fields else ''}"
            f"{'' if built_in else ' · custom · ' + entity.entity_id}")


@agent_view('tracks.project', default_for=[PROJECT], tools=project_tools)
async def project(ctx, p) -> list:
    types = await _vocabulary(ctx, p.entity_id, WORK_ITEM_TYPE)
    artifact_types = await _vocabulary(ctx, p.entity_id, ARTIFACT_TYPE)
    statuses = await _vocabulary(ctx, p.entity_id, STATUS)
    boards = await ctx.children(p, BOARD, limit=100)
    items = await ctx.query(WORK_ITEM, where=ContainsValue('ancestor_ids', p.entity_id))
    more_items = ctx.more
    under = {}
    for item in items:
        under.setdefault(item.parent_id, []).append(item)

    def count_under(item) -> int:
        return sum(1 + count_under(child) for child in under.get(item.entity_id, []))

    outline = []
    for top in _in_order(under.get(p.entity_id, [])):
        outline.append(f"- [{top.type}] {top.title} · {top.status} · {top.entity_id}")
        for child in _in_order(under.get(top.entity_id, [])):
            deeper = count_under(child)
            outline.append(f"  - [{child.type}] {child.title} · {child.status} · {child.entity_id}"
                           f"{f' · {deeper} more under it' if deeper else ''}")

    artifacts = await ctx.query(ARTIFACT, where=ContainsValue('ancestor_ids', p.entity_id))
    counts = {'draft': 0, 'in_review': 0, 'approved': 0}
    for artifact in artifacts:
        counts[_review_status(await _latest(ctx, artifact))] += 1

    return [
        f"Project: {p.name}",
        p.description or "No description yet; set one with `update_project`.",
        "## Work item types",
        '\n'.join(_type_line(e, b) for e, b in types),
        "## Artifact types",
        '\n'.join(_type_line(e, b) for e, b in artifact_types),
        "## Statuses",
        '\n'.join(_type_line(e, b) for e, b in statuses),
        SLUG_HINT,
        f"## Boards ({len(boards)})",
        *([ctx.place(b.entity_id) for b in boards] or ["None yet. Create one with `create_board`."]),
        f"## Work items ({len(items)})",
        '\n'.join(outline) or "None yet. Create one with `create_work_item`.",
        *(["Only the first of this project's work items are listed; open an item to see what is under it."] if more_items else []),
        f"## Artifacts ({len(artifacts)})",
        f"{counts['draft']} draft · {counts['in_review']} in review · {counts['approved']} approved",
    ]


# --- board --------------------------------------------------------------

async def board_tools(ctx, board) -> list:
    return [strategy_tool('UpdateBoard', name='update_board', bind=board.entity_id),
            strategy_tool('DeleteEntity', name='delete', bind=board.entity_id)]


@agent_view('tracks.board', default_for=[BOARD], tools=board_tools)
async def board(ctx, b) -> list:
    project_id = b.parent_id
    names = await _names(ctx, project_id, STATUS)
    type_names = await _names(ctx, project_id, WORK_ITEM_TYPE)
    clauses = [ContainsValue('ancestor_ids', project_id)]
    if b.types:
        clauses.append(InValues('type', list(b.types)))
    items = await ctx.query(WORK_ITEM, where=AllOf(tuple(clauses)) if len(clauses) > 1 else clauses[0])
    more = ctx.more
    parent = await ctx.get(project_id)
    parts = [
        f"Board: {b.name}",
        f"In: {_ref(parent) if parent else 'a project you cannot open'}",
        "Shows: " + (', '.join(type_names.get(slug, slug) for slug in b.types) if b.types else 'every work item type'),
    ]
    for slug in b.statuses:
        if slug not in names:
            continue
        cards = _in_order(item for item in items if item.status == slug)
        parts.append(f"## {names[slug]} (`{slug}`, {len(cards)})\n" + (
            '\n'.join(f"- [{card.type}] {card.title} · {card.entity_id}" for card in cards) or "No cards."))
    left_out = [(slug, sum(1 for item in items if item.status == slug)) for slug in names if slug not in b.statuses]
    if left_out:
        parts.append("## Not on this board\n" + '\n'.join(
            f"- {names[slug]} (`{slug}`): {count} work item{'' if count == 1 else 's'}" for slug, count in left_out))
    parts.append("To move a card to another column, open the work item and call `update_work_item` with `status`.")
    if more:
        parts.append("This project has more work items than are listed; narrow with `find` tracks.WorkItem by `status`.")
    return parts


# --- work item ----------------------------------------------------------

async def work_item_tools(ctx, item) -> list:
    bound = lambda strategy, name, **kw: strategy_tool(strategy, name=name, bind=item.entity_id, **kw)
    return [
        bound('UpdateWorkItem', 'update_work_item'),
        bound('CreateWorkItem', 'create_work_item', description='Creates a work item inside this one'),
        bound('AttachArtifact', 'attach_artifact'),
        bound('AddComment', 'comment', description='Starts a thread on this work item'),
        bound('MoveWorkItem', 'move'),
        bound('DeleteEntity', 'delete'),
    ]


@agent_view('tracks.work_item', default_for=[WORK_ITEM], tools=work_item_tools)
async def work_item(ctx, item) -> list:
    path = await _path(ctx, item)
    project = next((e for e in path if e.entity_type_id == PROJECT), None)
    project_id = project.entity_id if project else None
    types = {e.slug: e for e, _ in await _vocabulary(ctx, project_id, WORK_ITEM_TYPE)}
    statuses = await _names(ctx, project_id, STATUS)
    item_type = types.get(item.type)
    children = await ctx.children(item, WORK_ITEM, limit=200)
    artifacts = await ctx.children(item, ARTIFACT, limit=100)

    labels = {f['name']: f['label'] for f in (item_type.custom_fields if item_type else [])}
    fields = [f"- {labels.get(name, name)} (`{name}`): {value}" for name, value in (item.fields or {}).items()]
    missing = [f"- {label} (`{name}`): not set" for name, label in labels.items() if name not in (item.fields or {})]

    references = []
    for reference in item.refs or []:
        target = await ctx.get(reference)
        references.append(ctx.place(reference) if target is not None
                          else f"- {reference}: not available (deleted, or you cannot read it)")

    artifact_lines = []
    for artifact in artifacts:
        status = REVIEW_LABELS[_review_status(await _latest(ctx, artifact))]
        artifact_lines.append(f"- [{artifact.type}] {artifact.title} · {status} · {artifact.entity_id}")

    type_text = f"{item_type.name} (`{item.type}`)" if item_type else f"`{item.type}` (not a type in this project; set one with `update_work_item`)"
    status_text = (f"{statuses[item.status]} (`{item.status}`)" if item.status in statuses
                   else f"`{item.status}` (not a status in this project; set one with `update_work_item`)")
    return [
        f"Work item: {item.title}",
        f"Type: {type_text} · Status: {status_text} · Assigned to: {await _who(ctx, item.assignee)}",
        "In: " + (' › '.join(_ref(e) for e in path) or 'a place you cannot open'),
        f"Version {item.version}: pass it as `base_version` when you replace the description.",
        "## Description",
        ctx.part('description', item.description) if item.description else "_None yet._",
        *(["## Fields", '\n'.join(fields + missing)] if fields or missing else []),
        f"## Child items ({len(children)})",
        '\n'.join(f"- [{child.type}] {child.title} · {child.status} · {child.entity_id}" for child in children)
        or "None. Create one with `create_work_item`.",
        f"## Artifacts ({len(artifacts)})",
        '\n'.join(artifact_lines) or "None. Attach one with `attach_artifact`.",
        *(["## References", *references] if references else []),
        *await _threads(ctx, item),
    ]


# --- artifact -----------------------------------------------------------

async def artifact_tools(ctx, artifact) -> list:
    bound = lambda strategy, name, **kw: strategy_tool(strategy, name=name, bind=artifact.entity_id, **kw)
    tools = [
        bound('RequestReview', 'request_review'),
        bound('UpdateArtifact', 'update_artifact'),
        bound('AddComment', 'comment', description='Starts a thread on this artifact'),
        bound('ReparentChild', 'move', description='Moves this artifact to another work item'),
        bound('DeleteEntity', 'delete'),
    ]
    review = await _open_review(ctx, artifact)
    if review is not None:
        # The person a review asks decides it with the strategy that needs only Read, so a viewer asked to
        # review can answer; anyone else decides with the one that needs Write.
        asked = review.reviewer == ctx.principal.principal_entity_id
        tools.insert(1, strategy_tool('DecideAsReviewer' if asked else 'DecideReview', name='decide_review',
                                      bind=review.entity_id))
    return tools


def _is_entity_id(link: str) -> bool:
    return link.startswith('gc://')


@agent_view('tracks.artifact', default_for=[ARTIFACT], tools=artifact_tools)
async def artifact(ctx, a) -> list:
    path = await _path(ctx, a)
    project = next((e for e in path if e.entity_type_id == PROJECT), None)
    type_names = await _names(ctx, project.entity_id if project else None, ARTIFACT_TYPE)
    latest = await _latest(ctx, a)
    reviews = _in_order(await ctx.children(a, REVIEW, limit=200))[::-1]

    rounds = []
    for review in reviews:
        asked = f"{await _who(ctx, review.requested_by)} asked {await _who(ctx, review.reviewer)} ({_when(review.requested_at)})"
        if not _decision(review):
            current = review.entity_id == a.latest_review
            rounds.append(f"- {asked}: {'open' if current else 'superseded'}" + (f" · review version {review.version}" if current else ''))
        else:
            verdict = 'approved' if _decision(review) == 'approved' else 'changes requested'
            rounds.append(f"- {asked}: {verdict} by {await _who(ctx, review.decided_by)} ({_when(review.decided_at)})"
                          + (f"\n  Note: {review.note}" if review.note else ''))

    links = []
    for number, link in enumerate(a.links, start=1):
        if not _is_entity_id(link):
            links.append(f"{number}. {link}")
            continue
        target = await ctx.get(link)
        if target is None:
            links.append(f"{number}. {link}: not available here (deleted, on another deployment, or you cannot read it); open it yourself")
        elif target.entity_type_id == ARTIFACT:
            links.append(f"{number}. {_ref(target)}: another artifact; open it to read it")
        else:
            links.append(ctx.place(link, full=True))

    return [
        f"Artifact: {a.title}",
        f"Type: {type_names.get(a.type, a.type)} (`{a.type}`) · Review status: {REVIEW_LABELS[_review_status(latest)]}",
        "On: " + (' › '.join(_ref(e) for e in path) or 'a work item you cannot open'),
        f"## Reviews ({len(reviews)})",
        '\n'.join(rounds) or "None yet. Ask for one with `request_review`.",
        f"## Links ({len(a.links)})",
        *links,
        *await _threads(ctx, a),
    ]


# --- types and statuses -------------------------------------------------

async def _built_in(ctx, entity) -> bool:
    parent = await ctx.get(entity.parent_id) if entity.parent_id else None
    return parent is None or parent.entity_type_id != PROJECT


async def type_tools(ctx, entity) -> list:
    if await _built_in(ctx, entity):
        return []
    update = 'UpdateWorkItemType' if entity.entity_type_id == WORK_ITEM_TYPE else 'UpdateArtifactType'
    name = 'update_work_item_type' if entity.entity_type_id == WORK_ITEM_TYPE else 'update_artifact_type'
    return [strategy_tool(update, name=name, bind=entity.entity_id),
            strategy_tool('DeleteType', name='delete_type', bind=entity.entity_id)]


async def _kind_header(ctx, entity, kind: str) -> list:
    built_in = await _built_in(ctx, entity)
    parent = None if built_in else await ctx.get(entity.parent_id)
    return [
        f"{kind}: {entity.name}",
        f"Slug: `{entity.slug}` (never changes)",
        "Built in: the same in every project, and changed only by a release of Tracks." if built_in
        else f"Custom, in: {_ref(parent)}",
    ]


@agent_view('tracks.type', default_for=[WORK_ITEM_TYPE, ARTIFACT_TYPE], tools=type_tools)
async def type_view(ctx, entity) -> list:
    if entity.entity_type_id == ARTIFACT_TYPE:
        return [*await _kind_header(ctx, entity, 'Artifact type'), f"Icon: {entity.icon or 'none'}"]
    color = getattr(entity.color, 'value', entity.color)
    fields = '\n'.join(f"- `{f['name']}`: {f['label']}" for f in entity.custom_fields or [])
    return [
        *await _kind_header(ctx, entity, 'Work item type'),
        f"Level: {entity.level} · Icon: {entity.icon or 'none'} · Colour: {color}",
        "## Custom fields",
        fields or "None.",
    ]


async def status_tools(ctx, entity) -> list:
    if await _built_in(ctx, entity):
        return []
    return [strategy_tool('UpdateStatus', name='update_status', bind=entity.entity_id),
            strategy_tool('DeleteStatus', name='delete_status', bind=entity.entity_id)]


@agent_view('tracks.status', default_for=[STATUS], tools=status_tools)
async def status_view(ctx, entity) -> list:
    return await _kind_header(ctx, entity, 'Status')


# --- thread -------------------------------------------------------------

async def thread_tools(ctx, comment) -> list:
    return [
        strategy_tool('AddComment', name='reply', bind=comment.entity_id, description='Replies in this thread'),
        strategy_tool('EditComment', name='update_comment', bind=comment.entity_id),
        strategy_tool('DeleteEntity', name='delete', bind=comment.entity_id),
    ]


@agent_view('tracks.thread', default_for=[COMMENT], tools=thread_tools)
async def thread(ctx, comment) -> list:
    parent = await ctx.get(comment.parent_id)
    head = parent if parent is not None and parent.entity_type_id == COMMENT else comment
    subject = parent if head is comment else await ctx.get(head.parent_id)
    replies = await ctx.children(head, COMMENT, limit=200)
    state = 'resolved' if head.resolved else 'open'
    edited = lambda c: ' (edited)' if c.edited else ''
    return [
        f"Thread ({state}) on {_ref(subject) if subject else 'something you cannot open'}",
        f"{await _who(ctx, head.owner)} ({_when(head.posted_at)}){edited(head)}: {head.body} · {head.entity_id}",
        '\n'.join([f"- {await _who(ctx, r.owner)} ({_when(r.posted_at)}){edited(r)}: {r.body} · {r.entity_id}" for r in replies])
        or "No replies yet.",
    ]
