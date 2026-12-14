import { describe, expect, it } from 'vitest';

import type { Phase } from '../model';
import type { LinkPhase } from '../windows/link';
import { ACTION_LABEL, overlayOf } from '../windows/overlay';

const of = (phase: Phase, link: LinkPhase, more: { message?: string; shown?: boolean; port?: number; kind?: 'terminal' | 'preview' | 'agents' } = {}) =>
  overlayOf({ phase, link: { phase: link, message: more.message }, kind: more.kind ?? 'terminal', port: more.port, shown: more.shown ?? false });

describe('what a window shows while it is not live', () => {
  it('shows nothing over a live window', () => {
    expect(of('running', 'live')).toBeNull();
  });

  it('says it is starting from the sandbox’s own state, and connecting once that is up', () => {
    expect(of('starting', 'opening')).toMatchObject({ look: 'cover', busy: true, title: 'Starting the sandbox' });
    expect(of('stopped', 'opening')).toMatchObject({ busy: true, title: 'Starting the sandbox' });
    expect(of('running', 'opening')).toEqual({ look: 'cover', busy: true, title: 'Connecting' });
  });

  it('dims what was there on a drop, and blanks a window that never showed anything', () => {
    expect(of('running', 'reconnecting', { shown: true })).toMatchObject({ look: 'veil', busy: true, title: 'Reconnecting' });
    expect(of('running', 'reconnecting')).toMatchObject({ look: 'cover', title: 'Reconnecting' });
    expect(of('starting', 'reconnecting', { shown: true })).toMatchObject({ look: 'veil', title: 'Starting the sandbox' });
  });

  it('offers Start on a stopped sandbox, and says what comes back', () => {
    const stopped = of('stopped', 'stopped', { message: 'The sandbox is stopped. Start it to carry on where it was left.' });
    expect(stopped).toMatchObject({ look: 'cover', busy: false, title: 'The sandbox is stopped', action: 'start' });
    expect(stopped?.body).toBe('Start it to carry on where it was left: its files, its processes and this window.');
    expect(of('stopped', 'stopped', { kind: 'preview' })?.body).toMatch(/this page\.$/);
    expect(of('stopping', 'stopped')).toMatchObject({ title: 'The sandbox is stopping', action: 'start' });
  });

  it('passes on what the proxy said when that is something else', () => {
    expect(of('stopped', 'stopped', { message: 'It was stopped again while it was starting' })?.body).toBe('It was stopped again while it was starting');
  });

  it('says a gone sandbox is gone whatever its link is doing, and offers its page', () => {
    for (const link of ['opening', 'live', 'stopped', 'reconnecting'] as LinkPhase[]) {
      expect(of('gone', link)).toMatchObject({ look: 'cover', title: 'This sandbox is gone', action: 'sandbox' });
    }
    expect(of('running', 'gone')).toMatchObject({ title: 'This sandbox is gone' });
  });

  it('names the port nothing listens on, and offers a terminal to start the app in', () => {
    expect(of('running', 'waiting', { kind: 'preview', port: 3000 })).toMatchObject({
      title: 'Nothing is listening on port 3000 yet', busy: true, action: 'terminal',
    });
  });

  it('shows a refusal in the proxy’s words', () => {
    expect(of('running', 'refused', { message: 'You may not do that to this sandbox.' })).toMatchObject({
      title: 'You can’t open this window', body: 'You may not do that to this sandbox.', action: 'sandbox',
    });
  });

  it('asks a signed-out person to sign in, a finished shell for a new one, and a blocked frame for a tab', () => {
    expect(of('running', 'signin')?.action).toBe('signin');
    expect(of('running', 'ended')).toMatchObject({ title: 'The shell exited', action: 'new-shell' });
    expect(of('running', 'blocked')?.action).toBe('new-tab');
  });

  it('says the image has no coding agents where the machine has no agents daemon, and offers the terminal', () => {
    expect(of('running', 'missing', { kind: 'agents' })).toMatchObject({
      look: 'cover', busy: false, title: 'Coding agents are not in this sandbox’s image', action: 'terminal',
    });
  });

  it('has words for every action', () => {
    expect(Object.values(ACTION_LABEL).every((label) => label.length > 0)).toBe(true);
  });
});
