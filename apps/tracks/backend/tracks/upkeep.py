"""Tracks' upkeep. An item with `not_before` starts by itself once that moment has passed; every other
start happens inside the request that made the item ready, so this is the only one that needs a clock."""
from datetime import datetime, timezone

from graphcore.public.background import all_entities, graph_api, principal
from graphcore.public.persistence import AllOf, Equal, Range

from tracks.entities import WorkItem
from tracks.strategies import StartWorkItem


async def start_due() -> int:
    """Asks every unstarted item whose `not_before` has passed to start if its own rule allows. Returns how
    many started."""
    due = AllOf((Equal('stage', None), Equal('done_at', None), Range('not_before', lte=datetime.now(timezone.utc).isoformat())))
    started, cursor = 0, None
    while True:
        page = await all_entities('tracks', WorkItem, where=due, cursor=cursor)
        for item in page.entities:
            if item.start_in is None or item.horizon != item.start_in:
                continue
            (outcome,) = await graph_api().execute_strategies(
                principal(item.owned_by), [StartWorkItem.request_constructor(item.entity_id, when_ready=True)], wait=True)
            started += bool(outcome.status == 'succeeded' and outcome.ret_val.get('started'))
        cursor = page.next_cursor
        if cursor is None:
            return started
