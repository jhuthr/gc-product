import { useEffect, useState } from 'react';
import { useEntity } from '@graphcore/react-kernel';

import { WorkspaceStrategies } from './generated/strategies';
import {
  catalogEntries, errorText, labelOf, shownApps, useShell,
  type WindowEntity, type WorkspaceEntity,
} from './shared';

const section = 'space-y-2 border-t border-gray-200 pt-4';
const quiet = 'rounded px-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800 disabled:opacity-30';

/** A workspace's name, apps and shortcuts, and the connections its catalog reaches. */
export function Settings({ workspace, onClose }: { workspace: WorkspaceEntity; onClose: () => void }) {
  const { catalog, run } = useShell();
  const [name, setName] = useState(workspace.name);
  const [problem, setProblem] = useState<string | null>(null);
  const focused = useEntity(workspace.focused_window_id) as WindowEntity | null;
  useEffect(() => setName(workspace.name), [workspace.name]);

  const update = (params: Parameters<typeof WorkspaceStrategies.updateWorkspace>[1]) =>
    run(WorkspaceStrategies.updateWorkspace(workspace.entity_id, params)).then(() => setProblem(null), (e) => setProblem(errorText(e)));

  const shown = shownApps(catalog, workspace);
  const addresses = shown.map((e) => e.address);
  const installedHere = new Set(catalogEntries(catalog).filter((e) => e.handle === null).map((e) => e.appId));
  const offered = catalogEntries(catalog).filter((e) => !addresses.includes(e.address));
  // A connection that did not answer keeps its place in the list.
  const unanswered = (workspace.apps ?? []).filter((a) => !catalogEntries(catalog).some((e) => e.address === a));
  const setApps = (next: string[] | null) => update({ apps: next && [...next, ...unanswered] });
  const move = (i: number, by: number) => {
    const next = [...addresses];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    void setApps(next);
  };
  const connections = catalog?.deployments.filter((d) => !d.home) ?? [];
  const focusedListed = focused && !focused.deleted && workspace.shortcuts.some((s) => s.address === focused.address);

  return (
    <aside aria-label="Workspace settings" data-testid="settings"
      className="absolute bottom-24 right-3 top-3 z-20 w-80 space-y-4 overflow-y-auto rounded-xl border border-gray-200 bg-white p-4 text-sm shadow-xl">
      <div className="flex items-center justify-between">
        <h2 className="text-base font-semibold">Settings</h2>
        <button type="button" aria-label="Close settings" onClick={onClose} className={quiet}>×</button>
      </div>
      {problem && <p className="rounded bg-red-50 px-2 py-1 text-red-700">{problem}</p>}

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim() && name !== workspace.name) void update({ name: name.trim() }); }}>
        <input aria-label="Workspace name" value={name} onChange={(e) => setName(e.target.value)} className="min-w-0 flex-1 rounded border px-2 py-1" />
        <button type="submit" disabled={!name.trim() || name === workspace.name} className="rounded bg-gray-900 px-2 text-white disabled:opacity-30">Rename</button>
      </form>

      <div className={section}>
        <div className="flex items-center justify-between">
          <h3 className="font-medium">Apps</h3>
          {workspace.apps != null && <button type="button" onClick={() => void setApps(null)} className={quiet}>Reset</button>}
        </div>
        <ul data-testid="settings-apps" className="space-y-1">
          {shown.map((entry, i) => (
            <li key={entry.address} className="flex items-center gap-1">
              <span className="min-w-0 flex-1 truncate">{labelOf(entry)}</span>
              <button type="button" aria-label={`Move ${labelOf(entry)} up`} disabled={i === 0} onClick={() => move(i, -1)} className={quiet}>↑</button>
              <button type="button" aria-label={`Move ${labelOf(entry)} down`} disabled={i === shown.length - 1} onClick={() => move(i, 1)} className={quiet}>↓</button>
              <button type="button" aria-label={`Remove ${labelOf(entry)}`} onClick={() => void setApps(addresses.filter((a) => a !== entry.address))} className={quiet}>×</button>
            </li>
          ))}
          {shown.length === 0 && <li className="text-gray-400">None</li>}
        </ul>
        {offered.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs text-gray-500">Add</p>
            {offered.map((entry) => (
              <button key={entry.address} type="button" aria-label={`Add ${labelOf(entry)}`} onClick={() => void setApps([...addresses, entry.address])}
                className="flex w-full items-center gap-2 rounded px-1.5 py-0.5 text-left hover:bg-gray-100">
                <span className="text-gray-400">+</span>
                <span className="min-w-0 flex-1 truncate">{labelOf(entry)}</span>
                {entry.handle && installedHere.has(entry.appId) && <span className="text-xs text-gray-400">also here</span>}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className={section}>
        <h3 className="font-medium">Shortcuts</h3>
        <ul className="space-y-1">
          {workspace.shortcuts.map((shortcut) => (
            <li key={shortcut.address} className="flex items-center gap-1">
              <span className="min-w-0 flex-1 truncate" title={shortcut.address}>{shortcut.label}</span>
              <button type="button" aria-label={`Remove shortcut ${shortcut.label}`} className={quiet}
                onClick={() => void update({ shortcuts: workspace.shortcuts.filter((s) => s.address !== shortcut.address) })}>×</button>
            </li>
          ))}
          {workspace.shortcuts.length === 0 && <li className="text-gray-400">None</li>}
        </ul>
        {focused && !focused.deleted && !focusedListed && (
          <button type="button" data-testid="add-shortcut" className="w-full rounded border border-dashed border-gray-300 px-2 py-1 text-left text-gray-600 hover:bg-gray-50"
            onClick={() => void update({ shortcuts: [...workspace.shortcuts.map((s) => ({ label: s.label ?? s.address, address: s.address })), { label: focused.title || focused.address, address: focused.address }] })}>
            + Add “{focused.title || focused.address}”
          </button>
        )}
      </div>

      {connections.length > 0 && (
        <div className={section}>
          <h3 className="font-medium">Connections</h3>
          <ul data-testid="settings-connections" className="space-y-1">
            {connections.map((d) => (
              <li key={d.backend_id} className="flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${d.available ? 'bg-green-500' : 'bg-gray-300'}`} />
                <span className="min-w-0 flex-1 truncate">{d.handle ?? d.backend_id}</span>
                <span className="text-xs text-gray-500">{d.available ? 'Answered' : d.cause ?? 'Unavailable'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}
