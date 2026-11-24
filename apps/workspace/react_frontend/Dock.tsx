import { useCallback } from 'react';

import { useCanvas } from './controller';
import { ASSISTANT_NAME, errorText, labelOf, shownApps, useFlash, useShell, type AppEntry, type WorkspaceEntity } from './shared';

/** The app's icon; one on a connection wears the connection's initial in its corner. */
function Icon({ entry }: { entry: AppEntry }) {
  return (
    <span className="relative">
      {entry.icon ? <img src={entry.icon} alt="" className="h-8 w-8 rounded-lg" /> : (
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-gray-800 text-sm font-semibold text-white">
          {entry.label.charAt(0).toUpperCase()}
        </span>
      )}
      {entry.handle && (
        <span aria-hidden data-testid="app-connection" className="absolute -bottom-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-white px-0.5 text-[9px] font-semibold leading-none text-gray-600 ring-1 ring-gray-300">
          {entry.handle.charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  );
}

/** The workspace's apps and shortcuts; each opens a window. */
export function Dock({ workspace, onAssistant, assistantOpen }: {
  workspace: WorkspaceEntity;
  onAssistant: () => void;
  assistantOpen: boolean;
}) {
  const { catalog } = useShell();
  const canvas = useCanvas();
  const [flash, setFlash] = useFlash();
  const apps = shownApps(catalog, workspace);

  const open = useCallback((address: string, title: string) => {
    canvas.open(address, title).catch((error) => setFlash(errorText(error)));
  }, [canvas, setFlash]);

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex flex-col items-center gap-2">
      {flash && <div className="pointer-events-auto rounded bg-red-50 px-3 py-1 text-sm text-red-700 shadow">{flash}</div>}
      <nav aria-label="Dock" className="pointer-events-auto flex items-end gap-1 rounded-2xl border border-gray-200 bg-white/95 px-2 py-1.5 shadow-lg">
        {apps.map((app) => (
          <button key={app.address} type="button" data-testid="open-app" data-address={app.address} title={labelOf(app)} aria-label={labelOf(app)}
            onClick={() => open(app.address, app.label)}
            className="flex w-16 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs text-gray-700 hover:bg-gray-100">
            <Icon entry={app} />
            <span className="w-full truncate">{app.label}</span>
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
        <button type="button" aria-label={assistantOpen ? `Hide ${ASSISTANT_NAME}` : `Ask ${ASSISTANT_NAME}`} aria-pressed={assistantOpen} data-testid="open-assistant" onClick={onAssistant}
          className={`flex w-14 flex-col items-center gap-0.5 rounded-lg px-1 py-1 text-xs hover:bg-gray-100 ${assistantOpen ? 'bg-gray-100 text-gray-900' : 'text-gray-500'}`}>
          <span className="flex h-8 w-8 items-center justify-center text-lg">✦</span>
          <span>{ASSISTANT_NAME}</span>
        </button>
      </nav>
    </div>
  );
}
