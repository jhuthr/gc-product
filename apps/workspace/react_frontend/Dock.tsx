import { useCallback } from 'react';

import { WorkspaceStrategies } from './generated/strategies';
import { errorText, labelOf, shownApps, useFlash, useShell, type AppEntry, type WorkspaceEntity } from './shared';

function Icon({ entry }: { entry: AppEntry }) {
  if (entry.icon) return <img src={entry.icon} alt="" className="h-8 w-8 rounded-lg" />;
  return (
    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-800 text-sm font-semibold text-white">
      {entry.label.charAt(0).toUpperCase()}
    </span>
  );
}

/** The workspace's apps and shortcuts; each opens a window. */
export function Dock({ workspace, onSettings, onAssistant, assistantOpen }: {
  workspace: WorkspaceEntity;
  onSettings: () => void;
  onAssistant: () => void;
  assistantOpen: boolean;
}) {
  const { catalog, run } = useShell();
  const [flash, setFlash] = useFlash();
  const apps = shownApps(catalog, workspace);

  const open = useCallback((address: string, title: string) => {
    run(WorkspaceStrategies.openWindow(workspace.entity_id, { address, title })).catch((error) => setFlash(errorText(error)));
  }, [run, workspace.entity_id, setFlash]);

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex flex-col items-center gap-2">
      {flash && <div className="pointer-events-auto rounded bg-red-50 px-3 py-1 text-sm text-red-700 shadow">{flash}</div>}
      <nav aria-label="Dock" className="pointer-events-auto flex items-end gap-1 rounded-2xl border border-gray-200 bg-white/95 px-2 py-1.5 shadow-lg">
        {apps.map((app) => (
          <button key={app.address} type="button" data-testid="open-app" data-address={app.address} title={labelOf(app)}
            onClick={() => open(app.address, app.label)}
            className="flex w-16 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs text-gray-700 hover:bg-gray-100">
            <Icon entry={app} />
            <span className="w-full truncate">{app.label}</span>
            {app.handle && <span className="w-full truncate text-[10px] text-gray-400">{app.handle}</span>}
          </button>
        ))}
        {catalog && apps.length === 0 && <span className="px-3 py-2 text-sm text-gray-400">No apps</span>}
        {workspace.shortcuts.length > 0 && <span className="mx-1 h-10 w-px self-center bg-gray-200" />}
        {workspace.shortcuts.map((shortcut) => (
          <button key={shortcut.address} type="button" data-testid="open-shortcut" title={shortcut.address}
            onClick={() => open(shortcut.address, shortcut.label ?? shortcut.address)}
            className="flex w-16 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs text-gray-700 hover:bg-gray-100">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-gray-300 text-sm">↗</span>
            <span className="w-full truncate">{shortcut.label}</span>
          </button>
        ))}
        <span className="mx-1 h-10 w-px self-center bg-gray-200" />
        <button type="button" aria-label="Workspace assistant" aria-pressed={assistantOpen} data-testid="open-assistant" onClick={onAssistant}
          className={`flex w-14 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs hover:bg-gray-100 ${assistantOpen ? 'text-gray-900' : 'text-gray-500'}`}>
          <span className="flex h-8 w-8 items-center justify-center text-lg">✦</span>
          <span>Assistant</span>
        </button>
        <button type="button" aria-label="Workspace settings" data-testid="open-settings" onClick={onSettings}
          className="flex w-12 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs text-gray-500 hover:bg-gray-100">
          <span className="flex h-8 w-8 items-center justify-center text-lg">⚙</span>
          <span>Settings</span>
        </button>
      </nav>
    </div>
  );
}
