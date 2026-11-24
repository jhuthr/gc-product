import { describe, expect, it } from 'vitest';
import { addressOn, backendOf, placeOf, webUrlOf } from '../addresses';

const deployments = [
  { backend_id: 'z9xs2xn2a7', handle: 'gc', web_url: 'https://gc.test', home: true, available: true },
  { backend_id: 'm0ck000001', handle: 'Mock', web_url: 'https://mock.test/app/', home: false, available: true },
  { backend_id: 'n0web00001', handle: 'Bare', web_url: null, home: false, available: true },
];

describe('the frame edge', () => {
  it('loads a page at its deployment, without the /c prefix', () => {
    expect(webUrlOf(placeOf('/c/z9xs2xn2a7/agents')!, deployments)).toBe('https://gc.test/agents');
    expect(webUrlOf(placeOf('/c/m0ck000001/notes/1')!, deployments)).toBe('https://mock.test/app/notes/1');
    expect(webUrlOf(placeOf('/c/z9xs2xn2a7')!, deployments)).toBe('https://gc.test/');
  });

  it('loads an entity at the deployment that holds it, unchanged', () => {
    expect(placeOf('/e/m0ck000001/abcdefghjkmn')).toEqual({ backendId: 'm0ck000001', path: '/e/m0ck000001/abcdefghjkmn' });
    expect(webUrlOf(placeOf('/e/m0ck000001/abcdefghjkmn')!, deployments)).toBe('https://mock.test/app/e/m0ck000001/abcdefghjkmn');
  });

  it('has nowhere to load a deployment without a web app, or one it does not know', () => {
    expect(webUrlOf(placeOf('/c/n0web00001/x')!, deployments)).toBeNull();
    expect(webUrlOf(placeOf('/c/unknown001/x')!, deployments)).toBeNull();
  });

  it('stores what a frame reports with its deployment', () => {
    expect(addressOn('m0ck000001', '/notes/1')).toBe('/c/m0ck000001/notes/1');
    expect(addressOn('m0ck000001', '/')).toBe('/c/m0ck000001');
    expect(addressOn('m0ck000001', '/e/z9xs2xn2a7/abcdefghjkmn')).toBe('/e/z9xs2xn2a7/abcdefghjkmn');
  });

  it('is not an address without a deployment', () => {
    expect(placeOf('/agents')).toBeNull();
    expect(placeOf('gc://z9xs2xn2a7/abcdefghjkmn')).toBeNull();
    expect(backendOf('gc://z9xs2xn2a7/abcdefghjkmn')).toBe('z9xs2xn2a7');
  });
});
