"""Artifacts and review (TRACKS_TDD.md, F.5 and F.6)."""
from datetime import datetime, timezone
from typing import Optional

from graphcore.public.entities import Entity
from graphcore.public.errors import Conflict, Forbidden, InvalidRequest
from graphcore.public.strategies import register_strategy

from tracks.entities import Artifact, ArtifactType, Decision, Review, WorkItem
from tracks.strategies._common import (
    Targeted, is_entity_id, project_of, read_if_reachable, require_current, require_links, require_principal,
    require_slugs,
)
from tracks.strategies._schema import LINK, NAME, PRINCIPAL, SLUG, TEXT, VERSION, params, some_of

LINKS = {"type": "array", "items": LINK, "minItems": 1, "maxItems": 50,
         "description": "What the artifact points at, in reading order: entity identifiers or https URLs. Replaces the whole list."}
TYPE = {**SLUG, "description": "An artifact type's slug; the project's place lists them"}


def review_status(latest: Optional[Review]) -> str:
    """An artifact's review status, read from its latest review and stored nowhere."""
    if latest is None or latest.decision == Decision.CHANGES_REQUESTED:
        return 'draft'
    return 'approved' if latest.decision == Decision.APPROVED else 'in_review'


async def _title_of(session, link: str, here: str) -> Optional[str]:
    if not is_entity_id(link):
        return None
    linked = await read_if_reachable(session, link, here)
    return linked.display_name if linked is not None else None


@register_strategy(Entity)
class AttachArtifact(Targeted):
    strategy_description = (
        "Attaches an artifact to a work item: one or more links to the real thing, with a type. It starts at "
        "draft. The title defaults to the first link's name when that is an entity you can read."
    )
    param_schema = params({"type": TYPE, "links": LINKS, "title": NAME}, required=('type', 'links'))

    async def apply(self) -> tuple:
        given, item = self.given, self.entity
        if not isinstance(item, WorkItem):
            raise InvalidRequest("An artifact is attached to a work item")
        links = require_links(given['links'])
        project = await project_of(self.session, item)
        await require_slugs(self.session, project.entity_id, ArtifactType, [given['type']])
        title = (given.get('title') or '').strip() or await _title_of(self.session, links[0], item.entity_id)
        if not title:
            raise InvalidRequest(
                "Give the artifact a `title`: its first link has no name to take, since it is a URL, "
                "or an entity you can't read or can't reach on another deployment")

        artifact = self.session.create(Artifact)
        artifact.title = title[:255]
        artifact.type = given['type']
        artifact.links = links
        artifact.attached_at = datetime.now(timezone.utc)
        artifact.set_parent(item.entity_id)
        artifact = await self.save_entity(artifact)
        self.strategy_request.ret_val['artifact_id'] = artifact.entity_id
        return self.strategy_request, self.entity


@register_strategy(Artifact)
class UpdateArtifact(Targeted):
    strategy_description = (
        "Changes an artifact's title, type or links. Its reviews and its review status stay as they are."
    )
    param_schema = some_of({"title": NAME, "type": TYPE, "links": LINKS})

    async def apply(self) -> tuple:
        given, artifact = self.given, self.entity
        links = require_links(given['links']) if 'links' in given else None
        if 'type' in given:
            project = await project_of(self.session, artifact)
            await require_slugs(self.session, project.entity_id, ArtifactType, [given['type']])
            artifact.type = given['type']
        if 'title' in given:
            artifact.title = given['title'].strip()
        if links is not None:
            artifact.links = links
        return self.strategy_request, self.entity


@register_strategy(Artifact)
class RequestReview(Targeted):
    strategy_description = (
        "Asks someone to decide on an artifact, yourself unless `reviewer` is given. While a review is open "
        "this changes its reviewer; otherwise it opens a new review and keeps the earlier ones. The reviewer "
        "decides it even if they can only read the project."
    )
    param_schema = params({"reviewer": PRINCIPAL})

    async def apply(self) -> tuple:
        if not isinstance(self.entity, Artifact):
            raise InvalidRequest("Review is requested of an artifact")
        reviewer = self.given.get('reviewer') or self.principal_entity_id
        await require_principal(self.session, reviewer, 'reviewer', self.entity.entity_id)
        if not await self.try_acquire_lock('review'):
            raise Conflict("Someone else is requesting review of this artifact right now; try again")
        artifact: Artifact = self.entity

        latest = await self.session.get(artifact.latest_review) if artifact.latest_review else None
        review = self.session.create(Review)
        if latest is not None and latest.decision is None and latest.entity_id != review.entity_id:
            review = latest
        else:
            review.set_parent(artifact.entity_id)
        review.reviewer = reviewer
        review.requested_by = self.principal_entity_id
        review.requested_at = datetime.now(timezone.utc)
        review = await self.save_entity(review)

        artifact.latest_review = review.entity_id
        self.strategy_request.ret_val['review_id'] = review.entity_id
        return self.strategy_request, self.entity

    async def cleanup(self) -> None:
        await self.release_lock('review')


@register_strategy(Review)
class DecideReview(Targeted):
    strategy_description = (
        "Decides an open review: approved, or changes_requested with a note saying what to change, which "
        "returns the artifact to draft. A review is decided once. Anyone who can edit the project decides "
        "any review; the person a review asks decides it with `DecideAsReviewer`."
    )
    param_schema = params({
        "decision": {"type": "string", "enum": [d.value for d in Decision]},
        "note": {**TEXT, "maxLength": 10_000},
        "base_version": {**VERSION, "description": "The review's version when you read it; refused if it has changed since"},
    }, required=('decision',))

    def verify_executable(self):
        given = self.strategy_request.param_config
        if given.get('decision') == Decision.CHANGES_REQUESTED and not (given.get('note') or '').strip():
            raise InvalidRequest("Requesting changes needs a `note` saying what to change")

    async def apply(self) -> tuple:
        given, review = self.given, self.entity
        if review.decision is not None:
            raise Conflict(
                f"This review was already decided: {review.decision.value}",
                decision=review.decision.value, decided_by=review.decided_by, version=review.version,
            )
        require_current(given.get('base_version'), review, 'review')
        self.check_decider(review)
        review.decision = Review.parse_field('decision', given['decision'])
        review.decided_by = self.principal_entity_id
        review.decided_at = datetime.now(timezone.utc)
        review.note = (given.get('note') or '').strip()
        self.strategy_request.ret_val['decision'] = review.decision.value
        return self.strategy_request, self.entity

    def check_decider(self, review: Review) -> None:
        """Anyone the policy lets run this decides; the policy asks for `Write`."""


@register_strategy(Review)
class DecideAsReviewer(DecideReview):
    """The reviewer's own way to decide, which needs only `Read`: someone asked to review decides it even when
    they only view the project. Everyone else decides with `DecideReview`, which needs `Write`."""
    strategy_description = (
        "Decides an open review that asks you: approved, or changes_requested with a note saying what to change. "
        "Works even if you can only read the project. A review is decided once."
    )

    def check_decider(self, review: Review) -> None:
        if review.reviewer != self.principal_entity_id:
            raise Forbidden(
                "This review asks someone else. Only its reviewer decides it this way; "
                "anyone who can edit the project decides it with DecideReview")
