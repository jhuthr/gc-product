import { useCallback, useEffect, useRef, useState } from 'react';
import type { Viewport } from '@xyflow/react';
import {
  EntityView,
  UserMenu,
  defineView,
  equal,
  useAuth,
  useEntity,
  useEntityQuery,
  useHost,
  useViewState,
} from '@graphcore/react-kernel';

import { Canvas } from './Canvas';
import { AssistantPanel } from './AssistantPanel';
import { Dock } from './Dock';
import { Settings } from './Settings';
import { WorkspaceStrategies } from './generated/strategies';
import { ShellProvider, WORKSPACE, errorText, useRun, type WindowEntity, type WorkspaceEntity } from './shared';
import { TokenSource } from './tokens';
import { WindowFrame } from './WindowFrame';

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-[50vh] items-center justify-center p-8 text-center text-sm text-gray-500">{children}</div>;
}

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
  const shown = state.last && ids.includes(state.last) ? state.last : ids[0] ?? null;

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
  return <EntityView entityId={shown} />;
}

export const HomeView = defineView('home', WorkspaceHome);
export const WorkspaceHomeView = defineView('workspace.home', WorkspaceHome, { label: 'Workspaces' });

/** The workspace's name; clicked, it becomes a field that renames it on Enter or when it loses focus. */
function WorkspaceName({ workspace }: { workspace: WorkspaceEntity }) {
  const run = useRun();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(workspace.name);
  const [problem, setProblem] = useState<string | null>(null);

  const save = () => {
    setEditing(false);
    const next = name.trim();
    if (!next || next === workspace.name) return setName(workspace.name);
    run(WorkspaceStrategies.updateWorkspace(workspace.entity_id, { name: next }))
      .then(() => setProblem(null), (error) => { setName(workspace.name); setProblem(errorText(error)); });
  };
  useEffect(() => { if (!editing) setName(workspace.name); }, [workspace.name, editing]);

  const box = 'rounded-lg border border-gray-200 bg-white/95 px-3 py-1.5 text-sm font-semibold text-gray-700 shadow';
  return (
    <div data-workspace={workspace.entity_id} className="absolute left-3 top-3 z-10">
      {editing ? (
        <input aria-label="Workspace name" data-testid="workspace-name-input" autoFocus value={name} maxLength={80}
          onChange={(e) => setName(e.target.value)} onBlur={save} onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') { setName(workspace.name); setEditing(false); }
          }}
          className={`${box} w-56 outline-none ring-2 ring-blue-500/40`} />
      ) : (
        <button type="button" data-testid="workspace-name" title="Rename" onClick={() => setEditing(true)} className={`${box} group flex items-center gap-2 hover:bg-gray-50`}>
          {workspace.name || 'Workspace'}
          <svg aria-hidden width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-gray-300 group-hover:text-gray-500">
            <path d="M11 2.5l2.5 2.5L5 13.5H2.5V11z" strokeLinejoin="round" />
          </svg>
        </button>
      )}
      {problem && <p className="mt-1 rounded bg-red-50 px-2 py-1 text-xs text-red-700">{problem}</p>}
    </div>
  );
}

/** Opens the workspace's settings, where the account and sign-out are too. */
function SettingsButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label="Settings" aria-pressed={open} data-testid="open-settings" onClick={onClick}
      className={`absolute right-3 top-3 z-10 flex h-9 w-9 items-center justify-center rounded-lg border border-gray-200 shadow hover:bg-gray-50 ${open ? 'bg-gray-100 text-gray-900' : 'bg-white/95 text-gray-500'}`}>
      <svg aria-hidden width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
      </svg>
    </button>
  );
}

function WorkspaceCanvas({ entityId }: { entityId?: string | null }) {
  const workspace = useEntity(entityId) as WorkspaceEntity | null;
  const { hosted } = useHost();
  const [state, update] = useViewState<{ viewport: Viewport | null; panel: boolean; panelWidth: number | null }>({ viewport: null, panel: false, panelWidth: null });
  const onViewport = useCallback((viewport: Viewport) => void update({ viewport }), [update]);
  const togglePanel = useCallback(() => void update({ panel: !state.panel }), [update, state.panel]);
  const closePanel = useCallback(() => void update({ panel: false }), [update]);
  const onPanelWidth = useCallback((panelWidth: number) => void update({ panelWidth }), [update]);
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
              <WorkspaceName workspace={workspace} />
              <SettingsButton open={settings} onClick={toggleSettings} />
              <Dock workspace={workspace} onAssistant={togglePanel} assistantOpen={state.panel} />
              {settings && <Settings workspace={workspace} onClose={toggleSettings} />}
            </Canvas>
          </div>
          {state.panel && (
            <AssistantPanel width={state.panelWidth} onWidth={onPanelWidth} onClose={closePanel}>
              <EntityView entityKey="workspace.assistant" context={[entityId]} />
            </AssistantPanel>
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
