/**
 * The person's choice of light, dark or the system's, for every page of this
 * origin (docs/APP_STYLING.md, Light and dark). The script in index.html reads
 * it before the first paint and sets `data-theme` on <html>; a choice made here
 * reaches that script in this page by `gc:theme` and in the others by `storage`.
 */
export type ThemeChoice = 'light' | 'dark' | 'system';

const KEY = 'gc.theme';

export function readTheme(): ThemeChoice {
  try {
    const stored = localStorage.getItem(KEY);
    return stored === 'light' || stored === 'dark' ? stored : 'system';
  } catch {
    return 'system';
  }
}

export function chooseTheme(choice: ThemeChoice): void {
  try {
    if (choice === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Storage blocked: the choice lasts for this page only.
    const dark = choice === 'dark' || (choice === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    return;
  }
  window.dispatchEvent(new Event('gc:theme'));
}
