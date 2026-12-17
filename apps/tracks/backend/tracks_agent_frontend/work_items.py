"""A work item's place, and one of its stage runs: where it is, whose move it is, what was handed over."""
from graphcore.agent_frontend import agent_view, strategy_tool
from graphcore.public.persistence import ContainsValue, Equal

from tracks_agent_frontend.words import (
    CONVERSATION, NOTE_SHOWN, SANDBOX, STAGE_RUN, WORK_ITEM, artifacts_of, doer_of, form_words, horizon_name, in_order, is_open, is_review, label_of, names_of, ref, stage_of, stage_words, thread_lines, types_of, value_of, waits_to_start, when, whose, work_before,
)


async def work_item_tools(ctx, item) -> list:
    """The tools that make sense for the item as it is now; the rest still run by the same name."""
    bound = lambda strategy, **kw: strategy_tool(strategy, bind=item.entity_id, **kw)
    tools = []
    if not is_open(item):
        tools.append(bound('ReopenWorkItem'))
    else:
        kind = (await types_of(ctx, item.parent_id)).get(item.type)
        if item.stage is None:
            if kind is not None and kind.stages:
                tools.append(bound('StartWorkItem'))
        elif is_review(stage_of(kind, item.stage), await ctx.get(item.run) if item.run else None):
            if item.owned_by == ctx.principal.principal_entity_id:
                tools.append(bound('DecideStage'))
        else:
            tools.append(bound('SubmitStage'))
        if kind is not None and kind.stages:
            tools.append(bound('MoveToStage'))
        if item.stage is not None and item.owned_by == ctx.principal.principal_entity_id:
            tools.append(bound('StartAgent'))
        tools.append(bound('CompleteWorkItem'))
    return [
        *tools, bound('UpdateWorkItem'), bound('PlaceWorkItem'), bound('SetLink'),
        bound('AddComment', name='comment', description='Starts a thread on this work item'),
        bound('DeleteEntity', name='delete'),
    ]


def _hand_over(run) -> str:
    """What `submit_stage` takes for a work run."""
    if run is None or not run.form:
        return "`submit_stage`; the stage hands over nothing, so `content` is optional"
    return f"`submit_stage` with the {run.hands_over_name} in `content`: {form_words(run.form, run.entity_type)}"


def _reviewed(kind, stage_id, runs: list):
    """What a review stage reviews: the work stage before it, and that stage's latest run that was handed over."""
    work = work_before(kind, stage_id)
    if work is None:
        return None, None
    return work, next((r for r in reversed(runs) if r.stage == work['id'] and r.submitted_at), None)


def _move(item, kind, run, runs: list, names: dict, blockers: list, project) -> str:
    """Whose move it is, and which tool makes it."""
    if not is_open(item):
        return f"Done {when(item.done_at)}. `reopen_work_item` opens it again."
    by_hand = "`move_to_stage` puts it in any stage by hand."
    if item.stage is None:
        if kind is None:
            return f"Its type `{item.type}` is not in this project; set one with `update_work_item`."
        if not kind.stages:
            return "Open; its type has no stages. `complete_work_item` marks it done."
        start = "`start_work_item` starts it now."
        if item.start_in is None:
            return f"Not started; it is started by hand. {start}"
        if item.horizon != item.start_in:
            return (f"Not started; it starts by itself when placed in {horizon_name(project, item.start_in)} "
                    f"(`place_work_item`). {start}")
        if blockers:
            return f"Not started; waits for {', '.join(blockers)}. {start}"
        if waits_to_start(item):
            return f"Not started; starts by itself {when(item.not_before)}. {start}"
        return f"Not started. {start}"
    stage = stage_of(kind, item.stage)
    name = stage['name'] if stage else (run.stage_name if run is not None else item.stage)
    attempt = run.attempt if run is not None else 1
    owner = names.get(item.owned_by, 'the owner')
    if is_review(stage, run):
        work, handed = _reviewed(kind, item.stage, runs)
        back = f", which sends the item back to {work['name']}" if work else ''
        if handed is not None:
            subject = f"{handed.stage_name} (attempt {handed.attempt})"
        else:
            subject = f"{work['name']}, which has handed nothing over" if work else 'the work before it'
        if owner == 'you':
            return (f"Your decision: {name} reviews {subject}. Call `decide_stage` with `approved`, or with "
                    f"`changes_requested` and a `note`{back}. {by_hand}")
        return f"Waiting for {whose(owner)} decision: {name} reviews {subject}. Only the owner calls `decide_stage`. {by_hand}"
    doer = run.doer if run is not None else doer_of(item, stage)
    what = f"{name} (attempt {attempt})"
    answering = ", answering the note under Changes asked for" if run is not None and run.note else ''
    if names.get(doer, doer) == 'you':
        return f"Your move: do {what}{answering}, then call {_hand_over(run)}. {by_hand}"
    return f"{names.get(doer, doer)}'s move: working on {what}{answering}. It is handed over with {_hand_over(run)}. {by_hand}"


