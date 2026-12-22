import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Host, StrategyRequests, useEntities, useEntityQuery } from '@graphcore/react-kernel';

import { addressOn, canonicalAddress, stateOf } from './addresses';
import { AppIcon } from './Dock';
import { WorkspaceStrategies } from './generated/strategies';
import { CloseIcon, SettingsIcon, ShortcutIcon, SparkIcon } from './icons';
import {
  ASSISTANT_NAME, WINDOW, errorText, hueColorOf, labelOf, shownApps, useFlash, useShell, useWindowApp,
  type WindowEntity, type WorkspaceEntity,
} from './shared';
import { HistoryButtons } from './HistoryButtons';
import { WindowHistory } from './history';
import { useWindowTitle } from './titles';
import { WindowFrame } from './WindowFrame';

/**
 * Where the workspace shows one window at a time instead of a canvas: a phone,
 * and a touch screen narrower than a laptop's (a tablet held upright). A
 * desktop browser keeps its canvas at any width from 768px.
 */
export const MOBILE_QUERY = '(max-width: 767px), (max-width: 1023px) and (pointer: coarse)';

// Where the browser cannot answer (a test's DOM), the canvas shows.
const media = () => (typeof window.matchMedia === 'function' ? window.matchMedia(MOBILE_QUERY) : null);

const subscribe = (onChange: () => void) => {
  const query = media();
  if (!query) return () => undefined;
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

/** Whether the workspace shows its mobile shell; follows the screen as it rotates or the window resizes. */
export function useMobileShell(): boolean {
  return useSyncExternalStore(subscribe, () => media()?.matches ?? false, () => false);
}

/** Frames kept loaded at once: the windows shown most recently. The rest load when shown again. */
const KEPT_FRAMES = 6;

const byTop = (a: WindowEntity, b: WindowEntity) => b.z - a.z || (a.entity_id < b.entity_id ? -1 : 1);

function useWindows(workspaceId: string): { windows: WindowEntity[]; loading: boolean; open: string[] | undefined } {
  const { ids, loading } = useEntityQuery({ typeIds: [WINDOW], parentId: workspaceId, all: true });
  const all = useEntities(ids) as WindowEntity[];
  const windows = useMemo(
    () => all.filter((w) => w && !w.deleted && !w.forbidden && w.entity_type_id === WINDOW).sort(byTop),
    [all],
  );
  // Every window that may be open, those still loading too, once the list has loaded.
  const open = useMemo(
    () => (loading ? undefined : ids.filter((_, i) => !all[i] || (!all[i].deleted && !all[i].forbidden))),
    [loading, ids, all],
  );
  return { windows, loading, open };
}

const tap = 'flex size-tap shrink-0 items-center justify-center rounded-control';

/** A window's app tile and name, as the switcher and the header show it. */
function WindowLabel({ win, onApp = false }: { win: WindowEntity; onApp?: boolean }) {
  const app = useWindowApp(win);
  const name = useWindowTitle(win);
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      {app ? <AppIcon entry={app} size="row" /> : <span aria-hidden className="size-6 shrink-0 rounded-control bg-app-none" />}
      <span className="flex min-w-0 flex-col leading-tight">
        {app && <span className={`truncate text-[11px] font-bold uppercase tracking-[0.06em] ${onApp ? 'text-on-app/85' : 'text-muted'}`}>{app.label}</span>}
        <span data-testid="window-title" className={`truncate text-sm font-medium ${onApp ? 'text-on-app' : 'text-fg'}`}>{name}</span>
      </span>
    </span>
  );
}

/** The shown window's bar: its app's hue, Back and Forward, the switcher, and Close. */
function WindowBar({ win, count, history, onBack, onForward, onSwitch, onClose }: {
  win: WindowEntity;
  count: number;
  history: WindowHistory;
  onBack: () => void;
  onForward: () => void;
  onSwitch: () => void;
  onClose: () => void;
}) {
  const app = useWindowApp(win);
  return (
    <header style={{ backgroundColor: hueColorOf(app) }} data-testid="window-titlebar" data-app={app?.appId ?? undefined}
      className="shrink-0 px-safe pt-safe text-on-app">
      <div className="flex h-12 items-center gap-1 px-1">
        <HistoryButtons history={history} place="phone" onBack={onBack} onForward={onForward} />
        <button type="button" onClick={onSwitch} aria-label={`Windows, ${count} open`} data-testid="open-switcher"
          className={`${tap} gap-0 hover:bg-on-app/15`}>
          <span className="flex h-6 min-w-6 items-center justify-center rounded-[5px] border-[1.5px] border-current px-1 font-mono text-[11px] font-semibold tabular-nums">{count}</span>
        </button>
        <button type="button" onClick={onSwitch} className="flex min-h-tap min-w-0 flex-1 items-center rounded-control px-1 text-left hover:bg-on-app/15">
          <WindowLabel win={win} onApp />
        </button>
        <button type="button" aria-label="Close window" data-testid="close-window" onClick={onClose} className={`${tap} hover:bg-on-app/15`}>
          <CloseIcon size={18} />
        </button>
      </div>
    </header>
  );
}

