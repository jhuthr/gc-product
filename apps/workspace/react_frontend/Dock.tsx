import { useCallback } from 'react';

import { useCanvas } from './controller';
import { ASSISTANT_NAME, errorText, hueTileOf, labelOf, shownApps, useFlash, useShell, type AppEntry, type WorkspaceEntity } from './shared';

/** The app's icon, in its hue; one on a connection wears the connection's initial in its corner. */
function Icon({ entry }: { entry: AppEntry }) {
  return (
    <span className="relative">
      {entry.icon ? <img src={entry.icon} alt="" className="h-8 w-8 rounded-control" /> : (
        <span data-testid="app-tile" className={`flex h-8 w-8 items-center justify-center rounded-control text-sm font-semibold ${hueTileOf(entry)}`}>
          {entry.label.charAt(0).toUpperCase()}
        </span>
      )}
      {entry.handle && (
        <span aria-hidden data-testid="app-connection" className="absolute -bottom-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-surface px-0.5 text-[9px] font-semibold leading-none text-muted ring-1 ring-line">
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
      {flash && <div className="pointer-events-auto rounded-control bg-bad/13 px-3 py-1 text-sm text-bad shadow">{flash}</div>}
      <nav aria-label="Dock" className="pointer-events-auto flex items-end gap-1 rounded-window border border-line bg-surface/95 px-2 py-1.5 shadow-lg">
        {apps.map((app) => (
          <button key={app.address} type="button" data-testid="open-app" data-address={app.address} title={labelOf(app)} aria-label={labelOf(app)}
            onClick={() => open(app.address, app.label)}
            className="flex w-16 flex-col items-center gap-0.5 rounded-control px-1 py-1 text-xs text-fg hover:bg-surface-2">
            <Icon entry={app} />
            <span className="w-full truncate">{app.label}</span>
          </button>
        ))}
        {catalog && apps.length === 0 && <span className="px-3 py-2 text-sm text-muted">No apps</span>}
        {workspace.shortcuts.length > 0 && <span className="mx-1 h-10 w-px self-center bg-line" />}
        {workspace.shortcuts.map((shortcut) => (
          <button key={shortcut.address} type="button" data-testid="open-shortcut" title={shortcut.address}
            onClick={() => open(shortcut.address, shortcut.label ?? shortcut.address)}
            className="flex w-16 flex-col items-center gap-0.5 rounded-control px-1 py-1 text-xs text-fg hover:bg-surface-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-control border border-line text-sm">↗</span>
            <span className="w-full truncate">{shortcut.label}</span>
          </button>
        ))}
        <span className="mx-1 h-10 w-px self-center bg-line" />
        <button type="button" aria-label={assistantOpen ? `Hide ${ASSISTANT_NAME}` : `Ask ${ASSISTANT_NAME}`} aria-pressed={assistantOpen} data-testid="open-assistant" onClick={onAssistant}
          className={`flex w-14 flex-col items-center gap-0.5 rounded-control px-1 py-1 text-xs hover:bg-surface-2 ${assistantOpen ? 'bg-surface-2 text-fg' : 'text-muted'}`}>
          <span className="flex h-8 w-8 items-center justify-center text-lg">✦</span>
          <span>{ASSISTANT_NAME}</span>
        </button>
      </nav>
    </div>
  );
}
