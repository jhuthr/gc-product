import { describe, expect, it } from 'vitest';
import { expiryOf } from '../tokens';

const jwt = (payload: object) => `h.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.s`;

describe('a token’s expiry', () => {
  it('is read from the token', () => {
    expect(expiryOf(jwt({ exp: 1700000300 }))).toBe(1700000300);
  });

  it('is zero for something that is not a token', () => {
    expect(expiryOf('opaque')).toBe(0);
    expect(expiryOf(jwt({ sub: 'x' }))).toBe(0);
  });
});
