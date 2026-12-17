from graphcore.public.errors import InvalidRequest
from graphcore.public.persistence import Equal

from tracks.entities import BoardView
from tracks.strategies import CreateBoardView, UpdateBoardView
from tracks.tests.support import REFUSED, TracksTestCase


class BoardTests(TracksTestCase):
    async def board(self):
        andrew = await self.create_user('andrew')
        return andrew, await self.project(andrew)

    async def test_a_new_project_has_three_boards_in_order(self):
        andrew, project_id = await self.board()

        views = sorted(await self.listed(andrew, BoardView, parent_id=project_id), key=lambda v: v.sibling_position)

        self.assertEqual([(v.name, v.filter, v.show_count, v.shown_as) for v in views], [
            ('All work', {'types': ['task', 'code', 'bug', 'research', 'design_doc']}, False, 'board'),
            ('My reviews', {'owners': ['me'], 'states': ['in_review']}, True, 'list'),
            ('Roadmap', {'types': ['epic', 'feature']}, False, 'board')])

    async def test_a_board_is_a_name_a_filter_and_whether_it_counts(self):
        andrew, project_id = await self.board()
        epic = await self.item(andrew, project_id, 'Checkout', 'epic')

        view_id = await self.view(andrew, project_id, '  Urgent bugs ', show_count=True, filter={
            'types': ['bug'], 'scope': epic, 'owners': ['me', andrew.principal_entity_id], 'agents': ['none', project_id],
            'labels': ['urgent'], 'states': ['blocked', 'in_progress']})

        view = await self.get(andrew, view_id)
        self.assertEqual((view.name, view.show_count, view.parent_id, view.project), ('Urgent bugs', True, project_id, project_id))
        self.assertEqual(view.filter, {
            'types': ['bug'], 'scope': epic, 'owners': ['me', andrew.principal_entity_id], 'agents': ['none', project_id],
            'labels': ['urgent'], 'states': ['blocked', 'in_progress']})

    async def test_a_board_without_a_filter_shows_everything_and_does_not_count(self):
        andrew, project_id = await self.board()

        view = await self.get(andrew, await self.view(andrew, project_id, 'Everything'))

        self.assertEqual((view.filter, view.show_count), ({}, False))

    async def test_only_the_parts_that_narrow_are_stored(self):
        andrew, project_id = await self.board()

        view_id = await self.view(andrew, project_id, filter={'types': [], 'scope': None, 'labels': ['q3'], 'states': []})
        self.assertEqual((await self.get(andrew, view_id)).filter, {'labels': ['q3']})
        await self.update_view(andrew, view_id, filter={'labels': [], 'owners': ['me']})

        self.assertEqual((await self.get(andrew, view_id)).filter, {'owners': ['me']})

    async def test_a_filter_has_only_the_known_parts_with_known_values(self):
        andrew, project_id = await self.board()
        view_id = await self.view(andrew, project_id)

        for bad in ({'horizon': 'now'}, {'types': ['Bug']}, {'types': ['bug', 'bug']}, {'states': ['done']},
                    {'owners': ['andrew']}, {'agents': ['me']}, {'scope': 'checkout'}, {'labels': ['x' * 33]}, {'types': 'bug'}):
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.view(andrew, project_id, filter=bad)
            with self.assertRaises(InvalidRequest, msg=bad):
                await self.update_view(andrew, view_id, filter=bad)

        self.assertEqual((await self.get(andrew, view_id)).filter, {})

    async def test_a_board_needs_a_name_and_belongs_to_a_project(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id)

        for fields in ({}, {'name': ''}, {'name': '  '}, {'name': 'x' * 256}, {'name': 'ok', 'columns': []}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, CreateBoardView, project_id, **fields)
        for target in (item_id, None):
            for personal in (False, True):
                with self.assertRaises(REFUSED, msg=(target, personal)):
                    await self.view(andrew, target, personal=personal)
        with self.assertRaises(InvalidRequest):
            await self.view(andrew, project_id, personal='yes')

    async def test_an_update_sets_only_the_fields_it_names(self):
        andrew, project_id = await self.board()
        view_id = await self.view(andrew, project_id, filter={'types': ['bug']}, show_count=True)

        await self.update_view(andrew, view_id, name=' Defects ')
        await self.update_view(andrew, view_id, show_count=False)
        self.assertEqual((await self.get(andrew, view_id)).shown_as, 'board')
        await self.update_view(andrew, view_id, shown_as='list')

        view = await self.get(andrew, view_id)
        self.assertEqual((view.name, view.filter, view.show_count, view.shown_as), ('Defects', {'types': ['bug']}, False, 'list'))
        for fields in ({}, {'name': ' '}, {'show_count': 'yes'}, {'shown_as': 'columns'}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, UpdateBoardView, view_id, **fields)

    async def test_a_new_filter_replaces_the_old_one_whole(self):
        andrew, project_id = await self.board()
        view_id = await self.view(andrew, project_id, filter={'types': ['bug'], 'labels': ['urgent']})

        await self.update_view(andrew, view_id, filter={'states': ['in_review']})

        self.assertEqual((await self.get(andrew, view_id)).filter, {'states': ['in_review']})

    async def test_a_board_is_deleted_and_the_project_keeps_its_items(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, type='bug')
        view_id = await self.view(andrew, project_id, filter={'types': ['bug']})

        await self.delete(andrew, view_id)

        self.assertTrue(await self.gone(andrew, view_id))
        self.assertFalse(await self.gone(andrew, item_id))

    async def test_every_board_of_a_project_can_be_deleted(self):
        andrew, project_id = await self.board()

        for view in await self.listed(andrew, BoardView, parent_id=project_id):
            await self.delete(andrew, view.entity_id)

        self.assertEqual(await self.listed(andrew, BoardView, parent_id=project_id), [])

    async def test_changing_a_board_changes_no_item(self):
        andrew, project_id = await self.board()
        item_id = await self.item(andrew, project_id, type='bug')
        version = (await self.get(andrew, item_id)).version
        view_id = await self.view(andrew, project_id)

        await self.update_view(andrew, view_id, filter={'types': ['epic']})

        self.assertEqual((await self.get(andrew, item_id)).version, version)


