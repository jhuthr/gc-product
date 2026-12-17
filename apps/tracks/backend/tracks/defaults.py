"""What a new project starts with (TRACKS_TDD.md, Defaults). Everything here is the project's own afterwards:
renamed, reordered, added to or removed in its settings."""
from tracks import catalog

HORIZONS = [{'id': 'intake', 'name': 'Intake'}, {'id': 'now', 'name': 'Now'}, {'id': 'next', 'name': 'Next'},
            {'id': 'later', 'name': 'Later'}]
INTAKE = 'intake'
# A copy of every type in the catalog, and the artifacts their stages hand over.
TYPES = [catalog.fields_of(definition) for definition in catalog.TYPES]
ARTIFACTS = [dict(artifact) for artifact in catalog.ARTIFACTS]
# name, filter, show_count, shown_as
VIEWS = [
    ('All work', {'types': ['task', 'code', 'bug', 'research', 'design_doc']}, False, 'board'),
    ('My reviews', {'owners': ['me'], 'states': ['in_review']}, True, 'list'),
    ('Roadmap', {'types': ['epic', 'feature']}, False, 'board'),
]