def _clip(text: str, pointer: str) -> str:
    text = ' '.join(text.split())
    return text if len(text) <= NOTE_SHOWN else f"{text[:NOTE_SHOWN]}… ({pointer})"


def _run_line(run, names: dict) -> str:
    kind = 'review' if run.kind == 'review' else 'work'
    parts = [f"- {run.stage_name} · {kind} · attempt {run.attempt} · {names.get(run.doer, run.doer)}"]
    if kind == 'work' and run.note:
        parts.append(f"asked to change: {_clip(run.note, 'open the run to read it all')}")
    parts.append(f"started {when(run.started_at)}")
    decision = value_of(run.decision)
    if decision:
        verdict = 'approved' if decision == 'approved' else 'changes requested'
        parts.append(f"{verdict} by {names.get(run.decided_by, run.decided_by)} ({when(run.decided_at)})"
                     + (f": {_clip(run.note, 'open the run to read it all')}" if run.note else ''))
    elif run.submitted_at:
        if run.form in ('text', 'entity'):
            handed = f"handed over {run.hands_over_name}: {_clip(run.content, 'open the run to read it all')}"
        else:
            handed = f"handed over {run.hands_over_name}" if run.form else 'handed over'
        parts.append(f"{handed} {when(run.submitted_at)} by {names.get(run.submitted_by, run.submitted_by)}")
    return ' · '.join([*parts, run.entity_id])


def _content(ctx, run) -> list:
    """What a run handed over: a line for text and an entity, a part to read for a document."""
    if not run.content:
        return ["_Nothing._"]
    if run.form in ('text', 'entity'):
        return [f"{run.hands_over_name}: {run.content}"]
    return [ctx.part('document', run.content)]


def _stage_state(item, stage: dict, attempts: list, current, names: dict) -> str:
    """How one stage of an item's type stands, from the runs the item has had in it."""
    if is_open(item) and item.stage == stage['id']:
        attempt = f", attempt {current.attempt if current is not None else 1}"
        if is_review(stage):
            return f"waiting for {whose(names.get(item.owned_by, 'the owner'))} decision{attempt}"
        doer = current.doer if current is not None else doer_of(item, stage)
        return f"working ({names.get(doer, doer)}){attempt}"
    last = attempts[-1] if attempts else None
    if last is None:
        return 'skipped' if not is_open(item) else 'not reached'
    again = f" in {len(attempts)} attempts" if len(attempts) > 1 else ''
    if value_of(last.decision) == 'approved':
        return f"approved{again}"
    if value_of(last.decision) == 'changes_requested':
        return 'changes requested'
    return f"done{again}" if last.submitted_at else 'left unfinished'


