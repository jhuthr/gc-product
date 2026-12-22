import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import { HomeView } from '../HomeView';
import {
  ENVIRONMENT_ID, OTHER_SANDBOX_ID, SANDBOX_ID, SECRET_ID, SOMEONE, OPTIONS, button, choose, dialog, environment, kernel, press,
  reset, router, sandbox, secret, show, stopped, type,
} from './kernel';

afterEach(reset);

const tab = (label: string) => screen.getByRole('tab', { name: new RegExp(`^${label}`) });
const rows = () => within(screen.getByRole('tabpanel')).getAllByRole('listitem');
const field = (label: string, inside: HTMLElement) => within(inside).getByLabelText(label) as HTMLInputElement;

describe('my sandboxes', () => {
  it('lists each with what it is doing, the running ones first', async () => {
    kernel.put(stopped({ entity_id: OTHER_SANDBOX_ID, name: 'archive' }), sandbox({ name: 'web' }));

    await show(<HomeView />);

    const [first, second] = rows();
    expect(within(first).getByText('web')).toBeTruthy();
    expect(within(first).getByText('Running')).toBeTruthy();
    expect(within(second).getByText('archive')).toBeTruthy();
    expect(within(second).getByText('Stopped')).toBeTruthy();
  });

  it('links each to its own page', async () => {
    kernel.put(sandbox({ name: 'web' }));

    await show(<HomeView />);

    expect(screen.getByRole('link', { name: /web/ }).getAttribute('href')).toBe('/e/0123456789/sbx000000001');
  });

  it('says there are none yet, and offers to make one', async () => {
    await show(<HomeView />);

    expect(screen.getByText('No sandboxes yet')).toBeTruthy();
    expect(within(screen.getByRole('tabpanel')).getByRole('button', { name: 'New sandbox' })).toBeTruthy();
  });

  it('leaves out a sandbox that is someone else’s', async () => {
    kernel.put(sandbox({ name: 'theirs', owner: SOMEONE }));

    await show(<HomeView />);

    expect(screen.getByText('No sandboxes yet')).toBeTruthy();
    expect(screen.queryByText('theirs')).toBeNull();
  });

  it('warns of one that is about to lose its saved state', async () => {
    const thirteenDaysAgo = new Date(Date.now() - 13 * 86_400_000).toISOString();
    kernel.put(stopped({ name: 'archive', saved_at: thirteenDaysAgo, keep_saved_for: 14 }));

    await show(<HomeView />);

    expect(screen.getByText('archive is about to lose its saved state')).toBeTruthy();
  });
});

describe('under a host', () => {
  it('leaves out the app’s name and badge, which the host shows, and keeps New sandbox and the tabs', async () => {
    kernel.host.hosted = true;
    await show(<HomeView />);
    expect(screen.queryByRole('heading', { name: 'Sandboxes' })).toBeNull();
    expect(screen.queryByText('Linux machines of your own, for you and your agents to work in.')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'New sandbox' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('tab').length).toBeGreaterThan(0);
  });

  it('on its own page, names the app', async () => {
    await show(<HomeView />);
    expect(screen.getByRole('heading', { name: 'Sandboxes' })).toBeTruthy();
  });
});

