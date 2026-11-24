import json
from pathlib import Path

from django.test import SimpleTestCase

from graphcore.public.errors import Conflict

from stacks.anchors import make_anchor, resolve
from stacks.editing import apply_edits

FIXTURES = json.loads((Path(__file__).parent / 'anchor_fixtures.json').read_text())


class EditTests(SimpleTestCase):
    def test_edits_apply_in_order_each_to_the_result_of_the_last(self):
        body = apply_edits("a b c", [{'old': 'b', 'new': 'B'}, {'old': 'a B', 'new': 'A'}])
        self.assertEqual(body, "A c")

    def test_inserting_and_deleting_are_replacements(self):
        body = apply_edits("## Travel\nX\n", [
            {'old': '## Travel\n', 'new': '## Travel\n\nBook early.\n'},
            {'old': 'X\n', 'new': ''},
        ])
        self.assertEqual(body, "## Travel\n\nBook early.\n")

    def test_an_edit_whose_text_occurs_twice_names_itself_and_the_count(self):
        with self.assertRaises(Conflict) as raised:
            apply_edits("day and day", [{'old': 'and', 'new': '&'}, {'old': 'day', 'new': 'night'}])
        self.assertEqual(raised.exception.details, {'edit': 1, 'occurrences': 2})

    def test_an_edit_whose_text_is_missing_fails(self):
        with self.assertRaises(Conflict) as raised:
            apply_edits("day", [{'old': 'night', 'new': 'x'}])
        self.assertEqual(raised.exception.details, {'edit': 0, 'occurrences': 0})

    def test_replace_all_replaces_every_occurrence_and_needs_at_least_one(self):
        self.assertEqual(apply_edits("day and day", [{'old': 'day', 'new': 'night', 'replace_all': True}]), "night and night")
        with self.assertRaises(Conflict):
            apply_edits("day", [{'old': 'week', 'new': 'x', 'replace_all': True}])


class AnchorTests(SimpleTestCase):
    def test_an_anchor_keeps_up_to_32_characters_either_side(self):
        body = 'a' * 40 + 'QUOTE' + 'b' * 40
        anchor = make_anchor(body, 'QUOTE', version=7)
        self.assertEqual(anchor, {'quote': 'QUOTE', 'prefix': 'a' * 32, 'suffix': 'b' * 32, 'start': 40, 'version': 7})

    def test_a_quote_not_in_the_body_is_refused(self):
        with self.assertRaises(Conflict):
            make_anchor('nothing here', 'missing', version=1)

    def test_a_quote_that_occurs_twice_needs_start_which_picks_the_nearest(self):
        with self.assertRaises(Conflict) as raised:
            make_anchor('cat, cat', 'cat', version=1)
        self.assertEqual(raised.exception.details, {'occurrences': 2})
        self.assertEqual(make_anchor('cat, cat', 'cat', version=1, start=4)['start'], 5)

    def test_resolution_matches_the_shared_fixtures(self):
        for case in FIXTURES:
            with self.subTest(case['name']):
                self.assertEqual(resolve(case['anchor'], case['body']), case['expect'])

    def test_the_fixtures_cover_every_kind_of_match(self):
        kinds = {case['expect']['match'] if case['expect'] else None for case in FIXTURES}
        self.assertEqual(kinds, {'exact', 'quote', 'fuzzy', None})
