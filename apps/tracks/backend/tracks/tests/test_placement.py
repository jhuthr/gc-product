from graphcore.public.errors import InvalidRequest
from graphcore.public.strategies import ReorderChild

from tracks.strategies import PlaceWorkItem
from tracks.tests.support import REMOTE, TracksTestCase


class PlacementTests(TracksTestCase):
    async def board(self, titles='ABC', horizon='later'):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        return andrew, project_id, [await self.item(andrew, project_id, title, horizon=horizon) for title in titles]

    async def test_an_item_is_created_in_the_horizon_it_names(self):
        andrew, project_id, _ = await self.board()

        item_id = await self.item(andrew, project_id, 'D', horizon='next')

        self.assertEqual((await self.get(andrew, item_id)).horizon, 'next')
        self.assertEqual(await self.order(andrew, project_id, 'next'), ['D'])

    async def test_an_item_moved_to_a_horizon_goes_last_in_it(self):
        andrew, project_id, (a, b, c) = await self.board()
        await self.place(andrew, c, horizon='now')

        placed = await self.place(andrew, a, horizon='now')

        self.assertEqual((placed['horizon'], placed['started']), ('now', False))
        self.assertEqual(await self.order(andrew, project_id, 'now'), ['C', 'A'])
        self.assertEqual(await self.order(andrew, project_id, 'later'), ['B'])

    async def test_an_item_is_put_just_above_another(self):
        andrew, project_id, (a, b, c) = await self.board()

        await self.place(andrew, c, before=a)

        self.assertEqual(await self.order(andrew, project_id, 'later'), ['C', 'A', 'B'])

    async def test_an_item_is_put_just_below_another(self):
        andrew, project_id, (a, b, c) = await self.board()

        await self.place(andrew, a, after=b)

        self.assertEqual(await self.order(andrew, project_id, 'later'), ['B', 'A', 'C'])

    async def test_an_item_changes_horizon_and_takes_its_place_there_at_once(self):
        andrew, project_id, (a, b, c) = await self.board()
        await self.place(andrew, a, horizon='now')
        await self.place(andrew, b, horizon='now')

        await self.place(andrew, c, horizon='now', before=b)

        self.assertEqual(await self.order(andrew, project_id, 'now'), ['A', 'C', 'B'])
        self.assertEqual(await self.order(andrew, project_id, 'later'), [])

    async def test_placing_an_item_where_it_is_changes_nothing(self):
        andrew, project_id, (a, b, c) = await self.board()
        version = (await self.get(andrew, b)).version

        await self.place(andrew, b, horizon='later')

        self.assertEqual((await self.get(andrew, b)).version, version)
        self.assertEqual(await self.order(andrew, project_id, 'later'), ['A', 'B', 'C'])

    async def test_moving_an_item_leaves_the_order_of_the_others(self):
        andrew, project_id, (a, b, c, d) = await self.board('ABCD')

        await self.place(andrew, b, horizon='next')
        await self.place(andrew, b, horizon='later')

        self.assertEqual(await self.order(andrew, project_id, 'later'), ['A', 'C', 'D', 'B'])

    async def test_a_horizon_the_project_does_not_have_is_refused_with_the_ones_it_has(self):
        andrew, project_id, (a, b, c) = await self.board()

        with self.assertRaises(InvalidRequest) as refused:
            await self.place(andrew, a, horizon='someday')

        self.assertEqual(refused.exception.details.get('unknown'), ['someday'])
        self.assertEqual(refused.exception.details.get('known'), ['intake', 'now', 'next', 'later'])
        self.assertEqual((await self.get(andrew, a)).horizon, 'later')

    async def test_an_item_sits_next_to_another_item_of_its_project(self):
        andrew, project_id, (a, b, c) = await self.board()
        other = await self.project(andrew, 'Growth')
        elsewhere = await self.item(andrew, other, 'Elsewhere')

        for anchor in (a, elsewhere, project_id, REMOTE):
            for side in ('before', 'after'):
                with self.assertRaises(InvalidRequest, msg=(side, anchor)):
                    await self.place(andrew, a, **{side: anchor})

        self.assertEqual(await self.order(andrew, project_id, 'later'), ['A', 'B', 'C'])

    async def test_placing_names_a_horizon_or_a_neighbour(self):
        andrew, project_id, (a, b, c) = await self.board()

        for fields in ({}, {'horizon': 'Now'}, {'before': 'B'}, {'horizon': 'now', 'position': 0}):
            with self.assertRaises(InvalidRequest, msg=fields):
                await self.run_as(andrew, PlaceWorkItem, a, **fields)

    async def test_the_order_is_one_order_across_the_board(self):
        andrew, project_id, (a, b, c) = await self.board()
        await self.place(andrew, b, horizon='now')

        await self.place(andrew, c, before=b)
        await self.place(andrew, b, horizon='later')

        self.assertEqual((await self.get(andrew, c)).horizon, 'later')
        self.assertEqual(await self.order(andrew, project_id, 'later'), ['A', 'C', 'B'])

    async def test_a_done_item_and_an_item_in_a_stage_are_placed_like_any_other(self):
        andrew, project_id, agent_id, started = await self.code_task()
        done = await self.item(andrew, project_id, 'Shipped', horizon='now')
        await self.complete(andrew, done)

        await self.place(andrew, started, horizon='later')
        await self.place(andrew, done, horizon='later', before=started)

        self.assertEqual(await self.order(andrew, project_id, 'later'), ['Shipped', 'Prorate upgrades'])
        self.assertEqual(await self.progress(andrew, started), ('plan', False))
        self.assertEqual(await self.progress(andrew, done), (None, True))

    async def test_the_kernels_reorder_moves_an_item_without_changing_its_horizon(self):
        andrew, project_id, (a, b, c) = await self.board()

        await self.run_strategy(andrew, ReorderChild.request_constructor(c, to_start=True))

        self.assertEqual(await self.order(andrew, project_id, 'later'), ['C', 'A', 'B'])


