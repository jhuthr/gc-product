"""Gives boards a way to show their items (`shown_as`), shows the review board every project starts with as a
list, and moves saved layouts to today's tabs: the artifacts tab is `artifacts` (it was `handed`), and a type
with stages gets a `stages` tab first, since the stages left the overview for a tab of their own."""
from django.db import migrations, models

REVIEWS = {'owners': ['me'], 'states': ['in_review']}


def tabs_now(layout: dict, has_stages: bool) -> dict:
    """A layout saved before the `stages` tab, as it is today. Applying it twice changes nothing."""
    if not layout or not layout.get('tabs'):
        return layout
    tabs = []
    for tab in layout['tabs']:
        if tab.get('kind') == 'handed':
            tab = {**tab, 'kind': 'artifacts', 'name': '' if tab.get('name') == 'Handed over' else tab.get('name', '')}
        tabs.append(tab)
    if has_stages and not any(tab.get('kind') == 'stages' for tab in tabs):
        tabs.insert(0, {'kind': 'stages', 'name': ''})
    sections = [section for section in layout.get('sections', []) if section != 'stages']
    return {**layout, 'tabs': tabs, 'sections': sections}


def forward(apps, schema_editor):
    Type = apps.get_model('tracks', 'WorkItemTypeModel')
    for kind in Type.objects.all():
        layout = tabs_now(kind.layout, bool(kind.stages))
        if layout != kind.layout:
            kind.layout = layout
            kind.save(update_fields=['layout'])
    View = apps.get_model('tracks', 'BoardViewModel')
    for view in View.objects.all():
        if view.filter == REVIEWS:
            view.shown_as = 'list'
            view.save(update_fields=['shown_as'])


class Migration(migrations.Migration):

    dependencies = [
        ('tracks', '0008_layout_links_and_artifacts'),
    ]

    operations = [
        migrations.AddField(
            model_name='boardviewmodel',
            name='shown_as',
            field=models.CharField(default='board', max_length=8),
        ),
        migrations.RunPython(forward, migrations.RunPython.noop),
    ]