describe('the tabs', () => {
  it('count what is under each', async () => {
    kernel.put(
      sandbox({ name: 'web' }), stopped({ entity_id: OTHER_SANDBOX_ID, name: 'archive' }),
      sandbox({ entity_id: 'gc://0123456789/sbx000000003', name: 'theirs', owner: SOMEONE }), secret(),
    );
    kernel.share('gc://0123456789/sbx000000003');

    await show(<HomeView />);

    expect(within(tab('My sandboxes')).getByText('2')).toBeTruthy();
    expect(within(tab('Shared with me')).getByText('1')).toBeTruthy();
    expect(within(tab('Secrets')).getByText('1')).toBeTruthy();
    expect(tab('My sandboxes').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the tab in the address, so a reload or a link opens on it, and saves nothing to do so', async () => {
    router.search = '?tab=secrets';
    await show(<HomeView />);
    expect(tab('Secrets').getAttribute('aria-selected')).toBe('true');

    await press(tab('Shared with me'));
    expect(router.search).toBe('?tab=shared');
    expect(tab('Shared with me').getAttribute('aria-selected')).toBe('true');

    await press(tab('My sandboxes'));
    expect(router.search).toBe('');
    expect(kernel.sentOf('SetViewState')).toEqual([]);
  });

  it('moves between tabs with the arrow keys, Home and End, and keeps only the chosen tab in the Tab order', async () => {
    await show(<HomeView />);
    const key = (name: string) => act(async () => { fireEvent.keyDown(document.activeElement!, { key: name }); });
    tab('My sandboxes').focus();
    expect(tab('My sandboxes').tabIndex).toBe(0);
    expect(tab('Secrets').tabIndex).toBe(-1);

    await key('ArrowRight');
    expect(document.activeElement).toBe(tab('Shared with me'));
    expect(tab('Shared with me').getAttribute('aria-selected')).toBe('true');
    expect(tab('Shared with me').tabIndex).toBe(0);

    await key('End');
    expect(document.activeElement).toBe(tab('Secrets'));
    await key('ArrowRight');
    expect(document.activeElement).toBe(tab('My sandboxes'));
    await key('ArrowLeft');
    expect(document.activeElement).toBe(tab('Secrets'));
    await key('Home');
    expect(tab('My sandboxes').getAttribute('aria-selected')).toBe('true');
  });

  it('show what others shared with me under its own tab, and not what is mine', async () => {
    kernel.put(sandbox({ name: 'mine' }), sandbox({ entity_id: OTHER_SANDBOX_ID, name: 'theirs', owner: SOMEONE }));
    kernel.share(SANDBOX_ID, OTHER_SANDBOX_ID);

    await show(<HomeView />);
    expect(rows()).toHaveLength(1);
    expect(within(rows()[0]).getByText('mine')).toBeTruthy();

    await press(tab('Shared with me'));

    expect(tab('Shared with me').getAttribute('aria-selected')).toBe('true');
    expect(rows()).toHaveLength(1);
    expect(within(rows()[0]).getByText('theirs')).toBeTruthy();
    expect(within(rows()[0]).getByText('Running')).toBeTruthy();
  });

  it('say so when nothing is shared with me', async () => {
    await show(<HomeView />);

    await press(tab('Shared with me'));

    expect(screen.getByText('Nothing is shared with you')).toBeTruthy();
    expect(screen.getByText('When someone shares a sandbox with you, it appears here.')).toBeTruthy();
  });

  it('list my secrets with the hosts each is sent to', async () => {
    kernel.put(secret(), secret({ entity_id: 'gc://0123456789/key000000002', name: 'ANTHROPIC_API_KEY', hosts: ['api.anthropic.com'] }));

    await show(<HomeView />);
    await press(tab('Secrets'));

    const [first, second] = rows();
    expect(within(first).getByText('ANTHROPIC_API_KEY')).toBeTruthy();
    expect(within(first).getByText('Sent to api.anthropic.com')).toBeTruthy();
    expect(within(second).getByText('GH_TOKEN')).toBeTruthy();
    expect(within(second).getByText('Sent to api.github.com, github.com')).toBeTruthy();
  });

  it('say there are no secrets yet, and offer to add one', async () => {
    await show(<HomeView />);

    await press(tab('Secrets'));

    expect(screen.getByText('No secrets yet')).toBeTruthy();
    expect(button('Add a secret')).toBeTruthy();
  });
});

describe('making a sandbox', () => {
  const opened = async () => {
    kernel.put(sandbox());
    await show(<HomeView />);
    await press(button('New sandbox'));
    return dialog('New sandbox');
  };

  it('opens on the name, ready to type', async () => {
    const form = await opened();

    const name = within(form).getByRole('textbox', { name: 'Name' });
    expect(name.hasAttribute('data-autofocus')).toBe(true);
    expect(document.activeElement).toBe(name);
  });

  it('creates it with the name, the ports as numbers, the image and the size, then goes to it', async () => {
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID });
    const form = await opened();

    type(field('Name', form), ' api-server ');
    type(field('Preview ports', form), '5173, 3000');
    await press(button('Create sandbox', form));

    expect(kernel.sentOf('CreateSandbox')).toEqual([{
      strategy_name: 'CreateSandbox', target_entity_id: null,
      param_config: { name: 'api-server', image: 'standard', size: 'standard', ports: [3000, 5173] },
    }]);
    expect(router.navigate).toHaveBeenCalledWith('/e/0123456789/sbx000000002');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens it in a window of its own in a workspace, leaving the list where it is', async () => {
    kernel.host.hosted = true;
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID });
    const form = await opened();

    type(field('Name', form), 'api-server');
    await press(button('Create sandbox', form));

    expect(kernel.host.open).toHaveBeenCalledWith('/e/0123456789/sbx000000002');
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('sends only the image and the size when nothing else is typed', async () => {
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID });
    const form = await opened();

    await press(button('Create sandbox', form));

    expect(kernel.sentOf('CreateSandbox')[0].param_config).toEqual({ image: 'standard', size: 'standard' });
  });

  it('creates it in the size that is picked, each size saying what it gives', async () => {
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID });
    const form = await opened();
    expect((within(form).getByRole('radio', { name: /^standard/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(form).getByText('4 vCPU · 8 GB memory · 40 GB disk')).toBeTruthy();
    // One image is not a choice: nothing asks for it.
    expect(within(form).queryByLabelText('Image')).toBeNull();

    await press(within(form).getByRole('radio', { name: /^large/ }));
    await press(button('Create sandbox', form));

    expect(kernel.sentOf('CreateSandbox')[0].param_config).toEqual({ image: 'standard', size: 'large' });
  });

  it('offers the images where there is more than one', async () => {
    kernel.answer('ListOptions', { ...OPTIONS, images: [{ name: 'standard' }, { name: 'base' }] });
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID });
    const form = await opened();

    fireEvent.change(field('Image', form), { target: { value: 'base' } });
    await press(button('Create sandbox', form));

    expect(kernel.sentOf('CreateSandbox')[0].param_config).toEqual({ image: 'base', size: 'standard' });
  });

  it('says what is wrong with a port that is not one, and cannot be sent', async () => {
    const form = await opened();

    type(field('Preview ports', form), '3000, web');

    expect(within(form).getByRole('alert').textContent).toBe('web is not a port. Use numbers from 1 to 65535.');
    expect((button('Create sandbox', form) as HTMLButtonElement).disabled).toBe(true);
  });

  it('tells someone without the role which role to ask for', async () => {
    kernel.refuse('CreateSandbox', 'forbidden', 'Not allowed');
    const form = await opened();

    await press(button('Create sandbox', form));

    expect(within(form).getByRole('alert').textContent).toBe(
      'Creating a sandbox needs the “sandbox creator” role, because a sandbox costs money while it runs. '
      + 'Ask an administrator of this deployment to give it to you.',
    );
    expect(router.navigate).not.toHaveBeenCalled();
  });

  it('tells someone who may not read the deployment which role to ask for, before anything is typed', async () => {
    kernel.refuse('ListOptions', 'forbidden', 'Not allowed');
    const form = await opened();

    expect(await within(form).findByText(/needs the “sandbox creator” role/)).toBeTruthy();
    expect(within(form).getByText(/Ask an administrator of this deployment/)).toBeTruthy();
    expect(within(form).queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(within(form).queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(kernel.sentOf('CreateSandbox')).toEqual([]);
  });

  it('tells an administrator only that it was refused', async () => {
    kernel.admin = true;
    kernel.refuse('CreateSandbox', 'forbidden', 'Not allowed');
    const form = await opened();

    await press(button('Create sandbox', form));

    expect(within(form).getByRole('alert').textContent).toBe('You don’t have permission to do that here.');
  });

  it('shows any other refusal in the kernel’s own words', async () => {
    kernel.refuse('CreateSandbox', 'invalid', 'You have 5 sandboxes, the most one person can have here.');
    const form = await opened();

    await press(button('Create sandbox', form));

    expect(within(form).getByRole('alert').textContent).toBe('You have 5 sandboxes, the most one person can have here.');
  });

  it('says so when the deployment has no image or size to make one from', async () => {
    kernel.answer('ListOptions', { ...OPTIONS, images: [], sizes: [], default_image: null, default_size: null, providers: [] });

    const form = await opened();

    expect(within(form).getByText(/No sandbox image or size is set up on this deployment yet/)).toBeTruthy();
    expect(within(form).queryByRole('button', { name: 'Create sandbox' })).toBeNull();
  });
});

