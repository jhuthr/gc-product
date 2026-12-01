"""Tracks' vocabulary for spec tests: the only module that knows strategy names, request shapes and
type ids. Scenarios reach the app the way its clients do: the HTTP API, the WebSocket and `/mcp`."""
import json

from graphcore.public.live_testing import Actor, Dsl, HttpError, strategy

PROJECT, WORK_ITEM, BOARD, ARTIFACT, REVIEW, COMMENT = (
    'tracks.Project', 'tracks.WorkItem', 'tracks.Board', 'tracks.Artifact', 'tracks.Review', 'tracks.Comment')
BUILTIN_SET, WORK_ITEM_TYPE, ARTIFACT_TYPE, STATUS = (
    'tracks.BuiltinSet', 'tracks.WorkItemType', 'tracks.ArtifactType', 'tracks.Status')
KINDS = {'work item type': WORK_ITEM_TYPE, 'artifact type': ARTIFACT_TYPE, 'status': STATUS}
PULL_REQUEST = 'https://example.com/acme/app/pull/42'


def succeeded(outcome: dict) -> dict:
    assert outcome['status'] == 'succeeded', outcome
    return outcome['ret_val']


def refused(outcome: dict, code: str = None) -> bool:
    """Whether the run was turned away, with `code` when one is named."""
    if outcome['status'] == 'succeeded':
        return False
    return code is None or outcome.get('error_code') == code


def review_status(latest: dict | None) -> str:
    """What a client shows for an artifact, read from its latest review."""
    decision = latest.get('decision') if latest else 'changes_requested'
    return {'approved': 'approved', 'changes_requested': 'draft'}.get(decision, 'in_review')


def in_order(entities: list) -> list:
    return sorted(entities, key=lambda e: (e['sibling_position'], e['entity_id']))


