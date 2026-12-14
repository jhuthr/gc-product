import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import { RunView } from '../RunView';
import {
  RUN_ID, SANDBOX_ID, button, choose, dialog, ended, kernel, later, press, reset, router, run, sandbox, settle, show, stopped,
} from './kernel';

afterEach(reset);

const page = () => show(<RunView entityId={RUN_ID} />);
const log = (text: string, more: object = {}) => ({ log: text, cut: false, ended: false, exit_code: null, ...more });
const output = () => screen.getByLabelText('The run’s output');
/** The word under the command. */
const status = () => within(screen.getByRole('heading', { level: 1 }).closest('header')!).getByRole('status').textContent;
const READ = { strategy_name: 'ReadLog', target_entity_id: RUN_ID, param_config: { lines: 2000 } };

describe('a run on a running sandbox', () => {
  it('reads the log from the machine, and shows it without a terminal’s colour codes', async () => {
    kernel.put(sandbox(), ended());
    kernel.answer('ReadLog', log('\u001b[32m✓\u001b[0m 12 passed\r\n\u001b[1mDone\u001b[0m in 3s\r\n', { ended: true, exit_code: 0 }));

    await page();

    expect(kernel.sentOf('ReadLog')).toEqual([READ]);
    expect(output().textContent).toBe('✓ 12 passed\nDone in 3s\n');
  });

  it('reads it again every three seconds while the command is going', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), run());
    let reads = 0;
    kernel.answer('ReadLog', () => log(`line ${reads += 1}\n`));

    await page();
    expect(kernel.sentOf('ReadLog')).toHaveLength(1);
    expect(output().textContent).toBe('line 1\n');

    await later(2_999);
    expect(kernel.sentOf('ReadLog')).toHaveLength(1);

    await later(1);
    expect(kernel.sentOf('ReadLog')).toHaveLength(2);
    expect(output().textContent).toBe('line 2\n');

    await later(3_000);
    expect(kernel.sentOf('ReadLog')).toHaveLength(3);
  });

  it('reads a run that has ended once', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), ended());
    kernel.answer('ReadLog', log('done\n', { ended: true, exit_code: 0 }));

    await page();
    await later(10_000);

    expect(kernel.sentOf('ReadLog')).toEqual([READ]);
  });

  it('reads once more when the command ends, for the last of its output', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log('working\n'));
    await page();
    expect(status()).toBe('Running');

    kernel.answer('ReadLog', log('working\ndone\n', { ended: true, exit_code: 0 }));
    await act(async () => kernel.put(ended()));
    await later(0);

    expect(status()).toBe('Exited 0');
    expect(kernel.sentOf('ReadLog')).toHaveLength(2);
    expect(output().textContent).toBe('working\ndone\n');

    await later(10_000);
    expect(kernel.sentOf('ReadLog')).toHaveLength(2);
  });

  it('asks the machine every few seconds whether a new command has ended, so its end shows at once', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), run({ started_at: new Date().toISOString() }));
    kernel.answer('ReadLog', log('working\n'));
    await page();
    expect(kernel.sentOf('Observe')).toEqual([]);

    await later(4_000);
    expect(kernel.sentOf('Observe')).toEqual([{ strategy_name: 'Observe', target_entity_id: RUN_ID, param_config: {} }]);
    await later(4_000);
    expect(kernel.sentOf('Observe')).toHaveLength(2);

    await act(async () => kernel.put(ended()));
    await later(20_000);
    expect(kernel.sentOf('Observe')).toHaveLength(2);
  });

  it('asks less often about a command that has gone on for minutes', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log('working\n'));
    await page();

    await later(14_999);
    expect(kernel.sentOf('Observe')).toEqual([]);
    await later(1);
    expect(kernel.sentOf('Observe')).toHaveLength(1);
  });

  it('stops asking whether the command has ended when it may not ask', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), run({ started_at: new Date().toISOString() }));
    kernel.answer('ReadLog', log('working\n'));
    kernel.refuse('Observe', 'forbidden', 'Not allowed');
    await page();

    await later(4_000);
    await later(60_000);

    expect(kernel.sentOf('Observe')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('stops reading when the page is closed', async () => {
    vi.useFakeTimers();
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log('working\n'));
    const { unmount } = await page();

    unmount();
    await later(10_000);

    expect(kernel.sentOf('ReadLog')).toHaveLength(1);
  });

  it('does not read while the page is out of sight, and reads as soon as it is seen again', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log('working\n'));

    await page();
    await later(10_000);
    expect(kernel.sentOf('ReadLog')).toEqual([]);

    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await later(0);

    expect(kernel.sentOf('ReadLog')).toEqual([READ]);
    expect(output().textContent).toBe('working\n');
  });

  it('says a command that is going has printed nothing yet', async () => {
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log(''));

    await page();

    expect(screen.getByText('Nothing printed yet.')).toBeTruthy();
  });

  it('says a command that ended printed nothing', async () => {
    kernel.put(sandbox(), ended());
    kernel.answer('ReadLog', log('', { ended: true, exit_code: 0 }));

    await page();

    expect(screen.getByText('It printed nothing.')).toBeTruthy();
  });

  it('says so when only the end of a long log is shown', async () => {
    kernel.put(sandbox(), ended());
    kernel.answer('ReadLog', log('the last line\n', { cut: true, ended: true, exit_code: 0 }));

    await page();

    expect(screen.getByText('The end of it. The whole of it is in the sandbox.')).toBeTruthy();
  });

  it('says why the log could not be read, and reads it again when asked', async () => {
    kernel.put(sandbox(), ended());
    kernel.refuse('ReadLog', 'invalid', 'The sandbox is not answering.');
    await page();
    expect(screen.getByText('The sandbox is not answering.')).toBeTruthy();

    kernel.answer('ReadLog', log('done\n', { ended: true, exit_code: 0 }));
    await press(button('Try again'));

    expect(kernel.sentOf('ReadLog')).toHaveLength(2);
    expect(output().textContent).toBe('done\n');
  });
});

