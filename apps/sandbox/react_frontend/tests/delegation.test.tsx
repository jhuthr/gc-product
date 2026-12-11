import { screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@graphcore/react-kernel', async () => (await import('./kernel')).kernelModule);
vi.mock('react-router-dom', async () => (await import('./kernel')).routerModule);

import type { DelegationEntity, Turn } from '../delegation';
import { DelegationView, Delegations } from '../DelegationView';
import {
  BACKEND, ME, RUN_ID, SANDBOX_ID, button, choose, dialog, kernel, press, reset, router, sandbox, settle, show, type,
} from './kernel';

afterEach(reset);

const DELEGATION_ID = `gc://${BACKEND}/dlg000000001`;
const OTHER_DELEGATION_ID = `gc://${BACKEND}/dlg000000002`;
const SECOND_RUN_ID = `gc://${BACKEND}/cmd000000002`;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/** A turn that ended with a reply. */
const answered = (fields: Partial<Turn> = {}): Turn => ({
  run: RUN_ID, message: 'Make the tests pass', reply: 'Done: all 12 pass.', error: null, started_at: ago(10), ended_at: ago(8), ...fields,
});

/** A delegation of the sandbox's whose first turn is still going. */
function delegation(fields: Partial<DelegationEntity> = {}): DelegationEntity {
  return {
    entity_id: DELEGATION_ID, entity_type_id: 'sandbox.Delegation', owner: ME, parent_id: SANDBOX_ID,
    harness: 'claude', cwd: '/workspace', session_id: 'session-1', prompt: 'Make the tests pass', state: 'working',
    working_run: RUN_ID,
    turns: [{ run: RUN_ID, message: 'Make the tests pass', reply: null, error: null, started_at: ago(2), ended_at: null }],
    ...fields,
  };
}

/** A delegation whose last turn replied: it waits for the next message. */
const waiting = (fields: Partial<DelegationEntity> = {}) => delegation({ state: 'waiting', working_run: null, turns: [answered()], ...fields });

const page = () => show(<DelegationView entityId={DELEGATION_ID} />);
const status = () => within(screen.getByRole('heading', { level: 1 }).closest('header')!).getByRole('status').textContent;
const WAIT = { strategy_name: 'WaitForReply', target_entity_id: DELEGATION_ID, param_config: { timeout: 25 } };

describe('a delegation’s page', () => {
  it('shows the conversation: each message, its reply or its error, and a link to each turn’s run', async () => {
    kernel.put(sandbox({ name: 'api-server' }), delegation({
      state: 'failed', working_run: null,
      turns: [
        answered({ reply: 'Done.\nAll 12 pass.' }),
        { run: SECOND_RUN_ID, message: 'Now run the linter', reply: null, error: 'Claude Code exited with 1', started_at: ago(5), ended_at: ago(4) },
      ],
    }));

    await page();

    expect(screen.getByRole('heading', { level: 1, name: 'Make the tests pass' })).toBeTruthy();
    expect(status()).toBe('Failed');
    expect(screen.getByText('Claude Code', { selector: 'span' })).toBeTruthy();
    const said = screen.getByRole('region', { name: 'Conversation' });
    expect(within(said).getByText('Make the tests pass')).toBeTruthy();
    // A reply keeps its line breaks.
    const reply = within(said).getByText((_, element) => element?.textContent === 'Done.\nAll 12 pass.' && element.className.includes('whitespace-pre-wrap'));
    expect(reply).toBeTruthy();
    expect(within(said).getByText('Now run the linter')).toBeTruthy();
    expect(within(said).getByRole('alert').textContent).toBe('Claude Code exited with 1');
    expect(within(said).getAllByRole('link', { name: 'See its output' }).map((link) => link.getAttribute('href')))
      .toEqual(['/e/0123456789/cmd000000001', '/e/0123456789/cmd000000002']);
    expect(screen.getByRole('link', { name: 'api-server' }).getAttribute('href')).toBe('/e/0123456789/sbx000000001');
    expect(document.title).toBe('Make the tests pass · api-server');
  });

  it('shows the turn under way as working, with Stop and no reply box', async () => {
    kernel.put(sandbox(), delegation());

    await page();

    expect(status()).toBe('Working');
    expect(screen.getByText('Working…')).toBeTruthy();
    expect(screen.queryByLabelText('Reply')).toBeNull();
    expect(button('Stop')).toBeTruthy();
  });

  it('sends a reply with its message, and empties the box', async () => {
    kernel.put(sandbox(), waiting());
    await page();
    expect(status()).toBe('Waiting for you');

    type(screen.getByLabelText('Reply'), '  Now add a test for the empty case  ');
    await press(button('Send'));

    expect(kernel.sentOf('Reply')).toEqual([
      { strategy_name: 'Reply', target_entity_id: DELEGATION_ID, param_config: { message: 'Now add a test for the empty case' } },
    ]);
    expect((screen.getByLabelText('Reply') as HTMLTextAreaElement).value).toBe('');
  });

  it('lets a failed delegation be replied to, to try again', async () => {
    kernel.put(sandbox(), delegation({ state: 'failed', working_run: null, turns: [answered({ reply: null, error: 'It stopped' })] }));
    await page();

    type(screen.getByLabelText('Reply'), 'Try again');
    await press(button('Send'));

    expect(kernel.sentOf('Reply')).toHaveLength(1);
  });

  it('says why a reply was refused', async () => {
    kernel.put(sandbox(), waiting());
    kernel.refuse('Reply', 'conflict', 'It is already working.');
    await page();

    type(screen.getByLabelText('Reply'), 'More');
    await press(button('Send'));

    expect(screen.getByRole('alert').textContent).toBe('It is already working.');
  });

  it('stops the turn under way from Stop', async () => {
    kernel.put(sandbox(), delegation());
    await page();

    await press(button('Stop'));

    expect(kernel.sentOf('StopTurn')).toEqual([{ strategy_name: 'StopTurn', target_entity_id: DELEGATION_ID, param_config: {} }]);
  });

  it('deletes the delegation after the confirmation, and goes back to its sandbox', async () => {
    kernel.put(sandbox(), waiting());
    await page();

    await choose('More', 'Delete this delegation');
    await press(button('Delete', dialog('Delete this delegation?')));

    expect(kernel.sentOf('DeleteEntity')).toEqual([{ strategy_name: 'DeleteEntity', target_entity_id: DELEGATION_ID, param_config: {} }]);
    expect(router.navigate).toHaveBeenCalledWith('/e/0123456789/sbx000000001');
  });
});

describe('waiting for the agent’s reply', () => {
  it('waits again and again while the turn is going', async () => {
    kernel.put(sandbox(), delegation());
    let waits = 0;
    kernel.answer('WaitForReply', () => ({ delegation_id: DELEGATION_ID, state: (waits += 1) < 3 ? 'working' : 'waiting', turn: 1 }));

    await page();
    await settle();

    expect(kernel.sentOf('WaitForReply')).toEqual([WAIT, WAIT, WAIT]);
  });

  it('does not wait when the delegation waits for a message', async () => {
    kernel.put(sandbox(), waiting());

    await page();

    expect(kernel.sentOf('WaitForReply')).toEqual([]);
  });

  it('stops waiting when the page is closed', async () => {
    kernel.put(sandbox(), delegation());
    const held = kernel.hold('WaitForReply');
    const { unmount } = await page();
    expect(kernel.sentOf('WaitForReply')).toHaveLength(1);

    unmount();
    await held.answer({ delegation_id: DELEGATION_ID, state: 'working', turn: 1 });

    expect(kernel.sentOf('WaitForReply')).toHaveLength(1);
  });

  it('stops waiting when a wait is refused, and says nothing of it', async () => {
    kernel.put(sandbox(), delegation());
    kernel.refuse('WaitForReply', 'forbidden', 'Not allowed');

    await page();
    await settle();

    expect(kernel.sentOf('WaitForReply')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('a delegation that cannot be shown', () => {
  it('says it was deleted when there is none', async () => {
    await page();

    expect(screen.getByRole('heading', { name: 'This delegation was deleted' })).toBeTruthy();
  });

  it('says it isn’t shared with a viewer who may not see it', async () => {
    kernel.put({ entity_id: DELEGATION_ID, forbidden: true });

    await page();

    expect(screen.getByRole('heading', { name: 'This delegation isn’t shared with you' })).toBeTruthy();
    expect(kernel.sentOf('WaitForReply')).toEqual([]);
  });
});

describe('a sandbox’s delegations', () => {
  it('lists them newest first, with their state, first message and latest reply', async () => {
    kernel.put(
      sandbox(),
      waiting({ prompt: 'Make the tests pass\nThey fail on main', turns: [answered({ started_at: ago(30), reply: 'Done: all 12 pass.\nDetails follow.' })] }),
      delegation({
        entity_id: OTHER_DELEGATION_ID, prompt: 'Upgrade React',
        turns: [{ run: SECOND_RUN_ID, message: 'Upgrade React', reply: null, error: null, started_at: ago(2), ended_at: null }],
      }),
    );

    await show(<Delegations sandboxId={SANDBOX_ID} />);

    const rows = screen.getAllByRole('link');
    expect(rows.map((row) => row.getAttribute('href'))).toEqual(['/e/0123456789/dlg000000002', '/e/0123456789/dlg000000001']);
    expect(within(rows[0]).getByText('Working')).toBeTruthy();
    expect(within(rows[0]).getByText('Upgrade React')).toBeTruthy();
    expect(within(rows[1]).getByText('Waiting for you')).toBeTruthy();
    expect(within(rows[1]).getByText('Make the tests pass …')).toBeTruthy();
    expect(within(rows[1]).getByText('Done: all 12 pass. …')).toBeTruthy();
  });

  it('says there are none yet, and how one is made', async () => {
    kernel.put(sandbox());

    await show(<Delegations sandboxId={SANDBOX_ID} />);

    expect(screen.queryAllByRole('link')).toEqual([]);
    expect(screen.getByText((_, element) => element?.tagName === 'P'
      && element.textContent === 'No delegations yet. An agent hands a task to Claude Code here with delegate.')).toBeTruthy();
  });
});
