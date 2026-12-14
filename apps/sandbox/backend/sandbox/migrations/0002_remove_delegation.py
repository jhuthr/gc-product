from django.db import migrations


def drop_delegations(apps, schema_editor):
    # A delegation's row is in both tables: the kernel's base row would outlive the dropped table, as an
    # entity of a type nothing registers. Its turns stay as the runs they were.
    apps.get_model('graphcore', 'EntityModel').objects.filter(entity_type_id='sandbox.Delegation').delete()


class Migration(migrations.Migration):

    dependencies = [
        ('sandbox', '0001_initial'),
    ]

    operations = [
        migrations.RunPython(drop_delegations, migrations.RunPython.noop),
        migrations.DeleteModel(
            name='DelegationModel',
        ),
    ]
