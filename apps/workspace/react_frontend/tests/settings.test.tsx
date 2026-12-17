import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runs = vi.hoisted(() => [] as any[]);

vi.mock('@graphcore/react-kernel', () => ({
  ADMIN_ROUTE: '/admin',
  useAuth: () => ({ isAuthenticated: true, username: 'carl', principalEntityId: null, logout: () => {} }),
  useEntity: () => null,
  useIsDeploymentAdmin: () => false,
}));

vi.mock('../shared', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../shared')>();
  const shell = {
    catalog: { deployments: [{ backend_id: 'home000001', home: true, available: true }], entries: [] },
    run: async (request: any) => { runs.push(request); return {}; },
  };
  return { ...actual, useShell: () => shell };
});

import { Settings } from '../Settings';
import type { WorkspaceEntity } from '../shared';

const workspace = (fields: Partial<WorkspaceEntity> = {}) => ({
  entity_id: 'gc://home000001/workspace001', entity_type_id: 'workspace.Workspace',
  name: 'Desk', apps: null, shortcuts: [], focused_window_id: null, ...fields,
}) as WorkspaceEntity;

const openMirror = async (shown: WorkspaceEntity) => {
  render(<Settings workspace={shown} onClose={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Agent mirror' }));
  return screen.getByRole('switch', { name: 'Offer the agent mirror in every window' });
};

describe('the agent mirror setting', () => {
  afterEach(() => { cleanup(); runs.length = 0; });

  it('is off for a workspace stored before the setting existed', async () => {
    const toggle = await openMirror(workspace());
    expect(toggle.getAttribute('aria-checked')).toBe('false');
  });

  it('turns the whole workspace’s mirror on with UpdateWorkspace', async () => {
    const toggle = await openMirror(workspace({ agent_mirror: false }));
    await act(async () => { fireEvent.click(toggle); });
    expect(runs).toEqual([expect.objectContaining({
      strategy_name: 'UpdateWorkspace', target_entity_id: 'gc://home000001/workspace001',
      param_config: expect.objectContaining({ agent_mirror: true }),
    })]);
  });

  it('shows the stored setting, and turns it off', async () => {
    const toggle = await openMirror(workspace({ agent_mirror: true }));
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    await act(async () => { fireEvent.click(toggle); });
    expect(runs[0].param_config.agent_mirror).toBe(false);
  });
});