describe('starting and stopping from the list', () => {
  it('stops a running sandbox from its row', async () => {
    kernel.put(sandbox());
    await show(<HomeView />);

    await press(button('Stop scratch'));

    expect(kernel.sentOf('Stop')).toEqual([{ strategy_name: 'Stop', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(kernel.sentOf('Start')).toEqual([]);
  });

  it('starts a stopped sandbox from its row', async () => {
    kernel.put(stopped());
    await show(<HomeView />);

    await press(button('Start scratch'));

    expect(kernel.sentOf('Start')).toEqual([{ strategy_name: 'Start', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(kernel.sentOf('Stop')).toEqual([]);
  });

  it('says why under the row when that is refused', async () => {
    kernel.refuse('Start', 'invalid', 'The provider has no room for another machine.');
    kernel.put(stopped());
    await show(<HomeView />);

    await press(button('Start scratch'));

    expect(within(rows()[0]).getByRole('alert').textContent).toBe('The provider has no room for another machine.');
  });

  it('offers neither on a sandbox whose saved state is gone', async () => {
    kernel.put(sandbox({ observed_status: 'gone' }));

    await show(<HomeView />);

    expect(within(rows()[0]).getByText('Gone')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start scratch' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Stop scratch' })).toBeNull();
  });

  it('deletes a sandbox from its row only after the confirmation', async () => {
    kernel.put(sandbox());
    await show(<HomeView />);

    await choose('More for scratch', 'Delete');
    const asked = dialog('Delete “scratch”?');
    expect(kernel.sentOf('DeleteEntity')).toEqual([]);

    await press(button('Delete', asked));

    expect(kernel.sentOf('DeleteEntity')).toEqual([{ strategy_name: 'DeleteEntity', target_entity_id: SANDBOX_ID, param_config: {} }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('secrets', () => {
  const adding = async () => {
    await show(<HomeView />);
    await press(tab('Secrets'));
    await press(button('Add a secret'));
    return dialog('Add a secret');
  };

  it('starts on the first preset, with its name and its host filled in', async () => {
    const form = await adding();

    expect(within(form).getByRole('radio', { name: 'Claude subscription' }).getAttribute('aria-checked')).toBe('true');
    expect(field('Name', form).value).toBe('CLAUDE_CODE_OAUTH_TOKEN');
    expect(field('Sent to', form).value).toBe('api.anthropic.com');
    expect(document.activeElement).toBe(field('Value', form));
  });

  it('fills the name and the hosts from a preset', async () => {
    const form = await adding();

    await press(within(form).getByRole('radio', { name: 'GitHub' }));

    expect(field('Name', form).value).toBe('GH_TOKEN');
    expect(field('Sent to', form).value).toBe('api.github.com, github.com');
  });

  it('stores a preset’s secret with the value that is pasted', async () => {
    const form = await adding();

    await press(within(form).getByRole('radio', { name: 'GitHub' }));
    type(field('Value', form), 'ghp_123');
    await press(button('Save secret', form));

    expect(kernel.sentOf('SetSecret')).toEqual([{
      strategy_name: 'SetSecret', target_entity_id: null,
      param_config: { name: 'GH_TOKEN', value: 'ghp_123', hosts: ['api.github.com', 'github.com'] },
    }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stores one of any other kind with its name, its value and its hosts as a list', async () => {
    const form = await adding();

    await press(within(form).getByRole('radio', { name: 'Something else' }));
    expect(field('Name', form).value).toBe('');
    expect(field('Sent to', form).value).toBe('');
    type(field('Name', form), 'NPM_TOKEN');
    type(field('Sent to', form), 'Registry.npmjs.org, npm.pkg.github.com');
    type(field('Value', form), 'npm_123');
    await press(button('Save secret', form));

    expect(kernel.sentOf('SetSecret')[0].param_config).toEqual({
      name: 'NPM_TOKEN', value: 'npm_123', hosts: ['registry.npmjs.org', 'npm.pkg.github.com'],
    });
  });

  it('refuses a name that cannot be a variable, in the dialog, and sends nothing', async () => {
    const form = await adding();

    type(field('Name', form), 'my-token');
    type(field('Value', form), 'abc');
    await press(button('Save secret', form));

    expect(within(form).getByRole('alert').textContent).toBe('Use letters, digits and underscores, starting with a letter or an underscore.');
    expect(field('Name', form).getAttribute('aria-invalid')).toBe('true');
    expect(kernel.sentOf('SetSecret')).toEqual([]);
    expect(dialog('Add a secret')).toBeTruthy();
  });

  it('refuses a name the sandbox uses itself', async () => {
    const form = await adding();

    type(field('Name', form), 'PATH');
    type(field('Value', form), 'abc');
    await press(button('Save secret', form));

    expect(within(form).getByRole('alert').textContent).toBe('PATH is a name the sandbox itself uses.');
    expect(kernel.sentOf('SetSecret')).toEqual([]);
  });

  it('refuses a secret with no host, in the dialog, and sends nothing', async () => {
    const form = await adding();

    type(field('Sent to', form), '');
    type(field('Value', form), 'abc');
    await press(button('Save secret', form));

    expect(within(form).getByRole('alert').textContent).toBe('Name each host the secret is sent to, such as api.github.com.');
    expect(kernel.sentOf('SetSecret')).toEqual([]);
  });

  it('refuses an address where a host belongs', async () => {
    const form = await adding();

    type(field('Sent to', form), 'https://api.github.com/user');
    type(field('Value', form), 'abc');
    await press(button('Save secret', form));

    expect(within(form).getByRole('alert').textContent).toBe('https://api.github.com/user is not a host name. Leave out https:// and any path.');
    expect(kernel.sentOf('SetSecret')).toEqual([]);
  });

  it('asks for the value when none is pasted, and sends nothing', async () => {
    const form = await adding();

    await press(button('Save secret', form));

    expect(within(form).getByRole('alert').textContent).toBe('Paste the token.');
    expect(kernel.sentOf('SetSecret')).toEqual([]);
  });

  it('replaces a value under the same name, which cannot be changed', async () => {
    kernel.put(secret());
    await show(<HomeView />);
    await press(tab('Secrets'));

    await choose('More for GH_TOKEN', 'Replace the value');
    const form = dialog('Replace GH_TOKEN');
    expect(field('Name', form).value).toBe('GH_TOKEN');
    expect(field('Name', form).disabled).toBe(true);
    expect(within(form).queryByRole('radiogroup')).toBeNull();
    type(field('Value', form), 'ghp_456');
    await press(button('Replace', form));

    expect(kernel.sentOf('SetSecret')).toEqual([{
      strategy_name: 'SetSecret', target_entity_id: null,
      param_config: { name: 'GH_TOKEN', value: 'ghp_456', hosts: ['api.github.com', 'github.com'], provider: 'fake' },
    }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('deletes a secret only after the confirmation', async () => {
    kernel.put(secret());
    await show(<HomeView />);
    await press(tab('Secrets'));

    await choose('More for GH_TOKEN', 'Delete');
    const asked = dialog('Delete GH_TOKEN?');
    expect(kernel.sentOf('DeleteEntity')).toEqual([]);

    await press(button('Delete', asked));

    expect(kernel.sentOf('DeleteEntity')).toEqual([{ strategy_name: 'DeleteEntity', target_entity_id: SECRET_ID, param_config: {} }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the secret when the confirmation is cancelled', async () => {
    kernel.put(secret());
    await show(<HomeView />);
    await press(tab('Secrets'));

    await choose('More for GH_TOKEN', 'Delete');
    await press(button('Cancel', dialog('Delete GH_TOKEN?')));

    expect(kernel.sentOf('DeleteEntity')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a refusal in the dialog and keeps what was typed', async () => {
    kernel.refuse('SetSecret', 'invalid', 'The provider’s secret store is not answering.');
    const form = await adding();

    type(field('Value', form), 'abc');
    await press(button('Save secret', form));

    expect(within(form).getByRole('alert').textContent).toBe('The provider’s secret store is not answering.');
    expect(field('Value', form).value).toBe('abc');
  });
});

describe('opening a sandbox elsewhere', () => {
  it('opens it in a new tab when nothing hosts the app', async () => {
    const opened = vi.fn();
    vi.stubGlobal('open', opened);
    kernel.put(sandbox());
    await show(<HomeView />);

    await choose('More for scratch', 'Open in new tab');

    expect(opened).toHaveBeenCalledWith('/e/0123456789/sbx000000001', '_blank', 'noopener');
  });

  it('asks its host for a new window when it has one', async () => {
    kernel.host.hosted = true;
    kernel.put(sandbox());
    await show(<HomeView />);

    await choose('More for scratch', 'Open in new window');

    expect(kernel.host.open).toHaveBeenCalledWith('/e/0123456789/sbx000000001');
  });

  it('shares it through the kernel’s access panel', async () => {
    kernel.put(sandbox());
    await show(<HomeView />);

    await choose('More for scratch', 'Share');

    const sharing = dialog('Share “scratch”');
    expect(within(sharing).getByTestId('access-panel').getAttribute('data-entity-id')).toBe(SANDBOX_ID);
  });
});

describe('environments', () => {
  const OTHER = 'gc://0123456789/env000000002';
  const SCRIPT = 'set -e\ngit clone https://github.com/acme/app.git';
  const opened = async () => {
    router.search = '?tab=environments';
    await show(<HomeView />);
  };

  it('lists mine, then the ones shared with me, each with what it gives a sandbox', async () => {
    kernel.put(
      environment(),
      environment({ entity_id: OTHER, name: 'theirs', owner: SOMEONE, setup: 'make setup', image: 'standard', size: 'large', ports: [] }),
      environment({ entity_id: 'gc://0123456789/env000000003', name: 'private', owner: SOMEONE }),
    );
    kernel.share(OTHER);

    await opened();

    const [first, second, ...rest] = rows();
    expect(rest).toEqual([]);
    expect(within(first).getByText('acme-app')).toBeTruthy();
    expect(within(first).getByText('Setup script of 3 lines · port 3000')).toBeTruthy();
    expect(within(second).getByText('theirs')).toBeTruthy();
    expect(within(second).getByText('Shared with you · Setup script of 1 line · standard image · large size')).toBeTruthy();
    expect(within(tab('Environments')).getByText('2')).toBeTruthy();
  });

  it('says there are none yet, and what one is for', async () => {
    await opened();

    expect(screen.getByText('No environments yet')).toBeTruthy();
    expect(screen.getByText(/a script that sets each one up/)).toBeTruthy();
    expect(button('New environment')).toBeTruthy();
  });

  it('saves a new one with what was typed, and leaves the rest to the deployment', async () => {
    kernel.answer('CreateEnvironment', { environment_id: ENVIRONMENT_ID });
    await opened();
    await press(button('New environment'));
    const form = dialog('New environment');

    type(field('Name', form), ' acme-app ');
    type(field('Setup script', form), SCRIPT);
    type(field('Preview ports', form), '3000');
    await press(button('Save environment', form));

    expect(kernel.sentOf('CreateEnvironment')).toEqual([{
      strategy_name: 'CreateEnvironment', target_entity_id: null,
      param_config: { name: 'acme-app', setup: SCRIPT, ports: [3000] },
    }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('warns against pasting a token into the script', async () => {
    await opened();
    await press(button('New environment'));

    expect(within(dialog('New environment')).getByText(/Never paste a token here: store it as a secret\./)).toBeTruthy();
  });

  it('changes only what was edited, and puts a cleared setting back to the default', async () => {
    kernel.put(environment({ size: 'large', stop_after: 60 }));
    kernel.answer('UpdateEnvironment', {});
    await opened();
    await choose('More for acme-app', 'Edit');
    const form = dialog('Environment');

    type(field('Setup script', form), 'make setup');
    fireEvent.change(field('Size', form), { target: { value: '' } });
    type(field('Stop after, in minutes', form), '');
    await press(button('Save', form));

    expect(kernel.sentOf('UpdateEnvironment')).toEqual([{
      strategy_name: 'UpdateEnvironment', target_entity_id: ENVIRONMENT_ID,
      param_config: { setup: 'make setup', size: null, stop_after: null },
    }]);
  });

  it('sends nothing when nothing was changed', async () => {
    kernel.put(environment());
    await opened();
    await choose('More for acme-app', 'Edit');

    await press(button('Save', dialog('Environment')));

    expect(kernel.sentOf('UpdateEnvironment')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when someone who may only read it tries to change it', async () => {
    kernel.put(environment({ owner: SOMEONE }));
    kernel.share(ENVIRONMENT_ID);
    kernel.refuse('UpdateEnvironment', 'forbidden', 'does not have Write');
    await opened();
    await choose('More for acme-app', 'Edit');
    const form = dialog('Environment');

    type(field('Name', form), 'mine now');
    await press(button('Save', form));

    expect(within(form).getByText('You don’t have permission to do that here.')).toBeTruthy();
  });

  it('makes a sandbox from one, sending the environment and nothing the form left alone', async () => {
    kernel.put(environment());
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID, setup_run_id: 'gc://0123456789/cmd000000009' });
    await opened();

    await press(button('New sandbox from acme-app'));
    const form = dialog('New sandbox');
    expect((field('Environment', form) as unknown as HTMLSelectElement).value).toBe(ENVIRONMENT_ID);
    expect(within(form).getByText('Setup script of 3 lines, run once when the sandbox is created, with your secrets.')).toBeTruthy();
    expect(field('Name', form).placeholder).toBe('acme-app');
    await press(button('Create sandbox', form));

    expect(kernel.sentOf('CreateSandbox')).toEqual([{
      strategy_name: 'CreateSandbox', target_entity_id: null, param_config: { environment: ENVIRONMENT_ID },
    }]);
    expect(router.navigate).toHaveBeenCalledWith('/e/0123456789/sbx000000002');
  });

  it('offers them when a sandbox is made from the top of the page, with none chosen', async () => {
    kernel.put(sandbox(), environment());
    kernel.answer('CreateSandbox', { sandbox_id: OTHER_SANDBOX_ID });
    await show(<HomeView />);
    await press(button('New sandbox'));
    const form = dialog('New sandbox');
    const picker = field('Environment', form) as unknown as HTMLSelectElement;

    expect(picker.value).toBe('');
    fireEvent.change(picker, { target: { value: ENVIRONMENT_ID } });
    type(field('Name', form), 'mine');
    await press(button('Create sandbox', form));

    expect(kernel.sentOf('CreateSandbox')[0].param_config).toEqual({ name: 'mine', environment: ENVIRONMENT_ID });
  });

  it('does not ask for an environment when there is none to choose', async () => {
    kernel.put(sandbox());
    await show(<HomeView />);
    await press(button('New sandbox'));

    expect(within(dialog('New sandbox')).queryByLabelText('Environment')).toBeNull();
  });

  it('shares one, saying whose sandbox and secrets its script runs with', async () => {
    kernel.put(environment());
    await opened();

    await choose('More for acme-app', 'Share');

    const form = dialog('Share “acme-app”');
    expect(within(form).getByText(/its script then runs in their sandbox, with their secrets, never yours/)).toBeTruthy();
    expect(within(form).getByTestId('access-panel').getAttribute('data-entity-id')).toBe(ENVIRONMENT_ID);
  });

  it('deletes one after asking, and says its sandboxes are kept', async () => {
    kernel.put(environment());
    kernel.answer('DeleteEntity', {});
    await opened();

    await choose('More for acme-app', 'Delete');
    const form = dialog('Delete “acme-app”?');
    expect(within(form).getByText(/Sandboxes already created from it are kept as they are\./)).toBeTruthy();
    await press(button('Delete', form));

    expect(kernel.sentOf('DeleteEntity')).toEqual([{ strategy_name: 'DeleteEntity', target_entity_id: ENVIRONMENT_ID, param_config: {} }]);
  });
});
