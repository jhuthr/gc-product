"""The type catalog's place: the built-in work item types, which a project adds copies of."""
from graphcore.agent_frontend import agent_view

from tracks_agent_frontend.words import CATALOG, WORK_ITEM_TYPE, artifacts_of, in_order, pipeline


async def catalog_of(ctx):
    """The type catalog, which everyone can read; None before the deployment has migrated."""
    found = await ctx.query(CATALOG, limit=1)
    return found[0] if found else None


@agent_view('tracks.catalog', default_for=[CATALOG])
async def catalog(ctx, root) -> list:
    kinds = in_order(await ctx.query(WORK_ITEM_TYPE, parent_id=root.entity_id))
    artifacts = artifacts_of(root)
    return [
        '\n'.join([
            "Type catalog: the built-in work item types.",
            "A new project starts with a copy of each. To add one to a project that lacks it, or a second copy, "
            "call `create_work_item_type` at the project's place with `copy_of` set to the type's id here. The "
            "copy is the project's own: it brings the artifacts its stages hand over, and changing it there "
            "never changes the catalog.",
        ]),
        f"## Types ({len(kinds)})\n" + '\n'.join(
            f"- `{kind.slug}` · {kind.name} · {kind.description} · {pipeline(kind, artifacts)} · {kind.entity_id}"
            for kind in kinds),
    ]
