import { describe, expect, it } from 'vitest';

import {
  ago, boundsProblem, deskView, duration, environmentLine, environmentName, expiresSoon, expiryLine, firstLine, holdLimit, holdLine, holds, idleLine, isScript,
  minutes, nameOf, newestFirst, nextShell, parseHosts, parsePorts, phaseOf, placeOfLabel, plainLog, routeIdOf, runLabel, runState,
  runTook, safeNext, secretNameProblem, startFailed, secretValueProblem, setupFailure, shellsShown, setupSize, setupState, sizeLine, summaryLine, tabLabel, tabsOf, typedAddress,
  typedPath, windowOrigin, windowPath, type RunEntity, type SandboxEntity,
} from '../model';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const iso = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const ID = 'gc://0123456789/abcdefgh0123';

const sandbox = (fields: Partial<SandboxEntity> = {}): SandboxEntity => ({
  entity_id: ID, entity_type_id: 'sandbox.Sandbox', name: 'scratch', image: 'standard', size: 'standard', provider: 'daytona',
  ports: [3000], stop_after: 10, keep_saved_for: 14, desired_state: 'running', started_at: iso(30),
  last_active_at: iso(4), observed_status: 'running', saved_at: null, error: null,
  window_urls: { terminal: 'https://terminal-abcdefgh0123.sbx.example' },
  preview_urls: { '3000': 'https://p3000-abcdefgh0123.sbx.example/' },
  ...fields,
});

const run = (fields: Partial<RunEntity> = {}): RunEntity => ({
  entity_id: 'gc://0123456789/run000000001', command: 'npm test', cwd: null, hold: false, sandbox_id: ID,
  started_at: iso(5), exit_code: null, ended_at: null, ...fields,
});

describe('what a sandbox’s page shows in place of its desktop', () => {
  const quiet = { ready: false, stalled: false, failed: false };
  it.each([
    // A sandbox at rest, or on its way down, shows its settings whatever the windows were doing.
    ['stopped', quiet, 'stopped'],
    ['stopping', { ...quiet, ready: true }, 'stopped'],
    ['gone', { ...quiet, failed: true }, 'stopped'],
    // On its way up, how far it has got; never its windows, even ones that answered before it stopped.
    ['starting', quiet, 'starting'],
    ['starting', { ...quiet, ready: true }, 'starting'],
    ['starting', { ...quiet, failed: true }, 'failed'],
    // Running at the provider, its windows only once they answer.
    ['running', quiet, 'connecting'],
    ['running', { ...quiet, stalled: true }, 'stalled'],
    ['running', { ...quiet, ready: true }, 'windows'],
    // A failure to start that the sandbox got past says nothing more.
    ['running', { ...quiet, ready: true, failed: true }, 'windows'],
  ] as const)('%s, %o: %s', (phase, given, view) => {
    expect(deskView(phase, given)).toBe(view);
  });

  it('counts a start as failed when it was refused, or the app says what is in the way', () => {
    expect(startFailed(sandbox(), false)).toBe(false);
    expect(startFailed(sandbox(), true)).toBe(true);
    expect(startFailed(sandbox({ error: 'The provider has no room' }), false)).toBe(true);
    expect(startFailed(sandbox({ observed_status: 'error' }), false)).toBe(true);
  });
});

describe('a sandbox’s phase', () => {
  it.each([
    ['running', 'running', 'running'],
    ['running', 'stopped', 'starting'],
    ['running', null, 'starting'],
    ['running', 'error', 'starting'],
    ['stopped', 'running', 'stopping'],
    ['stopped', null, 'stopping'],
    ['stopped', 'error', 'stopping'],
    ['stopped', 'stopped', 'stopped'],
    ['running', 'gone', 'gone'],
    ['stopped', 'gone', 'gone'],
  ] as const)('wanted %s and found %s is %s', (desired_state, observed_status, phase) => {
    expect(phaseOf({ desired_state, observed_status })).toBe(phase);
  });
});