/** A panel that rises from the bottom of the screen over a scrim; a tap on the scrim or Esc closes it. */
export function Sheet({ label, onClose, children, full = false }: { label: string; onClose: () => void; children: ReactNode; full?: boolean }) {
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    panel.current?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-40 flex flex-col justify-end">
      <div aria-hidden onClick={onClose} className="gc-scrim absolute inset-0" data-testid="sheet-scrim" />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
        className={`gc-dialog relative flex flex-col overflow-hidden rounded-t-sheet bg-raised text-fg outline-none ${full ? 'h-[calc(100dvh-env(safe-area-inset-top,0px)-12px)]' : 'max-h-[85dvh]'}`}>
        {children}
      </div>
    </div>
  );
}

/** The open windows, to move between and close, with the workspace's name and settings above them. */
function Switcher({ windows, shown, name, onShow, onClose, onSettings, onDismiss }: {
  windows: WindowEntity[];
  shown: string | null;
  name: ReactNode;
  onShow: (id: string) => void;
  onClose: (id: string) => void;
  onSettings: () => void;
  onDismiss: () => void;
}) {
  return (
    <Sheet label="Windows" onClose={onDismiss}>
      <div className="flex items-center gap-2 border-b border-fg/8 px-3 py-2">
        <div className="min-w-0 flex-1">{name}</div>
        <button type="button" aria-label="Settings" data-testid="open-settings" onClick={onSettings} className={`${tap} text-muted hover:bg-fg/6 hover:text-fg`}>
          <SettingsIcon size={18} />
        </button>
        <button type="button" aria-label="Close windows list" onClick={onDismiss} className={`${tap} text-muted hover:bg-fg/6 hover:text-fg`}>
          <CloseIcon size={18} />
        </button>
      </div>
      <div className="scroll-contained min-h-0 flex-1 overflow-y-auto px-2 pb-safe-or-3 pt-2">
        <p className="px-2 pb-1 font-mono text-[11px] font-semibold uppercase tracking-[0.06em] text-muted">Open windows · {windows.length}</p>
        {windows.length === 0 && <p className="px-2 py-6 text-center text-sm text-muted">No windows open. Open an app from the dock.</p>}
        <ul aria-label="Open windows" className="flex flex-col gap-0.5">
          {windows.map((win) => (
            <li key={win.entity_id} data-testid="switcher-window" className={`flex items-center rounded-[8px] ${win.entity_id === shown ? 'bg-fg/8' : ''}`}>
              <button type="button" aria-current={win.entity_id === shown ? 'true' : undefined} onClick={() => onShow(win.entity_id)}
                className="flex min-h-13 min-w-0 flex-1 items-center rounded-[8px] px-2 text-left hover:bg-fg/5">
                <WindowLabel win={win} />
              </button>
              <CloseSwitcherWindow win={win} onClose={onClose} />
            </li>
          ))}
        </ul>
      </div>
    </Sheet>
  );
}

function CloseSwitcherWindow({ win, onClose }: { win: WindowEntity; onClose: (id: string) => void }) {
  const name = useWindowTitle(win);
  return (
    <button type="button" aria-label={`Close ${name}`} onClick={() => onClose(win.entity_id)}
      className={`${tap} text-muted hover:bg-fg/6 hover:text-fg`}>
      <CloseIcon />
    </button>
  );
}

const dockItem = 'group flex min-h-tap w-16 shrink-0 flex-col items-center gap-1 rounded-[8px] px-1 pb-1 pt-1.5 text-[11px] leading-tight active:bg-fg/10';
const dockLabel = 'w-full truncate text-center text-muted';

