"""A work item type's place: its stages and how new items start."""
from graphcore.agent_frontend import agent_view, strategy_tool

from tracks_agent_frontend.words import (
    CATALOG, WORK_ITEM_TYPE, artifacts_of, horizon_name, ref, value_of, work_before,
)


async def type_tools(ctx, kind) -> list:
    home = await ctx.get(kind.parent_id)
    if home is not None and home.entity_type_id == CATALOG:
        return []  # The catalog's types change only with the deployment.
    return [strategy_tool('UpdateWorkItemType', bind=kind.entity_id),
            strategy_tool('DeleteWorkItemType', bind=kind.entity_id)]


@agent_view('tracks.type', default_for=[WORK_ITEM_TYPE], tools=type_tools)
async def type_view(ctx, kind) -> list:
    p = await ctx.get(kind.parent_id)
    artifacts = artifacts_of(p)
    built_in = p is not None and p.entity_type_id == CATALOG

    def line(stage: dict) -> str:
        if stage.get('kind') == 'review':
            work = work_before(kind, stage['id'])
            return (f"`{stage['id']}` · {stage['name']} · review · the owner decides"
                    + (f"; changes go back to {work['name']}" if work else ''))
        handed = stage.get('hands_over')
        name = f"{artifacts[handed]['name']} (`{handed}`)" if handed in artifacts else f"`{handed}`" if handed else 'nothing'
        return f"`{stage['id']}` · {stage['name']} · work · doer: {stage.get('doer') or 'agent'} · hands over: {name}"

    stages = '\n'.join(f"{number}. {line(stage)}" for number, stage in enumerate(kind.stages, start=1))
    return [
        '\n'.join([
            f"Work item type: {kind.name}",
            f"Slug: `{kind.slug}` (never changes) · Icon: {kind.icon or 'none'} · Colour: {value_of(kind.color)}",
            *([kind.description] if kind.description else []),
            f"In: {ref(p) if p else 'a project you cannot open'}",
            *(["A built-in type. Add a copy to a project with `create_work_item_type` and `copy_of` "
               f"{kind.entity_id} at the project's place."] if built_in else []),
            *(["New items: " + (f"start by themselves in {horizon_name(p, kind.start_in)}" if kind.start_in
                                else "are started by hand")] if kind.stages else []),
        ]),
        f"## Stages ({len(kind.stages)})\n" + (stages or "None: an item of this type is open, then done."),
        *(["A work stage hands over one of the project's artifacts, by its id; the project's place lists them."]
          if kind.stages else []),
    ]
