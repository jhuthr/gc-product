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
 */
export function canonicalAddress(address: string, home: string | null): string {
  if (address.startsWith('gc://')) return address;
  const mounted = /^\/c\/([^/]+)(\/.*)?$/.exec(address);
  const backendId = mounted ? mounted[1] : home;
  const path = (mounted ? mounted[2] ?? '/' : address).replace(/(.)\/+$/, '$1');
  return backendId ? addressOn(backendId, path) : path;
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
