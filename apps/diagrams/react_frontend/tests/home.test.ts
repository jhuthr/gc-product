import { describe, expect, it } from 'vitest';

import type { DiagramEntity } from '../DiagramView';
import { byTitle } from '../HomeView';

const diagram = (id: string, title: string) => ({ entity_id: id, title, source: 'graph TD; a-->b' }) as DiagramEntity;

describe('the home list', () => {
  it('is in title order, and leaves the list it was given as it was', () => {
    // Frozen, as a reminder of whose list this is: the kernel store compares it with its next answer.
    const loaded = Object.freeze([diagram('gc://b/2', 'Sign-in flow'), diagram('gc://b/1', 'Checkout'), diagram('gc://b/3', 'Onboarding')]);
    expect(byTitle(loaded).map((d) => d.title)).toEqual(['Checkout', 'Onboarding', 'Sign-in flow']);
    expect(loaded.map((d) => d.title)).toEqual(['Sign-in flow', 'Checkout', 'Onboarding']);
  });
});
