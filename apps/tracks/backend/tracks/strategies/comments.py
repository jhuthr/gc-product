"""Comments on work items and artifacts (TRACKS_TDD.md, F.7)."""
from datetime import datetime, timezone
from typing import Optional

from graphcore.public.entities import Entity
from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import register_strategy

from tracks.entities import Artifact, Comment, WorkItem
from tracks.strategies._common import Targeted
from tracks.strategies._schema import TEXT, params, some_of

BODY = {**TEXT, "minLength": 1, "maxLength": 100_000, "description": "Markdown"}
SUBJECTS = (WorkItem, Artifact)


async def thread_of(session, comment: Comment) -> Optional[Comment]:
    """The thread `comment` belongs to: itself when its parent is a work item or an artifact."""
    parent = await session.get(comment.parent_id)
    if isinstance(parent, SUBJECTS):
        return comment
    return parent if isinstance(parent, Comment) else None


def _body(given: dict) -> str:
    if not given['body'].strip():
        raise InvalidRequest("A comment says something")
    return given['body']


@register_strategy(Entity)
class AddComment(Targeted):
    strategy_description = (
        "Comments on a work item or an artifact, starting a thread, or replies to a comment, adding to "
        "that comment's thread."
    )
    param_schema = params({"body": BODY}, required=('body',))

    async def apply(self) -> tuple:
        target = self.entity
        comment = self.session.create(Comment)
        comment.body = _body(self.given)
        comment.posted_at = datetime.now(timezone.utc)
        if isinstance(target, SUBJECTS):
            comment.resolved = False
            comment.set_parent(target.entity_id)
        elif isinstance(target, Comment):
            thread = await thread_of(self.session, target)
            if thread is None:
                raise InvalidRequest(f"{target.entity_id} is not in a thread")
            comment.set_parent(thread.entity_id)
        else:
            raise InvalidRequest("Comments go on a work item, an artifact or another comment")
        comment = await self.save_entity(comment)
        self.strategy_request.ret_val['comment_id'] = comment.entity_id
        return self.strategy_request, self.entity


@register_strategy(Comment)
class EditComment(Targeted):
    strategy_description = "Edits your own comment's text, or resolves or reopens a thread"
    param_schema = some_of({"body": BODY, "resolved": {"type": "boolean"}})

    async def apply(self) -> tuple:
        given, comment = self.given, self.entity
        if 'body' in given:
            if comment.owner != self.principal_entity_id:
                raise InvalidRequest("Only a comment's author edits it")
            body = _body(given)
            comment.edited = comment.edited or body != comment.body
            comment.body = body
        if 'resolved' in given:
            if await thread_of(self.session, comment) is not comment:
                raise InvalidRequest("Only a thread is resolved; resolve the comment that starts it")
            comment.resolved = given['resolved']
            comment.resolved_by = self.principal_entity_id if given['resolved'] else None
        return self.strategy_request, self.entity
