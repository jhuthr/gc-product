"""Item numbers (TRACKS_TDD.md, Item numbers). A project's counter is a row of its own, not a field of the
project, so creating a work item never writes the project: two people adding items at once do not conflict
on it, and the project is not sent again to everyone watching it."""
from asgiref.sync import sync_to_async
from django.db import transaction

from tracks.models import ItemCounter, ItemNumber


def _take(project_id: str, item_id: str) -> int:
    with transaction.atomic():
        given = ItemNumber.objects.filter(item_id=item_id).first()
        if given is not None:
            return given.number                   # a retried create keeps the number its first attempt took
        counter, _ = ItemCounter.objects.select_for_update().get_or_create(project_id=project_id)
        number = counter.next_number
        counter.next_number = number + 1
        counter.save(update_fields=['next_number'])
        ItemNumber.objects.create(item_id=item_id, project_id=project_id, number=number)
        return number


async def take_number(project_id: str, item_id: str) -> int:
    """The number the new item `item_id` takes in its project: one more than the last, never reused. Every
    attempt of one create gets the same number, because a session gives a request's new entity the same
    identifier on every attempt."""
    return await sync_to_async(_take)(project_id, item_id)
