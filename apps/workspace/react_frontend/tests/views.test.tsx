import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const WORKSPACE = 'gc://home000001/workspace001';

const state = vi.hoisted(() => ({
  workspace: null as any, hooks: true, mobile: false, enabled: [] as boolean[], address: null as string | null,
}));

const setMirror = (on: boolean) => { state.enabled.push(on); };

function kernelMock() {
  return {
    // A kernel without them reads as undefined from the module namespace (vitest's mock throws on a missing key).
    useAgentMirror: state.hooks ? () => ({ setEnabled: setMirror }) : undefined,
    useAgentMirrorAddress: state.hooks ? (address: string | null) => { state.address = address; } : undefined,
    EntityView: () => null,
    UserMenu: () => null,
    defineView: (_name: string, component: any) => component,
    entityPath: (id: string) => `/e/${id.replace('gc://', '')}`,
    equal: () => null,
    useAuth: () => ({ principalEntityId: 'gc://home000001/me0000000001' }),
    useEntity: (id: string | null) => (id === WORKSPACE ? state.workspace : null),
    useEntityQuery: () => ({ ids: [], loading: false }),
    useHost: () => ({ hosted: false }),
    useViewState: (initial: any) => [initial, () => {}],
  };
}

vi.mock('../Canvas', () => ({ Canvas: () => <div data-testid="canvas" /> }));
vi.mock('../Dock', () => ({ Dock: () => null }));
vi.mock('../AssistantPanel', () => ({ AssistantPanel: () => null }));
vi.mock('../Settings', () => ({ Settings: () => null }));
vi.mock('../MobileShell', () => ({ MobileShell: () => null, useMobileShell: () => state.mobile }));
vi.mock('../tokens', () => ({ TokenSource: ({ children }: any) => children }));
vi.mock('../WindowFrame', () => ({ WindowFrame: () => null }));
vi.mock('../shared', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared')>()),
  ShellProvider: ({ children }: any) => children,
  useRun: () => async () => ({}),
}));

async function renderWorkspace() {
  vi.resetModules();
  vi.doMock('@graphcore/react-kernel', kernelMock);
  const { WorkspaceView } = await import('../views');
  const View = WorkspaceView as unknown as (props: { entityId: string }) => React.ReactNode;
  return render(<View entityId={WORKSPACE} />);
}

const workspace = (fields: object = {}) => ({
  entity_id: WORKSPACE, entity_type_id: 'workspace.Workspace', name: 'Desk', apps: null, shortcuts: [], focused_window_id: null, ...fields,
});

const lastEnabled = () => state.enabled.at(-1);

describe('the workspace’s own agent mirror', () => {
  afterEach(() => {
    cleanup();
    Object.assign(state, { hooks: true, mobile: false, enabled: [], address: null });
  });

  it('turns the app’s mirror on from the workspace’s switch, at the workspace’s own address', async () => {
    state.workspace = workspace({ agent_mirror: true });
    await renderWorkspace();
    expect(lastEnabled()).toBe(true);
    expect(state.address).toBe('/e/home000001/workspace001');
    expect(screen.getByTestId('canvas')).toBeTruthy();
  });

  it('keeps it off when the switch is off, or the workspace predates it', async () => {
    for (const fields of [{ agent_mirror: false }, {}]) {
      state.workspace = workspace(fields);
      await renderWorkspace();
      expect(lastEnabled()).toBe(false);
      expect(state.address).toBeNull();
      cleanup();
    }
  });

  it('turns it off again when the page goes', async () => {
    state.workspace = workspace({ agent_mirror: true });
    const { unmount } = await renderWorkspace();
    unmount();
    expect(lastEnabled()).toBe(false);
  });

  it('keeps it off in the phone shell', async () => {
    state.mobile = true;
    state.workspace = workspace({ agent_mirror: true });
    await renderWorkspace();
    expect(lastEnabled()).toBe(false);
  });

  it('still shows the canvas on a kernel without the mirror hooks', async () => {
    state.hooks = false;
    state.workspace = workspace({ agent_mirror: true });
    await renderWorkspace();
    expect(state.enabled).toEqual([]);
    expect(screen.getByTestId('canvas')).toBeTruthy();
  });
});
