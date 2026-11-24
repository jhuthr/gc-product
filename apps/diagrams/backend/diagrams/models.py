from django.db import models

from graphcore.public.persistence.django import EntityModel


class DiagramModel(EntityModel):
    title = models.CharField(max_length=255, db_index=True)
    source = models.TextField()
