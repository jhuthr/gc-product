import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

// The windows are xterm, a picture of a browser and a frame: tests/desktop.test.tsx has the dock that shows them.
vi.mock('../windows/TerminalView', () => ({ TerminalPane: () => <div data-testid="terminal-pane" /> }));
vi.mock('../windows/BrowserView', () => ({ BrowserPane: () => <div data-testid="browser-pane" /> }));
vi.mock('../windows/FrameViews', () => ({ EditorPane: () => <div data-testid="editor-pane" /> }));
vi.mock('../windows/AgentsView', () => ({ AgentsPane: () => <div data-testid="agents-pane" /> }));

import { SandboxView } from '../SandboxView';
import {
  ENVIRONMENT_ID, RUN_ID, SANDBOX_ID, button, choose, dialog, ended, environment, kernel, press, reset, router, run, sandbox, show,
  stopped, type,
} from './kernel';

afterEach(reset);

/** The sandbox's page, on its settings unless the test chose another item of the dock. */
const page = () => {
  if (!router.search) router.search = '?w=settings';
  return show(<SandboxView entityId={SANDBOX_ID} />);
};
/** The word beside the sandbox's name. */
const status = () => within(screen.getByRole('heading', { level: 2, name: 'scratch' }).parentElement!).getByRole('status').textContent;
/** What the page shows while the sandbox is on its way up, in place of its settings and its windows. */
const starting = () => screen.getByRole('region', { name: 'Starting' });
/** Its settings, looked at while it starts. */
const settingsWhileStarting = () => press(within(starting()).getByRole('button', { name: 'Settings' }));
const windowButton = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}`) }) as HTMLButtonElement;
const field = (label: string, inside: HTMLElement = document.body) => within(inside).getByLabelText(label) as HTMLInputElement;
const PREVIEW = '/sandbox/0123456789/sbx000000001/preview?port=3000';

describe('a sandbox that cannot be shown', () => {
  it('says it was deleted when there is none', async () => {
    await page();

    expect(screen.getByRole('heading', { name: 'This sandbox was deleted' })).toBeTruthy();
    expect(screen.getByText('Its machine and its saved state went with it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All sandboxes' }).getAttribute('href')).toBe('/sandbox');
  });

  it('says it was deleted when it is deleted while the page is up', async () => {
    kernel.put(sandbox());
    await page();

    await act(async () => kernel.put({ entity_id: SANDBOX_ID, deleted: true }));

    expect(screen.getByRole('heading', { name: 'This sandbox was deleted' })).toBeTruthy();
  });

  it('says it isn’t shared with a viewer who may not see it', async () => {
    kernel.put({ entity_id: SANDBOX_ID, forbidden: true });

    await page();

    expect(screen.getByRole('heading', { name: 'This sandbox isn’t shared with you' })).toBeTruthy();
    expect(screen.getByText('Ask its owner to share it with you.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'All sandboxes' }).getAttribute('href')).toBe('/sandbox');
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
  });
});

describe('stopping', () => {
  it('sends Stop and says Stopping from the click, before the answer', async () => {
    kernel.put(sandbox());
    kernel.hold('Stop');
    await page();
    expect(status()).toBe('Running');

    await press(button('Stop'));

    expect(kernel.sentOf('Stop')).toEqual([{ strategy_name: 'Stop', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(status()).toBe('Stopping');
  });

  it('goes back to Running and says why when Stop is refused', async () => {
    kernel.put(sandbox());
    const stop = kernel.hold('Stop');
    await page();
    await press(button('Stop'));

    await stop.refuse('invalid', 'An agent run is keeping it on.');

    expect(status()).toBe('Running');
    expect(screen.getByRole('alert').textContent).toBe('An agent run is keeping it on.');
    expect(button('Stop')).toBeTruthy();
  });

  it('keeps saying Stopping after the answer, until the sandbox itself says it is stopped', async () => {
    kernel.put(sandbox());
    const stop = kernel.hold('Stop');
    await page();
    await press(button('Stop'));

    await stop.answer();
    expect(status()).toBe('Stopping');

    await act(async () => kernel.put(stopped()));
    expect(status()).toBe('Stopped');
    expect(button('Start')).toBeTruthy();
  });
});

describe('starting', () => {
  it('sends Start and says Starting from the click, before the answer', async () => {
    kernel.put(stopped());
    kernel.hold('Start');
    await page();
    expect(status()).toBe('Stopped');

    await press(button('Start'));

    expect(kernel.sentOf('Start')).toEqual([{ strategy_name: 'Start', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(within(starting()).getByRole('status').textContent).toMatch(/^Restoring its saved state…/);
    await settingsWhileStarting();
    expect(status()).toBe('Starting');
  });

  it('goes back to Stopped and says why when Start is refused', async () => {
    kernel.put(stopped());
    const start = kernel.hold('Start');
    await page();
    await press(button('Start'));

    await start.refuse('invalid', 'The provider has no room for another machine.');

    expect(status()).toBe('Stopped');
    expect(screen.getByRole('alert').textContent).toBe('The provider has no room for another machine.');
  });

  it('says a viewer without the right may not, in the app’s own words', async () => {
    kernel.put(stopped());
    kernel.refuse('Start', 'forbidden', 'Principal lacks execute on sandbox.Sandbox');
    await page();

    await press(button('Start'));

    expect(status()).toBe('Stopped');
    expect(screen.getByRole('alert').textContent).toBe('You don’t have permission to do that here.');
  });
});

describe('opening a preview', () => {
  it('opens the preview’s address on a running sandbox, and starts nothing', async () => {
    kernel.put(sandbox());
    await page();

    await press(windowButton(':3000'));

    expect(kernel.host.open).toHaveBeenCalledTimes(1);
    expect(kernel.host.open).toHaveBeenCalledWith(PREVIEW);
    expect(kernel.sentOf('Start')).toEqual([]);
  });

  it('starts a stopped sandbox first, and opens the preview only once that has succeeded', async () => {
    kernel.put(stopped());
    const start = kernel.hold('Start');
    await page();

    await press(windowButton(':3000'));

    expect(kernel.sentOf('Start')).toEqual([{ strategy_name: 'Start', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(kernel.host.open).not.toHaveBeenCalled();
    expect(starting()).toBeTruthy();

    await start.answer();

    expect(kernel.host.open).toHaveBeenCalledTimes(1);
    expect(kernel.host.open).toHaveBeenCalledWith(PREVIEW);
  });

  it('opens nothing when Start is refused, and says why', async () => {
    kernel.put(stopped());
    kernel.refuse('Start', 'invalid', 'The provider has no room for another machine.');
    await page();

    await press(windowButton(':3000'));

    expect(kernel.sentOf('Start')).toHaveLength(1);
    expect(kernel.host.open).not.toHaveBeenCalled();
    expect(status()).toBe('Stopped');
    expect(screen.getByRole('alert').textContent).toBe('The provider has no room for another machine.');
  });

  it('sends no second Start for a sandbox that is already starting', async () => {
    kernel.put(sandbox({ observed_status: 'stopped' }));
    await page();
    await settingsWhileStarting();
    expect(status()).toBe('Starting');

    await press(windowButton(':3000'));

    expect(kernel.sentOf('Start')).toEqual([]);
    expect(kernel.host.open).toHaveBeenCalledWith(PREVIEW);
  });

  it('opens a preview port in a new tab signed in there, as the viewer is here', async () => {
    kernel.put(sandbox());
    const tab = { opener: {} as unknown, location: { replace: vi.fn() } };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    const fetched = vi.fn(async (..._args: unknown[]) => ({
      status: 200, json: async () => ({ ticket: 'T9', expires_in: 30, session_seconds: 3600 }),
    }));
    vi.stubGlobal('fetch', fetched);
    try {
      await page();
      const link = screen.getByRole('link', { name: 'Open port 3000 in a new tab' }) as HTMLAnchorElement;
      const preview = new URL(link.href).origin;

      // With a modifier key the browser opens the plain address itself.
      expect(fireEvent.click(link, { metaKey: true })).toBe(true);
      expect(open).not.toHaveBeenCalled();

      expect(fireEvent.click(link)).toBe(false);
      await act(async () => {});

      expect(open).toHaveBeenCalledWith('about:blank', '_blank');
      expect(tab.opener).toBeNull();
      expect(fetched.mock.calls[0][0]).toBe(`${preview}/__gc/session`);
      expect(tab.location.replace).toHaveBeenCalledWith(`${preview}/__gc/enter?ticket=T9&next=%2F`);
    } finally {
      open.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('gives the address an agent uses its browser at, where the deployment has one', async () => {
    kernel.put(sandbox({ mcp_url: 'https://mcp-sbx000000001.sbx.example/mcp' }));

    await page();

    expect(screen.getByText('https://mcp-sbx000000001.sbx.example/mcp')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy the address agents use' })).toBeTruthy();
    // And the one an agent started in the sandbox itself uses.
    expect(screen.getByText('http://localhost:8931/mcp')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy the address agents inside the sandbox use' })).toBeTruthy();
  });

  it('says nothing of agents where there is no such address', async () => {
    kernel.put(sandbox());

    await page();

    expect(screen.queryByText('Browser, over MCP')).toBeNull();
  });

  it('offers no preview link where the deployment has no address to serve one from', async () => {
    kernel.put(sandbox({ window_urls: {}, preview_urls: {} }));

    await page();

    expect(windowButton(':3000').disabled).toBe(true);
  });
});

describe('running a command', () => {
  it('sends the command to run without waiting for it, under a request id of its own', async () => {
    kernel.put(sandbox());
    await page();

    type(field('Command'), ' npm test ');
    await press(button('Run'));

    const [sent] = kernel.sentOf('RunCommand');
    expect(sent.target_entity_id).toBe(SANDBOX_ID);
    expect(sent.param_config).toEqual({ command: 'npm test', wait: false, hold: false, request_id: expect.any(String) });
    expect(sent.param_config.request_id).not.toBe('');
    expect(field('Command').value).toBe('');
  });

  it('holds the sandbox on for an agent run, and gives each command a different request id', async () => {
    kernel.put(sandbox());
    await page();

    type(field('Command'), 'npm test');
    await press(button('Run'));
    await press(screen.getByRole('switch', { name: 'Agent run' }));
    type(field('Command'), 'claude -p "fix the build"');
    await press(button('Run'));

    const [first, second] = kernel.sentOf('RunCommand').map((sent) => sent.param_config);
    expect(first.hold).toBe(false);
    expect(second).toMatchObject({ command: 'claude -p "fix the build"', wait: false, hold: true });
    expect(second.request_id).toBeTruthy();
    expect(second.request_id).not.toBe(first.request_id);
  });

  it('gives the same command a different request id each time it is sent', async () => {
    kernel.put(sandbox());
    await page();

    type(field('Command'), 'npm test');
    await press(button('Run'));
    type(field('Command'), 'npm test');
    await press(button('Run'));

    const [first, second] = kernel.sentOf('RunCommand').map((sent) => sent.param_config.request_id);
    expect(second).not.toBe(first);
  });

  it('cannot be used while the sandbox is not running', async () => {
    kernel.put(stopped());
    await page();

    expect(field('Command').disabled).toBe(true);
    expect(field('Command').placeholder).toBe('Start the sandbox to run a command');
    expect((button('Run') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('switch', { name: 'Agent run' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.submit(field('Command').form!);

    expect(kernel.sentOf('RunCommand')).toEqual([]);
  });

  it('sends nothing for an empty command', async () => {
    kernel.put(sandbox());
    await page();

    type(field('Command'), '   ');

    expect((button('Run') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(field('Command').form!);
    expect(kernel.sentOf('RunCommand')).toEqual([]);
  });

  it('keeps the command and says why when it is refused', async () => {
    kernel.put(sandbox());
    kernel.refuse('RunCommand', 'invalid', 'The sandbox is not answering.');
    await page();

    type(field('Command'), 'npm test');
    await press(button('Run'));

    expect(screen.getByRole('alert').textContent).toBe('The sandbox is not answering.');
    expect(field('Command').value).toBe('npm test');
  });
});

describe('its runs', () => {
  const row = () => screen.getByRole('link', { name: /npm test/ });

  it('says there are none yet', async () => {
    kernel.put(sandbox());

    await page();

    expect(screen.getByText('No runs yet.')).toBeTruthy();
  });

  it('shows a run that has not ended as Running on a running sandbox', async () => {
    kernel.put(sandbox(), run());

    await page();

    expect(within(row()).getByText('Running')).toBeTruthy();
    expect(row().getAttribute('href')).toBe('/e/0123456789/cmd000000001');
  });

  it('shows a run that has not ended as Paused on a stopped sandbox', async () => {
    kernel.put(stopped(), run());

    await page();

    expect(within(row()).getByText('Paused')).toBeTruthy();
    expect(within(row()).queryByText('Running')).toBeNull();
  });

  it('shows how a run that ended came out, whatever the sandbox is doing', async () => {
    kernel.put(stopped(), ended({ exit_code: 2 }));

    await page();

    expect(within(row()).getByText('Exited 2')).toBeTruthy();
  });

  it('lists the newest first, and the rest when asked', async () => {
    const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    kernel.put(sandbox(), ...Array.from({ length: 10 }, (_, index) => ended({
      entity_id: `gc://0123456789/cmd0000000${String(index).padStart(2, '0')}`, command: `step ${index}`,
      started_at: minutesAgo(60 - index), ended_at: minutesAgo(59 - index),
    })));
    await page();
    const commands = () => screen.getAllByRole('link', { name: /step \d/ }).map((link) => /step \d/.exec(link.textContent ?? '')?.[0]);

    expect(commands()).toEqual(['step 9', 'step 8', 'step 7', 'step 6', 'step 5', 'step 4', 'step 3', 'step 2']);

    await press(button('Show all 10'));

    expect(commands()).toHaveLength(10);
    expect(commands().at(-1)).toBe('step 0');
  });
});