describe('stopping by itself', () => {
  it('counts whole minutes from the last use, rounded up', () => {
    expect(idleLine(sandbox(), NOW, false)).toBe('Stops in 6 min if unused');
    expect(idleLine(sandbox({ last_active_at: iso(9.5) }), NOW, false)).toBe('Stops in 1 min if unused');
  });

  it('counts from the start when nothing has used it since', () => {
    expect(idleLine(sandbox({ last_active_at: null, started_at: iso(2) }), NOW, false)).toBe('Stops in 8 min if unused');
  });

  it('never shows a time that has passed', () => {
    expect(idleLine(sandbox({ last_active_at: iso(11) }), NOW, false)).toBe('Stops soon unless it is used');
  });

  it('says a held run keeps it on, whatever the clock says', () => {
    expect(idleLine(sandbox({ last_active_at: iso(45) }), NOW, true)).toBe('Stays on while a held run is going');
  });

  it('says only the rule when it has no time to count from', () => {
    expect(idleLine(sandbox({ last_active_at: null, started_at: null, stop_after: 90 }), NOW, false))
      .toBe('Stops after 1 h 30 min without use');
  });

  it('holds only for a held run that has not ended and whose hold was not released', () => {
    expect(holds([run({ hold: true })])).toBe(true);
    expect(holds([run({ hold: true, ended_at: iso(1) }), run()])).toBe(false);
    expect(holds([run({ hold: true, hold_released_at: iso(1) })])).toBe(false);
  });

  it('says how long a hold lasts, and once released, after how long and that the command goes on', () => {
    const started = iso(31);
    expect(holdLine(run())).toBeNull();
    expect(holdLine(run({ hold: true, hold_max_seconds: 1800 }))).toBe('Held run: the sandbox stays on until it ends, for 30 min at most');
    expect(holdLine(run({ hold: true }))).toBe('Held run: the sandbox stays on until it ends');
    expect(holdLine(run({ hold: true, started_at: started, hold_released_at: iso(1) })))
      .toBe('Held run: released after 30 min; the command is still running but no longer keeps the sandbox on');
    expect(holdLine(run({ hold: true, started_at: started, hold_released_at: iso(1), ended_at: iso(0) })))
      .toBe('Held run: released after 30 min');
    expect(holdLine(run({ hold: true, ended_at: iso(0) }))).toBe('Held run');
    expect(holdLimit({ hold_max_seconds: 5 })).toBe('5 s');
    expect(holdLimit({ hold_max_seconds: 2700 })).toBe('45 min');
  });
});

describe('saved state', () => {
  const stopped = (savedDaysAgo: number, keep = 14) => sandbox({
    desired_state: 'stopped', observed_status: 'stopped', saved_at: iso(savedDaysAgo * 24 * 60), keep_saved_for: keep,
  });

  it('names the day it is kept until', () => {
    expect(expiryLine(stopped(1), NOW)).toBe(`Saved state kept until ${new Date(NOW + 13 * 86_400_000).toLocaleString('en-US', { month: 'short' })} ${new Date(NOW + 13 * 86_400_000).getDate()}`);
    expect(expiresSoon(stopped(1), NOW)).toBe(false);
  });

  it('warns in its last three days, and says what to do', () => {
    expect(expiryLine(stopped(12), NOW)).toBe('Its saved state is deleted in 2 days. Start it to keep it.');
    expect(expiryLine(stopped(12.5), NOW)).toBe('Its saved state is deleted in 1 day. Start it to keep it.');
    expect(expiryLine(stopped(13.5), NOW)).toBe('Its saved state is deleted in 12h 0m. Start it to keep it.');
    expect(expiresSoon(stopped(12), NOW)).toBe(true);
  });

  it('says so once the time has passed and the sweep has not run', () => {
    expect(expiryLine(stopped(15), NOW)).toBe('Its saved state is being deleted');
  });

  it('is not a warning on a sandbox that is not stopped', () => {
    expect(expiresSoon(sandbox({ saved_at: iso(13 * 24 * 60) }), NOW)).toBe(false);
  });

  it('has nothing to say before a save is recorded', () => {
    expect(expiryLine(sandbox(), NOW)).toBeNull();
  });
});

