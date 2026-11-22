import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Viewport } from '@xyflow/react';
import {
  EntityView,
  defineView,
  equal,
  useAuth,
  useEntity,
  useEntityQuery,
  useHost,
  useViewState,
} from '@graphcore/react-kernel';

import { Canvas } from './Canvas';
import { WorkspaceStrategies } from './generated/strategies';
import { ShellProvider, WORKSPACE, errorText, useFlash, useRun, useShell, type WindowEntity, type WorkspaceEntity } from './shared';
import { TokenSource } from './tokens';
import { WindowFrame } from './WindowFrame';

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-[50vh] items-center justify-center p-8 text-center text-sm text-gray-500">{children}</div>;
}

/** The last workspace the person had open; with none, a new "My workspace". */
function WorkspaceHome() {
  const { hosted } = useHost();
  const { principalEntityId: me } = useAuth();
  const run = useRun();
  const [state, update] = useViewState<{ last: string | null }>({ last: null });
  const [problem, setProblem] = useState<string | null>(null);
  const { ids, loading } = useEntityQuery({
    typeIds: [WORKSPACE],
    where: equal('owner', me),
    all: true,
    enabled: !!me && !hosted,
  });
  const creating = useRef(false);
  const shown = state.last && ids.includes(state.last) ? state.last : ids[0] ?? null;

  useEffect(() => {
    if (hosted || !me || loading || ids.length > 0 || creating.current) return;
    creating.current = true;
    run<{ workspace_id: string }>(WorkspaceStrategies.createWorkspace(null, { name: 'My workspace' }))
      .then((created) => update({ last: created.workspace_id }))
      .catch((error) => setProblem(errorText(error)));
  }, [hosted, me, loading, ids.length, run, update]);

  useEffect(() => {
    if (shown && shown !== state.last) void update({ last: shown });
  }, [shown, state.last, update]);

  if (hosted) return <Notice>A workspace is not shown inside a window.</Notice>;
  if (problem) return <Notice>{problem}</Notice>;
  if (!shown) return <Notice>Opening your workspace…</Notice>;
  return <EntityView entityId={shown} />;
}

export const HomeView = defineView('home', WorkspaceHome);
export const WorkspaceHomeView = defineView('workspace.home', WorkspaceHome, { label: 'Workspaces' });

function AppBar({ workspace }: { workspace: WorkspaceEntity }) {
  const { catalog, run } = useShell();
  const [flash, setFlash] = useFlash();
  const apps = useMemo(() => {
    const entries = catalog?.entries ?? [];
    const addresses = workspace.apps ?? entries.filter((e) => catalog?.deployments.find((d) => d.backend_id === e.backend_id)?.home).map((e) => e.address);
    return addresses.map((address) => ({ address, label: entries.find((e) => e.address === address)?.label ?? address }));
  }, [catalog, workspace.apps]);

  const open = useCallback((address: string, title: string) => {
    run(WorkspaceStrategies.openWindow(workspace.entity_id, { address, title })).catch((error) => setFlash(errorText(error)));
  }, [run, workspace.entity_id, setFlash]);

  return (
    <div className="pointer-events-none absolute left-3 top-3 z-10 flex flex-col gap-2">
      <div className="pointer-events-auto flex items-center gap-1 rounded-lg border border-gray-200 bg-white/95 p-1 shadow">
        <span data-testid="workspace-name" className="px-2 text-sm font-semibold text-gray-700">{workspace.name || 'Workspace'}</span>
        {apps.map((app) => (
          <button key={app.address} type="button" data-testid="open-app" data-address={app.address} onClick={() => open(app.address, app.label)} title={app.address}
            className="rounded px-2 py-1 text-sm text-gray-700 hover:bg-gray-100">
            {app.label}
          </button>
        ))}
        {catalog && apps.length === 0 && <span className="px-2 text-sm text-gray-400">No apps</span>}
      </div>
      {flash && <div className="pointer-events-auto rounded bg-red-50 px-3 py-1 text-sm text-red-700 shadow">{flash}</div>}
    </div>
  );
}

function WorkspaceCanvas({ entityId }: { entityId?: string | null }) {
  const workspace = useEntity(entityId) as WorkspaceEntity | null;
  const { hosted } = useHost();
  const [state, update] = useViewState<{ viewport: Viewport | null }>({ viewport: null });
  const onViewport = useCallback((viewport: Viewport) => void update({ viewport }), [update]);

  if (hosted) return <Notice>A workspace is not shown inside a window.</Notice>;
  if (!entityId || !workspace) return <Notice>Loading the workspace…</Notice>;
  return (
    <ShellProvider>
      <TokenSource>
        <div className="h-[calc(100vh-3.5rem)] w-full">
          <Canvas workspaceId={entityId} viewport={state.viewport} onViewport={onViewport}>
            <AppBar workspace={workspace} />
          </Canvas>
        </div>
      </TokenSource>
    </ShellProvider>
  );
}

export const WorkspaceView = defineView('workspace.workspace', WorkspaceCanvas, { defaultFor: [WORKSPACE] });

function WindowAlone({ entityId }: { entityId?: string | null }) {
  const win = useEntity(entityId) as WindowEntity | null;
  const { hosted } = useHost();
  if (hosted) return <Notice>A workspace window is not shown inside another window.</Notice>;
  if (!entityId || !win) return <Notice>Loading the window…</Notice>;
  return (
    <ShellProvider>
      <TokenSource>
        <div className="flex h-[calc(100vh-3.5rem)] w-full flex-col">
          <div className="flex h-8 shrink-0 items-center border-b border-gray-200 bg-gray-50 px-3 text-sm font-medium text-gray-700">
            {win.title || win.address}
          </div>
          <div className="min-h-0 flex-1">
            <WindowFrame windowId={entityId} workspaceId={win.parent_id ?? null} />
          </div>
        </div>
      </TokenSource>
    </ShellProvider>
  );
}

export const WindowView = defineView('workspace.window', WindowAlone, { defaultFor: ['workspace.Window'] });
