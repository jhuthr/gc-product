// The board as a person works it, with a fake kernel under it: an update to one item draws the cards it changes and no
// others, and every card still shows what the entities say after each kind of change. "Drawn" is counted by the dev
// counter in board/renders.ts: `face` is a card's content, `shell` its sortable wrapper (which dnd-kit redraws when its
// column's list changes, so it is counted apart).
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useMemo, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Board } from '../board/Board';
import { cardRenders, rendered, resetRenders } from '../board/renders';
import { useBoard, useNamer } from '../hooks/board';
import { DONE, layout, type Filter, type WorkItemEntity } from '../model';
import { ATLAS, FIX, ME, NOW, PRIYA, item, project, reset, types, updated } from './fixtures';
import { sent, store } from './kernel';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
const { actMock } = vi.hoisted(() => ({ actMock: vi.fn(async (_request: unknown) => ({}) as unknown) }));
vi.mock('../hooks/act', () => ({
  kernel: { remove: (id: string) => ({ strategy_name: 'DeleteEntity', target_entity_id: id, param_config: {} }) },
  useAct: () => ({ act: actMock, attempt: actMock, busy: false }),
}));

const NO_FILTER: Filter = {};
const onOpen = vi.fn();
const onScope = vi.fn();
/** What a test reaches into the page with: the clock, the selection, the Done column. */
const control: { setNow: (now: number) => void; setSelected: (id: string | null) => void; renders: { page: number } } = { setNow: () => undefined, setSelected: () => undefined, renders: { page: 0 } };

/** The project page's own glue around the board: the entities, the layout, the clock. */
function Page({ doneOpen = false }: { doneOpen?: boolean }) {
  const { board } = useBoard(project, ME);
  const name = useNamer(board);
  const [now, setNow] = useState(NOW);
  const [selected, setSelected] = useState<string | null>(null);
  control.setNow = setNow; control.setSelected = setSelected; control.renders.page += 1;
  const lanes = useMemo(() => layout(board, NO_FILTER, '', now), [board, now]);
  return <Board board={board} filter={NO_FILTER} now={now} lanes={lanes} narrow={false} selected={selected} name={name} adding={null} onAdding={() => undefined}
    doneOpen={doneOpen} onDoneOpen={() => undefined} onOpen={onOpen} onScope={onScope} />;
}

const user = (id: string, display_name: string) => ({ entity_id: id, entity_type_id: 'graphcore.User', display_name, version: 1 });
let ids: Record<string, string>;

/** 40 open items in four horizons, with a parent and two children, an item that waits for another, and a bug in each stage. */
function seed() {
  reset();
  const all: WorkItemEntity[] = [];
  const add = (key: string, patch: Partial<WorkItemEntity> = {}) => { const made = item(patch); all.push(made); ids[key] = made.entity_id; return made; };
  ids = {};
  const parent = add('parent', { title: 'Parent', horizon: 'now' });
  add('kid1', { title: 'Kid one', horizon: 'now', parent_item: parent.entity_id });
  add('kid2', { title: 'Kid two', horizon: 'now', parent_item: parent.entity_id });
  const blocker = add('blocker', { title: 'Blocker', horizon: 'now' });
  add('waiting', { title: 'Waiting', horizon: 'now', waits_for: [blocker.entity_id] });
  add('working', { title: 'Working bug', horizon: 'next', type: 'bug', stage: 'fix', agent: ATLAS });
  add('reviewing', { title: 'Reviewing bug', horizon: 'next', type: 'bug', stage: 'review', owned_by: PRIYA, agent: ATLAS });
  add('mine', { title: 'Mine to review', horizon: 'next', type: 'bug', stage: 'review', owned_by: ME });
  add('intake', { title: 'Fresh from intake', horizon: 'intake' });
  add('done', { title: 'Finished', horizon: 'now', done_at: new Date(NOW - 10 * 60_000).toISOString() });
  for (let i = all.length; i < 41; i++) add(`filler${i}`, { title: `Filler ${i}`, horizon: ['intake', 'now', 'next', 'later'][i % 4] });
  store.load([project, ...types, user(ME, 'Me Myself'), user(PRIYA, 'Priya Shah'), user(ATLAS, 'Atlas'), ...all]);
}
const OPEN_CARDS = 40;

const edit = (key: string, patch: Partial<WorkItemEntity>) => act(() => { store.put(updated(store.get(ids[key]) as WorkItemEntity, patch)); });
const drawn = (part: 'face' | 'shell' = 'face') => [...cardRenders[part].keys()].sort();
const idsOf = (...keys: string[]) => keys.map((key) => ids[key]).sort();
const card = (key: string) => document.querySelector<HTMLElement>(`[data-card="${ids[key]}"]`)!;

beforeEach(() => { seed(); actMock.mockClear(); onOpen.mockClear(); sent.length = 0; control.renders.page = 0; });
afterEach(cleanup);

