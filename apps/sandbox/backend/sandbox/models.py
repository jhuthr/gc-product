from django.db import models

from graphcore.public.persistence.django import EntityModel

from sandbox.entities.sandbox import DelegationState, DesiredState, ObservedStatus, ProviderName


def _choices(enum) -> list:
    return [(member.value, member.value) for member in enum]


class SandboxModel(EntityModel):
    name = models.CharField(max_length=255, default='', blank=True)
    image = models.CharField(max_length=64, null=True)
    size = models.CharField(max_length=64, null=True)
    provider = models.CharField(max_length=32, null=True, choices=_choices(ProviderName), db_index=True)
    ports = models.JSONField(default=list)
    stop_after = models.IntegerField(default=10)
    keep_saved_for = models.IntegerField(default=14)
    desired_state = models.CharField(
        max_length=16, default=DesiredState.RUNNING.value, choices=_choices(DesiredState), db_index=True,
    )
    started_at = models.DateTimeField(null=True)
    last_active_at = models.DateTimeField(null=True)
    observed_status = models.CharField(max_length=16, null=True, choices=_choices(ObservedStatus), db_index=True)
    saved_at = models.DateTimeField(null=True)
    error = models.TextField(null=True)
    environment = models.CharField(max_length=96, null=True, db_index=True)
    setup_run = models.CharField(max_length=96, null=True)


class RunModel(EntityModel):
    command = models.TextField(default='', blank=True)
    cwd = models.CharField(max_length=1024, null=True)
    hold = models.BooleanField(default=False)
    request_id = models.CharField(max_length=128, null=True)
    sandbox_id = models.CharField(max_length=96, null=True, db_index=True)
    started_at = models.DateTimeField(null=True)
    exit_code = models.IntegerField(null=True)
    ended_at = models.DateTimeField(null=True, db_index=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['sandbox_id', 'request_id'], name='sandbox_one_run_per_request'),
        ]


class SecretModel(EntityModel):
    name = models.CharField(max_length=128, default='')
    provider = models.CharField(max_length=32, null=True, choices=_choices(ProviderName))
    hosts = models.JSONField(default=list)
    holder = models.CharField(max_length=96, null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=['holder', 'provider', 'name'], name='sandbox_one_secret_per_name_owner_provider',
            ),
        ]


class EnvironmentModel(EntityModel):
    name = models.CharField(max_length=255, default='', blank=True)
    setup = models.TextField(default='', blank=True)
    image = models.CharField(max_length=64, null=True)
    size = models.CharField(max_length=64, null=True)
    ports = models.JSONField(default=list)
    stop_after = models.IntegerField(null=True)
    keep_saved_for = models.IntegerField(null=True)


class DelegationModel(EntityModel):
    harness = models.CharField(max_length=32, default='claude')
    cwd = models.CharField(max_length=1024, default='/workspace')
    session_id = models.CharField(max_length=64, null=True)
    prompt = models.TextField(default='', blank=True)
    state = models.CharField(max_length=16, default=DelegationState.WORKING.value, choices=_choices(DelegationState))
    working_run = models.CharField(max_length=96, null=True, db_index=True)
    turns = models.JSONField(default=list)
