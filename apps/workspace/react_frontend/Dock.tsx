import { useCallback } from 'react';

import { useCanvas } from './controller';
import { ShortcutIcon, SparkIcon } from './icons';
import { ASSISTANT_NAME, errorText, hueTileOf, labelOf, shownApps, useFlash, useShell, type AppEntry, type WorkspaceEntity } from './shared';

const SIZES = {
  dock: { tile: 'h-9 w-9 rounded-[7px] text-[15px] font-extrabold', badge: '-bottom-1 -right-1 h-4 min-w-4 text-[9px]' as string | null },
  row: { tile: 'h-6 w-6 rounded-control text-[11px]', badge: null },
};

/** The app's icon, in its hue; in the dock, one on a connection wears the connection's initial in its corner. */
export function AppIcon({ entry, size = 'dock' }: { entry: AppEntry; size?: keyof typeof SIZES }) {
  const { tile, badge } = SIZES[size];
  return (
    <span className="relative shrink-0">
      {entry.icon ? <img src={entry.icon} alt="" className={tile} /> : (
        <span data-testid="app-tile" className={`gc-tile flex items-center justify-center font-semibold ${tile} ${hueTileOf(entry)}`}>
          {entry.label.charAt(0).toUpperCase()}
        </span>
      )}
      {entry.handle && badge && (
        <span aria-hidden data-testid="app-connection" className={`absolute flex items-center justify-center rounded-full bg-raised px-0.5 font-semibold leading-none text-muted ring-1 ring-fg/15 ${badge}`}>
          {entry.handle.charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  );
}

const item = 'group flex w-[60px] flex-col items-center gap-1 rounded-[7px] px-1 pb-1 pt-1.5 text-[11px] leading-tight transition-colors hover:bg-fg/6 active:bg-fg/10';
const label = 'w-full truncate text-center text-muted group-hover:text-fg';
const divider = <span aria-hidden className="mx-1 h-8 w-px self-center bg-fg/10" />;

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
      {flash && <div role="alert" className="gc-float pointer-events-auto rounded-control px-3 py-1.5 text-sm text-bad">{flash}</div>}
      <nav aria-label="Dock" className="gc-float pointer-events-auto flex items-end rounded-[8px] p-1.5">
        {apps.map((app) => (
          <button key={app.address} type="button" data-testid="open-app" data-address={app.address} title={labelOf(app)} aria-label={labelOf(app)}
            onClick={() => open(app.address, app.label)} className={item}>
            <AppIcon entry={app} />
            <span className={label}>{app.label}</span>
          </button>
        ))}
        {catalog && apps.length === 0 && <span className="px-3 py-3 text-sm text-muted">No apps</span>}
        {workspace.shortcuts.length > 0 && divider}
        {workspace.shortcuts.map((shortcut) => (
          <button key={shortcut.address} type="button" data-testid="open-shortcut" title={shortcut.address}
            onClick={() => open(shortcut.address, shortcut.label ?? shortcut.address)} className={item}>
            <span className="flex h-9 w-9 items-center justify-center rounded-[7px] bg-fg/6 text-muted ring-1 ring-inset ring-fg/10 group-hover:text-fg"><ShortcutIcon /></span>
            <span className={label}>{shortcut.label}</span>
          </button>
        ))}
        {divider}
        <button type="button" aria-label={assistantOpen ? `Hide ${ASSISTANT_NAME}` : `Ask ${ASSISTANT_NAME}`} aria-pressed={assistantOpen} data-testid="open-assistant" onClick={onAssistant}
          className={`${item} ${assistantOpen ? 'bg-fg/8' : ''}`}>
          <span className="gc-tile flex h-9 w-9 items-center justify-center rounded-[7px] bg-fg text-on-fg"><SparkIcon size={18} /></span>
          <span className={`w-full truncate text-center ${assistantOpen ? 'text-fg' : 'text-muted group-hover:text-fg'}`}>{ASSISTANT_NAME}</span>
        </button>
      </nav>
    </div>
  );
}
