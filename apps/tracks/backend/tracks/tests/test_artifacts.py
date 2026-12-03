from graphcore.public.errors import Conflict, Forbidden, InvalidRequest
from graphcore.public.strategies import CreateEntity, SetAttributes

from tracks.entities import Artifact, Decision, Review
from tracks.strategies import AttachArtifact, DecideAsReviewer, DecideReview, RequestReview, UpdateArtifact
from tracks.strategies.artifacts import review_status
from tracks.tests.support import PR, REFUSED, REMOTE, TracksTestCase

DOC = 'https://example.com/docs/inbox-design'


class ArtifactCase(TracksTestCase):
    async def status_of(self, principal, artifact_id) -> str:
        artifact = await self.get_entity(principal, artifact_id)
        latest = await self.get_entity(principal, artifact.latest_review) if artifact.latest_review else None
        return review_status(latest)

    async def reviews(self, principal, artifact_id) -> list:
        return sorted(await self.listed(principal, Review, parent_id=artifact_id), key=lambda r: r.sibling_position)


class ArtifactTests(ArtifactCase):
    async def test_an_artifact_starts_at_draft_with_its_links_in_order(self):
        andrew, _, _, _, story_id = await self.story()

        artifact_id = await self.artifact(andrew, story_id, type='document', links=[DOC, PR], title='  Inbox design  ')

        artifact = await self.get_entity(andrew, artifact_id)
        self.assertEqual((artifact.title, artifact.type, artifact.links), ('Inbox design', 'document', [DOC, PR]))
        self.assertEqual((artifact.parent_id, artifact.latest_review), (story_id, None))
        self.assertEqual(await self.status_of(andrew, artifact_id), 'draft')

    async def test_an_artifact_attaches_to_an_item_of_any_type_and_nothing_else(self):
        andrew, project_id, epic_id, feature_id, story_id = await self.story()
        board_id = await self.board(andrew, project_id)

        for item_id in (epic_id, feature_id, story_id):
            await self.artifact(andrew, item_id)
        artifact_id = await self.artifact(andrew, story_id)
        for target in (project_id, board_id, artifact_id, None):
            with self.assertRaises(REFUSED):
                await self.artifact(andrew, target)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(story_id, Artifact.get_entity_type_id()))

    async def test_a_link_is_an_entity_identifier_or_an_https_url_listed_once(self):
        andrew, _, epic_id, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)

        for bad in ([], ['http://example.com/doc'], ['example.com/doc'], ['https://'], ['javascript:alert(1)'],
                    ['https://example.com/a b'], ['https://[example.com/doc'], [PR, PR], [epic_id, epic_id],
                    ['gc://missing-local']):
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.artifact(andrew, story_id, links=bad)
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.run_as(andrew, UpdateArtifact, artifact_id, links=bad)

        self.assertEqual((await self.get_entity(andrew, artifact_id)).links, [PR])

    async def test_the_type_must_resolve_in_the_project(self):
        andrew, project_id, _, _, story_id = await self.story()
        other_id = await self.project(andrew, 'Other')
        await self.artifact_type(andrew, other_id)

        with self.assertRaises(InvalidRequest) as refused:
            await self.artifact(andrew, story_id, type='research')
        self.assertEqual(refused.exception.details.get('known'), ['document', 'pr'])
        await self.artifact_type(andrew, project_id)
        artifact_id = await self.artifact(andrew, story_id, type='research')
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateArtifact, artifact_id, type='memo')

    async def test_the_title_defaults_to_a_readable_first_link(self):
        andrew, _, epic_id, _, story_id = await self.story()

        artifact_id = await self.artifact(andrew, story_id, links=[epic_id, PR], title=None)

        self.assertEqual((await self.get_entity(andrew, artifact_id)).title, 'Review inbox')

    async def test_a_title_is_required_when_the_first_link_cannot_name_it(self):
        andrew, stranger = await self.create_user('andrew'), await self.create_user('stranger')
        private = await self.item(stranger, await self.project(stranger, 'Private'), 'Secret plan')
        project_id = await self.project(andrew)
        item_id = await self.item(andrew, project_id)

        for links in ([PR], [private], ['gc://elsewhere/9Zz'], [PR, item_id], [REMOTE]):
            with self.assertRaises(InvalidRequest, msg=links):
                await self.artifact(andrew, item_id, links=links, title=None)

    async def test_a_link_on_a_deployment_out_of_reach_is_stored_with_a_title(self):
        andrew, _, _, _, story_id = await self.story()

        with self.assertRaises(InvalidRequest) as refused:
            await self.artifact(andrew, story_id, links=[REMOTE], title=None)
        self.assertIn('title', str(refused.exception))

        artifact_id = await self.artifact(andrew, story_id, links=[REMOTE], title='Their design')
        self.assertEqual((await self.get_entity(andrew, artifact_id)).links, [REMOTE])

    async def test_a_link_to_something_unreadable_is_stored_and_grants_nothing(self):
        andrew, stranger = await self.create_user('andrew'), await self.create_user('stranger')
        private = await self.item(stranger, await self.project(stranger, 'Private'), 'Secret plan')
        before = (await self.get_entity(stranger, private)).version
        item_id = await self.item(andrew, await self.project(andrew))

        artifact_id = await self.artifact(andrew, item_id, links=[private, 'gc://elsewhere/9Zz'], title='Their plan')

        self.assertEqual((await self.get_entity(andrew, artifact_id)).links, [private, 'gc://elsewhere/9Zz'])
        self.assertTrue(await self.gone(andrew, private))
        self.assertEqual((await self.get_entity(stranger, private)).version, before)

    async def test_an_artifact_outlives_what_it_links_to(self):
        andrew, project_id, epic_id, _, story_id = await self.story()
        linked = await self.item(andrew, project_id, 'Linked')
        artifact_id = await self.artifact(andrew, story_id, links=[linked])
        review_id = await self.request_review(andrew, artifact_id)

        await self.delete(andrew, linked)

        self.assertEqual((await self.get_entity(andrew, artifact_id)).links, [linked])
        self.assertFalse(await self.gone(andrew, review_id))

    async def test_changing_links_changes_no_review(self):
        andrew, _, _, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        review_id = await self.request_review(andrew, artifact_id)
        await self.decide(andrew, review_id)
        before = await self.get_entity(andrew, review_id)

        await self.run_as(andrew, UpdateArtifact, artifact_id, links=[DOC, PR], title='Renamed', type='document')

        artifact = await self.get_entity(andrew, artifact_id)
        self.assertEqual((artifact.title, artifact.type, artifact.links), ('Renamed', 'document', [DOC, PR]))
        self.assertEqual(artifact.latest_review, review_id)
        self.assertEqual((await self.get_entity(andrew, review_id)).version, before.version)
        self.assertEqual(await self.status_of(andrew, artifact_id), 'approved')

    async def test_only_tracks_strategies_write_an_artifact(self):
        andrew, _, _, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        review_id = await self.request_review(andrew, artifact_id)

        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(
                artifact_id, attribute_map={'latest_review': None}))
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateArtifact, artifact_id, latest_review=review_id)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateArtifact, artifact_id)

    async def test_deleting_an_artifact_deletes_its_reviews_and_comments(self):
        andrew, _, _, _, story_id = await self.story()
        artifact_id = await self.artifact(andrew, story_id)
        review_id = await self.request_review(andrew, artifact_id)
        comment_id = await self.comment(andrew, artifact_id)

        await self.delete(andrew, artifact_id)

        for entity_id in (artifact_id, review_id, comment_id):
            self.assertTrue(await self.gone(andrew, entity_id))
        self.assertFalse(await self.gone(andrew, story_id))


