from importlib import import_module
from types import SimpleNamespace

from django.test import SimpleTestCase

migration = import_module('workspace.migrations.0002_window_backend_id_and_path')


class Rows:
    def __init__(self, rows):
        self.rows = rows

    def get_model(self, app, model):
        return SimpleNamespace(objects=SimpleNamespace(all=lambda: self.rows))


def row(**fields):
    return SimpleNamespace(save=lambda update_fields: None, **fields)


class WindowAddressMigrationTests(SimpleTestCase):
    def test_an_address_becomes_its_backend_id_and_path_and_back(self):
        addresses = ['/c/z9xs2xn2a7/agents', '/c/z9xs2xn2a7', '/c/m0ck000001/notes/1', '/e/m0ck000001/abcdefghjkmn']
        rows = [row(address=a, backend_id='', path='/') for a in addresses]

        migration.split(Rows(rows), None)
        self.assertEqual([(r.backend_id, r.path) for r in rows], [
            ('z9xs2xn2a7', '/agents'), ('z9xs2xn2a7', '/'), ('m0ck000001', '/notes/1'),
            ('m0ck000001', '/e/m0ck000001/abcdefghjkmn'),
        ])
        migration.join(Rows(rows), None)
        self.assertEqual([r.address for r in rows], addresses)
