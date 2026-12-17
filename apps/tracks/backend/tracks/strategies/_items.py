"""What the strategies on work items share: putting an item in a stage, moving it on, finishing it, and its
place in the project's order (TRACKS_TDD.md, Starting, Stages, Placement)."""
from typing import Optional

from graphcore.public.persistence import AllOf, ContainsValue, Equal

from tracks.entities import ArtifactForm, StageKind, Stage, StageRun, WorkItem, WorkItemType
from tracks.strategies._common import TracksStrategy, now, type_filter, types_of
from tracks.strategies.agents import AgentHandOff


def progress(item: WorkItem) -> dict:
    """What a strategy that moves an item returns."""
    return {'stage': item.stage, 'run_id': item.run, 'done': item.done_at is not None}


class ItemStrategy(AgentHandOff, TracksStrategy):
    """A strategy on a work item. Each saves the runs and other items it touches first and leaves the target
    for the runner, so the target's version check covers the whole change."""

    async def begin(self, item: WorkItem, stage: Stage, note: str = '') -> None:
        """Puts `item` in `stage`, with a new run: one more attempt than the stage has had on this item.
        `note` is what a review asked to change, when that is why the item is back."""
        earlier = await self.session.list_all(type_filter(StageRun, parent_id=item.entity_id, where=Equal('stage', stage['id'])))
        run = self.session.create(StageRun)
        run.stage, run.stage_name, run.kind = stage['id'], stage['name'], StageKind(stage['kind'])
        run.attempt, run.note = len(earlier) + 1, note
        run.doer = item.doer_of(stage)
        if stage['kind'] == StageKind.WORK and stage.get('hands_over'):
            artifact = (await self.session.get(item.parent_id)).artifact(stage['hands_over'])
            if artifact is not None:
                run.hands_over, run.hands_over_name = artifact['id'], artifact['name']
                run.form, run.entity_type = ArtifactForm(artifact['form']), artifact.get('entity_type')
        run.started_at = now()
        run.set_parent(item.entity_id)
        run = await self.save_entity(run)
        item.stage, item.run = stage['id'], run.entity_id

    async def start_if_ready(self, item: WorkItem, kind: WorkItemType, finishing: Optional[str] = None) -> bool:
        """Starts `item` when its own rule says so: it has not started, its type has stages, it sits in the
        horizon its `start_in` names, nothing it waits for is open, and its `not_before` has passed.
        `finishing` names an item being marked done by this request, which still reads as open."""
        if item.stage is not None or item.done_at is not None or not kind.stages:
            return False
        if item.start_in is None or item.horizon != item.start_in:
            return False
        if item.not_before is not None and item.not_before > now():
            return False
        if await self._open_blockers(item, finishing):
            return False
        await self.begin(item, kind.stages[0])
        return True

    async def _open_blockers(self, item: WorkItem, finishing: Optional[str]) -> list:
        waited = [other_id for other_id in item.waits_for if other_id != finishing]
        if not waited:
            return []
        return [other for other in (await self.session.get_many(waited)).values()
                if isinstance(other, WorkItem) and other.done_at is None]

    async def advance(self, item: WorkItem, kind: WorkItemType) -> None:
        """Moves `item` past the stage it is in: into the next one, or to done after the last."""
        following = kind.stage_after(item.stage)
        if following is not None:
            await self.begin(item, following)
        else:
            item.stage = item.run = None
            await self.finish(item)

    async def finish(self, item: WorkItem) -> None:
        """Marks `item` done, then starts whatever was waiting only for it."""
        item.done_at = now()
        kinds = await types_of(self.session, item.parent_id)
        # Found by what they wait for, so finishing reads only the items it may start.
        waiting = await self.session.list_all(type_filter(WorkItem, parent_id=item.parent_id, where=AllOf((
            ContainsValue('waits_for', item.entity_id), Equal('stage', None), Equal('done_at', None)))))
        for other in waiting:
            if other.type in kinds and await self.start_if_ready(other, kinds[other.type], finishing=item.entity_id):
                other = await self.save_entity(other)
                await self.after_entering(other, kinds[other.type], 'start')

    async def order(self, item: WorkItem, before: Optional[str], after: Optional[str]) -> None:
        """Gives `item` a place in the project's one order: just above `before`, just below `after`, or last.
        Only open work items are read, so someone who cannot see the project's other children (another
        person's grant) can still order the board, and the cost does not grow with what is done; the board
        shows done items by when they were done. The place is a midpoint between its neighbours; when two
        neighbours have run out of room between them, every item after is spaced out again."""
        open_items = await self.session.list_all(type_filter(WorkItem, parent_id=item.parent_id, where=Equal('done_at', None)))
        others = sorted((other for other in open_items if other.entity_id != item.entity_id),
                        key=lambda other: (other.sibling_position, other.entity_id))
        ids = [other.entity_id for other in others]
        at = ids.index(before) if before else ids.index(after) + 1 if after else len(others)
        left = others[at - 1].sibling_position if at > 0 else None
        right = others[at].sibling_position if at < len(others) else None
        if left is None and right is None:
            return
        # No room is left when the midpoint is no longer strictly between the two: at the size of these
        # numbers a float cannot tell places closer than about 2e-7 apart, long before the gap reaches zero.
        if left is not None and right is not None and not left < (left + right) / 2.0 < right:
            for index, other in enumerate(others[at:], start=1):
                other.sibling_position = left + index + 1
                await self.save_entity(other)
            item.sibling_position = left + 1
        else:
            item.sibling_position = right - 1.0 if left is None else left + 1.0 if right is None else (left + right) / 2.0