/** The dock along the bottom: apps and shortcuts in a row that scrolls sideways, and the assistant at its end. */
function MobileDock({ workspace, onOpen, onAssistant }: {
  workspace: WorkspaceEntity;
  onOpen: (address: string, title: string) => void;
  onAssistant: () => void;
}) {
  const { catalog } = useShell();
  const apps = shownApps(catalog, workspace);
  return (
    <nav aria-label="Dock" className="shrink-0 border-t border-fg/10 bg-raised pb-safe px-safe">
      <div className="flex items-stretch">
        <div className="scrollbar-none flex min-w-0 flex-1 items-end gap-0.5 overflow-x-auto px-1.5 py-1.5">
          {apps.map((app) => (
            <button key={app.address} type="button" data-testid="open-app" data-address={app.address} aria-label={labelOf(app)}
              onClick={() => onOpen(app.address, app.label)} className={dockItem}>
              <AppIcon entry={app} />
              <span className={dockLabel}>{app.label}</span>
            </button>
          ))}
          {catalog && apps.length === 0 && <span className="px-3 py-3 text-sm text-muted">No apps</span>}
          {workspace.shortcuts.map((shortcut) => (
            <button key={shortcut.address} type="button" data-testid="open-shortcut" onClick={() => onOpen(shortcut.address, shortcut.label ?? shortcut.address)} className={dockItem}>
              <span className="flex h-9 w-9 items-center justify-center rounded-[7px] bg-fg/6 text-muted ring-1 ring-inset ring-fg/10"><ShortcutIcon /></span>
              <span className={dockLabel}>{shortcut.label}</span>
            </button>
          ))}
        </div>
        <div className="flex items-end border-l border-fg/10 px-1.5 py-1.5">
          <button type="button" aria-label={`Ask ${ASSISTANT_NAME}`} data-testid="open-assistant" onClick={onAssistant} className={dockItem}>
            <span className="gc-tile flex h-9 w-9 items-center justify-center rounded-[7px] bg-fg text-on-fg"><SparkIcon size={18} /></span>
            <span className={dockLabel}>{ASSISTANT_NAME}</span>
          </button>
        </div>
      </div>
    </nav>
  );
}

/**
 * The workspace on a phone: one window at a time, filling the screen under a
 * bar in its app's hue, with a switcher to move between the open windows and
 * the dock along the bottom. The windows are the same as the canvas's: a
 * window opened here is on the canvas on a desktop, and the one shown here is
 * the workspace's focused one.
 */
