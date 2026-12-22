import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const WORKSPACE = 'gc://home000001/workspace001';

const state = vi.hoisted(() => ({
  workspace: null as any, mobile: false, panel: false, enabled: [] as boolean[], address: null as string | null,
}));

const setMirror = (on: boolean) => { state.enabled.push(on); };

function kernelMock() {
  return {
    // A kernel without them reads as undefined from the module namespace (vitest's mock throws on a missing key).
    useAgentMirror: () => ({ setEnabled: setMirror }),
    useAgentMirrorAddress: (address: string | null) => { state.address = address; },
    EntityView: ({ entityKey }: { entityKey: string }) => <p>{entityKey}</p>,
    Host: ({ children }: any) => children,
    UserMenu: () => null,
    defineView: (_name: string, component: any) => component,
    entityPath: (id: string) => `/e/${id.replace('gc://', '')}`,
    equal: () => null,
    useAuth: () => ({ principalEntityId: 'gc://home000001/me0000000001' }),
    useEntity: (id: string | null) => (id === WORKSPACE ? state.workspace : null),
    useEntityQuery: () => ({ ids: [], loading: false }),
    useHost: () => ({ hosted: false }),
    useViewState: (initial: any) => ['panel' in initial && state.panel ? { ...initial, panel: true } : initial, () => {}],
  };
}

vi.mock('../Canvas', () => ({ Canvas: () => <div data-testid="canvas" /> }));
vi.mock('../Dock', () => ({ Dock: () => null }));
vi.mock('../AssistantPanel', () => ({ AssistantPanel: ({ children }: any) => children }));
vi.mock('../Settings', () => ({ Settings: () => null }));
vi.mock('../MobileShell', () => ({ MobileShell: ({ assistant }: any) => assistant, useMobileShell: () => state.mobile }));
vi.mock('@graphcore/react', () => ({
  ChatConfigProvider: ({ value, children }: any) => <section aria-label="chat config" data-config={JSON.stringify(value)}>{children}</section>,
}));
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
    Object.assign(state, { mobile: false, panel: false, enabled: [], address: null });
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
});

describe('Kai’s chat', () => {
  afterEach(() => {
    cleanup();
    Object.assign(state, { mobile: false, panel: false, enabled: [], address: null });
  });

  it('hides the context line in the side panel and on a phone', async () => {
    for (const shape of [{ panel: true }, { mobile: true }]) {
      Object.assign(state, shape);
      state.workspace = workspace();
      await renderWorkspace();
      const config = screen.getByRole('region', { name: 'chat config' });
      expect(JSON.parse(config.dataset.config!)).toEqual({ parts: { context: false } });
      expect(config.textContent).toBe('workspace.assistant');
      cleanup();
    }
  });
});
