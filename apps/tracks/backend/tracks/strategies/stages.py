"""How far along a work item is: starting it, handing over and deciding its stages, moving it between them,
and marking it done (TRACKS_TDD.md, Starting, Stages)."""
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest
from graphcore.public.strategies import register_strategy

from tracks.entities import ArtifactForm, Decision, StageKind, WorkItem
from tracks.strategies._common import now, read_if_reachable, require_type, types_of
from tracks.strategies._items import ItemStrategy, progress
from tracks.strategies._schema import SLUG, TEXT, params

@register_strategy(WorkItem)
class StartWorkItem(ItemStrategy):
    strategy_description = (
        "Starts a work item by hand: it enters the first stage of its type, wherever it sits and whatever it "
        "waits for. A type without stages has nothing to start. With `when_ready`, it starts only if its own "
        "rule says so now (its `start_in` horizon, nothing open that it waits for, `not_before` passed) and "
        "is otherwise left as it is."
    )
    param_schema = params({"when_ready": {"type": "boolean", "description": "Start only if the item's own rule allows it now"}})

    async def apply(self) -> tuple:
        item = self.entity
        kind = await require_type(self.session, item.parent_id, item.type)
        if self.given.get('when_ready'):
            if await self.start_if_ready(item, kind):
                item = await self.after_entering(item, kind, 'start')
        else:
            if item.done_at is not None:
                raise Conflict("The item is done. Reopen it first.")
            if item.stage is not None:
                raise Conflict("The item has already started")
            if not kind.stages:
                raise InvalidRequest(f"{kind.name} has no stages, so there is nothing to start: an item of it is open, then done")
            await self.begin(item, kind.stages[0])
            item = await self.after_entering(item, kind, 'start')
        self.strategy_request.ret_val.update({'stage': item.stage, 'run_id': item.run, 'started': item.stage is not None})
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class SubmitStage(ItemStrategy):
    strategy_description = (
        "Finishes the work stage an item is in and hands over what the stage asks for, in `content`: any text "
        "for an artifact of form `text` (a link, a pull request's number, a sentence), Markdown for "
        "`document`, an entity identifier for `entity`. The item's run says which. The item then moves to "
        "the next stage, which is often a review of what was handed over, or to done after the last. It is "
        "the same whoever did the work."
    )
    param_schema = params({
        "content": {**TEXT, "description": "What is handed over; may be left out when the stage hands over nothing"},
    })

    async def apply(self) -> tuple:
        item = self.entity
        kind = await require_type(self.session, item.parent_id, item.type)
        stage = kind.stage(item.stage)
        if item.done_at is not None or stage is None:
            raise Conflict("The item is not in a stage")
        if stage['kind'] == StageKind.REVIEW:
            raise Conflict(f"{stage['name']} is a review: its owner decides it, with decide_stage")
        run = await self.get_entity(item.run)
        content = self.given.get('content') or ''
        if run.form is not None and not content.strip():
            raise InvalidRequest(f"{stage['name']} hands over {run.hands_over_name}: give it in `content`")
        if run.form == ArtifactForm.TEXT:
            content = content.strip()
        if run.form == ArtifactForm.ENTITY:
            content = content.strip()
            found = await read_if_reachable(self.session, content, item.entity_id)
            if found is None:
                raise InvalidRequest(f"{stage['name']} hands over {run.hands_over_name}: `content` is the identifier "
                                     f"of one you can see, and {content!r} is not")
            if run.entity_type and found.get_entity_type_id() != run.entity_type:
                raise InvalidRequest(f"{stage['name']} hands over {run.hands_over_name}, a {run.entity_type}; "
                                     f"{content!r} is a {found.get_entity_type_id()}")

        run.content = content
        run.submitted_at, run.submitted_by = now(), self.principal_entity_id
        await self.save_entity(run)
        await self.advance(item, kind)
        item = await self.after_entering(item, kind, 'next')
        self.strategy_request.ret_val.update(progress(item))
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class DecideStage(ItemStrategy):
    strategy_description = (
        "The owner's decision in a review stage, on what the work stage before it handed over. `approved` moves "
        "the item to the next stage, or to done after the last. `changes_requested` needs a `note` saying what "
        "should change, and moves the item back to that work stage for another attempt. Only the item's owner "
        "decides."
    )
    param_schema = params({
        "decision": {"type": "string", "enum": [d.value for d in Decision]},
        "note": {**TEXT, "maxLength": 100_000, "description": "What should change; needed with changes_requested"},
    }, required=('decision',))

    async def apply(self) -> tuple:
        given, item = self.given, self.entity
        kind = await require_type(self.session, item.parent_id, item.type)
        stage = kind.stage(item.stage)
        if item.done_at is not None or stage is None or stage['kind'] != StageKind.REVIEW:
            raise Conflict("The item is not in a review stage")
        if self.principal_entity_id != item.owned_by:
            raise Forbidden("Only the item's owner decides its reviews")
        decision, note = Decision(given['decision']), (given.get('note') or '').strip()
        if decision == Decision.CHANGES_REQUESTED and not note:
            raise InvalidRequest("Say what should change in `note`")
        back_to = kind.work_stage_before(stage['id'])
        if decision == Decision.CHANGES_REQUESTED and back_to is None:
            raise Conflict(f"{stage['name']} has no work stage before it to send the item back to")

        run = await self.get_entity(item.run)
        run.decision, run.note = decision, note
        run.decided_by, run.decided_at = self.principal_entity_id, now()
        run.submitted_by, run.submitted_at = run.decided_by, run.decided_at
        await self.save_entity(run)
        if decision == Decision.APPROVED:
            await self.advance(item, kind)
            item = await self.after_entering(item, kind, 'next')
        else:
            await self.begin(item, back_to, note=note)
            item = await self.after_entering(item, kind, 'back', note)
        self.strategy_request.ret_val.update(progress(item))
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class MoveToStage(ItemStrategy):
    strategy_description = (
        "Moves a work item to any stage of its type by hand, forwards or back: the stage begins again there, "
        "with a new run. Use it to skip a stage, or to go back to one. Nothing is handed over or decided for "
        "the stage it leaves."
    )
    param_schema = params({"stage": {**SLUG, "description": "A stage id of the item's type"}}, required=('stage',))

    async def apply(self) -> tuple:
        item = self.entity
        kind = await require_type(self.session, item.parent_id, item.type)
        stage = kind.stage(self.given['stage'])
        if stage is None:
            known = [s['id'] for s in kind.stages]
            raise InvalidRequest(f"{kind.name} has no stage {self.given['stage']!r}. It has: {', '.join(known) or 'none'}.",
                                 unknown=[self.given['stage']], known=known)
        if item.done_at is not None:
            raise Conflict("The item is done. Reopen it first.")
        if item.stage == stage['id']:
            raise Conflict(f"The item is already in {stage['name']}")
        await self.begin(item, stage)
        item = await self.after_entering(item, kind, 'moved')
        self.strategy_request.ret_val.update(progress(item))
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class CompleteWorkItem(ItemStrategy):
    strategy_description = (
        "Marks a work item done, whatever stage it is in; the stages left are skipped. Items that waited only "
        "for it start if their own rule says so."
    )
    param_schema = params({})

    async def apply(self) -> tuple:
        item = self.entity
        if item.done_at is None:
            await self.finish(item)
        self.strategy_request.ret_val.update(progress(item))
        return self.strategy_request, self.entity


@register_strategy(WorkItem)
class ReopenWorkItem(ItemStrategy):
    strategy_description = (
        "Reopens a done work item. One that was marked done part-way is back in the stage it was in; one that "
        "finished its last stage has not started."
    )
    param_schema = params({})

    async def apply(self) -> tuple:
        item = self.entity
        if item.done_at is not None:
            item.done_at = None
            kind = (await types_of(self.session, item.parent_id)).get(item.type)
            if item.stage is not None and (kind is None or kind.stage(item.stage) is None):
                item.stage = item.run = None       # its stage was removed while it was done
        self.strategy_request.ret_val.update(progress(item))
        return self.strategy_request, self.entity
