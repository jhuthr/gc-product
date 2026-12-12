import { entityIdFromPath, type CatalogDeployment } from '@graphcore/react-kernel';

/**
 * `path` on `backendId` as one address, as the backend's `join_address` writes it: an entity's own
 * page on its owner as the entity id, any other path under the deployment's mount.
 */
export function addressOn(backendId: string, path: string): string {
  const entityId = entityIdFromPath(path);
  if (entityId && backendOf(entityId) === backendId) return entityId;
  return `/c/${backendId}${path === '/' ? '' : path}`;
}

/**
 * One spelling of `address` to compare by: an entity id as it is, any other place as
 * `/c/<backend id><path>` with no trailing slash. `home` is the deployment an address is on when it names none.
 *
 * An entity's own page is one place however it is reached, so its query and fragment are dropped: `?w=terminal`
 * is the page's own state (which of its tabs or views shows), not another place. Any other path keeps its query,
 * which may be what names the place (`/sandbox/<id>/preview?port=3000`).
 */
export function canonicalAddress(address: string, home: string | null): string {
  if (address.startsWith('gc://')) return address;
  const mounted = /^\/c\/([^/]+)(\/.*)?$/.exec(address);
  const backendId = mounted ? mounted[1] : home;
  const full = mounted ? mounted[2] ?? '/' : address;
  const path = full.replace(/(.)\/+$/, '$1');
  if (backendId) {
    const entityId = entityIdFromPath(full.split(/[?#]/, 1)[0]);
    if (entityId && backendOf(entityId) === backendId) return entityId;
  }
  return backendId ? addressOn(backendId, path) : path;
}

/** The query and fragment of an address, as written ('' when it has none). */
export function stateOf(address: string): string {
  const at = address.search(/[?#]/);
  return at < 0 ? '' : address.slice(at);
}

/** The web URL a frame loads for `path` on `backendId`, or null when that deployment has no web app listed. */
export function webUrlOf(backendId: string, path: string, deployments: CatalogDeployment[]): string | null {
  const deployment = deployments.find((d) => d.backend_id === backendId);
  const base = deployment?.web_url ?? (deployment?.home ? window.location.origin : null);
  if (!base) return null;
  return `${base.replace(/\/$/, '')}${path}`;
}

export function backendOf(entityId: string | null | undefined): string | null {
  const match = /^gc:\/\/([^/]+)\//.exec(entityId ?? '');
  return match ? match[1] : null;
}
