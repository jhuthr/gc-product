from django.db import models

from graphcore.public.persistence.django import EntityModel


class StackModel(EntityModel):
    name = models.CharField(max_length=255, db_index=True)
    description = models.TextField(default='', blank=True)


class FolderModel(EntityModel):
    name = models.CharField(max_length=255, db_index=True)


class DocumentModel(EntityModel):
    title = models.CharField(max_length=255, db_index=True)
    body = models.TextField(default='', blank=True)


class CommentModel(EntityModel):
    body = models.TextField()
    anchor = models.JSONField(null=True)
    resolved = models.BooleanField(null=True, db_index=True)