@agent_view('tracks.work_item', default_for=[WORK_ITEM], tools=work_item_tools)
async def work_item(ctx, item) -> list:
    p = await ctx.get(item.parent_id)
    kinds = await types_of(ctx, item.parent_id)
    kind = kinds.get(item.type)
    runs = in_order(await ctx.children(item, STAGE_RUN, limit=200))
    run = next((r for r in runs if r.entity_id == item.run), None)
    parent = await ctx.get(item.parent_item) if item.parent_item else None
    under = in_order(await ctx.query(WORK_ITEM, parent_id=item.parent_id, where=Equal('parent_item', item.entity_id)))
    waits = [other for other in [await ctx.get(other_id) for other_id in item.waits_for] if other is not None]
    blocks = in_order(await ctx.query(WORK_ITEM, parent_id=item.parent_id, where=ContainsValue('waits_for', item.entity_id)))
    names = await names_of(ctx, [item.owned_by, item.agent, *[
        who for r in runs for who in (r.doer, r.submitted_by, r.decided_by)]])
    label = lambda other: label_of(p, other)
    blockers = [label(other) for other in waits if is_open(other)]
    related = lambda other: f"{label(other)} {other.title} ({'done' if not is_open(other) else 'open'}) · {other.entity_id}"

    type_text = f"{kind.name} (`{item.type}`)" if kind else f"`{item.type}`"
    facts = [
        f"Type: {type_text} · Horizon: {horizon_name(p, item.horizon)} · Owner: {names.get(item.owned_by, 'nobody')}"
        + (f" · Agent: {names[item.agent]} · {item.agent}" if item.agent else " · Agent: none")
        + (f" · Labels: {', '.join(item.labels)}" if item.labels else ''),
        f"In: {ref(p) if p else 'a project you cannot open'}"
        + (f" · Under: {related(parent)}" if parent is not None else ''),
    ]
    if under:
        facts.append(f"Items under it ({len(under)}):\n" + '\n'.join(f"- {related(other)}" for other in under))
    if waits:
        facts.append("Waits for:\n" + '\n'.join(f"- {related(other)}" for other in waits))
    if blocks:
        facts.append("Blocks:\n" + '\n'.join(f"- {related(other)}" for other in blocks))
    if kind is not None and kind.stages:
        rule = (f"starts by itself in {horizon_name(p, item.start_in)}" if item.start_in else "started by hand")
        if item.start_in and item.waits_for:
            rule += ", once what it waits for is done"
        if item.not_before:
            rule += f", not before {when(item.not_before)}"
        facts.append(f"Start rule: {rule}")
        facts.append("Agent: when one of the agent's stages begins by the owner's doing, Tracks asks the agent to do "
                     "it" if item.continue_automatically else
                     "Agent: started by hand only (`start_agent`); stages do not continue by themselves")
    facts += await _kept(ctx, item, kind)

    lifecycle = []
    artifacts = artifacts_of(p)
    in_stage = is_open(item) and item.stage is not None
    stage = stage_of(kind, item.stage) if in_stage else None
    if in_stage and run is not None and run.note and not is_review(stage, run):
        lifecycle += [f"## Changes asked for ({run.stage_name}, attempt {run.attempt})", ctx.part('note', run.note)]
    if kind is not None and kind.stages:
        stage_lines = [
            f"{number}. `{each['id']}` · {stage_words(each, artifacts)}: "
            + _stage_state(item, each, [r for r in runs if r.stage == each['id']], run, names)
            for number, each in enumerate(kind.stages, start=1)]
        lifecycle.append("## Stages\n" + '\n'.join(stage_lines))
    if runs:
        lifecycle.append(f"## Runs ({len(runs)})\n" + '\n'.join(_run_line(r, names) for r in runs))
    if in_stage and is_review(stage, run):
        # In a review: what is being reviewed, which is what the work stage before it last handed over.
        work, handed = _reviewed(kind, item.stage, runs)
        if handed is not None:
            lifecycle += [f"## Under review: {handed.stage_name}, attempt {handed.attempt}"
                          + (f" · {handed.hands_over_name}" if handed.form else ''), *_content(ctx, handed)]
        else:
            lifecycle.append("## Under review\n" + (
                f"{work['name']} has handed nothing over: the item was moved here by hand." if work
                else "Nothing: no work stage comes before this review."))
    else:
        written = next((r for r in reversed(runs) if r.content and r.form not in ('text', 'entity')), None)
        if written is not None:
            lifecycle += [f"## Document ({written.stage_name}, attempt {written.attempt})", ctx.part('document', written.content)]

    return [
        f"{label(item)} · {item.title}",
        _move(item, kind, run, runs, names, blockers, p),
        '\n'.join(facts),
        *lifecycle,
        f"## Description\nVersion {item.version}: pass it as `base_version` when you replace the description.",
        ctx.part('description', item.description) if item.description else "_None yet._",
        *await thread_lines(ctx, item),
    ]


