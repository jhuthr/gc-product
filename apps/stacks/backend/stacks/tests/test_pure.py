import json
from pathlib import Path

from django.test import SimpleTestCase

from graphcore.public.errors import Conflict

from stacks.anchors import LONG, make_anchor, resolve
from gc_textedit import apply_edits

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


class SelectionQuoteTests(SimpleTestCase):
    """A selection in the reading view sends the body between its ends, Markdown and all; the matcher takes it
    exactly as it takes any quote."""
    BODY = (
        "# Guide\n\nThis guide covers the **whole loop**, from the car park to the summit.\n\n"
        "## Section 1\n\n- Water: yes\n- Footing: **good**\n\nLast paragraph.\n"
    )

    def test_a_quote_across_bold_and_plain_text(self):
        quote = 'whole loop**, from the car park'
        anchor = make_anchor(self.BODY, quote, version=1, start=self.BODY.index(quote))
        self.assertEqual(resolve(anchor, self.BODY), {
            'start': self.BODY.index(quote), 'end': self.BODY.index(quote) + len(quote), 'match': 'exact'})

    def test_a_quote_across_paragraphs_a_heading_and_list_items(self):
        quote = 'the summit.\n\n## Section 1\n\n- Water: yes\n- Footing: **good'
        anchor = make_anchor(self.BODY, quote, version=1, start=self.BODY.index(quote))
        self.assertEqual(anchor['start'], self.BODY.index(quote))
        edited = self.BODY.replace('Water: yes', 'Water: yes, from the stream')
        placed = resolve(anchor, edited)
        self.assertEqual((placed['start'], placed['end'], placed['match']),
                         (edited.index('the summit.'), edited.index('Footing: **good') + len('Footing: **good'), 'fuzzy'))

    def test_the_rules_for_a_quote_are_unchanged(self):
        with self.assertRaises(Conflict) as raised:
            make_anchor(self.BODY, 'the car park to the summit.\n\n## Section 2', version=1)
        self.assertEqual(raised.exception.details, {'occurrences': 0})
        with self.assertRaises(Conflict) as raised:
            make_anchor(self.BODY, '**', version=1)
        self.assertEqual(raised.exception.details, {'occurrences': 4})
        at = self.BODY.index('**good')
        self.assertEqual(make_anchor(self.BODY, '**', version=1, start=at + 1)['start'], at)


class LongQuoteTests(SimpleTestCase):
    def body(self):
        return '\n\n'.join(f"Paragraph {i} about the {i}th cairn, which stands **{i * 3} metres** above the ford." for i in range(80))

    def test_a_long_quote_is_anchored_and_survives_an_edit_between_its_ends(self):
        body = self.body()
        quote = body[body.index('Paragraph 5 '):body.index('Paragraph 60 ')]
        self.assertGreater(len(quote), LONG)
        anchor = make_anchor(body, quote, version=1, start=body.index(quote))
        edited = body.replace('the 30th cairn', 'the thirtieth and tallest cairn')
        placed = resolve(anchor, edited)
        self.assertEqual((placed['start'], placed['end'], placed['match']),
                         (edited.index('Paragraph 5 '), edited.index('Paragraph 60 '), 'fuzzy'))

    def test_a_long_quote_whose_middle_is_gone_is_detached(self):
        body = self.body()
        quote = body[body.index('Paragraph 5 '):body.index('Paragraph 60 ')]
        anchor = make_anchor(body, quote, version=1, start=body.index(quote))
        cut = body.replace(body[body.index('Paragraph 10 '):body.index('Paragraph 50 ')], '')
        self.assertIsNone(resolve(anchor, cut))

    def test_anchors_up_to_the_old_limit_never_take_the_long_path(self):
        # Every anchor stored before this change has a quote of at most 2000 code points (the old schema's
        # maxLength), so it resolves by the same steps as before.
        long_fixtures = [case for case in FIXTURES if len(case['anchor']['quote']) > LONG]
        self.assertTrue(all(case['name'].startswith('long:') for case in long_fixtures))


ORIGINAL_FIXTURES = [
    'unchanged body: exact', 'same quote twice: the context picks the first', 'same quote twice: the context picks the second',
    'text inserted before: exact, shifted', 'context edited, quote intact: quote', 'context gone, quote twice: the occurrence nearest start',
    'quote edited: fuzzy', "the TDD's example: 30 days becomes 30 calendar days",
    'short quote edited inside, context intact: the whole edited passage', 'passage removed: detached',
    'emoji before the passage: offsets count code points', 'emoji, context edited: quote', 'emoji, quote edited: fuzzy',
    'moved far away, quote intact: still found', 'body now shorter than the old offset: fuzzy near the end',
    'one-letter quote, letter changed: fuzzy',
]


class BackCompatTests(SimpleTestCase):
    def test_the_fixtures_from_before_quotes_spanned_blocks_are_all_still_there(self):
        # They pin how stored anchors resolve; `test_resolution_matches_the_shared_fixtures` checks each one.
        self.assertEqual([case['name'] for case in FIXTURES[:len(ORIGINAL_FIXTURES)]], ORIGINAL_FIXTURES)
