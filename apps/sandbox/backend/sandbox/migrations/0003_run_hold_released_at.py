from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('sandbox', '0002_remove_delegation'),
    ]

    operations = [
        migrations.AddField(
            model_name='runmodel',
            name='hold_released_at',
            field=models.DateTimeField(null=True),
        ),
    ]
