import { describe, expect, it } from 'vitest';
import { appIdOf, hueOf, hueTileOf } from '../shared';

const routes = [
  { route: '/tracks', app_id: 'tracks' },
  { route: '/tracks/inbox', app_id: 'tracks' },
  { route: '/stacks', app_id: 'stacks' },
  { route: '/notes', app_id: null },
];

describe('the app a window shows', () => {
  it('is the app whose route the path is under, the longest first', () => {
    expect(appIdOf('/tracks', null, routes)).toBe('tracks');
    expect(appIdOf('/tracks/inbox/3', null, routes)).toBe('tracks');
    expect(appIdOf('/stacks/doc', null, routes)).toBe('stacks');
  });

  it('is found from the path alone, whatever query or fragment the address has', () => {
    expect(appIdOf('/sandbox?tab=shared', null, [{ route: '/sandbox', app_id: 'sandbox' }])).toBe('sandbox');
    expect(appIdOf('/stacks#top', null, routes)).toBe('stacks');
    expect(appIdOf('/tracks/inbox?view=board#3', null, routes)).toBe('tracks');
    expect(appIdOf('/stacksmith?x=/stacks', null, routes)).toBeNull();
  });

  it('does not match a route that is only a prefix of a segment', () => {
    expect(appIdOf('/stacksmith', null, routes)).toBeNull();
  });

  it('is unknown for a path under no route, or a route without an app', () => {
    expect(appIdOf('/settings', null, routes)).toBeNull();
    expect(appIdOf('/notes/1', null, routes)).toBeNull();
  });

  it("is the app that declares an entity's type on the entity's page", () => {
    expect(appIdOf('/e/z9xs2xn2a7/abcdefghjkmn', 'tracks.WorkItem', routes)).toBe('tracks');
    expect(appIdOf('/e/z9xs2xn2a7/abcdefghjkmn', null, routes)).toBeNull();
  });
});

describe('an app hue', () => {
  const entry = (appId: string | null, handle: string | null = null) => ({ address: '/x', label: 'X', icon: null, handle, appId });

  it('is the assigned one for a home app', () => {
    expect(hueOf(entry('tracks'))).toBe('cobalt');
    expect(hueTileOf(entry('stacks'))).toContain('bg-app-ember');
  });

  it('is none for an app without one, one on a connection, or no app', () => {
    expect(hueOf(entry('notes'))).toBe('none');
    expect(hueOf(entry('tracks', 'Mock'))).toBe('none');
    expect(hueOf(null)).toBe('none');
  });
});
