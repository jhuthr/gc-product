"""The built-in types and statuses, one set per deployment (TRACKS_TDD.md, F.1 and F.2)."""
from graphcore.public.auth.subjects import PUBLIC
from graphcore.public.entities import Grant
from graphcore.public.manifests import Record

from tracks.entities import ArtifactType, BuiltinSet, Status, TypeColor, WorkItemType

BUILTINS_KEY = 'tracks.builtins'

# slug, name, level, color
WORK_ITEM_TYPES = [
    ('epic', 'Epic', 1, TypeColor.COBALT),
    ('feature', 'Feature', 2, TypeColor.LAGOON),
    ('story', 'Story', 3, TypeColor.MOSS),
    ('task', 'Task', 3, TypeColor.HARBOR),
    ('bug', 'Bug', 3, TypeColor.EMBER),
]
# Two that any team has. A project adds its own, such as a design document, in its settings.
ARTIFACT_TYPES = [('document', 'Document'), ('pr', 'PR')]
STATUSES = [('not_started', 'Not started'), ('started', 'Started'), ('blocked', 'Blocked'), ('completed', 'Completed')]


def configure(manifests) -> None:
    builtin = Record(BuiltinSet, key=BUILTINS_KEY, name='Built-ins')
    manifests.declare(
        builtin,
        *[Record(WorkItemType, key=f'tracks.work_item_type.{slug}', parent=builtin, slug=slug, name=name,
                 icon=slug, color=color, level=level, custom_fields=[])
          for slug, name, level, color in WORK_ITEM_TYPES],
        *[Record(ArtifactType, key=f'tracks.artifact_type.{slug}', parent=builtin, slug=slug, name=name, icon=slug)
          for slug, name in ARTIFACT_TYPES],
        *[Record(Status, key=f'tracks.status.{slug}', parent=builtin, slug=slug, name=name)
          for slug, name in STATUSES],
        Record(Grant, parent=builtin, subject_id=PUBLIC, role_name='viewer'),
    )