describe('its settings', () => {
  const opened = async (fields = {}) => {
    kernel.put(sandbox({ name: 'scratch', ports: [3000], stop_after: 30, keep_saved_for: 14, ...fields }));
    await page();
    await choose('More', 'Settings');
    return dialog('Sandbox settings');
  };
  const sent = () => kernel.sentOf('UpdateSandbox');

  it('shows the settings as they are', async () => {
    const form = await opened();

    expect(field('Name', form).value).toBe('scratch');
    expect(field('Preview ports', form).value).toBe('3000');
    expect(field('Stop after, in minutes', form).value).toBe('30');
    expect(field('Keep saved for, in days', form).value).toBe('14');
  });

  it('sends nothing when nothing changed, and closes', async () => {
    const form = await opened();

    await press(button('Save', form));

    expect(sent()).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends only the ports when only the ports changed', async () => {
    const form = await opened();

    type(field('Preview ports', form), '8080, 3000');
    await press(button('Save', form));

    expect(sent()).toEqual([{ strategy_name: 'UpdateSandbox', target_entity_id: SANDBOX_ID, param_config: { ports: [3000, 8080] } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends only the name when only the name changed', async () => {
    const form = await opened();

    type(field('Name', form), 'api-server');
    await press(button('Save', form));

    expect(sent()[0].param_config).toEqual({ name: 'api-server' });
  });

  it('sends each timer that changed, as a number', async () => {
    const form = await opened();

    type(field('Stop after, in minutes', form), '60');
    type(field('Keep saved for, in days', form), '7');
    await press(button('Save', form));

    expect(sent()[0].param_config).toEqual({ stop_after: 60, keep_saved_for: 7 });
  });

  it('sends an empty list when the last port is taken away', async () => {
    const form = await opened();

    type(field('Preview ports', form), '');
    await press(button('Save', form));

    expect(sent()[0].param_config).toEqual({ ports: [] });
  });

  it('does not count the same ports typed another way as a change', async () => {
    const form = await opened({ ports: [3000, 5173] });

    type(field('Preview ports', form), '5173 3000');
    await press(button('Save', form));

    expect(sent()).toEqual([]);
  });

  it('refuses a timer outside what the deployment allows, and sends nothing', async () => {
    const form = await opened();

    type(field('Stop after, in minutes', form), '5');

    expect(within(form).getByRole('alert').textContent).toBe('10 minutes at least.');
    expect((button('Save', form) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(field('Name', form).form!);
    expect(sent()).toEqual([]);
  });

  it('stays open and says why when the change is refused', async () => {
    kernel.refuse('UpdateSandbox', 'invalid', 'Port 8080 is used by another sandbox.');
    const form = await opened();

    type(field('Preview ports', form), '8080');
    await press(button('Save', form));

    expect(within(form).getByRole('alert').textContent).toBe('Port 8080 is used by another sandbox.');
    expect(dialog('Sandbox settings')).toBeTruthy();
  });

  it('opens from the previews’ own Edit ports', async () => {
    kernel.put(sandbox());
    await page();

    await press(button('Edit ports'));

    expect(dialog('Sandbox settings')).toBeTruthy();
  });
});

describe('a sandbox whose saved state is gone', () => {
  it('says so, and offers to delete it but not to start it', async () => {
    kernel.put(sandbox({ desired_state: 'stopped', observed_status: 'gone' }), run());

    await page();

    expect(status()).toBe('Gone');
    expect(screen.getByText('Its saved state is gone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
    expect(button('Delete')).toBeTruthy();
  });

  it('opens none of its windows, runs nothing and has no settings', async () => {
    kernel.put(sandbox({ desired_state: 'stopped', observed_status: 'gone' }));

    await page();

    expect(windowButton(':3000').disabled).toBe(true);
    expect(field('Command').disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Edit ports' })).toBeNull();
    await press(button('More'));
    expect((screen.getByRole('menuitem', { name: 'Settings' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('what else the page says', () => {
  it('says what is in the way when the provider reports a problem', async () => {
    kernel.put(sandbox({ error: 'The provider is not answering' }));

    await page();

    expect(screen.getByText('Something is in the way')).toBeTruthy();
    expect(screen.getByText('The provider is not answering. This is tried again every 30 seconds.')).toBeTruthy();
  });

  it('warns once that a stopped sandbox is about to lose its saved state, with Start beside the warning', async () => {
    kernel.put(stopped({ keep_saved_for: 1, saved_at: new Date(Date.now() - 2 * 3_600_000).toISOString() }));

    await page();

    expect(screen.getAllByText(/Its saved state is deleted in 2\dh \d+m\. Start it to keep it\./)).toHaveLength(1);
    expect(screen.getByText(/^Saved state kept until /)).toBeTruthy();
  });

  it('names the page after the sandbox', async () => {
    kernel.put(sandbox({ name: 'api-server' }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'api-server' })).toBeTruthy();
    expect(document.title).toBe('api-server');
  });

  it('deletes the sandbox after the confirmation, which counts its runs, and goes back to the list', async () => {
    kernel.put(sandbox(), run(), ended({ entity_id: 'gc://0123456789/cmd000000002' }));
    await page();

    await choose('More', 'Delete');
    const asked = dialog('Delete “scratch”?');
    expect(asked.textContent).toContain('and the record of its 2 runs');
    expect(kernel.sentOf('DeleteEntity')).toEqual([]);

    await press(button('Delete', asked));

    expect(kernel.sentOf('DeleteEntity')).toEqual([{ strategy_name: 'DeleteEntity', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(router.navigate).toHaveBeenCalledWith('/sandbox');
  });

  it('shares it through the kernel’s access panel', async () => {
    kernel.put(sandbox());
    await page();

    await press(button('Share'));

    expect(within(dialog('Share “scratch”')).getByTestId('access-panel').getAttribute('data-entity-id')).toBe(SANDBOX_ID);
  });
});

describe('a sandbox created from an environment', () => {
  const SCRIPT = 'set -e\ngit clone https://github.com/acme/app.git\ncd app && npm install\n';
  const made = (fields: object = {}) => sandbox({ environment: ENVIRONMENT_ID, setup_run: RUN_ID, ...fields });

  it('names the environment it was created from', async () => {
    kernel.put(made(), environment(), ended({ command: SCRIPT, hold: true }));

    await page();

    expect(screen.getByText(/· from acme-app/)).toBeTruthy();
  });

  it('says it is setting up while the script runs, and links to its output', async () => {
    kernel.put(made(), environment(), run({ command: SCRIPT, hold: true }));

    await page();

    expect(screen.getByText('Setting up')).toBeTruthy();
    expect(screen.getByText(/The sandbox is ready to work in when it ends\./)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See its output' }).getAttribute('href')).toBe('/e/0123456789/cmd000000001');
  });

  it('says nothing more once the script has ended well', async () => {
    kernel.put(made(), environment(), ended({ command: SCRIPT, hold: true }));

    await page();

    expect(screen.queryByText('Setting up')).toBeNull();
    expect(screen.queryByText(/^Setup failed/)).toBeNull();
  });

  it('says the setup failed, with its exit code and where to read why', async () => {
    kernel.put(made(), environment(), ended({ command: SCRIPT, hold: true, exit_code: 128 }));

    await page();

    expect(screen.getByText('Setup failed with exit code 128')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'See its output' })).toBeTruthy();
  });

  it('says the setup is paused while the sandbox is stopped', async () => {
    kernel.put(stopped({ environment: ENVIRONMENT_ID, setup_run: RUN_ID }), environment(), run({ command: SCRIPT, hold: true }));

    await page();

    expect(screen.getByText('Setup is paused')).toBeTruthy();
  });

  it('lists the setup among its runs by its first line, marked as the setup', async () => {
    kernel.put(made(), environment(), ended({ command: SCRIPT, hold: true }));

    await page();

    const row = screen.getByRole('link', { name: /set -e …/ });
    expect(within(row).getByText('Setup')).toBeTruthy();
    expect(within(row).queryByText('Agent run')).toBeNull();
  });

  it('still shows the sandbox when its environment was deleted or is not shared with the viewer', async () => {
    kernel.put(made(), { entity_id: ENVIRONMENT_ID, forbidden: true }, ended({ command: SCRIPT, hold: true }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'scratch' })).toBeTruthy();
    expect(screen.queryByText(/· from/)).toBeNull();
  });
});