class NewItemAfterPlacingTests(TracksTestCase):
    """A new item takes its place from the board's own order, not from the kernel's default for a new child,
    which cards placed at the end have already passed."""

    async def test_an_item_created_after_others_were_moved_to_the_end_still_goes_last(self):
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        a, b, c = [await self.item(andrew, project_id, title) for title in 'ABC']
        for item_id in (a, b, c):
            await self.place(andrew, item_id, horizon='now')

        await self.item(andrew, project_id, 'D', horizon='now')

        self.assertEqual(await self.order(andrew, project_id, 'now'), ['A', 'B', 'C', 'D'])


class SharedBoardPlacementTests(TracksTestCase):
    """A project's grants are children of the project too, beside its items, and an editor does not read
    them. The board's order is an order of work items only, so who else the project is shared with never
    decides where an editor may put a card."""

    async def test_an_editor_places_an_item_between_items(self):
        andrew, carl, _, project_id = await self.team()
        a, b, c = [await self.item(andrew, project_id, title) for title in 'ABC']

        await self.place(carl, c, before=b)
        await self.place(carl, a, horizon='now')

        self.assertEqual(await self.order(andrew, project_id, 'intake'), ['C', 'B'])
        self.assertEqual(await self.order(andrew, project_id, 'now'), ['A'])

    async def test_an_editor_puts_an_item_above_the_first_one_created_since_the_project_was_shared(self):
        andrew, carl, _, project_id = await self.team()
        a, b = [await self.item(andrew, project_id, title) for title in 'AB']

        await self.place(carl, b, before=a)

        self.assertEqual(await self.order(andrew, project_id, 'intake'), ['B', 'A'])

    async def test_an_editor_moves_an_item_when_the_project_was_shared_after_the_last_item_was_created(self):
        andrew = await self.create_user('andrew')
        carl, dana = await self.create_user('carl'), await self.create_user('dana')
        project_id = await self.project(andrew)
        a, b = [await self.item(andrew, project_id, title) for title in 'AB']
        await self.grant(andrew, project_id, carl, 'editor')
        await self.grant(andrew, project_id, dana, 'viewer')

        await self.place(carl, a, horizon='now')
        await self.place(carl, b, horizon='now')
        await self.place(carl, a, after=b)

        self.assertEqual(await self.order(andrew, project_id, 'now'), ['B', 'A'])

    async def test_an_editor_sees_the_order_the_owner_made(self):
        andrew, carl, dana, project_id = await self.team()
        a, b, c = [await self.item(andrew, project_id, title) for title in 'ABC']

        await self.place(andrew, c, before=a)
        await self.place(carl, b, before=c)

        for reader in (andrew, carl, dana):
            self.assertEqual(await self.order(reader, project_id, 'intake'), ['B', 'C', 'A'])

    async def test_placing_an_item_moves_nothing_that_is_not_a_work_item(self):
        andrew, carl, _, project_id = await self.team()
        a, b = [await self.item(andrew, project_id, title) for title in 'AB']
        others = [child for child in (await self.get(andrew, project_id)).children_ids if child not in (a, b)]
        positions = [(await self.get(andrew, child)).sibling_position for child in others]

        await self.place(carl, b, before=a)
        await self.place(carl, a, horizon='now')

        self.assertEqual([(await self.get(andrew, child)).sibling_position for child in others], positions)


