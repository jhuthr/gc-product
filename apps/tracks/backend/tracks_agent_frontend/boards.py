"""A board's place: who it is for and what it shows."""
from graphcore.agent_frontend import agent_view, strategy_tool

from tracks_agent_frontend.words import (
    BOARD_VIEW, filter_words, label_of, names_of, ref,
)


async def view_tools(ctx, view) -> list:
    return [strategy_tool('UpdateBoardView', bind=view.entity_id),
            strategy_tool('DeleteEntity', name='delete', bind=view.entity_id)]


@agent_view('tracks.board_view', default_for=[BOARD_VIEW], tools=view_tools)
async def board_view(ctx, view) -> list:
    p = await ctx.get(view.project or view.parent_id)
    shared = view.parent_id is not None
    view_filter = view.filter or {}
    ids = [v for part in ('owners', 'agents') for v in view_filter.get(part) or [] if v.startswith('gc://')]
    names = await names_of(ctx, ids)
    scope = await ctx.get(view_filter['scope']) if view_filter.get('scope') else None
    if scope is not None:
        names[scope.entity_id] = f"{label_of(p, scope)} {scope.title}"
    return '\n'.join([
        f"Board: {view.name}",
        f"Of: {ref(p) if p else 'a project you cannot open'}",
        "For: everyone on the project" if shared else (
            "For: you only" if view.owner == ctx.principal.principal_entity_id else "For: its creator only"),
        f"Shows: {filter_words(view_filter, names)}",
        f"Its tab {'shows' if view.show_count else 'does not show'} how many open items match.",
        "It shows its items as one list, each opening beside it." if view.shown_as == 'list' else "It shows a lane per horizon.",
        "A board only filters its project's work: open the project to read the items.",
    ])