/** Draws the page, and forgets what that took, so a test counts only what its update did. */
function open(props: { doneOpen?: boolean } = {}) {
  render(<Page {...props} />);
  const first = { ...rendered('face'), shells: rendered('shell').draws };
  resetRenders();
  return first;
}

describe('the first draw', () => {
  it('draws each open card once, in its horizon, and leaves Done folded away', () => {
    const first = open();
    expect(first).toEqual({ cards: OPEN_CARDS, draws: OPEN_CARDS, shells: OPEN_CARDS });
    expect(screen.getByRole('region', { name: /^Now, \d+ items?$/ })).toBeTruthy();
    expect(screen.queryByText('Finished')).toBeNull();
  });
  it('shows each card’s lines: its label, title, stage line, progress and parent', () => {
    open();
    expect(card('parent').textContent).toContain('BILL-1');
    expect(card('parent').textContent).toContain('0/2');
    expect(card('kid1').textContent).toContain('Parent');
    expect(card('waiting').textContent).toContain('Waits for BILL-4');
    expect(card('working').textContent).toContain('Fix · Atlas is doing it');
    expect(card('reviewing').textContent).toContain('Review · Priya to review');
    expect(card('mine').textContent).toContain('yours to review');
    expect(within(card('mine')).getByRole('button', { name: 'Review Review of BILL-8' })).toBeTruthy();
  });
});

describe('an update to one entity draws only the cards it changes', () => {
  it('editing a title draws that card, and its column’s list does not change', () => {
    open();
    edit('kid2', { title: 'Kid two, edited' });
    expect(drawn('face')).toEqual(idsOf('kid2'));
    // The lane is the same cards in the same order: the sortable lists must not have been handed a new array.
    expect(drawn('shell')).toEqual(idsOf('kid2'));
    expect(card('kid2').textContent).toContain('Kid two, edited');
  });
  it('moving to another horizon draws the card that moved, and the other cards’ content not at all', () => {
    open();
    edit('blocker', { horizon: 'later' });
    expect(drawn('face')).toEqual(idsOf('blocker'));
    expect(document.querySelector('[data-lane="later"]')!.contains(card('blocker'))).toBe(true);
    // The two columns whose lists changed redraw their sortable wrappers, and no more than those.
    expect(rendered('shell').cards).toBeLessThan(OPEN_CARDS / 2 + 2);
  });
  it('changing the stage draws that card and shows the review that is now the reader’s', () => {
    open();
    edit('working', { stage: 'review', owned_by: ME });
    expect(drawn('face')).toEqual(idsOf('working'));
    expect(card('working').textContent).toContain('Review · yours to review');
  });
  it('finishing a blocker draws the card that waited for it, and Done stays folded', () => {
    open();
    edit('blocker', { done_at: new Date(NOW).toISOString() });
    expect(drawn('face')).toEqual(idsOf('waiting'));
    expect(card('waiting').textContent).not.toContain('Waits for');
    expect(document.querySelector(`[data-card="${ids.blocker}"]`)).toBeNull();
  });
  it('finishing a blocker with Done open draws the blocker where it lands and the card that waited', () => {
    open({ doneOpen: true });
    edit('blocker', { done_at: new Date(NOW).toISOString() });
    expect(drawn('face')).toEqual(idsOf('blocker', 'waiting'));
    expect(document.querySelector('[data-lane="done"]')!.contains(card('blocker'))).toBe(true);
  });
  it('finishing a child draws its parent, whose progress moved', () => {
    open();
    edit('kid1', { done_at: new Date(NOW).toISOString() });
    expect(drawn('face')).toEqual(idsOf('parent'));
    expect(card('parent').textContent).toContain('1/2');
  });
  it('renaming a parent draws it and its children, which name it, and no one else', () => {
    open();
    edit('parent', { title: 'Parent, renamed' });
    expect(drawn('face')).toEqual(idsOf('parent', 'kid1', 'kid2'));
    expect(card('kid1').textContent).toContain('Parent, renamed');
  });
  it('renaming a person redraws the cards that say their name, and the faces that show it, and no other card', () => {
    open();
    const before = card('reviewing').querySelector('[data-initials]')!.getAttribute('data-initials');
    expect(before).toBe('PS');
    act(() => { store.put({ ...store.get(PRIYA)!, display_name: 'Quinn Okafor', version: 2 }); });
    expect(drawn('face')).toEqual(idsOf('reviewing'));
    expect(card('reviewing').textContent).toContain('Quinn to review');
    expect(card('reviewing').querySelector('[data-initials]')!.getAttribute('data-initials')).toBe('QO');
  });
  it('an entity the board does not show, arriving or changing, draws nothing and does not even redraw the page', () => {
    open();
    const before = control.renders.page;
    act(() => { store.put({ entity_id: 'gc://b/window-1', entity_type_id: 'workspace.Window', version: 1 }); });
    act(() => { store.put({ entity_id: 'gc://b/window-1', entity_type_id: 'workspace.Window', version: 2 }); });
    expect(drawn('face')).toEqual([]);
    expect(drawn('shell')).toEqual([]);
    expect(control.renders.page).toBe(before);
  });
  it('selecting a card draws it, and picking another draws both', () => {
    open();
    act(() => control.setSelected(ids.parent));
    expect(drawn('face')).toEqual(idsOf('parent'));
    expect(card('parent').firstElementChild!.className).toContain('border-accent');
    resetRenders();
    act(() => control.setSelected(ids.kid1));
    expect(drawn('face')).toEqual(idsOf('parent', 'kid1'));
  });
});

