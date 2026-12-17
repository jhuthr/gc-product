"""Tracks' vocabulary for spec tests: the only module that knows strategy names, request shapes and
type ids. Scenarios reach the app the way its clients do: the HTTP API, the WebSocket and `/mcp`.

Scenarios name horizons, stages and types as people do, by name; this module turns the names into ids."""
import asyncio
import json
from datetime import datetime, timedelta, timezone

from graphcore.public.live_testing import Actor, Dsl, HttpError, strategy

PROJECT, WORK_ITEM, WORK_ITEM_TYPE, STAGE_RUN, BOARD_VIEW, COMMENT = (
    'tracks.Project', 'tracks.WorkItem', 'tracks.WorkItemType', 'tracks.StageRun', 'tracks.BoardView', 'tracks.Comment')
CATALOG = 'tracks.Catalog'
PULL_REQUEST = 'https://example.com/acme/app/pull/42'
PLAN = '**Goal.** Prorate upgrades.\n\n1. Add a proration line to the invoice.'


def succeeded(outcome: dict) -> dict:
    assert outcome['status'] == 'succeeded', outcome
    return outcome['ret_val']


def refused(outcome: dict, code: str = None) -> bool:
    """Whether the run was turned away, with `code` when one is named."""
    if outcome['status'] == 'succeeded':
        return False
    return code is None or outcome.get('error_code') == code


def in_order(entities: list) -> list:
    return sorted(entities, key=lambda e: (e['sibling_position'], e['entity_id']))