class RoomBetweenNeighboursTests(TracksTestCase):
    """An item's place is a number between its neighbours'. Putting items between the same two over and over
    uses up the room between them; the board then spaces its items out again and keeps the order."""

    async def squeezed(self):
        """Andrew's board A, B, C, D in the intake, with B and C as close as two places can be."""
        andrew = await self.create_user('andrew')
        project_id = await self.project(andrew)
        a, b, c, d = [await self.item(andrew, project_id, title) for title in 'ABCD']
        return andrew, project_id, a, b, c, d

    async def test_the_order_holds_however_often_items_are_put_between_the_same_two(self):
        andrew, project_id, a, b, c, d = await self.squeezed()
        upper, lower = b, c

        for turn in range(70):
            # The lower of the pair goes just above the upper one: A stays first, and the room above shrinks.
            await self.place(andrew, lower, before=upper)
            upper, lower = lower, upper
            titles = await self.order(andrew, project_id, 'intake')
            expected = ['A', 'C', 'B', 'D'] if turn % 2 == 0 else ['A', 'B', 'C', 'D']
            self.assertEqual(titles, expected, f'turn {turn}')

    async def test_no_two_items_end_up_in_the_same_place(self):
        andrew, project_id, a, b, c, d = await self.squeezed()
        upper, lower = b, c

        for _ in range(70):
            await self.place(andrew, lower, before=upper)
            upper, lower = lower, upper

        positions = [(await self.get(andrew, item_id)).sibling_position for item_id in (a, b, c, d)]
        self.assertEqual(len(set(positions)), 4, positions)
        self.assertEqual(positions, sorted(positions))

    async def test_spacing_the_board_out_again_keeps_every_horizon_in_order(self):
        andrew, project_id, a, b, c, d = await self.squeezed()
        e = await self.item(andrew, project_id, 'E', horizon='now')
        await self.place(andrew, d, horizon='now', before=e)
        upper, lower = b, c

        for _ in range(70):
            await self.place(andrew, lower, before=upper)
            upper, lower = lower, upper

        self.assertEqual(await self.order(andrew, project_id, 'intake'), ['A', 'B', 'C'])
        self.assertEqual(await self.order(andrew, project_id, 'now'), ['D', 'E'])
        await self.place(andrew, e, before=d)
        self.assertEqual(await self.order(andrew, project_id, 'now'), ['E', 'D'])
