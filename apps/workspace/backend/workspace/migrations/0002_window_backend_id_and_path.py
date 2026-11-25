import re

from django.db import migrations, models

MOUNTED = re.compile(r'^/c/([^/]+)(/.*)?$')
ENTITY = re.compile(r'^/e/([^/]+)/[^/]+$')


def split(apps, schema_editor):
    for window in apps.get_model('workspace', 'WindowModel').objects.all():
        mounted, entity = MOUNTED.match(window.address), ENTITY.match(window.address)
        if mounted:
            window.backend_id, window.path = mounted.group(1), mounted.group(2) or '/'
        elif entity:
            window.backend_id, window.path = entity.group(1), window.address
        else:
            continue
        window.save(update_fields=['backend_id', 'path'])


def join(apps, schema_editor):
    for window in apps.get_model('workspace', 'WindowModel').objects.all():
        entity = ENTITY.match(window.path)
        if entity and entity.group(1) == window.backend_id:
            window.address = window.path
        else:
            window.address = f'/c/{window.backend_id}' + ('' if window.path == '/' else window.path)
        window.save(update_fields=['address'])


class Migration(migrations.Migration):

    dependencies = [
        ('workspace', '0001_initial'),
    ]

    operations = [
        migrations.AddField(
            model_name='windowmodel',
            name='backend_id',
            field=models.CharField(blank=True, default='', max_length=32),
        ),
        migrations.AddField(
            model_name='windowmodel',
            name='path',
            field=models.CharField(default='/', max_length=1024),
        ),
        migrations.RunPython(split, join),
        migrations.RemoveField(
            model_name='windowmodel',
            name='address',
        ),
    ]
