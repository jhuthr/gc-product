import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Viewport } from '@xyflow/react';
import { ChatConfigProvider } from '@graphcore/react';
import {
  EntityView,
  Host,
  StrategyRequests,
  UserMenu,
  defineView,
  entityPath,
  equal,
  useAgentMirror,
  useAgentMirrorAddress,
  useAuth,
  useEntity,
  useEntityQuery,
  useHost,
  useViewState,
} from '@graphcore/react-kernel';

import { Canvas } from './Canvas';
import type { CanvasController } from './controller';
import { AssistantPanel } from './AssistantPanel';
import { Dock } from './Dock';
import { CanvasHistoryButtons } from './HistoryButtons';
import { WindowHistory, restore, type History } from './history';
import { MobileShell, useMobileShell } from './MobileShell';
import { SettingsIcon } from './icons';
import { Settings } from './Settings';
import { WorkspaceStrategies } from './generated/strategies';
import { ASSISTANT_CHAT, ShellProvider, WORKSPACE, errorText, useRun, type WindowEntity, type WorkspaceEntity } from './shared';
import { useTabTitle, useWindowTitle } from './titles';
import { TokenSource } from './tokens';
import { WindowFrame } from './WindowFrame';

/**
 * The workspace's own page follows the same switch as its windows: while it shows, the app's mirror
 * is on when `on`, at the workspace's address (it may be shown at `/`); leaving the page turns it off.
 */
function useWorkspaceMirror(entityId: string | null, on: boolean) {
  const { setEnabled } = useAgentMirror();
  useAgentMirrorAddress(entityId && on ? entityPath(entityId) : null);
  useEffect(() => {
    setEnabled(on);
    return () => setEnabled(false);
  }, [setEnabled, on]);
}

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="flex h-full min-h-[50vh] items-center justify-center p-8 text-center text-sm text-muted">{children}</div>;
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

// The workspace draws the whole page itself: the kernel's shell stays out of its way.
export const HomeView = defineView('home', WorkspaceHome, { shell: false });
export const WorkspaceHomeView = defineView('workspace.home', WorkspaceHome, { label: 'Workspaces', shell: false });

/** Where `WorkspaceHome` at `/` keeps its view state: the page's own view. */
const HOME_POSITION = { client: 'web', address: '/', placement: [] };

/** Makes the workspace being opened the one `/` shows next. */
function useRecordLast(entityId: string | null, enabled: boolean) {
  const run = useRun();
  useEffect(() => {
    if (!enabled || !entityId) return;
    run(StrategyRequests.setViewState(null, { position: HOME_POSITION, state: { last: entityId } })).catch(() => undefined);
  }, [run, entityId, enabled]);
}