describe('a run on a stopped sandbox', () => {
  it('reads nothing, and says the output is in the machine', async () => {
    kernel.put(stopped(), run());

    await page();

    expect(kernel.sentOf('ReadLog')).toEqual([]);
    expect(screen.getByText('The sandbox is stopped, and this run’s output is in its machine. Start the sandbox to read it.')).toBeTruthy();
  });

  it('starts the sandbox from Start the sandbox', async () => {
    kernel.put(stopped(), run());
    await page();

    await press(button('Start the sandbox'));

    expect(kernel.sentOf('Start')).toEqual([{ strategy_name: 'Start', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(kernel.sentOf('ReadLog')).toEqual([]);
  });

  it('says why when the sandbox could not be started', async () => {
    kernel.put(stopped(), run());
    kernel.refuse('Start', 'invalid', 'The provider has no room for another machine.');
    await page();

    await press(button('Start the sandbox'));

    expect(screen.getByRole('alert').textContent).toBe('The provider has no room for another machine.');
  });

  it('shows a command that has not ended as paused, to carry on when the sandbox starts', async () => {
    kernel.put(stopped(), run());

    await page();

    expect(status()).toBe('Paused');
    expect(screen.getByText('It is saved with the sandbox, and carries on when the sandbox starts.')).toBeTruthy();
  });

  it('waits without a Start button while the sandbox is starting', async () => {
    kernel.put(sandbox({ observed_status: 'stopped' }), run());

    await page();

    expect(screen.getByText('The sandbox is starting. The output shows as soon as it is up.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start the sandbox' })).toBeNull();
    expect(kernel.sentOf('ReadLog')).toEqual([]);
  });

  it('reads the log as soon as the sandbox is running', async () => {
    kernel.put(stopped(), run());
    kernel.answer('ReadLog', log('still here\n'));
    await page();

    await act(async () => kernel.put(sandbox()));
    await settle();

    expect(kernel.sentOf('ReadLog')).toEqual([READ]);
    expect(status()).toBe('Running');
    expect(output().textContent).toBe('still here\n');
  });
});

describe('a run’s menu', () => {
  it('says Stop and delete this run for a command that is still going', async () => {
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log('working\n'));
    await page();

    await press(button('More'));

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Stop and delete this run']);
  });

  it('says Delete this run for a command that has ended', async () => {
    kernel.put(sandbox(), ended());
    kernel.answer('ReadLog', log('done\n'));
    await page();

    await press(button('More'));

    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Delete this run']);
  });

  it('deletes the run after the confirmation, and goes back to its sandbox', async () => {
    kernel.put(sandbox(), run());
    kernel.answer('ReadLog', log('working\n'));
    await page();

    await choose('More', 'Stop and delete this run');
    const asked = dialog('Stop and delete this run?');
    expect(within(asked).getByText('The command is still going: deleting the run stops it, within a minute. It can’t be undone.')).toBeTruthy();
    expect(kernel.sentOf('DeleteEntity')).toEqual([]);

    await press(button('Delete', asked));

    expect(kernel.sentOf('DeleteEntity')).toEqual([{ strategy_name: 'DeleteEntity', target_entity_id: RUN_ID, param_config: {} }]);
    expect(router.navigate).toHaveBeenCalledWith('/e/0123456789/sbx000000001');
  });
});

describe('what a run’s page says of it', () => {
  it('names the command, how it came out, and the sandbox to go back to', async () => {
    kernel.put(sandbox({ name: 'api-server' }), ended({ command: 'npm run build', exit_code: 1, cwd: '/workspace/api' }));
    kernel.answer('ReadLog', log('failed\n', { ended: true, exit_code: 1 }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'npm run build' })).toBeTruthy();
    expect(status()).toBe('Exited 1');
    expect(screen.getByText('in /workspace/api')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'api-server' }).getAttribute('href')).toBe('/e/0123456789/sbx000000001');
    expect(document.title).toBe('npm run build · api-server');
  });

  it('says a held run keeps the sandbox on while it is going, for the deployment’s maximum at most', async () => {
    kernel.put(sandbox(), run({ hold: true, hold_max_seconds: 1800 }));
    kernel.answer('ReadLog', log('working\n'));

    await page();

    expect(screen.getByText('Held run: the sandbox stays on until it ends, for 30 min at most')).toBeTruthy();
  });

  it('says a released hold no longer keeps the sandbox on, while the command goes on', async () => {
    const started = new Date(Date.now() - 40 * 60_000).toISOString();
    const released = new Date(Date.parse(started) + 30 * 60_000).toISOString();
    kernel.put(sandbox(), run({ hold: true, started_at: started, hold_released_at: released }));
    kernel.answer('ReadLog', log('working\n'));

    await page();

    expect(screen.getByText('Held run: released after 30 min; the command is still running but no longer keeps the sandbox on'))
      .toBeTruthy();
  });

  it('says how a run ended isn’t known when it has no exit code', async () => {
    kernel.put(sandbox(), ended({ exit_code: null }));
    kernel.answer('ReadLog', log(''));

    await page();

    expect(status()).toBe('Ended, no exit code');
    expect(screen.getByText('It was still going when its sandbox’s machine went away, so how it ended isn’t known.')).toBeTruthy();
  });
});

