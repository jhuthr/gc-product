// A fake of `@graphcore/react-kernel` for the board's tests: an entity store that works as the real one does where it
// matters here. An update replaces only the entities it names, so every other entity is the same object as before; a
// hook that reads entities returns the same array while none of them changed. A test file takes the fake with
//
//   vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
import { useRef, useSyncExternalStore, type ReactNode } from 'react';

import type { Entity } from '../model';

const entities = new Map<string, Entity>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** The store the fake serves; tests fill it and change it the way a server's update does. */
export const store = {
  /** Replaces what the store holds. */
  load(all: Entity[]) { entities.clear(); all.forEach((entity) => entities.set(entity.entity_id, entity)); emit(); },
  /** Puts these entities in, replacing any with the same id: what an `entity_update` does. */
  put(...all: Entity[]) { all.forEach((entity) => entities.set(entity.entity_id, entity)); emit(); },
  get: (id: string) => entities.get(id),
  /** How many hooks are listening: a test of render counts wants to know the store is wired. */
  get listening() { return listeners.size; },
};

/** What the kernel's selectors do: the same answer, the very same object, until the answer changes; and a store change that does not change it redraws nothing. */
function useSelected<T>(compute: () => T, same: (a: T, b: T) => boolean): T {
  const last = useRef<{ value: T } | null>(null);
  return useSyncExternalStore(subscribe, () => {
    const next = compute();
    if (!last.current || !same(last.current.value, next)) last.current = { value: next };
    return last.current.value;
  });
}
const sameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((each, at) => each === b[at]);

function useEntities(ids: string[]): Entity[] {
  return useSelected(() => ids.filter(Boolean).map((id) => entities.get(id)).filter((each): each is Entity => !!each), sameList);
}
function useEntity(id?: string | null): Entity | null {
  return useSelected(() => (id && entities.get(id)) || null, Object.is);
}
/** A query by type and parent, answered from the store. */
function useEntityQuery(query: { typeIds?: string[]; parentId?: string }): { ids: string[] } {
  const ids = useSelected(() => [...entities.values()]
    .filter((entity) => (!query.typeIds || query.typeIds.includes(entity.entity_type_id)) && (!query.parentId || entity.parent_id === query.parentId))
    .map((entity) => entity.entity_id), sameList);
  return { ids };
}

export const sent: unknown[] = [];
export class StrategyError extends Error {}

export const kernelModule = {
  useEntities, useEntity, useEntityQuery,
  preloadEntityQuery: () => undefined,
  equal: (field: string, value: unknown) => ({ field, value }),
  useAccess: () => ({ grants: [] }),
  useAuth: () => ({ principalEntityId: 'gc://b/me' }),
  useWebSocketConsumer: () => ({ sendStrategyRequest: async (request: unknown) => { sent.push(request); return {}; } }),
  useHost: () => ({ open: async () => undefined }),
  entityPath: (id: string) => `/e/${id}`,
  OpenLink: ({ children }: { children: ReactNode }) => <a href="#open">{children}</a>,
  AccessPanel: () => null,
  Loading: () => null,
  StrategyError,
};
