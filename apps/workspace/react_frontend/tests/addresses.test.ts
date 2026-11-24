import { describe, expect, it } from 'vitest';
import { addressOn, backendOf, webUrlOf } from '../addresses';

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
});
