from django.db import models

from graphcore.public.persistence.django import EntityModel


class WorkspaceModel(EntityModel):
    name = models.CharField(max_length=255, default='', blank=True)
    apps = models.JSONField(null=True)
    shortcuts = models.JSONField(default=list)
    focused_window_id = models.CharField(max_length=96, null=True)
    agent_mirror = models.BooleanField(default=False)


class WindowModel(EntityModel):
    backend_id = models.CharField(max_length=32, default='', blank=True)
    path = models.CharField(max_length=1024, default='/')
    title = models.CharField(max_length=255, default='', blank=True)
    x = models.FloatField(default=0.0)
    y = models.FloatField(default=0.0)
    width = models.FloatField(default=960.0)
    height = models.FloatField(default=640.0)
    z = models.IntegerField(default=0)
