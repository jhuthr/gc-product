import { afterEach, describe, expect, it, vi } from 'vitest';

import { chooseTheme, readTheme } from '../appearance';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('the theme choice', () => {
  it('is the system’s until the person chooses', () => {
    expect(readTheme()).toBe('system');
  });

  it('keeps light or dark, and forgets the choice for system', () => {
    chooseTheme('dark');
    expect(localStorage.getItem('gc.theme')).toBe('dark');
    expect(readTheme()).toBe('dark');
    chooseTheme('system');
    expect(localStorage.getItem('gc.theme')).toBeNull();
    expect(readTheme()).toBe('system');
  });

  it('tells this page’s theme script', () => {
    const heard = vi.fn();
    window.addEventListener('gc:theme', heard);
    chooseTheme('light');
    window.removeEventListener('gc:theme', heard);
    expect(heard).toHaveBeenCalledOnce();
  });

  it('reads an unknown stored value as the system’s', () => {
    localStorage.setItem('gc.theme', 'sepia');
    expect(readTheme()).toBe('system');
  });

  it('still applies to this page when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    chooseTheme('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
  });
});