describe('the line under a sandbox’s name', () => {
  it('says what each phase means for the person', () => {
    expect(summaryLine(sandbox(), NOW)).toBe('Stops in 6 min if unused');
    expect(summaryLine(sandbox({ observed_status: 'stopped', saved_at: iso(60) }), NOW)).toBe('Starting as it was left');
    expect(summaryLine(sandbox({ desired_state: 'stopped' }), NOW)).toBe('Saving its disk and processes');
    expect(summaryLine(sandbox({ observed_status: 'gone' }), NOW)).toBe('Its saved state was deleted');
    expect(summaryLine(sandbox({ desired_state: 'stopped', observed_status: 'stopped' }), NOW)).toBe('Stopped');
  });

  it('does not say a new sandbox comes back as it was left: it has nothing saved yet', () => {
    expect(summaryLine(sandbox({ observed_status: null }), NOW)).toBe('Setting up its machine');
    expect(summaryLine(sandbox({ observed_status: 'error', error: 'Daytona hiccup' }), NOW)).toBe('Setting up its machine');
    expect(summaryLine(sandbox({ observed_status: 'error', saved_at: iso(60) }), NOW)).toBe('Starting as it was left');
  });
});

describe('a run', () => {
  it('is running until it has an end', () => {
    expect([runState(run()), runLabel(run())]).toEqual(['running', 'Running']);
    // Its sandbox is not on: the process is saved with it, and carries on when it starts.
    expect([runState(run(), false), runLabel(run(), false)]).toEqual(['paused', 'Paused']);
    expect(runState(run({ ended_at: iso(1), exit_code: 0 }), false)).toBe('succeeded');
  });

  it('succeeded on exit code 0 and failed on any other', () => {
    expect([runState(run({ ended_at: iso(1), exit_code: 0 })), runLabel(run({ ended_at: iso(1), exit_code: 0 }))])
      .toEqual(['succeeded', 'Exited 0']);
    expect([runState(run({ ended_at: iso(1), exit_code: 137 })), runLabel(run({ ended_at: iso(1), exit_code: 137 }))])
      .toEqual(['failed', 'Exited 137']);
  });

  it('that ended with its machine has no exit code, and says so', () => {
    expect([runState(run({ ended_at: iso(1) })), runLabel(run({ ended_at: iso(1) }))]).toEqual(['lost', 'Ended, no exit code']);
  });

  it('took from its start to its end, or to now', () => {
    expect(runTook(run(), NOW)).toBe('5m 0s');
    expect(runTook(run({ started_at: iso(130), ended_at: iso(5) }), NOW)).toBe('2h 5m');
    expect(runTook(run({ started_at: null }), NOW)).toBeNull();
  });

  it('lists newest first', () => {
    const [a, b, c] = [run({ entity_id: 'a', started_at: iso(9) }), run({ entity_id: 'b', started_at: iso(1) }), run({ entity_id: 'c', started_at: null })];
    expect(newestFirst([a, c, b]).map((r) => r.entity_id)).toEqual(['b', 'a', 'c']);
  });
});

describe('time in words', () => {
  it('writes lengths in their two largest units', () => {
    expect([duration(45_000), duration(134_000), duration(3 * 3_600_000 + 5 * 60_000), duration(52 * 3_600_000)])
      .toEqual(['45s', '2m 14s', '3h 5m', '2d 4h']);
  });

  it('writes minutes as people say them', () => {
    expect([minutes(10), minutes(60), minutes(90), minutes(1440)]).toEqual(['10 min', '1 h', '1 h 30 min', '24 h']);
  });

  it('says how long ago', () => {
    expect([ago(iso(0.5), NOW), ago(iso(12), NOW), ago(iso(180), NOW), ago(iso(30 * 60), NOW), ago(iso(4 * 24 * 60), NOW), ago(null, NOW)])
      .toEqual(['just now', '12 min ago', '3 h ago', 'yesterday', '4 days ago', 'never']);
  });
});