export function MobileShell({ workspace, history: given, name, settings, assistant, onSettings }: {
  workspace: WorkspaceEntity;
  /** This tab's history of the workspace's windows, shared with the canvas; without one the shell keeps its own. */
  history?: WindowHistory;
  /** The workspace's name, which renames it when tapped. */
  name: ReactNode;
  /** The settings dialog, when open. */
  settings: ReactNode;
  /** What the assistant shows. */
  assistant: ReactNode;
  onSettings: () => void;
}) {
  const workspaceId = workspace.entity_id;
  const { run, home } = useShell();
  const { windows, loading, open: openIds } = useWindows(workspaceId);
  const [own] = useState(() => new WindowHistory());
  const history = given ?? own;
  const [chosen, setChosen] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [asking, setAsking] = useState(false);
  const [flash, setFlash] = useFlash();
  // The windows shown in this visit, most recent first: their frames stay loaded.
  const [kept, setKept] = useState<string[]>([]);

  const prevFocused = useRef(workspace.focused_window_id);
  useEffect(() => {
    const next = workspace.focused_window_id;
    if (next !== prevFocused.current) {
      prevFocused.current = next;
      if (next) {
        setChosen(next);
        setSwitching(false);
      }
    }
  }, [workspace.focused_window_id]);

  // The window chosen here; else the workspace's focused one, which is the highest.
  const shown = windows.find((w) => w.entity_id === chosen) ?? windows[0] ?? null;
  const shownId = shown?.entity_id ?? null;
  useEffect(() => {
    if (!shownId) return;
    setKept((ids) => (ids[0] === shownId ? ids : [shownId, ...ids.filter((id) => id !== shownId)].slice(0, KEPT_FRAMES)));
  }, [shownId]);

  /** Shows a window, and makes it the workspace's focused one. */
  const reveal = useCallback((id: string) => {
    setChosen(id);
    setSwitching(false);
    const top = windows[0];
    if (top && top.entity_id !== id) run(WorkspaceStrategies.focusWindow(id)).catch(() => undefined);
  }, [windows, run]);

  /** The person moved to a window: it shows, and goes into this tab's history. */
  const show = useCallback((id: string) => {
    history.add(id);
    reveal(id);
  }, [history, reveal]);

  const goBack = useCallback(() => {
    const id = history.back();
    if (id) reveal(id);
  }, [history, reveal]);
  const goForward = useCallback(() => {
    const id = history.forward();
    if (id) reveal(id);
  }, [history, reveal]);

  // Back and Forward go only to open windows; the history forgets closed ones, and starts at the one shown first.
  useEffect(() => {
    const shownNow = new Set(windows.map((w) => w.entity_id));
    history.setAlive((id) => shownNow.has(id));
    if (openIds) history.windowsChanged(new Set(openIds), windows[0]?.entity_id ?? null);
  }, [history, windows, openIds]);

  const windowsRef = useRef(windows);
  windowsRef.current = windows;
  /** Shows the window already at `address`, or opens one there; answers its id, as the canvas does. */
  const open = useCallback(async (address: string): Promise<string> => {
    const at = canonicalAddress(address, home);
    const existing = windowsRef.current.find((w) => canonicalAddress(addressOn(w.backend_id, w.path), home) === at);
    if (existing) {
      const asked = stateOf(address);
      if (asked && stateOf(addressOn(existing.backend_id, existing.path)) !== asked) {
        run(WorkspaceStrategies.navigateWindow(existing.entity_id, { address })).catch(() => undefined);
      }
      show(existing.entity_id);
      return existing.entity_id;
    }
    const opened = await run<{ window_id: string }>(WorkspaceStrategies.openWindow(workspaceId, { address }));
    history.add(opened.window_id);
    setChosen(opened.window_id);
    setSwitching(false);
    return opened.window_id;
  }, [home, run, show, workspaceId, history]);

  // What the assistant opens shows as a window, with the assistant put away to show it.
  const openFromAssistant = useCallback(async (address: string) => { await open(address); setAsking(false); }, [open]);

  const openFromDock = useCallback((address: string) => {
    open(address).catch((error) => setFlash(errorText(error)));
  }, [open, setFlash]);

  /** A closed window leaves the history at once; closing the shown one shows the window before it there, else the next highest. */
  const close = useCallback((id: string) => {
    history.forget(id);
    if (id === shownId) {
      const before = history.current();
      const next = before && windows.some((w) => w.entity_id === before) ? before : windows.find((w) => w.entity_id !== id)?.entity_id ?? null;
      if (next) history.add(next);
      setChosen(next);
    }
    setKept((ids) => ids.filter((each) => each !== id));
    run(StrategyRequests.deleteEntity(id)).catch(() => undefined);
  }, [run, shownId, windows, history]);

  const openSettings = useCallback(() => { setSwitching(false); onSettings(); }, [onSettings]);

  return (
    <div className="flex h-full w-full flex-col bg-canvas" data-testid="mobile-shell" data-workspace-mode="mobile">
      {shown ? (
        <WindowBar win={shown} count={windows.length} history={history} onBack={goBack} onForward={goForward} onSwitch={() => setSwitching(true)} onClose={() => close(shown.entity_id)} />
      ) : (
        <header className="shrink-0 border-b border-fg/10 bg-raised px-safe pt-safe">
          <div className="flex h-12 items-center gap-1 px-2">
            <div className="min-w-0 flex-1">{name}</div>
            <button type="button" aria-label="Settings" data-testid="open-settings" onClick={onSettings} className={`${tap} text-muted hover:bg-fg/6 hover:text-fg`}>
              <SettingsIcon size={18} />
            </button>
          </div>
        </header>
      )}
      <main className="relative min-h-0 flex-1 bg-surface">
        {windows.filter((w) => kept.includes(w.entity_id) || w.entity_id === shownId).map((win) => (
          <div key={win.entity_id} data-testid="window" data-window={win.entity_id} data-address={addressOn(win.backend_id, win.path)}
            data-focused={win.entity_id === shownId ? '' : undefined} hidden={win.entity_id !== shownId} className="absolute inset-0">
            <WindowFrame windowId={win.entity_id} workspaceId={workspaceId} open={open} />
          </div>
        ))}
        {!shown && (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            {loading ? <p className="text-sm text-muted">Opening the workspace…</p> : (
              <>
                <p className="text-base font-semibold tracking-tight text-fg">No windows open</p>
                <p className="max-w-64 text-sm text-muted">Open an app from the dock below. It opens full screen; the windows button moves between the ones you open.</p>
              </>
            )}
          </div>
        )}
        {flash && <div role="alert" className="gc-float absolute inset-x-3 bottom-3 rounded-control px-3 py-2 text-sm text-bad">{flash}</div>}
      </main>
      {!loading && <span hidden data-testid="windows-loaded" />}
      <MobileDock workspace={workspace} onOpen={openFromDock} onAssistant={() => setAsking(true)} />
      {switching && (
        <Switcher windows={windows} shown={shownId} name={name} onShow={show} onClose={close} onSettings={openSettings} onDismiss={() => setSwitching(false)} />
      )}
      {asking && (
        <Sheet label={ASSISTANT_NAME} onClose={() => setAsking(false)} full>
          <div className="flex h-12 shrink-0 items-center gap-2 border-b border-fg/8 pl-4 pr-1">
            <span className="flex-1 text-sm font-semibold tracking-tight">{ASSISTANT_NAME}</span>
            <button type="button" aria-label={`Hide ${ASSISTANT_NAME}`} data-testid="close-assistant" onClick={() => setAsking(false)}
              className={`${tap} text-muted hover:bg-fg/6 hover:text-fg`}>
              <CloseIcon size={18} />
            </button>
          </div>
          <div data-testid="assistant" className="min-h-0 flex-1 overflow-hidden pb-safe"><Host open={openFromAssistant}>{assistant}</Host></div>
        </Sheet>
      )}
      {settings}
    </div>
  );
}