class SharedAndPersonalBoardTests(TracksTestCase):
    """A board inside its project is everyone's; one made with `personal` is its creator's alone."""

    async def boards(self, principal, project_id) -> list:
        """The names of the project's boards as a client lists them for this person."""
        return sorted(board.name for board in await self.listed(principal, BoardView, where=Equal('project', project_id)))

    async def test_a_shared_board_is_inside_the_project_and_everyone_on_it_sees_it(self):
        andrew, carl, dana, project_id = await self.team()

        board_id = await self.view(carl, project_id, 'Bugs', personal=False, filter={'types': ['bug']})

        board = await self.get(dana, board_id)
        self.assertEqual((board.parent_id, board.project, board.filter), (project_id, project_id, {'types': ['bug']}))
        for reader in (andrew, carl, dana):
            self.assertEqual(await self.boards(reader, project_id), ['All work', 'Bugs', 'My reviews', 'Roadmap'])
        await self.update_view(andrew, board_id, name='Defects')
        with self.assertRaises(REFUSED):
            await self.update_view(dana, board_id, name='Mine')
        with self.assertRaises(REFUSED):
            await self.delete(dana, board_id)
        await self.delete(carl, board_id)

    async def test_a_personal_board_has_no_parent_names_its_project_and_is_its_creators(self):
        andrew, carl, _, project_id = await self.team()

        board_id = await self.view(carl, project_id, ' My bugs ', personal=True, show_count=True,
                                   filter={'types': ['bug'], 'owners': ['me']})

        board = await self.get(carl, board_id)
        self.assertEqual((board.name, board.parent_id, board.project, board.owner),
                         ('My bugs', None, project_id, carl.principal_entity_id))
        self.assertEqual((board.filter, board.show_count), ({'types': ['bug'], 'owners': ['me']}, True))
        self.assertNotIn(board_id, (await self.get(andrew, project_id)).children_ids)

    async def test_only_its_creator_sees_a_personal_board(self):
        andrew, carl, dana, project_id = await self.team()

        board_id = await self.view(carl, project_id, 'My bugs', personal=True)

        self.assertEqual(await self.boards(carl, project_id), ['All work', 'My bugs', 'My reviews', 'Roadmap'])
        for other in (andrew, dana):
            self.assertEqual(await self.boards(other, project_id), ['All work', 'My reviews', 'Roadmap'])
            self.assertTrue(await self.gone(other, board_id))
        self.assertEqual(len(await self.listed(carl, BoardView, parent_id=project_id)), 3)

    async def test_two_people_keep_personal_boards_of_one_project_apart(self):
        andrew, carl, _, project_id = await self.team()
        other = await self.project(andrew, 'Growth')

        await self.view(andrew, project_id, "Andrew's", personal=True)
        await self.view(carl, project_id, "Carl's", personal=True)
        await self.view(andrew, other, 'Elsewhere', personal=True)

        self.assertEqual(await self.boards(andrew, project_id), ['All work', "Andrew's", 'My reviews', 'Roadmap'])
        self.assertEqual(await self.boards(carl, project_id), ['All work', "Carl's", 'My reviews', 'Roadmap'])

    async def test_its_creator_changes_and_deletes_a_personal_board(self):
        _, carl, _, project_id = await self.team()
        board_id = await self.view(carl, project_id, 'My bugs', personal=True)

        await self.update_view(carl, board_id, name='Mine', filter={'labels': ['urgent']}, show_count=True)

        board = await self.get(carl, board_id)
        self.assertEqual((board.name, board.filter, board.show_count, board.parent_id, board.project),
                         ('Mine', {'labels': ['urgent']}, True, None, project_id))
        await self.delete(carl, board_id)
        self.assertTrue(await self.gone(carl, board_id))
        self.assertEqual(await self.boards(carl, project_id), ['All work', 'My reviews', 'Roadmap'])

    async def test_nobody_else_changes_or_deletes_a_personal_board(self):
        andrew, carl, dana, project_id = await self.team()
        board_id = await self.view(carl, project_id, 'My bugs', personal=True, filter={'types': ['bug']})

        for other in (andrew, dana):
            with self.assertRaises(REFUSED):
                await self.update_view(other, board_id, name='Taken')
            with self.assertRaises(REFUSED):
                await self.delete(other, board_id)

        board = await self.get(carl, board_id)
        self.assertEqual((board.name, board.filter), ('My bugs', {'types': ['bug']}))

    async def test_a_personal_board_is_deleted_with_its_project(self):
        andrew, carl, _, project_id = await self.team()
        board_id = await self.view(carl, project_id, 'My bugs', personal=True)

        await self.delete(andrew, project_id)

        self.assertTrue(await self.gone(carl, board_id))
        self.assertEqual(await self.listed(carl, BoardView), [])

    async def test_a_viewer_or_a_stranger_creates_no_board_personal_or_shared(self):
        andrew, _, dana, project_id = await self.team()
        stranger = await self.create_user('stranger')

        for who in (dana, stranger):
            for personal in (True, False):
                with self.assertRaises(REFUSED, msg=personal):
                    await self.view(who, project_id, 'Mine', personal=personal)

        for reader in (andrew, dana):
            self.assertEqual(await self.boards(reader, project_id), ['All work', 'My reviews', 'Roadmap'])
        self.assertEqual(await self.listed(stranger, BoardView), [])

    async def test_deleting_a_type_takes_it_out_of_the_boards_the_caller_can_read(self):
        andrew, carl, _, project_id = await self.team()
        carls = await self.view(carl, project_id, "Carl's", personal=True, filter={'types': ['bug', 'task']})
        andrews = await self.view(andrew, project_id, "Andrew's", personal=True, filter={'types': ['bug']})
        shared = await self.view(andrew, project_id, 'Bugs', filter={'types': ['bug'], 'labels': ['urgent']})

        await self.delete_type(carl, (await self.types(carl, project_id))['bug'].entity_id)

        self.assertEqual((await self.get(carl, carls)).filter, {'types': ['task']})
        self.assertEqual((await self.get(carl, shared)).filter, {'types': [], 'labels': ['urgent']})
        # Carl cannot read Andrew's personal board, so it keeps the slug, which now matches nothing.
        self.assertEqual((await self.get(andrew, andrews)).filter, {'types': ['bug']})