describe('a run that cannot be shown', () => {
  it('says it was deleted when there is none', async () => {
    await page();

    expect(screen.getByRole('heading', { name: 'This run was deleted' })).toBeTruthy();
    expect(screen.getByText('Its sandbox may still be there.')).toBeTruthy();
  });

  it('says it isn’t shared with a viewer who may not see it', async () => {
    kernel.put({ entity_id: RUN_ID, forbidden: true });

    await page();

    expect(screen.getByRole('heading', { name: 'This run isn’t shared with you' })).toBeTruthy();
    expect(screen.getByText('A run’s output is open to the people who can use its sandbox’s terminal.')).toBeTruthy();
    expect(kernel.sentOf('ReadLog')).toEqual([]);
  });

  it('says its output went with a sandbox that was deleted', async () => {
    kernel.put(ended());

    await page();

    expect(screen.getByText('This run’s sandbox was deleted, and its output with it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All sandboxes' }).getAttribute('href')).toBe('/sandbox');
    expect(kernel.sentOf('ReadLog')).toEqual([]);
  });

  it('says its output went with a machine that is gone', async () => {
    kernel.put(sandbox({ desired_state: 'stopped', observed_status: 'gone' }), ended());

    await page();

    expect(screen.getByText('The sandbox’s machine is gone, and this run’s output with it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start the sandbox' })).toBeNull();
    expect(kernel.sentOf('ReadLog')).toEqual([]);
  });
});

describe('the setup run of a sandbox created from an environment', () => {
  const SCRIPT = 'set -e\ngit clone https://github.com/acme/app.git\ncd app && npm install\n';

  it('is titled as the setup, and keeps the script it ran a click away', async () => {
    kernel.put(sandbox({ setup_run: RUN_ID }), ended({ command: SCRIPT, hold: true }));
    kernel.answer('ReadLog', log('Cloning into app...\n', { ended: true, exit_code: 0 }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'Setup' })).toBeTruthy();
    expect(document.title).toBe('Setup · scratch');
    expect(screen.getByText('Its environment’s setup script')).toBeTruthy();
    expect(screen.getByText('The script it ran').parentElement!.querySelector('pre')!.textContent).toBe(SCRIPT.trim());
  });

  it('always shows the script of a setup of several lines, open', async () => {
    kernel.put(sandbox({ setup_run: RUN_ID }), ended({ command: SCRIPT, hold: true }));
    kernel.answer('ReadLog', log('', { ended: true, exit_code: 0 }));

    await page();

    const script = screen.getByText('The script it ran').parentElement!.querySelector('pre')!;
    expect(script.textContent).toBe(SCRIPT.trim());
    expect(script.closest('details')).toBeNull();
  });

  it('always shows the script of a setup of one line, open', async () => {
    kernel.put(sandbox({ setup_run: RUN_ID }), ended({ command: 'npm install', hold: true }));
    kernel.answer('ReadLog', log('', { ended: true, exit_code: 0 }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'Setup' })).toBeTruthy();
    const script = screen.getByText('npm install');
    expect(script.tagName).toBe('PRE');
    expect(script.closest('details')).toBeNull();
    expect(screen.getByText('The script it ran').parentElement!.querySelector('pre')!.textContent).toBe('npm install');
  });

  it('shows any other command of several lines by its first line', async () => {
    kernel.put(sandbox(), ended({ command: 'cd app\nnpm test' }));
    kernel.answer('ReadLog', log('', { ended: true, exit_code: 0 }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'cd app …' })).toBeTruthy();
    expect(screen.getByText('The script it ran')).toBeTruthy();
  });

  it('shows a command of one line whole, with no script under it', async () => {
    kernel.put(sandbox(), ended());
    kernel.answer('ReadLog', log('', { ended: true, exit_code: 0 }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'npm test' })).toBeTruthy();
    expect(screen.queryByText('The script it ran')).toBeNull();
  });
});
