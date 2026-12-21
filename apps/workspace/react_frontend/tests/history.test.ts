import { describe, expect, it, vi } from 'vitest';

import {
  EMPTY, MAX_ENTRIES, WindowHistory, add, back, backTarget, canGoBack, canGoForward, currentOf, forward, forwardTarget, prune, restore,
  type History,
} from '../history';

const through = (...ids: string[]): History => ids.reduce(add, EMPTY);
const without = (...gone: string[]) => (id: string) => !gone.includes(id);

describe('adding a window to the history', () => {
  it('appends it and makes it the current entry', () => {
    expect(add(EMPTY, 'a')).toEqual({ entries: ['a'], index: 0 });
    expect(through('a', 'b')).toEqual({ entries: ['a', 'b'], index: 1 });
  });

  it('ignores the window that is already current', () => {
    const h = through('a', 'b');
    expect(add(h, 'b')).toBe(h);
  });

  it('adds a window seen before, further back, as a new entry', () => {
    expect(through('a', 'b', 'a')).toEqual({ entries: ['a', 'b', 'a'], index: 2 });
  });

  it('drops the entries ahead after going back, as a browser does', () => {
    const wentBack = back(through('a', 'b', 'c'))!.history;
    expect(add(wentBack, 'd')).toEqual({ entries: ['a', 'b', 'd'], index: 2 });
  });

  it(`keeps the last ${MAX_ENTRIES}, dropping the oldest`, () => {
    const ids = Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => `w${i}`);
    const h = through(...ids);
    expect(h.entries).toHaveLength(MAX_ENTRIES);
    expect(h.entries[0]).toBe('w5');
    expect(currentOf(h)).toBe(`w${MAX_ENTRIES + 4}`);
  });
});

describe('going back and forward', () => {
  it('moves the position and reports the window, adding nothing', () => {
    const h = through('a', 'b', 'c');
    const once = back(h)!;
    expect(once).toEqual({ history: { entries: ['a', 'b', 'c'], index: 1 }, id: 'b' });
    const twice = back(once.history)!;
    expect(twice.id).toBe('a');
    expect(back(twice.history)).toBeNull();
    const ahead = forward(twice.history)!;
    expect(ahead).toEqual({ history: { entries: ['a', 'b', 'c'], index: 1 }, id: 'b' });
    expect(forward(forward(ahead.history)!.history)).toBeNull();
  });

  it('skips windows that are closed, both ways', () => {
    const h = through('a', 'b', 'c');
    expect(back(h, without('b'))).toEqual({ history: { entries: ['a', 'b', 'c'], index: 0 }, id: 'a' });
    expect(forward({ ...h, index: 0 }, without('b'))!.id).toBe('c');
    expect(back(h, without('a', 'b'))).toBeNull();
    expect(canGoBack(h, without('a', 'b'))).toBe(false);
  });

  it('skips an earlier entry of the window already current', () => {
    // b is closed but not yet taken out: Back from the second a goes nowhere, not to a again.
    expect(backTarget(through('a', 'b', 'a'), without('b'))).toBeNull();
  });

  it('is disabled both ways with no entry or one', () => {
    expect([canGoBack(EMPTY), canGoForward(EMPTY)]).toEqual([false, false]);
    const one = through('a');
    expect([canGoBack(one), canGoForward(one)]).toEqual([false, false]);
    const two = through('a', 'b');
    expect([canGoBack(two), canGoForward(two)]).toEqual([true, false]);
    expect([backTarget(two), forwardTarget(back(two)!.history)]).toEqual(['a', 'b']);
  });
});

describe('forgetting closed windows', () => {
  it('takes out their entries and merges neighbours that became the same window', () => {
    expect(prune(through('a', 'b', 'a', 'c'), without('b'))).toEqual({ entries: ['a', 'c'], index: 1 });
  });

  it('keeps the position on the current entry', () => {
    const h = { entries: ['a', 'b', 'c', 'd'], index: 2 };
    expect(prune(h, without('a'))).toEqual({ entries: ['b', 'c', 'd'], index: 1 });
    expect(prune(h, without('d'))).toEqual({ entries: ['a', 'b', 'c'], index: 2 });
  });

  it('moves the position to the entry before when the current window is gone', () => {
    expect(prune({ entries: ['a', 'b', 'c'], index: 2 }, without('c'))).toEqual({ entries: ['a', 'b'], index: 1 });
    expect(prune({ entries: ['a', 'b', 'c'], index: 0 }, without('a'))).toEqual({ entries: ['b', 'c'], index: 0 });
    expect(prune(through('a'), without('a'))).toEqual(EMPTY);
  });

  it('answers the same history when nothing is gone', () => {
    const h = through('a', 'b');
    expect(prune(h, () => true)).toBe(h);
  });
});

describe('a stored history', () => {
  it('comes back as it was saved', () => {
    expect(restore({ entries: ['a', 'b'], index: 0 })).toEqual({ entries: ['a', 'b'], index: 0 });
    expect(restore({ entries: [], index: -1 })).toEqual(EMPTY);
  });

  it('is ignored when it is not a history', () => {
    expect(restore(undefined)).toBeNull();
    expect(restore({ entries: 'a', index: 0 })).toBeNull();
    expect(restore({ entries: [1], index: 0 })).toBeNull();
    expect(restore({ entries: ['a'] })).toBeNull();
  });

  it('keeps its position in range', () => {
    expect(restore({ entries: ['a', 'b'], index: 9 })).toEqual({ entries: ['a', 'b'], index: 1 });
  });
});

describe('a workspace’s history in a tab', () => {
  it('starts at the window current when the workspace loads', () => {
    const history = new WindowHistory();
    history.windowsChanged(new Set(['a', 'b']), 'b');
    expect(history.get()).toEqual({ entries: ['b'], index: 0 });
    history.windowsChanged(new Set(['a', 'b']), 'a');
    expect(history.get()).toEqual({ entries: ['b'], index: 0 });
  });

  it('starts with no entry when there is no window', () => {
    const history = new WindowHistory();
    history.windowsChanged(new Set(), null);
    expect(history.get()).toEqual(EMPTY);
  });

  it('keeps a restored history when the windows load', () => {
    const history = new WindowHistory({ entries: ['a', 'b'], index: 1 });
    history.windowsChanged(new Set(['a', 'b', 'c']), 'c');
    expect(history.get()).toEqual({ entries: ['a', 'b'], index: 1 });
  });

  it('goes only to windows it is told are alive, and tells its readers when that changes', () => {
    const history = new WindowHistory();
    let open = new Set(['a', 'b', 'c']);
    history.setAlive((id) => open.has(id));
    ['a', 'b', 'c'].forEach((id) => history.add(id));
    const heard = vi.fn();
    history.subscribe(heard);

    open = new Set(['a', 'c']);
    history.windowsChanged(open, 'c');
    expect(heard).toHaveBeenCalled();
    expect(history.backTarget()).toBe('a');
    expect(history.back()).toBe('a');
    expect(history.forwardTarget()).toBe('c');
    expect(history.back()).toBeNull();
  });

  it('forgets a closed window at once', () => {
    const history = new WindowHistory(through('a', 'b'));
    history.forget('b');
    expect(history.get()).toEqual({ entries: ['a'], index: 0 });
    expect(history.current()).toBe('a');
  });
});
