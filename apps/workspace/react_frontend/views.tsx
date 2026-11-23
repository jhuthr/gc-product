import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Viewport } from '@xyflow/react';
import {
  EntityView,
  UserMenu,
  defineView,
  entityPath,
  equal,
  useAuth,
  useEntities,
  useEntity,
  useEntityQuery,
  useHost,
  useViewState,
  webPath,
} from '@graphcore/react-kernel';

import { Canvas } from './Canvas';
import { Dock } from './Dock';
import { Settings } from './Settings';
import { WorkspaceStrategies } from './generated/strategies';
import { ShellProvider, WORKSPACE, errorText, useRun, type WindowEntity, type WorkspaceEntity } from './shared';
import { TokenSource } from './tokens';
import { WindowFrame } from './WindowFrame';

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-[50vh] items-center justify-center p-8 text-center text-sm text-gray-500">{children}</div>;
}

/** Shows another workspace in place: the home view's, else that workspace's own page. */
const SwitchContext = createContext<(id: string) => void>((id) => window.location.assign(webPath(entityPath(id))));

function useMyWorkspaces(enabled = true) {
  const { principalEntityId: me } = useAuth();
  return useEntityQuery({ typeIds: [WORKSPACE], where: equal('owner', me), all: true, enabled: !!me && enabled });
}

/** The last workspace the person had open; with none, a new "My workspace". */
function WorkspaceHome() {
  const { hosted } = useHost();
  const { principalEntityId: me } = useAuth();
  const run = useRun();
  const [state, update] = useViewState<{ last: string | null }>({ last: null });
  const [problem, setProblem] = useState<string | null>(null);
  const { ids, loading } = useMyWorkspaces(!hosted);
  const creating = useRef(false);
  // Chosen here, a new workspace shows before the query lists it.
  const [chosen, setChosen] = useState<string | null>(null);
  const shown = chosen ?? (state.last && ids.includes(state.last) ? state.last : ids[0] ?? null);
  const switchTo = useCallback((id: string) => {
    setChosen(id);
    void update({ last: id });
  }, [update]);

  useEffect(() => {
    if (hosted || !me || loading || ids.length > 0 || creating.current) return;
    creating.current = true;
    run<{ workspace_id: string }>(WorkspaceStrategies.createWorkspace(null, { name: 'My workspace' }))
      .then((created) => update({ last: created.workspace_id }))
      .catch((error) => setProblem(errorText(error)));
  }, [hosted, me, loading, ids.length, run, update]);

  if (hosted) return <Notice>A workspace is not shown inside a window.</Notice>;
  if (problem) return <Notice>{problem}</Notice>;
  if (!shown) return <Notice>Opening your workspace…</Notice>;
  return (
    <SwitchContext.Provider value={switchTo}>
      <EntityView entityId={shown} />
    </SwitchContext.Provider>
  );
}

export const HomeView = defineView('home', WorkspaceHome);
export const WorkspaceHomeView = defineView('workspace.home', WorkspaceHome, { label: 'Workspaces' });

function Switcher({ workspace }: { workspace: WorkspaceEntity }) {
  const switchTo = useContext(SwitchContext);
  const run = useRun();
  const { ids } = useMyWorkspaces();
  const workspaces = (useEntities(ids) as WorkspaceEntity[]).filter((w) => w && !w.deleted && !w.forbidden);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  const create = () => {
    if (!name.trim()) return;
    run<{ workspace_id: string }>(WorkspaceStrategies.createWorkspace(null, { name: name.trim() }))
      .then((made) => { setName(''); setOpen(false); switchTo(made.workspace_id); })
      .catch((error) => setProblem(errorText(error)));
  };

  return (
    <div data-workspace={workspace.entity_id} className="absolute left-3 top-3 z-10 text-sm">
      <button type="button" data-testid="workspace-name" aria-expanded={open} onClick={() => setOpen(!open)}
        className="flex items-center gap-2 rounded-lg border border-gray-200 bg-white/95 px-3 py-1.5 font-semibold text-gray-700 shadow hover:bg-gray-50">
        {workspace.name || 'Workspace'} <span className="text-gray-400">▾</span>
      </button>
      {open && (
        <div data-testid="switcher" className="mt-1 w-64 space-y-1 rounded-lg border border-gray-200 bg-white p-2 shadow-xl">
          {workspaces.map((w) => (
            <button key={w.entity_id} type="button" data-testid="switch-workspace" onClick={() => { setOpen(false); if (w.entity_id !== workspace.entity_id) switchTo(w.entity_id); }}
              className={`block w-full truncate rounded px-2 py-1 text-left hover:bg-gray-100 ${w.entity_id === workspace.entity_id ? 'font-semibold' : ''}`}>
              {w.name || 'Workspace'}
            </button>
          ))}
          <form className="flex gap-1 border-t border-gray-100 pt-2" onSubmit={(e) => { e.preventDefault(); create(); }}>
            <input aria-label="New workspace name" placeholder="New workspace" value={name} onChange={(e) => setName(e.target.value)}
              className="min-w-0 flex-1 rounded border px-2 py-1" />
            <button type="submit" disabled={!name.trim()} className="rounded bg-gray-900 px-2 text-white disabled:opacity-30">New</button>
          </form>
          {problem && <p className="text-red-700">{problem}</p>}
        </div>
      )}
    </div>
  );
}

function WorkspaceCanvas({ entityId }: { entityId?: string | null }) {
  const workspace = useEntity(entityId) as WorkspaceEntity | null;
  const { hosted } = useHost();
  const [state, update] = useViewState<{ viewport: Viewport | null; panel: boolean }>({ viewport: null, panel: false });
  const onViewport = useCallback((viewport: Viewport) => void update({ viewport }), [update]);
  const togglePanel = useCallback(() => void update({ panel: !state.panel }), [update, state.panel]);
  const [settings, setSettings] = useState(false);
  const toggleSettings = useCallback(() => setSettings((open) => !open), []);

  if (hosted) return <Notice>A workspace is not shown inside a window.</Notice>;
  if (!entityId || !workspace) return <Notice>Loading the workspace…</Notice>;
  return (
    <ShellProvider>
      <TokenSource>
        <div className="flex h-full w-full">
          <div className="min-w-0 flex-1">
            <Canvas key={entityId} workspaceId={entityId} viewport={state.viewport} onViewport={onViewport}>
              <Switcher workspace={workspace} />
              <div className="absolute right-3 top-3 z-10">
                <UserMenu className="rounded-lg border border-gray-200 bg-white/95 shadow" />
              </div>
              <Dock workspace={workspace} onSettings={toggleSettings} onAssistant={togglePanel} assistantOpen={state.panel} />
              {settings && <Settings workspace={workspace} onClose={toggleSettings} />}
            </Canvas>
          </div>
          {state.panel && (
            <aside aria-label="Workspace assistant" data-testid="assistant" className="w-[440px] shrink-0 overflow-hidden border-l border-gray-200 bg-white">
              <EntityView entityKey="workspace.assistant" context={[entityId]} />
            </aside>
          )}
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
        <div className="flex h-full w-full flex-col">
          <div className="flex h-10 shrink-0 items-center border-b border-gray-200 bg-gray-50 px-3 text-sm font-medium text-gray-700">
            <span className="flex-1 truncate">{win.title || win.address}</span>
            <UserMenu />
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