describe('the clock', () => {
  it('a tick that changes no words draws no card', () => {
    open();
    act(() => control.setNow(NOW + 30_000));
    expect(drawn('face')).toEqual([]);
  });
  it('a tick draws the done card whose "ago" changed, and no other', () => {
    open({ doneOpen: true });
    expect(card('done').textContent).toContain('Done 10m ago');
    act(() => control.setNow(NOW + 5 * 60_000));
    expect(drawn('face')).toEqual(idsOf('done'));
    expect(card('done').textContent).toContain('Done 15m ago');
  });
});

describe('what a card does', () => {
  it('opens its item on a click and on Enter', () => {
    open();
    fireEvent.click(card('parent'));
    fireEvent.keyDown(card('kid1'), { key: 'Enter' });
    expect(onOpen.mock.calls).toEqual([[ids.parent], [ids.kid1]]);
  });
  it('offers each other horizon on an item in the intake, and places the item where the button says', () => {
    open();
    const place = within(card('intake')).getByRole('group', { name: 'Place BILL-9' });
    expect(within(place).getAllByRole('button').map((button) => button.textContent)).toEqual(['Now', 'Next', 'Later']);
    fireEvent.click(within(place).getByRole('button', { name: 'Move BILL-9 to Next' }));
    expect(actMock).toHaveBeenCalledTimes(1);
    expect(actMock.mock.calls[0][0]).toMatchObject({ strategy_name: 'PlaceWorkItem', target_entity_id: ids.intake, param_config: { horizon: 'next' } });
    edit('intake', { horizon: 'next' });
    expect(within(card('intake')).queryByRole('group', { name: 'Place BILL-9' })).toBeNull();
  });
  it('moves with Shift and an arrow: down a column and across to the next horizon', () => {
    open();
    fireEvent.keyDown(card('kid1'), { key: 'ArrowDown', shiftKey: true });
    expect(actMock.mock.calls.at(-1)![0]).toMatchObject({ strategy_name: 'PlaceWorkItem', target_entity_id: ids.kid1, param_config: { before: ids.blocker } });
    fireEvent.keyDown(card('kid1'), { key: 'ArrowRight', shiftKey: true });
    expect(actMock.mock.calls.at(-1)![0]).toMatchObject({ strategy_name: 'PlaceWorkItem', target_entity_id: ids.kid1, param_config: { horizon: 'next' } });
  });
  it('asks before deleting with Delete, and says what goes with the item', () => {
    open();
    fireEvent.keyDown(card('parent'), { key: 'Delete' });
    expect(screen.getByText('Delete BILL-1?')).toBeTruthy();
    expect(screen.getByText(/the 2 items under it/)).toBeTruthy();
  });
  it('the menu of a card moves it to another horizon, to the top, or to done, and offers to scope to what is under it', () => {
    open();
    fireEvent.click(within(card('parent')).getByRole('button', { name: 'Actions for BILL-1' }));
    const menu = screen.getAllByRole('menuitem').map((each) => each.textContent);
    expect(menu).toEqual(['Move to Intake', 'Move to Next', 'Move to Later', 'Move to top', 'Mark done', 'Show what is under it', 'Delete']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark done' }));
    expect(actMock.mock.calls.at(-1)![0]).toMatchObject({ strategy_name: 'CompleteWorkItem', target_entity_id: ids.parent });
  });
  it('the menu’s scope and delete act on the card it was opened on, after other cards changed', () => {
    open();
    edit('kid2', { title: 'Something else changed first' });
    fireEvent.click(within(card('parent')).getByRole('button', { name: 'Actions for BILL-1' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Show what is under it' }));
    expect(onScope).toHaveBeenLastCalledWith(ids.parent);
    fireEvent.click(within(card('kid1')).getByText('Parent'));
    expect(onScope).toHaveBeenLastCalledWith(ids.parent);
  });
});

describe('the sortable lists are stable', () => {
  it('after a render that changed nothing in a lane, the lane’s cards are not redrawn by dnd-kit', () => {
    open();
    edit('mine', { title: 'Mine, retitled' });
    edit('working', { title: 'Working, retitled' });
    edit('filler12', { title: 'Filler, retitled' });
    expect(rendered('shell').draws).toBe(3);
    expect(rendered('face').draws).toBe(3);
  });
});

// A reference to `FIX` and `DONE` keeps the imports honest where a test above reads them only through text.
void FIX; void DONE;
