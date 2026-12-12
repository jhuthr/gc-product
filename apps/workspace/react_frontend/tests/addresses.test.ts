import { describe, expect, it } from 'vitest';
import { addressOn, backendOf, canonicalAddress, stateOf, webUrlOf } from '../addresses';

const deployments = [
  { backend_id: 'z9xs2xn2a7', handle: 'gc', web_url: 'https://gc.test', home: true, available: true },
  { backend_id: 'm0ck000001', handle: 'Mock', web_url: 'https://mock.test/app/', home: false, available: true },
  { backend_id: 'n0web00001', handle: 'Bare', web_url: null, home: false, available: true },
];

describe('the frame edge', () => {
  it('loads a path at its deployment', () => {
    expect(webUrlOf('z9xs2xn2a7', '/agents', deployments)).toBe('https://gc.test/agents');
    expect(webUrlOf('m0ck000001', '/notes/1', deployments)).toBe('https://mock.test/app/notes/1');
    expect(webUrlOf('z9xs2xn2a7', '/', deployments)).toBe('https://gc.test/');
    expect(webUrlOf('m0ck000001', '/e/m0ck000001/abcdefghjkmn', deployments)).toBe('https://mock.test/app/e/m0ck000001/abcdefghjkmn');
  });

  it('has nowhere to load a deployment without a web app, or one it does not know', () => {
    expect(webUrlOf('n0web00001', '/x', deployments)).toBeNull();
    expect(webUrlOf('unknown001', '/x', deployments)).toBeNull();
  });

  it('names a place as the backend joins it', () => {
    expect(addressOn('m0ck000001', '/notes/1')).toBe('/c/m0ck000001/notes/1');
    expect(addressOn('m0ck000001', '/')).toBe('/c/m0ck000001');
    expect(addressOn('m0ck000001', '/e/m0ck000001/abcdefghjkmn')).toBe('gc://m0ck000001/abcdefghjkmn');
    expect(addressOn('m0ck000001', '/e/z9xs2xn2a7/abcdefghjkmn')).toBe('/c/m0ck000001/e/z9xs2xn2a7/abcdefghjkmn');
    expect(backendOf('gc://z9xs2xn2a7/abcdefghjkmn')).toBe('z9xs2xn2a7');
  });

  it('spells one place one way, however it was written', () => {
    const home = 'z9xs2xn2a7';
    expect(canonicalAddress('/tracks', home)).toBe('/c/z9xs2xn2a7/tracks');
    expect(canonicalAddress('/c/z9xs2xn2a7/tracks/', home)).toBe('/c/z9xs2xn2a7/tracks');
    expect(canonicalAddress('/c/m0ck000001/notes/1', home)).toBe('/c/m0ck000001/notes/1');
    expect(canonicalAddress('/c/m0ck000001', home)).toBe('/c/m0ck000001');
    expect(canonicalAddress('/e/z9xs2xn2a7/abcdefghjkmn', home)).toBe('gc://z9xs2xn2a7/abcdefghjkmn');
    expect(canonicalAddress('gc://z9xs2xn2a7/abcdefghjkmn', home)).toBe('gc://z9xs2xn2a7/abcdefghjkmn');
    // Before the catalog has named this deployment, a bare path is compared as it is.
    expect(canonicalAddress('/tracks/', null)).toBe('/tracks');
  });

  it('takes one entity page for one place however it is reached, whatever state its query holds', () => {
    const home = 'z9xs2xn2a7';
    const id = 'gc://z9xs2xn2a7/abcdefghjkmn';
    // What the sandbox's create flow opens, what a framed page reports, and what a list link opens.
    expect(canonicalAddress('/e/z9xs2xn2a7/abcdefghjkmn', home)).toBe(id);
    expect(canonicalAddress('/c/z9xs2xn2a7/e/z9xs2xn2a7/abcdefghjkmn?w=terminal', home)).toBe(id);
    expect(canonicalAddress('/e/z9xs2xn2a7/abcdefghjkmn?w=editor#top', home)).toBe(id);
  });

  it('keeps the query of a place the query names, and of an entity on another deployment', () => {
    const home = 'z9xs2xn2a7';
    expect(canonicalAddress('/sandbox/z9xs2xn2a7/abcdefghjkmn/preview?port=3000', home))
      .not.toBe(canonicalAddress('/sandbox/z9xs2xn2a7/abcdefghjkmn/preview?port=5173', home));
    expect(canonicalAddress('/c/m0ck000001/e/z9xs2xn2a7/abcdefghjkmn?w=a', home))
      .not.toBe(canonicalAddress('/c/m0ck000001/e/z9xs2xn2a7/abcdefghjkmn?w=b', home));
  });

  it('reads the state an address carries', () => {
    expect(stateOf('/c/z9xs2xn2a7/e/z9xs2xn2a7/abcdefghjkmn?w=terminal')).toBe('?w=terminal');
    expect(stateOf('gc://z9xs2xn2a7/abcdefghjkmn')).toBe('');
  });
});