describe('addresses', () => {
  it('puts a sandbox’s windows at routes of the app', () => {
    expect(routeIdOf(ID)).toBe('0123456789/abcdefgh0123');
    expect(windowPath(ID, 'terminal')).toBe('/sandbox/0123456789/abcdefgh0123/terminal');
    // A browser that has not started opens where it is told to; no other window has a use for that.
    expect(windowPath(ID, 'browser', { url: 'http://localhost:3000/a?b=1&c' }))
      .toBe('/sandbox/0123456789/abcdefgh0123/browser?url=http%3A%2F%2Flocalhost%3A3000%2Fa%3Fb%3D1%26c');
    expect(windowPath(ID, 'browser')).toBe('/sandbox/0123456789/abcdefgh0123/browser');
    expect(windowPath(ID, 'terminal', { url: 'localhost:3000' })).toBe('/sandbox/0123456789/abcdefgh0123/terminal');
    expect(windowPath(ID, 'preview', { port: 3000 })).toBe('/sandbox/0123456789/abcdefgh0123/preview?port=3000');
    expect(windowPath(ID, 'agents')).toBe('/sandbox/0123456789/abcdefgh0123/coding-agents');
  });

  it('reads a window’s origin from the sandbox, and has none where the deployment serves none', () => {
    expect(windowOrigin(sandbox(), 'terminal')).toBe('https://terminal-abcdefgh0123.sbx.example');
    expect(windowOrigin(sandbox(), 'preview', 3000)).toBe('https://p3000-abcdefgh0123.sbx.example');
    expect(windowOrigin(sandbox(), 'preview', 8080)).toBeNull();
    expect(windowOrigin(sandbox({ window_urls: {} }), 'editor')).toBeNull();
  });

  it('reads what a proxy host names', () => {
    expect(placeOfLabel('terminal-abcdefgh0123')).toEqual({ kind: 'terminal', localId: 'abcdefgh0123' });
    expect(placeOfLabel('agents-abcdefgh0123')).toEqual({ kind: 'agents', localId: 'abcdefgh0123' });
    expect(placeOfLabel('p3000-abcdefgh0123')).toEqual({ kind: 'preview', port: 3000, localId: 'abcdefgh0123' });
    expect(placeOfLabel('p0-abcdefgh0123')).toBeNull();
    expect(placeOfLabel('p70000-abcdefgh0123')).toBeNull();
    expect(placeOfLabel('admin-abcdefgh0123')).toBeNull();
    expect(placeOfLabel('terminal-ABCDEFGH0123')).toBeNull();
  });

  it('keeps `next` a path on the window’s own host', () => {
    expect(safeNext('/app?x=1#top')).toBe('/app?x=1#top');
    expect([safeNext('//evil.example'), safeNext('https://evil.example'), safeNext('/\\evil'), safeNext(null), safeNext('/a\nb')])
      .toEqual(['/', '/', '/', '/', '/']);
  });
});

