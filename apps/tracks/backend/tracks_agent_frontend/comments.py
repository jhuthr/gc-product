"""A comment thread's place."""
from graphcore.agent_frontend import agent_view, strategy_tool

from tracks_agent_frontend.words import (
    COMMENT, name_of, ref, when,
)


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
        f"Thread ({state}) on {ref(subject) if subject else 'something you cannot open'}",
        f"{await name_of(ctx, head.owner)} ({when(head.posted_at)}){edited(head)}: {head.body} · {head.entity_id}",
        '\n'.join([f"- {await name_of(ctx, r.owner)} ({when(r.posted_at)}){edited(r)}: {r.body} · {r.entity_id}" for r in replies])
        or "No replies yet.",
    ]
