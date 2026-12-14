// What a window shows in place of, or over, its content while it is not live: one answer for every pair of
// what the sandbox is doing and what the window's link is doing (tests/overlay.test.ts).
import type { Phase, WindowKind } from '../model';
import type { LinkState } from './link';

export type OverlayAction = 'start' | 'signin' | 'new-shell' | 'new-tab' | 'sandbox' | 'terminal';

export interface Overlay {
  /** `veil` dims what is behind it and leaves it in sight; `cover` hides it. */
  look: 'veil' | 'cover';
  /** Something is under way and ends by itself. */
  busy: boolean;
  title: string;
  body?: string;
  action?: OverlayAction;
}

/** The proxy's own words for a stopped sandbox; anything else it says is worth showing as it is. */
const STOPPED = 'The sandbox is stopped. Start it to carry on where it was left.';

const AS_LEFT = 'It comes back as it was left: its files, its processes and this window.';

export function overlayOf({ phase, link, kind, port, shown }: {
  phase: Phase;
  link: LinkState;
  kind: WindowKind;
  /** A preview's port. */
  port?: number;
  /** Whether the window has had content to show, so a drop dims it and does not blank it. */
  shown: boolean;
}): Overlay | null {
  if (phase === 'gone' || link.phase === 'gone') {
    return {
      look: 'cover', busy: false, title: 'This sandbox is gone',
      body: 'It stayed stopped longer than its saved state is kept, so that was deleted. Nothing of it can be opened.',
      action: 'sandbox',
    };
  }
  switch (link.phase) {
    case 'live':
      return null;
    case 'opening':
      return phase === 'running'
        ? { look: 'cover', busy: true, title: 'Connecting' }
        : { look: 'cover', busy: true, title: 'Starting the sandbox', body: AS_LEFT };
    case 'reconnecting':
      return phase === 'running'
        ? { look: shown ? 'veil' : 'cover', busy: true, title: 'Reconnecting', body: 'The connection dropped. It comes back by itself.' }
        : { look: shown ? 'veil' : 'cover', busy: true, title: 'Starting the sandbox', body: AS_LEFT };
    case 'waiting':
      return {
        look: 'cover', busy: true, title: port ? `Nothing is listening on port ${port} yet` : 'Nothing is listening yet',
        body: 'Start your app in the sandbox on this port. This window shows it as soon as it answers.',
        action: 'terminal',
      };
    case 'stopped': {
      const said = link.message && link.message !== STOPPED ? link.message : null;
      return {
        look: 'cover', busy: false,
        title: phase === 'stopping' ? 'The sandbox is stopping' : 'The sandbox is stopped',
        body: said ?? (phase === 'stopping'
          ? 'Its disk and processes are being saved. Start it to carry on where it was left.'
          : `Start it to carry on where it was left: its files, its processes and this ${kind === 'preview' ? 'page' : 'window'}.`),
        action: 'start',
      };
    }
    case 'refused':
      return { look: 'cover', busy: false, title: 'You can’t open this window', body: link.message || undefined, action: 'sandbox' };
    case 'signin':
      return {
        look: 'cover', busy: false, title: 'You’re signed out',
        body: 'Sign in again to carry on. Nothing in the sandbox is lost meanwhile.', action: 'signin',
      };
    case 'missing':
      return {
        look: 'cover', busy: false, title: 'Coding agents are not in this sandbox’s image',
        body: 'It was made from an image older than the Agents window. A sandbox created now has it; in this one, a coding agent still runs from the terminal.',
        action: 'terminal',
      };
    case 'ended':
      return { look: 'cover', busy: false, title: 'The shell exited', body: 'Start a new one in the same sandbox.', action: 'new-shell' };
    case 'blocked':
      return {
        look: 'cover', busy: false, title: 'Your browser is blocking this window',
        body: 'It doesn’t keep the cookie a window inside a page needs. Open it in a tab of its own.', action: 'new-tab',
      };
  }
}

/** What the button for an action says. */
export const ACTION_LABEL: Record<OverlayAction, string> = {
  start: 'Start', signin: 'Sign in', 'new-shell': 'New shell', 'new-tab': 'Open in a new tab', sandbox: 'Open the sandbox',
  terminal: 'Open a terminal',
};