class ReviewTests(ArtifactCase):
    async def reviewed(self):
        """Andrew's project with Carl (editor) and Dana (viewer), and an artifact Andrew attached."""
        andrew, carl, dana, project_id = await self.team()
        item_id = await self.item(andrew, project_id)
        return andrew, carl, dana, await self.artifact(andrew, item_id)

    async def test_requesting_review_opens_a_review_with_who_and_when(self):
        andrew, carl, _, artifact_id = await self.reviewed()

        review_id = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)

        review = await self.get_entity(andrew, review_id)
        self.assertEqual((review.reviewer, review.requested_by), (carl.principal_entity_id, andrew.principal_entity_id))
        self.assertIsNotNone(review.requested_at)
        self.assertEqual((review.decision, review.decided_by, review.decided_at, review.note), (None, None, None, ''))
        self.assertEqual(review.parent_id, artifact_id)
        self.assertEqual((await self.get_entity(andrew, artifact_id)).latest_review, review_id)
        self.assertEqual(await self.status_of(andrew, artifact_id), 'in_review')

    async def test_the_reviewer_defaults_to_the_requester(self):
        andrew, _, _, artifact_id = await self.reviewed()

        review_id = await self.request_review(andrew, artifact_id)

        self.assertEqual((await self.get_entity(andrew, review_id)).reviewer, andrew.principal_entity_id)

    async def test_a_reviewer_is_a_person_or_a_service_account(self):
        andrew, _, _, artifact_id = await self.reviewed()

        for not_a_person in (artifact_id, 'gc://nowhere/0', REMOTE):
            with self.assertRaises(InvalidRequest, msg=not_a_person):
                await self.request_review(andrew, artifact_id, reviewer=not_a_person)
        with self.assertRaises(InvalidRequest):
            await self.request_review(andrew, artifact_id, reviewer='carl')

        self.assertEqual(await self.reviews(andrew, artifact_id), [])

    async def test_an_artifact_has_at_most_one_open_review(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        first = await self.request_review(andrew, artifact_id)
        requested_at = (await self.get_entity(andrew, first)).requested_at

        again = await self.request_review(carl, artifact_id, reviewer=carl.principal_entity_id)

        self.assertEqual(again, first)
        (review,) = await self.reviews(andrew, artifact_id)
        self.assertEqual((review.reviewer, review.requested_by), (carl.principal_entity_id, carl.principal_entity_id))
        self.assertGreaterEqual(review.requested_at, requested_at)

    async def test_approving_records_who_and_when(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        artifact_version = (await self.get_entity(andrew, artifact_id)).version

        decision = await self.decide(carl, review_id, note='  Ship it  ')

        review = await self.get_entity(andrew, review_id)
        self.assertEqual(decision, 'approved')
        self.assertEqual((review.decision, review.decided_by, review.note),
                         (Decision.APPROVED, carl.principal_entity_id, 'Ship it'))
        self.assertIsNotNone(review.decided_at)
        self.assertEqual(await self.status_of(andrew, artifact_id), 'approved')
        self.assertEqual((await self.get_entity(andrew, artifact_id)).version, artifact_version)

    async def test_a_change_request_needs_a_note_and_returns_the_artifact_to_draft(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)

        for fields in ({}, {'note': ''}, {'note': '   \n'}):
            with self.assertRaises(InvalidRequest):
                await self.decide(carl, review_id, 'changes_requested', **fields)
        self.assertEqual(await self.status_of(andrew, artifact_id), 'in_review')
        await self.decide(carl, review_id, 'changes_requested', note='Group by project')

        review = await self.get_entity(andrew, review_id)
        self.assertEqual((review.decision, review.note), (Decision.CHANGES_REQUESTED, 'Group by project'))
        self.assertEqual(await self.status_of(andrew, artifact_id), 'draft')

    async def test_a_review_is_decided_once(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id)
        await self.decide(andrew, review_id)

        with self.assertRaises(Conflict) as refused:
            await self.decide(carl, review_id, 'changes_requested', note='Too late')

        self.assertEqual(refused.exception.details.get('decision'), 'approved')
        self.assertEqual(refused.exception.details.get('decided_by'), andrew.principal_entity_id)
        review = await self.get_entity(andrew, review_id)
        self.assertEqual((review.decision, review.decided_by, review.note),
                         (Decision.APPROVED, andrew.principal_entity_id, ''))

    async def test_a_decision_is_one_of_the_two(self):
        andrew, _, _, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id)

        for fields in ({'decision': 'rejected'}, {'decision': None}, {'decision': 'approved', 'by': 'x'}):
            with self.assertRaises(InvalidRequest):
                await self.run_as(andrew, DecideReview, review_id, **fields)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, DecideReview, review_id)

    async def test_a_decision_is_for_the_review_as_the_decider_saw_it(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id)
        seen = (await self.get_entity(andrew, review_id)).version
        await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)

        with self.assertRaises(Conflict) as refused:
            await self.decide(andrew, review_id, base_version=seen)

        current = (await self.get_entity(andrew, review_id)).version
        self.assertEqual(refused.exception.details.get('version'), current)
        self.assertEqual(await self.decide(carl, review_id, base_version=current), 'approved')

    async def test_requesting_review_after_a_decision_opens_a_new_round(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        first = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.decide(carl, first, 'changes_requested', note='Group by project')
        decided = await self.get_entity(andrew, first)

        second = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)

        self.assertNotEqual(second, first)
        self.assertEqual([r.entity_id for r in await self.reviews(andrew, artifact_id)], [first, second])
        self.assertEqual((await self.get_entity(andrew, artifact_id)).latest_review, second)
        self.assertEqual(await self.status_of(andrew, artifact_id), 'in_review')
        self.assertEqual((await self.get_entity(andrew, first)).version, decided.version)
        await self.decide(carl, second)
        third = await self.request_review(andrew, artifact_id)
        self.assertEqual(len(await self.reviews(andrew, artifact_id)), 3)
        self.assertEqual((await self.get_entity(andrew, artifact_id)).latest_review, third)

    async def test_anyone_who_can_edit_decides_and_the_decision_names_them(self):
        andrew, carl, dana, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id, reviewer=andrew.principal_entity_id)

        with self.assertRaises(REFUSED):
            await self.decide(dana, review_id)
        await self.decide(carl, review_id)

        self.assertEqual((await self.get_entity(andrew, review_id)).decided_by, carl.principal_entity_id)

    async def test_the_person_a_review_asks_decides_it_even_as_a_viewer(self):
        andrew, carl, dana, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id, reviewer=dana.principal_entity_id)

        with self.assertRaises(REFUSED):
            await self.decide(dana, review_id)
        with self.assertRaises(Forbidden):
            await self.run_as(carl, DecideAsReviewer, review_id, decision='approved')
        await self.run_as(dana, DecideAsReviewer, review_id, decision='changes_requested', note='Group by project')

        review = await self.get_entity(andrew, review_id)
        self.assertEqual((review.decision, review.decided_by, review.note),
                         (Decision.CHANGES_REQUESTED, dana.principal_entity_id, 'Group by project'))
        self.assertEqual(await self.status_of(andrew, artifact_id), 'draft')
        with self.assertRaises(Conflict):
            await self.run_as(dana, DecideAsReviewer, review_id, decision='approved')

    async def test_a_reviewer_who_was_replaced_no_longer_decides_as_reviewer(self):
        andrew, carl, dana, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id, reviewer=dana.principal_entity_id)
        seen = (await self.get_entity(dana, review_id)).version
        await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)

        with self.assertRaises(Conflict):
            await self.run_as(dana, DecideAsReviewer, review_id, decision='approved', base_version=seen)
        with self.assertRaises(Forbidden):
            await self.run_as(dana, DecideAsReviewer, review_id, decision='approved')
        await self.run_as(carl, DecideAsReviewer, review_id, decision='approved')

        self.assertEqual((await self.get_entity(andrew, review_id)).decided_by, carl.principal_entity_id)

    async def test_a_viewer_does_not_request_review(self):
        andrew, _, dana, artifact_id = await self.reviewed()

        with self.assertRaises(REFUSED):
            await self.request_review(dana, artifact_id)

        self.assertEqual(await self.reviews(andrew, artifact_id), [])

    async def test_a_review_is_written_only_by_request_and_decide_and_deleted_only_with_its_artifact(self):
        andrew, _, _, artifact_id = await self.reviewed()
        review_id = await self.request_review(andrew, artifact_id)
        item_id = (await self.get_entity(andrew, artifact_id)).parent_id
        other = await self.artifact(andrew, item_id, title='Other')

        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(artifact_id, Review.get_entity_type_id()))
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(
                review_id, attribute_map={'decision': 'approved'}))
        with self.assertRaises(REFUSED):
            await self.delete(andrew, review_id)
        with self.assertRaises(REFUSED):
            await self.reparent(andrew, review_id, other)
        with self.assertRaises(REFUSED):
            await self.run_as(andrew, RequestReview, review_id)
        with self.assertRaises(REFUSED):
            await self.run_as(andrew, RequestReview, item_id)

        self.assertFalse(await self.gone(andrew, review_id))

    async def test_no_change_elsewhere_waits_on_review(self):
        andrew, carl, _, artifact_id = await self.reviewed()
        item_id = (await self.get_entity(andrew, artifact_id)).parent_id
        review_id = await self.request_review(andrew, artifact_id, reviewer=carl.principal_entity_id)
        await self.decide(carl, review_id, 'changes_requested', note='Not yet')

        await self.update(andrew, item_id, status='completed')
        await self.run_as(andrew, UpdateArtifact, artifact_id, title='Still editable')

        self.assertEqual((await self.get_entity(andrew, item_id)).status, 'completed')

    def test_review_status_is_read_from_the_latest_review(self):
        from types import SimpleNamespace
        review = lambda decision: SimpleNamespace(decision=decision)
        self.assertEqual(review_status(None), 'draft')
        self.assertEqual(review_status(review(None)), 'in_review')
        self.assertEqual(review_status(review(Decision.APPROVED)), 'approved')
        self.assertEqual(review_status(review(Decision.CHANGES_REQUESTED)), 'draft')
        self.assertFalse(hasattr(Artifact, 'review_status'))