async def _kept(ctx, item, kind=None) -> list:
    """The conversations and attachments kept inside the item, which whoever reads the item reads; and what it
    links to elsewhere, which keeps its own access."""
    lines = []
    conversations = sorted(await ctx.children(item, CONVERSATION, limit=50),
                           key=lambda c: (getattr(c, 'last_active_at', None) or 0, c.entity_id))
    if conversations:
        lines.append(f"Conversations ({len(conversations)}), the latest last:\n" + '\n'.join(
            f"- {ref(c)} · {value_of(getattr(c, 'status', 'idle'))}" for c in conversations))
    attached = await ctx.children(item, SANDBOX, limit=20)
    if attached:
        lines.append("Attached:\n" + '\n'.join(f"- Sandbox {ref(each)}" for each in attached))
    links = item.links or {}
    if links:
        tabs = {tab.get('key'): tab.get('name') for tab in ((kind.layout if kind else None) or {}).get('tabs', []) if tab['kind'] == 'linked'}
        shown = []
        for key, target in links.items():
            found = await ctx.get(target)
            what = ref(found) if found is not None else f"{target} (you cannot read it)"
            shown.append(f"- `{key}`{f' ({tabs[key]})' if tabs.get(key) else ''}: {what}")
        lines.append("Links (`set_link` changes one):\n" + '\n'.join(shown))
    return lines


@agent_view('tracks.stage_run', default_for=[STAGE_RUN])
async def stage_run(ctx, run) -> list:
    item = await ctx.get(run.parent_id)
    p = await ctx.get(item.parent_id) if item is not None else None
    names = await names_of(ctx, [run.doer, run.submitted_by, run.decided_by])
    decision = value_of(run.decision)
    review = run.kind == 'review'
    if review:
        asks = "A review: the owner's decision on what the work stage before it handed over"
    elif run.form:
        asks = f"Hands over: {run.hands_over_name} ({run.form}: {form_words(run.form, run.entity_type)})"
    else:
        asks = "Hands over: nothing"
    lines = [
        f"Run: {run.stage_name}, attempt {run.attempt} · {'review' if review else 'work'}",
        "Of: " + (f"{label_of(p, item)} {item.title} · {item.entity_id}" if item is not None else 'a work item you cannot open')
        + (" · the run its item is in now" if item is not None and item.run == run.entity_id and is_open(item) else ''),
        f"Doer: {names.get(run.doer, run.doer)} · {asks}",
    ]
    if review:
        lines.append(f"Started: {when(run.started_at)}" + ('' if decision else " · Not decided"))
    else:
        lines.append(f"Started: {when(run.started_at)}" + (
            f" · Handed over: {when(run.submitted_at)} by {names.get(run.submitted_by, run.submitted_by)}"
            if run.submitted_at else " · Not handed over"))
    if decision:
        verdict = 'approved' if decision == 'approved' else 'changes requested'
        lines.append(f"Decision: {verdict} by {names.get(run.decided_by, run.decided_by)} ({when(run.decided_at)})")
    if run.content and run.form in ('text', 'entity'):
        lines.append(f"{run.hands_over_name}: {run.content}")
    note = "## Note" if review else "## Changes asked for\nThis run began when a review sent the item back with this note."
    return [
        '\n'.join(lines),
        *([note, ctx.part('note', run.note)] if run.note else []),
        *(["## Document", ctx.part('document', run.content)] if run.content and run.form not in ('text', 'entity') else []),
        "A run is changed only through its work item: `submit_stage`, `decide_stage` and `move_to_stage` there.",
    ]
