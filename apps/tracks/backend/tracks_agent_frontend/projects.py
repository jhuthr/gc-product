"""A project's place: its types, artifacts, boards, and its open work by horizon."""
from graphcore.agent_frontend import agent_view, strategy_tool
from graphcore.public.persistence import Equal

from tracks_agent_frontend.catalog import catalog_of
from tracks_agent_frontend.words import (
    BOARD_VIEW, PROJECT, RECENT_DONE, WORK_ITEM, artifacts_of, doer_of, filter_words, for_whom, form_words, horizon_name, in_order, is_open, is_review, label_of, names_of, parse_moment, pipeline, plural, stage_of, state_words, types_of,
)


async def project_tools(ctx, project) -> list:
    bound = lambda strategy: strategy_tool(strategy, bind=project.entity_id)
    return [bound('CreateWorkItem'), bound('UpdateProject'), bound('SetHorizons'), bound('SetArtifacts'),
            bound('CreateWorkItemType'), bound('CreateBoardView')]


@agent_view('tracks.project', default_for=[PROJECT], tools=project_tools)
async def project(ctx, p) -> list:
    me = ctx.principal.principal_entity_id
    kinds = await types_of(ctx, p.entity_id)
    # By the `project` field, so the reader's own personal boards, which have no parent, are listed too:
    # the project's shared boards in their order, then the personal ones.
    boards = await ctx.query(BOARD_VIEW, limit=100, where=Equal('project', p.entity_id))
    boards = sorted(boards, key=lambda b: (b.parent_id is None, b.sibling_position, b.entity_id))
    items = in_order(await ctx.query(WORK_ITEM, parent_id=p.entity_id))
    more = ctx.more
    by_id = {item.entity_id: item for item in items}
    label = lambda item: label_of(p, item)
    still_open = [item for item in items if is_open(item)]
    done = sorted((item for item in items if not is_open(item)), key=lambda item: (parse_moment(item.done_at), item.number), reverse=True)
    names = await names_of(ctx, [who for item in still_open for who in (item.owned_by, item.agent)])

    def line(item) -> str:
        blockers = [label(by_id[other]) for other in item.waits_for if other in by_id and is_open(by_id[other])]
        parent = by_id.get(item.parent_item)
        return ' · '.join(filter(None, [
            f"- {label(item)} {item.title}", item.type, state_words(item, kinds.get(item.type), names, blockers),
            f"owner {names.get(item.owned_by, 'nobody')}", f"agent {names[item.agent]}" if item.agent else '',
            f"under {label(parent)}" if parent is not None else '', item.entity_id]))

    in_stage = [item for item in still_open if item.stage is not None]
    stage_now = lambda i: stage_of(kinds.get(i.type), i.stage)
    deciding = [label(i) for i in in_stage if is_review(stage_now(i)) and i.owned_by == me]
    working = [(i, doer_of(i, stage_now(i))) for i in in_stage if not is_review(stage_now(i))]
    doing = [label(i) for i, doer in working if doer == me]
    agents_doing = [label(i) for i, doer in working if doer != me and i.agent and i.owned_by == me]
    summary = f"{len(still_open)} open, {len(done)} done."
    if deciding:
        summary += f" Waiting for your decision: {', '.join(deciding)}."
    if doing:
        summary += f" Yours to do: {', '.join(doing)}."
    if agents_doing:
        summary += f" Your agents' to do: {', '.join(agents_doing)}."

    artifacts = artifacts_of(p)
    built_in = await catalog_of(ctx)
    type_lines = []
    for kind in kinds.values():
        start = '' if not kind.stages else (
            f" · new items start in `{kind.start_in}`" if kind.start_in else " · new items are started by hand")
        type_lines.append(f"- `{kind.slug}` · {kind.name} · {pipeline(kind, artifacts)}{start} · {kind.entity_id}")

    known = [h['id'] for h in p.horizons]
    intake = p.intake if p.intake in known else None
    waiting = [item for item in still_open if intake and item.horizon == intake]
    if waiting:
        summary += f" {plural(len(waiting), 'item')} in the intake, waiting to be placed."
    if intake:
        landing = (f"Intake: {horizon_name(p, intake)}. New items land there until someone places them in "
                   "another horizon (`place_work_item`).")
    else:
        landing = f"No intake: new items land in the last horizon, {horizon_name(p, known[-1])}." if known else ''

    board = []
    for horizon in [*p.horizons, {'id': None, 'name': 'In no horizon of this project'}]:
        here = [item for item in still_open
                if (item.horizon == horizon['id'] if horizon['id'] else item.horizon not in known)]
        if horizon['id'] is None and not here:
            continue
        if horizon['id'] is None:
            heading = f"## {horizon['name']} · {len(here)} open"
        elif horizon['id'] == intake:
            heading = (f"## Horizon: {horizon['name']} (`{horizon['id']}`) · the intake · "
                       f"{len(here)} open, waiting to be placed")
        else:
            heading = f"## Horizon: {horizon['name']} (`{horizon['id']}`) · {len(here)} open"
        board.append('\n'.join([heading, *[line(item) for item in here]]))

    older = len(done) - RECENT_DONE
    return [
        '\n'.join(filter(None, [f"Project: {p.name} · prefix {p.prefix}", p.description, summary, landing])),
        '\n'.join([
            "## Work item types", *(type_lines or ["None."]),
            "Add one with `create_work_item_type`"
            + (f", or a built-in one from the type catalog ({built_in.entity_id}) with `copy_of`." if built_in else "."),
        ]),
        f"## Artifacts ({len(artifacts)})\nWhat a work stage can hand over; `set_artifacts` replaces the list.\n"
        + ('\n'.join(f"- `{d['id']}` · {d['name']} · {d['form']}: {form_words(d['form'], d.get('entity_type'))}"
                     for d in artifacts.values()) or "None: no stage hands anything over."),
        f"## Boards ({len(boards)})\n" + ('\n'.join(
            f"- {b.name} · {for_whom(b, me)} · {filter_words(b.filter or {})} · {b.entity_id}" for b in boards)
            or "None. Add one with `create_board_view`."),
        *board,
        '\n'.join([f"## Done ({len(done)})",
                   *[f"- {label(item)} {item.title} · {item.type} · {state_words(item, None, {}, [])} · {item.entity_id}"
                     for item in done[:RECENT_DONE]],
                   *([f"{older} older; `find` tracks.WorkItem by `type` or `horizon` to read them."] if older > 0 else [])]),
        *(["This project has more work items than are listed; `find` tracks.WorkItem by `horizon` to narrow."] if more else []),
    ]