class Person(Actor):
    async def attempts(self, request: dict) -> dict:
        """A strategy run's outcome, with `status: refused` when the API turns it away before it runs."""
        try:
            return await self.execute_one(request)
        except HttpError as error:
            return {'status': 'refused', 'error': error.body}

    async def does(self, name: str, target: str = None, /, **params) -> dict:
        return succeeded(await self.execute_one(strategy(name, target, **params)))

    async def tries(self, name: str, target: str = None, /, **params) -> dict:
        return await self.attempts(strategy(name, target, **params))

    async def can_read(self, entity: str) -> bool:
        try:
            found = await self.get(entity)
        except HttpError:
            return False
        return not found.get('forbidden') and not found.get('deleted')

    async def reads(self, entity: str) -> dict:
        return await self.get(entity)

    # --- projects and sharing ---------------------------------------------

    async def creates_a_project(self, name: str, **fields) -> str:
        project = (await self.does('CreateProject', name=name, **fields))['project_id']
        self.dsl.cleanup(lambda: self.tries('DeleteEntity', project))
        return project

    async def my_projects(self) -> list[str]:
        mine = await self.find(PROJECT, owner=await self.entity_id())
        return [p['name'] for p in mine if p.get('parent_id') is None]

    async def shares(self, project: str, with_: 'Person', as_: str = 'viewer') -> None:
        await self.does('CreateGrant', project, subject_id=await with_.entity_id(), role_name=as_)

    async def tries_to_share(self, entity: str, with_: 'Person', as_: str = 'viewer') -> dict:
        return await self.tries('CreateGrant', entity, subject_id=await with_.entity_id(), role_name=as_)

    async def deletes(self, entity: str) -> None:
        await self.does('DeleteEntity', entity)

    # --- types and statuses -----------------------------------------------

    async def offered(self, project: str, kind: str) -> list[str]:
        """The slugs a project's controls list for a kind: the built-in ones, then its own."""
        [builtins] = await self.find(BUILTIN_SET, key='tracks.builtins')
        built_in = in_order(await self.find(KINDS[kind], parent_id=builtins['entity_id']))
        own = in_order(await self.find(KINDS[kind], parent_id=project))
        taken = {e['slug'] for e in own}
        return [e['slug'] for e in built_in if e['slug'] not in taken] + [e['slug'] for e in own]

    async def built_in(self, kind: str, slug: str) -> dict:
        [builtins] = await self.find(BUILTIN_SET, key='tracks.builtins')
        return next(e for e in await self.find(KINDS[kind], parent_id=builtins['entity_id']) if e['slug'] == slug)

    async def adds_a_work_item_type(self, project: str, slug: str, name: str, level: int = 3, **fields) -> str:
        return (await self.does('CreateWorkItemType', project, slug=slug, name=name, level=level, **fields))['type_id']

    async def adds_an_artifact_type(self, project: str, slug: str, name: str) -> str:
        return (await self.does('CreateArtifactType', project, slug=slug, name=name))['type_id']

    async def adds_a_status(self, project: str, slug: str, name: str) -> str:
        return (await self.does('CreateStatus', project, slug=slug, name=name))['status_id']

    # --- work items and boards --------------------------------------------

    async def creates(self, type_: str, title: str, inside: str, **fields) -> str:
        return (await self.does('CreateWorkItem', inside, title=title, type=type_, **fields))['work_item_id']

    async def sets(self, item: str, **fields) -> dict:
        return await self.tries('UpdateWorkItem', item, **fields)

    async def moves(self, item: str, into: str) -> dict:
        return await self.tries('MoveWorkItem', item, parent_id=into)

    async def puts_first(self, item: str) -> None:
        await self.does('ReorderChild', item, to_start=True)

    async def outline(self, parent: str) -> list[str]:
        return [i['title'] for i in in_order(await self.find(WORK_ITEM, parent_id=parent))]

    async def creates_a_board(self, project: str, name: str, **fields) -> str:
        return (await self.does('CreateBoard', project, name=name, **fields))['board_id']

    async def board(self, board: str) -> dict:
        """The board as the web client draws it: each column's card titles, by status slug."""
        shown = await self.get(board)
        project = shown['parent_id']
        statuses = set(await self.offered(project, 'status'))
        cards = await self._under(project)
        cards = [c for c in cards if not shown['types'] or c['type'] in shown['types']]
        return {slug: [c['title'] for c in in_order(cards) if c['status'] == slug]
                for slug in shown['statuses'] if slug in statuses}

    async def _under(self, ancestor: str, type_id: str = WORK_ITEM) -> list:
        page = await self.call('POST', 'list_entities/', {
            'type_ids': [type_id], 'limit': 100,
            'where': {'contains_value': {'field': 'ancestor_ids', 'value': ancestor}},
        })
        return page['entities']

    async def items_referring_to(self, entity: str) -> list[str]:
        page = await self.call('POST', 'list_entities/', {
            'type_ids': [WORK_ITEM], 'limit': 100, 'where': {'contains_value': {'field': 'refs', 'value': entity}},
        })
        return [i['title'] for i in page['entities']]

    # --- artifacts and review ---------------------------------------------

    async def attaches(self, item: str, type_: str, links: list, title: str = None) -> str:
        fields = {'title': title} if title else {}
        return (await self.does('AttachArtifact', item, type=type_, links=links, **fields))['artifact_id']

    async def requests_review(self, artifact: str, of: 'Person' = None) -> str:
        fields = {'reviewer': await of.entity_id()} if of else {}
        return (await self.does('RequestReview', artifact, **fields))['review_id']

    async def approves(self, review: str, **fields) -> dict:
        return await self.tries('DecideReview', review, decision='approved', **fields)

    async def approves_as_reviewer(self, review: str, **fields) -> dict:
        """Approves a review that asks this person, which needs only read access to the project."""
        return await self.tries('DecideAsReviewer', review, decision='approved', **fields)

    async def requests_changes(self, review: str, note: str = None, **fields) -> dict:
        if note is not None:
            fields['note'] = note
        return await self.tries('DecideReview', review, decision='changes_requested', **fields)

    async def status_of(self, artifact: str) -> str:
        shown = await self.get(artifact)
        return review_status(await self.get(shown['latest_review']) if shown.get('latest_review') else None)

    async def rounds_of(self, artifact: str) -> list:
        """An artifact's review history, oldest first: `(decision or 'open', note)`."""
        return [(r.get('decision') or 'open', r.get('note') or '')
                for r in in_order(await self.find(REVIEW, parent_id=artifact))]

    async def pipeline(self, project: str) -> dict:
        """The project's artifacts by title, with the review status each shows."""
        return {a['title']: await self.status_of(a['entity_id']) for a in await self._under(project, ARTIFACT)}

    async def inbox(self) -> dict:
        """The three inbox lists as the web client builds them (TRACKS_TDD.md, Appendix G): artifact titles."""
        me = await self.entity_id()
        async def listed(where):
            return (await self.call('POST', 'list_entities/', {'type_ids': [REVIEW], 'limit': 100, 'where': where}))['entities']
        equal = lambda field, value: {'equal': {'field': field, 'value': value}}
        async def current(reviews):
            rows = []
            for review in reviews:
                artifact = await self.get(review['parent_id'])
                if artifact.get('latest_review') == review['entity_id']:
                    rows.append((review, artifact))
            return rows
        needs = await current(await listed({'all_of': [equal('reviewer', me), equal('decision', None)]}))
        mine = {review['entity_id'] for review, _ in needs}
        waiting = await current(await listed({'any_of': [
            {'all_of': [equal('requested_by', me), equal('decision', None)]},
            {'all_of': [equal('decision', 'changes_requested'), equal('decided_by', me)]},
        ]}))
        decided = [r for r in await self.find(REVIEW) if r.get('decision')]
        titles = {}
        for review in decided:
            titles[review['entity_id']] = (await self.get(review['parent_id']))['title']
        return {
            'needs_my_review': [a['title'] for _, a in needs],
            'waiting_on_others': [a['title'] for r, a in waiting if r['entity_id'] not in mine],
            'recently_decided': [titles[r['entity_id']] for r in decided],
        }

    # --- comments ---------------------------------------------------------

    async def comments_on(self, subject: str, body: str) -> str:
        return (await self.does('AddComment', subject, body=body))['comment_id']

    async def replies_to(self, comment: str, body: str) -> str:
        return (await self.does('AddComment', comment, body=body))['comment_id']

    async def resolves(self, thread: str) -> dict:
        return await self.tries('EditComment', thread, resolved=True)

    async def reopens(self, thread: str) -> dict:
        return await self.tries('EditComment', thread, resolved=False)

    async def edits(self, comment: str, body: str) -> dict:
        return await self.tries('EditComment', comment, body=body)

    async def activity_of(self, subject: str) -> list:
        """A subject's threads as its activity shows them: `(body, resolved, [reply bodies])`, oldest first."""
        feed = []
        for thread in in_order(await self.find(COMMENT, parent_id=subject)):
            replies = in_order(await self.find(COMMENT, parent_id=thread['entity_id']))
            feed.append((thread['body'], thread['resolved'], [r['body'] for r in replies]))
        return feed

    # --- an agent acting for this person over MCP -------------------------

    async def agent_opens(self, at: str) -> str:
        result = await self.mcp_tool('open', at=at)
        assert not result.get('isError'), result
        return result['content'][0]['text']

    async def agent_calls(self, at: str, tool: str, **params) -> dict:
        """The call's JSON, or `{'refused': text}` when the agent is told no."""
        result = await self.mcp_tool('call', at=at, tool=tool, params=params)
        text = result['content'][0]['text']
        if result.get('isError'):
            return {'refused': text}
        return json.loads(text)


class TracksDsl(Dsl):
    actor_class = Person
