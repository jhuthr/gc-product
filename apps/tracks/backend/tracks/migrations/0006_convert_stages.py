"""Rewrites stages saved in the earlier shape (`produces`, `approval`) as work stages, each followed by a
review stage where it needed approval, and gives every project the two starting deliverables."""
from django.db import migrations

DELIVERABLES = [
    {'id': 'pull_request', 'name': 'Pull request', 'form': 'text', 'entity_type': None},
    {'id': 'document', 'name': 'Document', 'form': 'document', 'entity_type': None},
]


def convert(apps, schema_editor):
    Project = apps.get_model('tracks', 'ProjectModel')
    Type = apps.get_model('tracks', 'WorkItemTypeModel')
    for project in Project.objects.all():
        # The field is `deliverables` when this migration runs; 0008 renames it `artifacts`, which is what a
        # test running this function against today's models finds.
        field = 'artifacts' if hasattr(project, 'artifacts') else 'deliverables'
        if not getattr(project, field):
            setattr(project, field, [dict(d) for d in DELIVERABLES])
            project.save(update_fields=[field])
    for kind in Type.objects.all():
        if not any('produces' in stage or 'kind' not in stage for stage in kind.stages):
            continue
        taken, stages = {stage['id'] for stage in kind.stages}, []
        for stage in kind.stages:
            produces = stage.get('produces')
            stages.append({'id': stage['id'], 'name': stage['name'], 'kind': 'work', 'doer': stage.get('doer') or 'agent',
                           'hands_over': produces if produces in ('document', 'pull_request') else None})
            if stage.get('approval'):
                review_id = f"{stage['id']}_review"[:32]
                while review_id in taken:
                    review_id = f"r_{review_id}"[:32]
                taken.add(review_id)
                stages.append({'id': review_id, 'name': f"{stage['name']} review", 'kind': 'review', 'doer': 'owner',
                               'hands_over': None})
        kind.stages = stages
        kind.save(update_fields=['stages'])


class Migration(migrations.Migration):
    dependencies = [('tracks', '0005_review_stages_and_deliverables')]
    operations = [migrations.RunPython(convert, migrations.RunPython.noop)]