describe('what a person types', () => {
  it('reads ports however they are separated, each once, in order', () => {
    expect(parsePorts('5173, 3000  3000\n8080')).toEqual({ ports: [3000, 5173, 8080], error: null });
    expect(parsePorts('')).toEqual({ ports: [], error: null });
  });

  it('refuses what is not a port, a port the sandbox uses, and too many', () => {
    expect(parsePorts('3000, web').error).toBe('web is not a port. Use numbers from 1 to 65535.');
    expect(parsePorts('70000').error).toBe('70000 is not a port. Use numbers from 1 to 65535.');
    expect(parsePorts('7780').error).toBe('Port 7780 is used by the sandbox itself.');
    expect(parsePorts('1 2 3', 2).error).toBe('A sandbox has 2 preview ports at most.');
  });

  it('holds a secret’s name to an environment variable’s, and off the sandbox’s own', () => {
    expect(secretNameProblem('GH_TOKEN')).toBeNull();
    expect(secretNameProblem('')).toMatch(/environment variable/);
    expect(secretNameProblem('2FA')).toMatch(/letters, digits and underscores/);
    expect(secretNameProblem('PATH')).toBe('PATH is a name the sandbox itself uses.');
    expect(secretNameProblem('GC_RUN_ID')).toBe('GC_RUN_ID is a name the sandbox itself uses.');
    for (const name of ['LD_PRELOAD', 'GC_x', 'gcs_x', 'DAYTONA_SANDBOX_ID', 'DAYTONA_OTEL_ENDPOINT']) {
      expect(secretNameProblem(name)).toBe(`${name} is a name the sandbox itself uses.`);
    }
  });

  it('takes the Daytona keys the app reads as secret names', () => {
    expect(secretNameProblem('DAYTONA_API_KEY')).toBeNull();
    expect(secretNameProblem('DAYTONA_TEST_API_KEY')).toBeNull();
  });

  it('takes a secret’s value without the spaces around it, and refuses one with a space or line break inside', () => {
    expect(secretValueProblem('  sk-ant-oat01-abc_DEF-123\n')).toBeNull();
    expect(secretValueProblem('')).toBe('Paste the token.');
    expect(secretValueProblem(' \n ')).toBe('Paste the token.');
    // A token copied from a terminal that wrapped it: the line break, and the space a text field leaves of it.
    for (const wrapped of ['sk-ant-oat01-abc\n def', 'sk-ant-oat01-abc def', 'abc\tdef', 'abc def', 'abc\x7fdef']) {
      expect(secretValueProblem(wrapped)).toMatch(/space or a line break/);
    }
  });

  it('reads hosts, lowercased and each once, and refuses an address', () => {
    expect(parseHosts('API.github.com, github.com api.github.com')).toEqual({ hosts: ['api.github.com', 'github.com'], error: null });
    expect(parseHosts('https://api.github.com').error).toBe('https://api.github.com is not a host name. Leave out https:// and any path.');
    expect(parseHosts('localhost').error).toMatch(/not a host name/);
    expect(parseHosts('  ').error).toMatch(/Name each host/);
  });

  it('holds minutes and days to the deployment’s bounds', () => {
    const bounds = { minimum: 10, maximum: 1440, default: 10 };
    expect(boundsProblem(30, bounds, 'minutes')).toBeNull();
    expect(boundsProblem(5, bounds, 'minutes')).toBe('10 minutes at least.');
    expect(boundsProblem(2000, bounds, 'minutes')).toBe('1440 minutes at most here.');
    expect(boundsProblem(12.5, bounds, 'minutes')).toBe('Use a whole number of minutes.');
  });
});

describe('names and sizes', () => {
  it('names an unnamed sandbox', () => {
    expect([nameOf(sandbox()), nameOf(sandbox({ name: '  ' })), nameOf(null)]).toEqual(['scratch', 'Untitled sandbox', 'Untitled sandbox']);
  });

  it('writes a size in a line', () => {
    expect(sizeLine({ vcpu: 4, memory_gib: 8, disk_gib: 40 })).toBe('4 vCPU · 8 GB memory · 40 GB disk');
  });
});