/** The workspace's name; clicked, it becomes a field that renames it on Enter or when it loses focus. */
function WorkspaceName({ workspace, settings, history, inline = false }: {
  workspace: WorkspaceEntity;
  settings?: React.ReactNode;
  /** Back and Forward, first in the box. */
  history?: React.ReactNode;
  inline?: boolean;
}) {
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

  const monogram = (
    <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[3px] bg-fg text-[11px] font-semibold text-on-fg">
      {(workspace.name || 'W').charAt(0).toUpperCase()}
    </span>
  );
  return (
    <div data-workspace={workspace.entity_id} className={inline ? 'relative min-w-0' : 'absolute left-3 top-3 z-10'}>
      <div className={inline ? 'flex h-tap min-w-0 items-center text-sm text-fg' : 'gc-float flex h-9 items-center rounded-[8px] p-1 text-sm text-fg'}>
        {history && (
          <>
            {history}
            <span aria-hidden className="mx-1 h-4 w-px bg-fg/10" />
          </>
        )}
        {editing ? (
          <span className="flex h-7 items-center gap-2 pl-1">
            {monogram}
            <input aria-label="Workspace name" data-testid="workspace-name-input" autoFocus value={name} maxLength={80}
              onChange={(e) => setName(e.target.value)} onBlur={save} onFocus={(e) => e.target.select()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
                if (e.key === 'Escape') { setName(workspace.name); setEditing(false); }
              }}
              className={`${inline ? 'h-9 w-full min-w-0' : 'h-7 w-52'} rounded-control bg-fg/6 px-2 font-semibold tracking-tight outline-none ring-2 ring-fg/20`} />
          </span>
        ) : (
          <button type="button" data-testid="workspace-name" title="Rename" onClick={() => setEditing(true)}
            className={`flex ${inline ? 'h-tap max-w-full' : 'h-7 max-w-72'} items-center gap-2 rounded-control pl-1 pr-2 font-semibold tracking-tight hover:bg-fg/6`}>
            {monogram}
            <span className="truncate">{workspace.name || 'Workspace'}</span>
          </button>
        )}
        {settings && (
          <>
            <span aria-hidden className="mx-1 h-4 w-px bg-fg/10" />
            {settings}
          </>
        )}
      </div>
      {problem && <p role="alert" className="gc-float absolute left-0 top-full mt-1.5 whitespace-nowrap rounded-control px-2.5 py-1.5 text-xs text-bad">{problem}</p>}
    </div>
  );
}

/** Opens the workspace's settings, where the account and sign-out are too. */
function SettingsButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label="Settings" title="Settings" aria-pressed={open} data-testid="open-settings" onClick={onClick}
      className={`flex h-7 w-7 items-center justify-center rounded-control hover:bg-fg/6 hover:text-fg ${open ? 'bg-fg/8 text-fg' : 'text-muted'}`}>
      <SettingsIcon />
    </button>
  );
}

/**
 * Keeps the tab's window history across a reload: in this tab's session
 * storage, for the signed-in person, one history per workspace. It is never
 * saved on the workspace, so other tabs and devices keep their own.
 */
function HistoryKeeper({ workspaceId, history }: { workspaceId: string; history: WindowHistory }) {
  const [kept, keep] = useViewState<Record<string, History | undefined>>({}, { keep: 'session' });
  const keptRef = useRef(kept);
  keptRef.current = kept;
  // Before the windows first load, so the history they find is the one this tab had.
  useLayoutEffect(() => {
    const saved = restore(keptRef.current[workspaceId]);
    if (saved) history.replace(saved);
    let written = history.get();
    return history.subscribe(() => {
      const now = history.get();
      if (now === written) return;
      written = now;
      void keep({ [workspaceId]: now });
    });
  }, [history, workspaceId, keep]);
  return null;
}

