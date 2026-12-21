from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('sandbox', '0003_run_hold_released_at'),
    ]

    operations = [
        migrations.AddField(
            model_name='sandboxmodel',
            name='api_key_agents',
            field=models.JSONField(default=list),
        ),
    ]