describe('sessions, addresses and logs', () => {
  it('lists a terminal’s shells in number order, with the one shown even before the sandbox says so', () => {
    expect(shellsShown(['2', '10', '1'], '2')).toEqual(['1', '2', '10']);
    expect(shellsShown([], '1')).toEqual(['1']);
    expect(shellsShown(['1'], '3')).toEqual(['1', '3']);
  });

  it('names a terminal’s next shell one more than its highest', () => {
    expect(nextShell(['1', '2'])).toBe('3');
    expect(nextShell(['1', '7', '3'])).toBe('8');
    expect(nextShell([])).toBe('1');
  });

  it('reads a browser’s tabs, and what each says on it', () => {
    const said = tabsOf({ tabs: [{ id: 'A', url: 'https://example.com/', title: 'Example' }, { id: 'B', url: 'about:blank', title: '' }, 7], active: 'B' });
    expect(said).toEqual({ tabs: [{ id: 'A', url: 'https://example.com/', title: 'Example' }, { id: 'B', url: 'about:blank', title: '' }], active: 'B' });
    expect(tabsOf({ tabs: [{ id: 'A', url: '', title: '' }], active: 'gone' })?.active).toBe('A');
    expect(tabsOf({})).toBeNull();
    expect(said!.tabs.map(tabLabel)).toEqual(['Example', 'New tab']);
    expect(tabLabel({ id: 'C', url: 'http://localhost:3000/a', title: ' ' })).toBe('localhost:3000/a');
  });

  it('reads a typed address as a browser would', () => {
    expect(typedAddress('localhost:5173')).toBe('http://localhost:5173');
    expect(typedAddress(' example.com/docs ')).toBe('http://example.com/docs');
    expect(typedAddress('https://example.com')).toBe('https://example.com');
    expect(typedAddress('about:blank')).toBe('about:blank');
    expect(typedAddress('')).toBe('about:blank');
  });

  it('keeps a preview on its own host, whatever is typed or pasted', () => {
    expect(typedPath('docs/api?x=1')).toBe('/docs/api?x=1');
    expect(typedPath('/admin#users')).toBe('/admin#users');
    expect(typedPath('https://evil.example/login?next=1#top')).toBe('/login?next=1#top');
    expect(typedPath('//evil.example')).toBe('/');
    expect(typedPath('')).toBe('/');
  });

  it('shows a log as text: no color codes, no overwritten progress lines', () => {
    expect(plainLog('\u001b[32mPASS\u001b[0m tests/a.test.ts\r\n')).toBe('PASS tests/a.test.ts\n');
    expect(plainLog('10%\r50%\r100%\ndone')).toBe('100%\ndone');
    expect(plainLog('\u001b]0;title\u0007$ ls')).toBe('$ ls');
    expect(plainLog('\u001b[2K\u001b[1Gready')).toBe('ready');
  });
});

describe('environments and setup', () => {
  it('shows a script by its first line that says something, and marks that there is more', () => {
    expect(firstLine('npm test')).toBe('npm test');
    expect(firstLine('  npm test \n')).toBe('npm test');
    expect(firstLine('\n\nset -e\ngit clone x\n')).toBe('set -e …');
    expect(firstLine('')).toBe('');
    expect(firstLine(null)).toBe('');
  });

  it('knows a script of several lines from a command of one', () => {
    expect(isScript('npm test\n')).toBe(false);
    expect(isScript('cd app\nnpm test')).toBe(true);
    expect(isScript(undefined)).toBe(false);
  });

  it('counts the lines of a setup script that say something', () => {
    expect(setupSize('')).toBe('No setup script');
    expect(setupSize(' \n\n')).toBe('No setup script');
    expect(setupSize('make setup\n')).toBe('Setup script of 1 line');
    expect(setupSize('set -e\n\ngit clone x\nnpm install')).toBe('Setup script of 3 lines');
  });

  it('says in a line what an environment gives a sandbox', () => {
    expect(environmentLine({ setup: '', image: null, size: null, ports: [] })).toBe('No setup script');
    expect(environmentLine({ setup: 'make', image: 'standard', size: 'large', ports: [3000] }))
      .toBe('Setup script of 1 line · standard image · large size · port 3000');
    expect(environmentLine({ setup: 'a\nb', image: null, size: null, ports: [3000, 5173] })).toBe('Setup script of 2 lines · ports 3000, 5173');
  });

  it('names an environment, or says it has no name', () => {
    expect(environmentName({ name: ' acme ' })).toBe('acme');
    expect(environmentName({ name: '', display_name: null })).toBe('Untitled environment');
    expect(environmentName(null)).toBe('Untitled environment');
  });

  it('says how far a setup has got from its run', () => {
    expect(setupState(null)).toBeNull();
    expect(setupState({ ended_at: null, exit_code: null, deleted: true })).toBeNull();
    expect(setupState({ ended_at: null, exit_code: null })).toBe('running');
    expect(setupState({ ended_at: null, exit_code: null }, false)).toBe('paused');
    expect(setupState({ ended_at: iso(1), exit_code: 0 })).toBe('done');
    expect(setupState({ ended_at: iso(1), exit_code: 2 })).toBe('failed');
    expect(setupState({ ended_at: iso(1), exit_code: null })).toBe('failed');
  });

  it('says how a setup failed', () => {
    expect(setupFailure({ exit_code: 128 })).toBe('Setup failed with exit code 128');
    expect(setupFailure({ exit_code: null })).toBe('Setup did not finish');
  });
});