def from_now(**delta) -> str:
    """A moment that far from now, negative for the past."""
    return (datetime.now(timezone.utc) + timedelta(**delta)).isoformat()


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
        return [p['name'] for p in await self.find(PROJECT, owner=await self.entity_id())]

    async def renames(self, project: str, **fields) -> dict:
        return await self.tries('UpdateProject', project, **fields)

    async def shares(self, project: str, with_: 'Person', as_: str = 'viewer') -> None:
        await self.does('CreateGrant', project, subject_id=await with_.entity_id(), role_name=as_)

    async def tries_to_share(self, entity: str, with_: 'Person', as_: str = 'viewer') -> dict:
        return await self.tries('CreateGrant', entity, subject_id=await with_.entity_id(), role_name=as_)

    async def deletes(self, entity: str) -> dict:
        return await self.tries('DeleteEntity', entity)

    # --- horizons -----------------------------------------------------------

    async def horizons_of(self, project: str) -> list[str]:
        """The project's horizons by name, soonest first."""
        return [h['name'] for h in (await self.get(project))['horizons']]

    async def _horizon(self, project: str, name: str) -> str:
        """The id of the horizon called `name`; the name itself when the project has none, so the app refuses it."""
        if name is None:
            return None
        ids = {h['name']: h['id'] for h in (await self.get(project))['horizons']}
        return ids.get(name, name.lower())

    async def intake_of(self, project: str) -> str:
        """The name of the horizon new items land in, or None when the project has no intake."""
        shown = await self.get(project)
        return next((h['name'] for h in shown['horizons'] if h['id'] == shown['intake']), None)

    async def arranges_horizons(self, project: str, names: list, renaming: dict = None, move_items_to: str = None,
                                intake: str = ...) -> dict:
        """Sets the project's horizons to `names`, in that order. A name the project has keeps its horizon;
        `renaming` maps a new name to the horizon it was; any other name is a new horizon. Items of a horizon
        left out go to `move_items_to`, a name in `names`. `intake` names the horizon new items land in, or is
        None for no intake; left out, the request does not mention it."""
        before = {h['name']: h['id'] for h in (await self.get(project))['horizons']}
        renaming = renaming or {}
        horizons = []
        for name in names:
            kept = before.get(renaming.get(name, name))
            horizons.append({'id': kept, 'name': name} if kept else {'name': name})
        fields = {}
        if move_items_to is not None:
            fields['move_items_to'] = before.get(renaming.get(move_items_to, move_items_to), move_items_to.lower())
        if intake is not ...:
            fields['intake'] = intake and before.get(renaming.get(intake, intake), intake.lower())
        return await self.tries('SetHorizons', project, horizons=horizons, **fields)

    async def board(self, project: str) -> dict:
        """The project's work as the web client draws it: each horizon's item titles, top to bottom."""
        horizons = (await self.get(project))['horizons']
        items = in_order(await self.find(WORK_ITEM, parent_id=project))
        return {h['name']: [i['title'] for i in items if i['horizon'] == h['id']] for h in horizons}

    # --- types and stages ---------------------------------------------------

    async def types_of(self, project: str) -> dict:
        """The project's work item types by slug, each with its stage names in order."""
        return {t['slug']: [s['name'] for s in t['stages']] for t in in_order(await self.find(WORK_ITEM_TYPE, parent_id=project))}

    async def type_called(self, project: str, slug: str) -> dict:
        [found] = await self.find(WORK_ITEM_TYPE, parent_id=project, slug=slug)
        return found

    async def adds_a_type(self, project: str, slug: str, name: str, stages: list = (), starts_in: str = None, **fields) -> dict:
        """`stages` are names (work stages), or dicts with `name` and any of `kind` ('work' or 'review'),
        `doer` and `hands_over` (an artifact's id)."""
        if starts_in is not None:
            fields['start_in'] = await self._horizon(project, starts_in)
        stages = [{'name': s} if isinstance(s, str) else s for s in stages]
        return await self.tries('CreateWorkItemType', project, slug=slug, name=name, stages=stages, **fields)

    async def sets_the_stages(self, project: str, slug: str, names: list, renaming: dict = None) -> dict:
        """Sets a type's stages to `names`, in that order: a name the type has keeps its stage, `renaming` maps a
        new name to the stage it was, and any other name is a new stage."""
        kind, renaming = await self.type_called(project, slug), renaming or {}
        before = {s['name']: s for s in kind['stages']}
        stages = []
        for name in names:
            kept = before.get(renaming.get(name, name))
            stages.append({**kept, 'name': name} if kept else {'name': name})
        return await self.tries('UpdateWorkItemType', kind['entity_id'], stages=stages)

    async def sets_artifacts(self, project: str, artifacts: list) -> dict:
        return await self.tries('SetArtifacts', project, artifacts=artifacts)

    async def artifacts_of(self, project: str) -> dict:
        """The project's artifacts: name to form."""
        return {d['name']: d['form'] for d in (await self.get(project))['artifacts']}

    async def changes_the_type(self, project: str, slug: str, starts_in: str = ..., **fields) -> dict:
        if starts_in is not ...:
            fields['start_in'] = await self._horizon(project, starts_in)
        return await self.tries('UpdateWorkItemType', (await self.type_called(project, slug))['entity_id'], **fields)

    async def deletes_the_type(self, project: str, slug: str) -> dict:
        return await self.tries('DeleteWorkItemType', (await self.type_called(project, slug))['entity_id'])

    async def the_type_catalog(self) -> dict:
        """The built-in types by slug, each with its stage names in order."""
        return await self.types_of(await self._catalog())

    async def adds_from_the_catalog(self, project: str, slug: str, **fields) -> dict:
        [built_in] = await self.find(WORK_ITEM_TYPE, parent_id=await self._catalog(), slug=slug)
        return await self.tries('CreateWorkItemType', project, copy_of=built_in['entity_id'], **fields)

    async def tries_to_change_the_catalog(self, slug: str, **fields) -> dict:
        [built_in] = await self.find(WORK_ITEM_TYPE, parent_id=await self._catalog(), slug=slug)
        return await self.tries('UpdateWorkItemType', built_in['entity_id'], **fields)

    async def _catalog(self) -> str:
        [root] = await self.find(CATALOG)
        return root['entity_id']

    # --- work items ---------------------------------------------------------

    async def _item_fields(self, project: str, fields: dict) -> dict:
        """Request fields from a scenario's words: `in_` and `starts_in` name horizons, `owner` and `agent`
        are people or entities, `under` is the item above, `not_before` a moment."""
        out = dict(fields)
        if 'in_' in out:
            out['horizon'] = await self._horizon(project, out.pop('in_'))
        if 'starts_in' in out:
            out['start_in'] = await self._horizon(project, out.pop('starts_in'))
        if 'owner' in out:
            out['owned_by'] = await out.pop('owner').entity_id()
        if 'under' in out:
            out['parent_item'] = out.pop('under')
        return out

    async def tries_to_create(self, type_: str, title: str, project: str, **fields) -> dict:
        return await self.tries('CreateWorkItem', project, title=title, type=type_, **await self._item_fields(project, fields))

    async def creates(self, type_: str, title: str, project: str, **fields) -> str:
        return succeeded(await self.tries_to_create(type_, title, project, **fields))['work_item_id']

    async def sets(self, item: str, **fields) -> dict:
        project = (await self.get(item))['parent_id']
        return await self.tries('UpdateWorkItem', item, **await self._item_fields(project, fields))

    async def places(self, item: str, in_: str = None, before: str = None, after: str = None) -> dict:
        fields = {name: value for name, value in (('before', before), ('after', after)) if value}
        if in_ is not None:
            fields['horizon'] = await self._horizon((await self.get(item))['parent_id'], in_)
        return await self.tries('PlaceWorkItem', item, **fields)

    async def label_of(self, item: str) -> str:
        shown = await self.get(item)
        return f"{(await self.get(shown['parent_id']))['prefix']}-{shown['number']}"

    async def under(self, item: str) -> list[str]:
        """The titles of the items directly under `item`."""
        return [i['title'] for i in in_order(await self.find(WORK_ITEM, parent_item=item))]

    # --- starting, stages and done ------------------------------------------

    async def progress_of(self, item: str) -> str:
        """How far along an item is, as its card says: `not started`, `done`, or the name of the stage it is
        in: `Plan`, `Plan review`."""
        shown = await self.get(item)
        if shown['done_at'] is not None:
            return 'done'
        if shown['stage'] is None:
            return 'not started'
        kind = await self.type_called(shown['parent_id'], shown['type'])
        name = next((s['name'] for s in kind['stages'] if s['id'] == shown['stage']), shown['stage'])
        return name

    async def starts(self, item: str) -> dict:
        return await self.tries('StartWorkItem', item)

    async def submits(self, item: str, content: str = None) -> dict:
        """Hands over the work stage the item is in, with `content`: any text, a document, or an entity id."""
        return await self.tries('SubmitStage', item, **({'content': content} if content is not None else {}))

    async def moves_to(self, item: str, stage: str) -> dict:
        """Moves the item by hand to the stage of its type with this name."""
        shown = await self.get(item)
        kind = await self.type_called(shown['parent_id'], shown['type'])
        stage_id = next((s['id'] for s in kind['stages'] if s['name'] == stage), stage)
        return await self.tries('MoveToStage', item, stage=stage_id)

    async def approves(self, item: str, **fields) -> dict:
        return await self.tries('DecideStage', item, decision='approved', **fields)

    async def requests_changes(self, item: str, note: str = None) -> dict:
        fields = {'note': note} if note is not None else {}
        return await self.tries('DecideStage', item, decision='changes_requested', **fields)

    async def marks_done(self, item: str) -> dict:
        return await self.tries('CompleteWorkItem', item)

    async def reopens(self, item: str) -> dict:
        return await self.tries('ReopenWorkItem', item)

    async def runs_of(self, item: str) -> list:
        """An item's history, oldest first: `(stage name, attempt, how it ended)`, where the end is `approved`,
        `changes_requested`, `submitted` or `open`."""
        return [(r['stage_name'], r['attempt'], r['decision'] or ('submitted' if r['submitted_at'] else 'open'))
                for r in in_order(await self.find(STAGE_RUN, parent_id=item))]

    async def latest_run(self, item: str) -> dict:
        return in_order(await self.find(STAGE_RUN, parent_id=item))[-1]

    # --- agents on work items ----------------------------------------------

    async def creates_an_agent(self, name: str) -> str:
        agent = (await self.does('CreateAgent', name=name))['agent_id']
        self.dsl.cleanup(lambda: self.tries('DeleteEntity', agent))
        return agent

    async def sets_default_agent(self, agent) -> dict:
        return await self.does('SetDefaultAgent', agent=agent)

    async def starts_an_agent_on(self, item: str, **fields) -> dict:
        return await self.tries('StartAgent', item, **fields)

    async def conversations_in(self, item: str) -> list:
        """The conversations kept in an item, as `(agent, title)`, the most recently active last."""
        found = sorted(await self.find('agents.Conversation', parent_id=item),
                       key=lambda c: (c.get('last_active_at') or 0, c['entity_id']))
        return [(c['agent_id'], c['title']) for c in found]

    async def asked_in(self, item: str) -> list:
        """What the agent was asked in the item's latest conversation, in order, waiting a moment for it."""
        for _ in range(40):
            found = sorted(await self.find('agents.Conversation', parent_id=item),
                           key=lambda c: (c.get('last_active_at') or 0, c['entity_id']))
            if found:
                messages = in_order(await self.find('agents.Message', parent_id=found[-1]['entity_id']))
                asked = [m['content'] for m in messages if m['role'] == 'user']
                if asked:
                    return asked
            await asyncio.sleep(0.25)
        return []

    async def attached_to(self, item: str) -> list:
        return [s['name'] for s in await self.find('sandbox.Sandbox', parent_id=item)]

    # --- links and layouts --------------------------------------------------

    async def links(self, item: str, key: str, to: str = None) -> dict:
        """Links the item to `to` under `key`; `to` None unlinks it."""
        return await self.tries('SetLink', item, key=key, entity_id=to)

    async def links_of(self, item: str) -> dict:
        return (await self.get(item)).get('links') or {}

    async def lays_out(self, project: str, slug: str, tabs: list, **fields) -> dict:
        """Gives a type's items these tabs, in order; `tabs` are kinds, or `(key, name, accepts)` for a linked tab."""
        given = [{'kind': each} if isinstance(each, str) else {'kind': 'linked', 'key': each[0], 'name': each[1], 'accepts': each[2]} for each in tabs]
        return await self.changes_the_type(project, slug, layout={'tabs': given, **fields})

    async def tabs_of(self, project: str, slug: str) -> list:
        """A type's saved tabs: a kind, or the key of a linked tab."""
        return [tab['key'] if tab['kind'] == 'linked' else tab['kind'] for tab in (await self.type_called(project, slug))['layout'].get('tabs', [])]

    # --- boards -------------------------------------------------------------

    async def _boards(self, project: str, **fields) -> list:
        """The project's boards this person sees, as a client lists them: by the project they name. The ones
        everyone sees come first, in their order, then this person's own."""
        found = await self.find(BOARD_VIEW, project=project, **fields)
        return sorted(found, key=lambda b: (b['parent_id'] is None, b['sibling_position'] or 0, b['entity_id']))

    async def boards_of(self, project: str) -> list[str]:
        return [b['name'] for b in await self._boards(project)]

    async def board_called(self, project: str, name: str) -> dict:
        [found] = await self._boards(project, name=name)
        return found

    async def sees_board(self, project: str, name: str) -> bool:
        return name in await self.boards_of(project)

    async def creates_a_board(self, project: str, name: str, show_count: bool = False, personal: bool = False, **filter_) -> dict:
        """A board for everyone on the project, or with `personal` one only this person sees."""
        fields = {'personal': True} if personal else {}
        return await self.tries('CreateBoardView', project, name=name, filter=filter_, show_count=show_count, **fields)

    async def changes_the_board(self, project: str, board: str, **fields) -> dict:
        return await self.tries('UpdateBoardView', (await self.board_called(project, board))['entity_id'], **fields)

    async def shown_by(self, project: str, board: str) -> list[str]:
        """The open items a board shows this person, as a client applies its filter (TRACKS_TDD.md, Boards):
        titles in the project's order."""
        filter_ = (await self.board_called(project, board))['filter']
        me = await self.entity_id()
        items = {i['entity_id']: i for i in await self.find(WORK_ITEM, parent_id=project)}
        reviews = {(t['slug'], s['id']) for t in await self.find(WORK_ITEM_TYPE, parent_id=project)
                   for s in t['stages'] if s['kind'] == 'review'}

        def state(item) -> str:
            if item['stage'] is None:
                waits = [items[w] for w in item['waits_for'] if w in items]
                return 'blocked' if any(w['done_at'] is None for w in waits) else 'not_started'
            return 'in_review' if (item['type'], item['stage']) in reviews else 'in_progress'

        def inside(item, scope) -> bool:
            seen = set()
            while item['parent_item'] and item['parent_item'] not in seen:
                if item['parent_item'] == scope:
                    return True
                seen.add(item['parent_item'])
                item = items.get(item['parent_item']) or {'parent_item': None}
            return False

        def shown(item) -> bool:
            return (item['done_at'] is None
                    and (not filter_.get('types') or item['type'] in filter_['types'])
                    and (not filter_.get('scope') or inside(item, filter_['scope']))
                    and (not filter_.get('owners') or item['owned_by'] in [me if o == 'me' else o for o in filter_['owners']])
                    and (not filter_.get('agents') or (item['agent'] or 'none') in filter_['agents'])
                    and (not filter_.get('labels') or set(item['labels']) & set(filter_['labels']))
                    and (not filter_.get('states') or state(item) in filter_['states']))

        return [i['title'] for i in in_order(items.values()) if shown(i)]

    # --- comments -----------------------------------------------------------

    async def comments_on(self, item: str, body: str) -> str:
        return (await self.does('AddComment', item, body=body))['comment_id']

    async def replies_to(self, comment: str, body: str) -> str:
        return (await self.does('AddComment', comment, body=body))['comment_id']

    async def resolves(self, thread: str) -> dict:
        return await self.tries('EditComment', thread, resolved=True)

    async def reopens_thread(self, thread: str) -> dict:
        return await self.tries('EditComment', thread, resolved=False)

    async def edits(self, comment: str, body: str) -> dict:
        return await self.tries('EditComment', comment, body=body)

    async def threads_of(self, item: str) -> list:
        """An item's threads as it shows them: `(body, resolved, [reply bodies])`, oldest first."""
        feed = []
        for thread in in_order(await self.find(COMMENT, parent_id=item)):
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

    async def upkeep_runs(self) -> None:
        """Tracks' periodic upkeep runs on the worker, as it does every minute."""
        await self.operator.run_periodic('tracks', 'start_due')
