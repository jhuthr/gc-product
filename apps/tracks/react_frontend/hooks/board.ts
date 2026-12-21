// What a project's views read: its board, its people and its agents.

import { useMemo, useRef } from 'react';
import { equal, preloadEntityQuery, useAccess, useEntities, useEntity, useEntityQuery, useWebSocketConsumer } from '@graphcore/react-kernel';

import {
  BOARD_VIEW, WORK_ITEM, WORK_ITEM_TYPE, boardOf, cardsOf, inOrder, usable, type Board, type BoardViewEntity, type CardContext, type CardModel,
  type ProjectEntity, type WorkItemEntity, type WorkItemTypeEntity,
} from '../model';

/**
 * Everything a project's board is drawn from, kept current by the server: its work items, its types and
 * its views. The three lists load together, and the page waits for all of them.
 */
export function useBoard(project: ProjectEntity, me: string | null): { board: Board; views: BoardViewEntity[] } {
  // Boards are found by the project they name, not by parent: a personal board has no parent, and the
  // kernel returns only the reader's own among those.
  const queries = [
    { typeIds: [WORK_ITEM], parentId: project.entity_id, all: true }, { typeIds: [WORK_ITEM_TYPE], parentId: project.entity_id, all: true },
    { typeIds: [BOARD_VIEW], where: equal('project', project.entity_id), all: true },
  ];
  queries.forEach((query) => preloadEntityQuery(query));
  const found = queries.map((query) => useEntityQuery({ ...query, suspend: true }).ids);     // eslint-disable-line react-hooks/rules-of-hooks
  const items = useEntities(found[0]).filter(usable) as WorkItemEntity[];
  const types = useEntities(found[1]).filter(usable) as WorkItemTypeEntity[];
  const boards = useEntities(found[2]).filter(usable) as BoardViewEntity[];
  // Everyone's boards in the project's order, then the reader's own, oldest first.
  const views = [...inOrder(boards.filter((each) => each.parent_id)), ...boards.filter((each) => !each.parent_id).sort((a, b) => a.entity_id.localeCompare(b.entity_id))];
  const signature = [project, ...items, ...types].map((e) => `${e.entity_id}:${e.version}:${e.sibling_position}`).join();
  // Rebuilt when any entry changes: the signature names every version and place.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const board = useMemo(() => boardOf(project, items, types, me), [signature, me]);
  return { board, views };
}

/** The people who can be an item's owner: everyone with a role on the project, and whoever owns an item now. */
export function usePeople(board: Board): { id: string; name: string }[] {
  const { sendStrategyRequest } = useWebSocketConsumer();
  const access = useAccess(board.project.entity_id, sendStrategyRequest);
  const ids = [...new Set([board.me ?? '', board.project.owner ?? '', ...access.grants.map((grant) => grant.subject_id), ...board.items.map((item) => item.owned_by)])]
    .filter((id) => id && id !== '*');
  return useEntities(ids).filter(usable).filter((person) => person.entity_type_id === 'graphcore.User')
    .map((person) => ({ id: person.entity_id, name: person.display_name || 'Someone' }))
    .sort((a, b) => (a.id === board.me ? -1 : b.id === board.me ? 1 : a.name.localeCompare(b.name)));
}

/** The agents an item can be given to: every agent the reader can see, and any an item already names. */
export function useAgents(board: Board): { id: string; name: string }[] {
  const { ids } = useEntityQuery({ typeIds: ['agents.Agent'], all: true });
  const all = [...new Set([...ids, ...board.items.map((item) => item.agent ?? '')])].filter(Boolean);
  return useEntities(all).filter(usable).map((agent) => ({ id: agent.entity_id, name: agent.display_name || 'Agent' }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * What to call someone in a sentence: "you", else their first name. The function is the same one until a name it
 * knows, or who "you" is, changes: it is an input of what cards say, and a new one would redraw every card.
 */
export function useNamer(board: Board): (id: string | null) => string {
  const ids = [...new Set(board.items.flatMap((item) => [item.owned_by, item.agent ?? '']))].filter(Boolean);
  const known = new Map(useEntities(ids).filter(usable).map((entity) => [entity.entity_id, entity.display_name || '']));
  const key = [board.me ?? '', ...[...known].map(([id, name]) => `${id}=${name}`)].join('\n');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (id: string | null) => (!id ? 'no one' : id === board.me ? 'you' : (known.get(id) ?? '').split(/[\s@]/)[0] || 'someone'), [key]);
}

/**
 * What each card on the board shows (`cardsOf`), a card's model being the very object it was before while nothing it
 * shows has changed. `lanes` is what the board lays out; `context` is the clock, how people are named, and the scope.
 */
export function useCardModels(board: Board, lanes: Record<string, WorkItemEntity[]>, context: CardContext): Map<string, CardModel> {
  const previous = useRef<Map<string, CardModel>>(undefined);
  return useMemo(() => {
    const models = cardsOf(board, Object.values(lanes).flat(), context, previous.current);
    previous.current = models;
    return models;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [board, lanes, context.now, context.name, context.scope]);
}

// --- people -----------------------------------------------------------------

export function usePersonName(id: string | null | undefined, me?: string | null): string {
  const person = useEntity(id ?? undefined);
  if (!id) return 'No one';
  if (me && id === me) return 'You';
  return (usable(person) && person.display_name) || 'Someone';
}
