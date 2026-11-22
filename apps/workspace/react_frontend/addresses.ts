import type { CatalogDeployment } from '@graphcore/react-kernel';

/** Where an address is: its deployment, and the path that deployment's web app uses for it. */
export interface Place {
  backendId: string;
  /** A route of that deployment (`/agents`), or an entity address (`/e/<backend>/<local>`). */
  path: string;
}

const PAGE = /^\/c\/([^/?#]+)(.*)$/;
const ENTITY = /^\/e\/([^/?#]+)\/[^/?#]+/;

export function placeOf(address: string): Place | null {
  const page = PAGE.exec(address);
  if (page) return { backendId: page[1], path: page[2] || '/' };
  const entity = ENTITY.exec(address);
  if (entity) return { backendId: entity[1], path: address };
  return null;
}

/** What a window stores for a path its frame on `backendId` reported or asked for. */
export function addressOn(backendId: string, path: string): string {
  if (ENTITY.test(path)) return path;
  return `/c/${backendId}${path === '/' ? '' : path}`;
}

/** The web URL a frame loads for `place`, or null when its deployment has no web app listed. */
export function webUrlOf(place: Place, deployments: CatalogDeployment[]): string | null {
  const deployment = deployments.find((d) => d.backend_id === place.backendId);
  const base = deployment?.web_url ?? (deployment?.home ? window.location.origin : null);
  if (!base) return null;
  return `${base.replace(/\/$/, '')}${place.path}`;
}

export function backendOf(entityId: string | null | undefined): string | null {
  const match = /^gc:\/\/([^/]+)\//.exec(entityId ?? '');
  return match ? match[1] : null;
}
