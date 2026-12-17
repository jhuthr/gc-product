from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('workspace', '0002_window_backend_id_and_path'),
    ]

    operations = [
        migrations.AddField(
            model_name='workspacemodel',
            name='agent_mirror',
            field=models.BooleanField(default=False),
        ),
    ]
