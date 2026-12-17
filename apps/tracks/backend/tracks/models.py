"""Storage for Tracks' typed fields (TRACKS_TDD.md, Entity model)."""
from django.db import models

from graphcore.public.persistence.django import EntityModel

from tracks.entities import ArtifactForm, Decision, ShownAs, StageKind, TypeColor


def choices(enum):
    return [(member.value, member.value) for member in enum]


class ProjectModel(EntityModel):
    name = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)
    prefix = models.CharField(max_length=8, default='', blank=True)
    horizons = models.JSONField(default=list)
    intake = models.CharField(max_length=32, null=True)
    artifacts = models.JSONField(default=list)


class WorkItemTypeModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)
    description = models.TextField(default='', blank=True)
    icon = models.CharField(max_length=64, default='', blank=True)
    color = models.CharField(max_length=16, default='none', choices=choices(TypeColor))
    stages = models.JSONField(default=list)
    start_in = models.CharField(max_length=32, null=True)
    attaches = models.JSONField(default=list)
    layout = models.JSONField(default=dict)


class CatalogModel(EntityModel):
    name = models.CharField(max_length=255, default='')
    artifacts = models.JSONField(default=list)


class WorkItemModel(EntityModel):
    number = models.PositiveIntegerField(default=0, db_index=True)
    title = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)
    type = models.CharField(max_length=32, db_index=True)
    parent_item = models.CharField(max_length=255, null=True, db_index=True)
    horizon = models.CharField(max_length=32, default='', db_index=True)
    owned_by = models.CharField(max_length=255, default='', db_index=True)
    agent = models.CharField(max_length=255, null=True, db_index=True)
    labels = models.JSONField(default=list)
    waits_for = models.JSONField(default=list)
    start_in = models.CharField(max_length=32, null=True)
    not_before = models.DateTimeField(null=True, db_index=True)
    stage = models.CharField(max_length=32, null=True, db_index=True)
    run = models.CharField(max_length=255, null=True)
    continue_automatically = models.BooleanField(default=True)
    links = models.JSONField(default=dict)
    opened_at = models.DateTimeField(null=True)
    done_at = models.DateTimeField(null=True, db_index=True)


class StageRunModel(EntityModel):
    stage = models.CharField(max_length=32, default='', db_index=True)
    stage_name = models.CharField(max_length=255, default='')
    attempt = models.PositiveSmallIntegerField(default=1)
    doer = models.CharField(max_length=255, default='', blank=True)
    kind = models.CharField(max_length=16, default='work', db_index=True, choices=choices(StageKind))
    hands_over = models.CharField(max_length=32, null=True)
    hands_over_name = models.CharField(max_length=255, default='', blank=True)
    form = models.CharField(max_length=16, null=True, choices=choices(ArtifactForm))
    entity_type = models.CharField(max_length=255, null=True)
    started_at = models.DateTimeField(null=True)
    submitted_at = models.DateTimeField(null=True)
    submitted_by = models.CharField(max_length=255, null=True)
    content = models.TextField(default='', blank=True)
    decision = models.CharField(max_length=24, null=True, db_index=True, choices=choices(Decision))
    decided_by = models.CharField(max_length=255, null=True)
    decided_at = models.DateTimeField(null=True)
    note = models.TextField(default='', blank=True)


class BoardViewModel(EntityModel):
    project = models.CharField(max_length=255, null=True, db_index=True)
    name = models.CharField(max_length=255)
    filter = models.JSONField(default=dict)
    show_count = models.BooleanField(default=False)
    shown_as = models.CharField(max_length=8, default='board', choices=choices(ShownAs))


class TracksCommentModel(EntityModel):
    body = models.TextField()
    resolved = models.BooleanField(null=True, db_index=True)
    resolved_by = models.CharField(max_length=255, null=True)
    edited = models.BooleanField(default=False)
    posted_at = models.DateTimeField(null=True)


class TracksSettingsModel(EntityModel):
    person = models.CharField(max_length=255, default='', db_index=True)
    default_agent = models.CharField(max_length=255, null=True)


class ItemCounter(models.Model):
    """The number a project's next work item takes. Not an entity: only creating an item touches it, so
    creating one never writes the project (TRACKS_TDD.md, Item numbers)."""
    project_id = models.CharField(max_length=255, primary_key=True)
    next_number = models.PositiveIntegerField(default=1)


class ItemNumber(models.Model):
    """The number each work item was given, by the item's identifier, so a retried create keeps its number."""
    item_id = models.CharField(max_length=255, primary_key=True)
    project_id = models.CharField(max_length=255, db_index=True)
    number = models.PositiveIntegerField()
