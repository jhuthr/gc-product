from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import CreateEntity, SetAttributes

from tracks.entities import Board, WorkItem
from tracks.strategies import CreateBoard, UpdateBoard
from tracks.tests.support import REFUSED, TracksTestCase

BUILT_IN = ['not_started', 'started', 'blocked', 'completed']


class BoardTests(TracksTestCase):
    async def test_a_board_without_statuses_stores_every_status_the_project_has(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        await self.status(andrew, project_id)

        board_id = await self.board(andrew, project_id, ' Delivery ')

        board = await self.get_entity(andrew, board_id)
        self.assertEqual((board.name, board.types, board.statuses), ('Delivery', [], BUILT_IN + ['in_qa']))
        self.assertEqual(board.parent_id, project_id)

    async def test_a_board_keeps_the_types_and_columns_chosen_in_order(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)

        board_id = await self.board(andrew, project_id, types=['story', 'bug'], statuses=['completed', 'started'])

        board = await self.get_entity(andrew, board_id)
        self.assertEqual((board.types, board.statuses), (['story', 'bug'], ['completed', 'started']))

    async def test_a_board_names_only_slugs_the_project_has(self):
        andrew = await self.create_user('andrew')
        project_id, other_id = await self.project(andrew), await self.project(andrew, 'Other')
        await self.status(andrew, other_id)
        board_id = await self.board(andrew, project_id)

        for fields in ({'types': ['saga']}, {'statuses': ['in_qa']}, {'statuses': ['started', 'started']},
                       {'types': ['Story']}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.board(andrew, project_id, **fields)
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, UpdateBoard, board_id, **fields)

        self.assertEqual(len(await self.listed(andrew, Board, parent_id=project_id)), 1)

    async def test_a_status_added_later_is_a_column_once_the_board_adds_it(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        board_id = await self.board(andrew, project_id)

        await self.status(andrew, project_id)
        self.assertEqual((await self.get_entity(andrew, board_id)).statuses, BUILT_IN)
        await self.run_as(andrew, UpdateBoard, board_id, statuses=['not_started', 'in_qa', 'completed'])

        self.assertEqual((await self.get_entity(andrew, board_id)).statuses, ['not_started', 'in_qa', 'completed'])

    async def test_update_sets_only_what_it_names(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        board_id = await self.board(andrew, project_id, types=['story'])

        await self.run_as(andrew, UpdateBoard, board_id, name='Stories')
        await self.run_as(andrew, UpdateBoard, board_id, statuses=[])

        board = await self.get_entity(andrew, board_id)
        self.assertEqual((board.name, board.types, board.statuses), ('Stories', ['story'], []))
        await self.run_as(andrew, UpdateBoard, board_id, types=[])
        self.assertEqual((await self.get_entity(andrew, board_id)).types, [])
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, UpdateBoard, board_id)

    async def test_a_board_is_a_query_and_holds_nothing(self):
        andrew, project_id, epic_id, *_ = await self.story()
        board_id = await self.board(andrew, project_id)
        before = (await self.get_entity(andrew, board_id)).version

        await self.update(andrew, epic_id, status='started')
        with self.assertRaises(REFUSED):
            await self.item(andrew, board_id)
        with self.assertRaises(REFUSED):
            await self.move(andrew, epic_id, board_id)

        self.assertEqual((await self.get_entity(andrew, board_id)).version, before)
        await self.delete(andrew, board_id)
        self.assertFalse(await self.gone(andrew, epic_id))

    async def test_a_boards_cards_are_found_by_project_type_and_status(self):
        from graphcore.public.persistence import AllOf, ContainsValue, InValues
        andrew, project_id, epic_id, feature_id, story_id = await self.story()
        other_id = await self.project(andrew, 'Other')
        await self.item(andrew, other_id, 'Elsewhere', 'story', status='started')
        await self.update(andrew, story_id, status='started')
        await self.update(andrew, feature_id, status='started')

        cards = await self.listed(andrew, WorkItem, where=AllOf((
            ContainsValue('ancestor_ids', project_id), InValues('type', ['story', 'bug']), InValues('status', ['started']))))

        self.assertEqual([card.entity_id for card in cards], [story_id])

    async def test_a_board_lives_only_in_a_project_and_only_tracks_writes_it(self):
        andrew, project_id, epic_id, *_ = await self.story()
        board_id = await self.board(andrew, project_id)

        for target in (epic_id, board_id, None):
            with self.assertRaises(REFUSED):
                await self.board(andrew, target)
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, CreateEntity.request_constructor(project_id, Board.get_entity_type_id()))
        with self.assertRaises(REFUSED):
            await self.run_strategy(andrew, SetAttributes.request_constructor(board_id, attribute_map={'x': 1}))
        with self.assertRaises(REFUSED):
            await self.reparent(andrew, board_id, epic_id)
        with self.assertRaises(InvalidRequest):
            await self.run_as(andrew, CreateBoard, project_id)
