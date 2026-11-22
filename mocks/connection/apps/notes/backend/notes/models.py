from django.db import models

from graphcore.public.persistence.django import EntityModel


class NoteModel(EntityModel):
    title = models.CharField(max_length=255, default='', blank=True)
    body = models.TextField(default='', blank=True)
