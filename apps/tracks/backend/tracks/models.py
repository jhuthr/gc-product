"""Storage for Tracks' typed fields (TRACKS_TDD.md, Appendix B)."""
from django.db import models

from graphcore.public.persistence.django import EntityModel

from tracks.entities import Decision, TypeColor


def choices(enum):
    return [(member.value, member.value) for member in enum]


class ProjectModel(EntityModel):
    name = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)


class BuiltinSetModel(EntityModel):
    name = models.CharField(max_length=255)


class WorkItemTypeModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)
    icon = models.CharField(max_length=64, default='', blank=True)
    color = models.CharField(max_length=16, default='none', choices=choices(TypeColor))
    level = models.PositiveSmallIntegerField(default=3)
    custom_fields = models.JSONField(default=list)


class ArtifactTypeModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)
    icon = models.CharField(max_length=64, default='', blank=True)


class StatusModel(EntityModel):
    slug = models.CharField(max_length=32, db_index=True)
    name = models.CharField(max_length=255)


class WorkItemModel(EntityModel):
    title = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)
    type = models.CharField(max_length=32, db_index=True)
    status = models.CharField(max_length=32, db_index=True)
    assignee = models.CharField(max_length=255, null=True, db_index=True)
    fields = models.JSONField(default=dict)
    refs = models.JSONField(default=list)
    opened_at = models.DateTimeField(null=True)


class BoardModel(EntityModel):
    name = models.CharField(max_length=255)
    types = models.JSONField(default=list)
    statuses = models.JSONField(default=list)


class ArtifactModel(EntityModel):
    title = models.CharField(max_length=255)
    type = models.CharField(max_length=32, db_index=True)
    links = models.JSONField(default=list)
    latest_review = models.CharField(max_length=255, null=True)
    attached_at = models.DateTimeField(null=True)


class ReviewModel(EntityModel):
    reviewer = models.CharField(max_length=255, db_index=True)
    requested_by = models.CharField(max_length=255, db_index=True)
    requested_at = models.DateTimeField(null=True)
    decision = models.CharField(max_length=24, null=True, db_index=True, choices=choices(Decision))
    decided_by = models.CharField(max_length=255, null=True, db_index=True)
    decided_at = models.DateTimeField(null=True, db_index=True)
    note = models.TextField(default='', blank=True)


class TracksCommentModel(EntityModel):
    body = models.TextField()
    resolved = models.BooleanField(null=True, db_index=True)
    resolved_by = models.CharField(max_length=255, null=True)
    edited = models.BooleanField(default=False)
    posted_at = models.DateTimeField(null=True)
