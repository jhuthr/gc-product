from django.db import migrations

REMOVED_TYPES = ['tracks.Artifact', 'tracks.ArtifactType', 'tracks.Board', 'tracks.BuiltinSet', 'tracks.Review',
                 'tracks.Status']


def drop_what_the_old_model_held(apps, schema_editor):
    """Tracks no longer has artifacts, reviews, statuses, status boards or a built-in set of types: types
    now belong to each project. Their entities go, with whatever was inside them (the built-in set's types
    and its grant). Projects and work items made before this migration stay, but are not carried over to
    horizons and stages: see TRACKS_TDD.md, Open items."""
    Entity = apps.get_model('graphcore', 'EntityModel')
    doomed = set(Entity.objects.filter(entity_type_id__in=REMOVED_TYPES).values_list('entity_id', flat=True))
    while doomed:
        inside = set(Entity.objects.filter(parent_id__in=doomed).values_list('entity_id', flat=True))
        Entity.objects.filter(entity_id__in=doomed).delete()
        doomed = inside


class Migration(migrations.Migration):
    # On its own, ahead of the schema change: Postgres will not alter a table in the transaction that
    # deleted rows from it.

    dependencies = [
        ('graphcore', '0009_strategy_request_pending_since'),
        ('tracks', '0001_initial'),
    ]

    operations = [
        migrations.RunPython(drop_what_the_old_model_held, migrations.RunPython.noop),
    ]
