import { useEffect, useMemo } from 'react';
import { entityIdFromPath, useEntity } from '@graphcore/react-kernel';

import { addressOn } from './addresses';
import { useShell, type WindowEntity } from './shared';

/** The name the browser tab ends with. */
export const PRODUCT_NAME = 'Waylink';

const SEGMENT = '[0-9a-hjkmnp-tv-z]';
// An app's page about one entity, as gc's routes write it: `/sandbox/{entity}/terminal`.
const APP_ENTITY_PAGE = new RegExp(`^/[^/]+/(${SEGMENT}{10})/(${SEGMENT}{12})(?:/|$)`);
const ID_SEGMENTS = new RegExp(`^(${SEGMENT}{10})/(${SEGMENT}{12})$`);

/**
 * The entity a page shows: the one its `shows` parameter names (`?shows=<backend id>/<local id>`, a
 * document a stack's page shows inside it), else its own page's, else the one an app's route names; null
 * for any other page.
 */
export function shownEntityId(path: string): string | null {
  const at = path.search(/[?#]/);
  const bare = at < 0 ? path : path.slice(0, at);
  const query = at < 0 ? '' : path.slice(at).replace(/#.*$/, '');
  const named = ID_SEGMENTS.exec(new URLSearchParams(query).get('shows') ?? '');
  if (named) return `gc://${named[1]}/${named[2]}`;
  const own = entityIdFromPath(bare);
  if (own) return own;
  const match = APP_ENTITY_PAGE.exec(bare);
  return match ? `gc://${match[1]}/${match[2]}` : null;
}

/**
 * What a window is called (WORKSPACE_TDD.md, Window titles): its app's label at the app's home, else
 * the name of the entity it shows, else its path. The workspace's agent view names windows the same way.
 */
export function windowTitle(
  win: Pick<WindowEntity, 'backend_id' | 'path'>,
  entries: ReadonlyArray<{ address: string; label: string }>,
  shownName: string | null | undefined,
): string {
  const address = addressOn(win.backend_id, win.path);
  return entries.find((e) => e.address === address)?.label || shownName || win.path;
}

/** `windowTitle`, kept in step with the window and with the entity it shows; read only on the home deployment. */
export function useWindowTitle(win: WindowEntity | null | undefined): string {
  const { catalog, home } = useShell();
  const entityId = win && home && win.backend_id === home ? shownEntityId(win.path) : null;
  const shown = useEntity(entityId);
  const shownName = shown && !shown.deleted && !shown.forbidden ? shown.display_name : null;
  return useMemo(() => (win ? windowTitle(win, catalog?.entries ?? [], shownName) : ''), [win, catalog, shownName]);
}

/** The browser tab: the workspace's name, whichever window is in front. */
export function tabTitle(workspaceName: string): string {
  return workspaceName ? `${workspaceName} · ${PRODUCT_NAME}` : PRODUCT_NAME;
}

export function useTabTitle(workspaceName: string): void {
  useEffect(() => {
    document.title = tabTitle(workspaceName);
  }, [workspaceName]);
}
