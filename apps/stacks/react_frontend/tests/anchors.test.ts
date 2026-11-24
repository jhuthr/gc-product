import { describe, expect, it } from 'vitest';

import fixtures from '../../backend/stacks/tests/anchor_fixtures.json';
import { codePointOffset, resolve, utf16Index, type Anchor, type Placed } from '../anchors';

interface Fixture { name: string; anchor: Anchor; body: string; expect: Placed | null }

describe('anchor resolution matches the server', () => {
  for (const fixture of fixtures as Fixture[]) {
    it(fixture.name, () => {
      expect(resolve(fixture.anchor, fixture.body)).toEqual(fixture.expect);
    });
  }
});

describe('offsets', () => {
  it('count code points, so an emoji is one', () => {
    const text = '🚀 ship';
    expect(utf16Index(text, 2)).toBe(3);
    expect(codePointOffset(text, 3)).toBe(2);
  });
});
