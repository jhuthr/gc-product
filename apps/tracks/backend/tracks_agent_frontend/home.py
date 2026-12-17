"""Tracks' home: what waits on the reader across their projects, and the projects."""
from graphcore.agent_frontend import agent_view, strategy_tool
from graphcore.public.persistence import AllOf, AnyOf, Equal, Range

from tracks_agent_frontend.words import (
    ABOUT, PROJECT, WORK_ITEM, label_of, name_of,
)


async def home_tools(ctx, entity=None) -> list:
    return [strategy_tool('CreateProject', takes_target=False, name='create_project',
                          description='Creates a personal project, owned by you')]


@agent_view('tracks.home', tools=home_tools)
async def home(ctx) -> list:
    me = ctx.principal.principal_entity_id
    projects = await ctx.query(PROJECT, limit=200)
    more = ctx.more
    by_id = {p.entity_id: p for p in projects}
    # Every open item in a stage that the reader owns or is the agent of. A review is its owner's to decide.
    # Work falls to the reader when they are its doer, or when it is an agent's on an item they own: whoever
    # runs that agent signs in as its owner.
    deciding, doing = [], []
    in_stage = await ctx.query(WORK_ITEM, limit=200, where=AllOf((
        Range('stage', gte='0'), Equal('done_at', None), AnyOf((Equal('owned_by', me), Equal('agent', me))))))
    more_in_stage = ctx.more
    for item in in_stage:
        run = await ctx.get(item.run) if item.run else None
        if run is None:
            continue
        if run.kind == 'review':
            if item.owned_by == me:
                deciding.append((item, run))
        elif run.doer == me or (item.agent and item.owned_by == me):
            doing.append((item, run))

    async def line(item, state: str) -> str:
        project = by_id.get(item.parent_id) or await ctx.get(item.parent_id)
        return (f"- {label_of(project, item)} {item.title} · {state} · in {project.name if project else 'a project you cannot open'}"
                f" · {item.entity_id}")

    by_label = lambda item: (getattr(by_id.get(item.parent_id), 'name', '').lower(), item.parent_id, item.number)
    doing.sort(key=lambda row: by_label(row[0]))
    deciding.sort(key=lambda row: by_label(row[0]))
    waiting = [await line(item, run.stage_name) for item, run in deciding]
    todo = [await line(item, f"{run.stage_name} · {'revising' if run.note else 'working'}"
                             f"{f', attempt {run.attempt}' if run.attempt > 1 else ''} · "
                             + ('doer you' if run.doer == me else f"doer your agent {await name_of(ctx, run.doer)}"))
            for item, run in doing]
    return [
        ABOUT,
        '\n'.join([f"## Waiting for your decision ({len(waiting)})", *waiting,
                   *(["Open one and call `decide_stage`."] if waiting else [])]),
        '\n'.join([f"## Yours to do ({len(todo)})", *todo,
                   *(["Open one and call `submit_stage` with `content`."] if todo else []),
                   *(["There are more than are listed."] if more_in_stage else [])]),
        f"## Projects ({len(projects)})",
        *([ctx.place(p.entity_id) for p in sorted(projects, key=lambda p: (p.name.lower(), p.entity_id))]
          or ["None yet. Create one with `create_project`."]),
        *(["There are more projects than are listed; `find` tracks.Project to see them all."] if more else []),
    ]
