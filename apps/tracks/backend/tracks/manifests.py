"""Tracks' manifest: the type catalog, readable by everyone (TRACKS_TDD.md, Type catalog). Every migrate
creates what is missing and brings the declared fields back in line with `catalog.py`; it never deletes."""
from graphcore.public.auth.subjects import PUBLIC
from graphcore.public.entities import Grant
from graphcore.public.manifests import Record

from tracks import catalog
from tracks.entities import Catalog, WorkItemType

CATALOG_KEY = 'tracks.catalog'


def type_key(slug: str) -> str:
    return f'{CATALOG_KEY}.{slug}'


def configure(manifests):
    root = Record(Catalog, key=CATALOG_KEY, name='Type catalog', artifacts=[dict(a) for a in catalog.ARTIFACTS])
    manifests.declare(
        root,
        Record(Grant, parent=root, subject_id=PUBLIC, role_name='viewer'),
        *[Record(WorkItemType, key=type_key(definition['slug']), parent=root, **catalog.fields_of(definition))
          for definition in catalog.TYPES],
    )