function WorkspaceCanvas({ entityId }: { entityId?: string | null }) {
  const workspace = useEntity(entityId) as WorkspaceEntity | null;
  const { hosted } = useHost();
  const [state, update] = useViewState<{ panel: boolean }>({ panel: false });
  // Every pan, zoom and drag of the panel's edge changes these, so they stay in this browser.
  const [place, updatePlace] = useViewState<{ viewport: Viewport | null; panelWidth: number | null }>(
    { viewport: null, panelWidth: null }, { keep: 'device' },
  );
  const onViewport = useCallback((viewport: Viewport) => void updatePlace({ viewport }), [updatePlace]);
  const togglePanel = useCallback(() => void update({ panel: !state.panel }), [update, state.panel]);
  const closePanel = useCallback(() => void update({ panel: false }), [update]);
  const onPanelWidth = useCallback((panelWidth: number) => void updatePlace({ panelWidth }), [updatePlace]);
  const [settings, setSettings] = useState(false);
  const toggleSettings = useCallback(() => setSettings((open) => !open), []);
  const mobile = useMobileShell();
  // One per workspace, shared by the canvas and the phone shell, so turning a tablet keeps it.
  const history = useMemo(() => new WindowHistory(), [entityId]);
  // The assistant sits beside the canvas, so what it opens becomes a window rather than leaving the workspace.
  const canvas = useRef<CanvasController | null>(null);
  const openFromAssistant = useCallback(async (address: string) => { await canvas.current?.open(address); }, []);
  // Desktop only for now: the phone shell's windows each have their own bar.
  useWorkspaceMirror(entityId ?? null, !hosted && !mobile && workspace?.agent_mirror === true);
  useTabTitle(workspace?.name ?? '');
  useRecordLast(entityId ?? null, !hosted && !!workspace);

  if (hosted) return <Notice>A workspace is not shown inside a window.</Notice>;
  if (!entityId || !workspace) return <Notice>Loading the workspace…</Notice>;
  if (mobile) {
    return (
      <ShellProvider>
        <TokenSource>
          <HistoryKeeper workspaceId={entityId} history={history} />
          <MobileShell
            key={entityId}
            workspace={workspace}
            history={history}
            name={<WorkspaceName workspace={workspace} inline />}
            settings={settings && <Settings workspace={workspace} onClose={toggleSettings} />}
            assistant={<Assistant workspaceId={entityId} />}
            onSettings={toggleSettings}
          />
        </TokenSource>
      </ShellProvider>
    );
  }
  return (
    <ShellProvider>
      <TokenSource>
        <div className="flex h-full w-full">
          <div className="min-w-0 flex-1">
            <HistoryKeeper workspaceId={entityId} history={history} />
            <Canvas key={entityId} workspaceId={entityId} history={history} viewport={place.viewport} onViewport={onViewport} controllerRef={canvas}>
              <WorkspaceName workspace={workspace} history={<CanvasHistoryButtons />} settings={<SettingsButton open={settings} onClick={toggleSettings} />} />
              <Dock workspace={workspace} onAssistant={togglePanel} assistantOpen={state.panel} />
              {settings && <Settings workspace={workspace} onClose={toggleSettings} />}
            </Canvas>
          </div>
          {state.panel && (
            <AssistantPanel width={place.panelWidth} onWidth={onPanelWidth} onClose={closePanel}>
              <Host open={openFromAssistant}><Assistant workspaceId={entityId} /></Host>
            </AssistantPanel>
          )}
        </div>
      </TokenSource>
    </ShellProvider>
  );
}

function Assistant({ workspaceId }: { workspaceId: string }) {
  return (
    <ChatConfigProvider value={ASSISTANT_CHAT}>
      <EntityView entityKey="workspace.assistant" context={[workspaceId]} />
    </ChatConfigProvider>
  );
}

export const WorkspaceView = defineView('workspace.workspace', WorkspaceCanvas, { for: { default: [WORKSPACE] }, shell: false });

function WindowAlone({ entityId }: { entityId?: string | null }) {
  const win = useEntity(entityId) as WindowEntity | null;
  const { hosted } = useHost();
  if (hosted) return <Notice>A workspace window is not shown inside another window.</Notice>;
  if (!entityId || !win) return <Notice>Loading the window…</Notice>;
  return (
    <ShellProvider>
      <WindowAloneShown win={win} />
    </ShellProvider>
  );
}

function WindowAloneShown({ win }: { win: WindowEntity }) {
  const name = useWindowTitle(win);
  const entityId = win.entity_id;
  return (
    <TokenSource>
      <div className="flex h-full w-full flex-col">
        <div className="flex h-10 shrink-0 items-center border-b border-line bg-surface-2 px-3 text-sm font-medium text-fg">
          <span className="flex-1 truncate">{name}</span>
          <UserMenu />
        </div>
        <div className="min-h-0 flex-1">
          <WindowFrame windowId={entityId} workspaceId={win.parent_id ?? null} />
        </div>
      </div>
    </TokenSource>
  );
}

export const WindowView = defineView('workspace.window', WindowAlone, { for: { default: ['workspace.Window'] }, shell: false });
