import { useState, type ReactNode } from 'react';
import { ADMIN_ROUTE, useAuth, useEntity, useIsDeploymentAdmin } from '@graphcore/react-kernel';

import { chooseTheme, readTheme, type ThemeChoice } from './appearance';

import { addressOn } from './addresses';
import { WorkspaceStrategies } from './generated/strategies';
import {
  catalogEntries, errorText, labelOf, shownApps, useShell,
  type WindowEntity, type WorkspaceEntity,
} from './shared';

const section = 'space-y-2 border-t border-line pt-4';
const quiet = 'rounded-control px-1.5 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30';
const icon = (d: ReactNode) => (
  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>{d}</svg>
);
const THEMES: { choice: ThemeChoice; label: string; glyph: ReactNode }[] = [
  { choice: 'light', label: 'Light', glyph: icon(<><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></>) },
  { choice: 'dark', label: 'Dark', glyph: icon(<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />) },
  { choice: 'system', label: 'System', glyph: icon(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>) },
];

/** Light, dark or the system's, for every page of this origin. */
function Appearance() {
  const [theme, setTheme] = useState(readTheme);
  return (
    <div className={section}>
      <h3 className="font-medium">Appearance</h3>
      <div role="group" aria-label="Appearance" className="flex rounded-control border border-line p-0.5">
        {THEMES.map(({ choice, label, glyph }) => (
          <button key={choice} type="button" aria-pressed={theme === choice} onClick={() => { chooseTheme(choice); setTheme(choice); }}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-control px-2 py-1 ${theme === choice ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg'}`}>
            {glyph}{label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Who is signed in, the admin pages for a deployment admin, and signing out. */
function Account() {
  const { isAuthenticated, username, principalEntityId, logout } = useAuth();
  const admin = useIsDeploymentAdmin(isAuthenticated);
  const user = useEntity(principalEntityId) as { username?: string } | null;
  if (!isAuthenticated) return null;
  return (
    <div data-testid="settings-account" className="flex items-center gap-2 border-t border-line-soft px-4 py-2">
      <span className="min-w-0 flex-1 truncate text-fg" title={user?.username || username}>{user?.username || username || 'Signed in'}</span>
      {admin && <a href={ADMIN_ROUTE} className={quiet}>Admin</a>}
      <button type="button" onClick={() => void logout()} className={quiet}>Sign out</button>
    </div>
  );
}

/** A workspace's apps, shortcuts and the connections its catalog reaches, and the person's account. */
export function Settings({ workspace, onClose }: { workspace: WorkspaceEntity; onClose: () => void }) {
  const { catalog, run } = useShell();
  const [problem, setProblem] = useState<string | null>(null);
  const focused = useEntity(workspace.focused_window_id) as WindowEntity | null;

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
  const focusedAddress = focused ? addressOn(focused.backend_id, focused.path) : '';
  const focusedListed = focused && !focused.deleted && workspace.shortcuts.some((s) => s.address === focusedAddress);

  return (
    <aside aria-label="Workspace settings" data-testid="settings"
      className="absolute bottom-24 left-3 top-14 z-20 flex w-80 flex-col rounded-window border border-line bg-surface text-sm shadow-xl">
      <div className="flex items-center gap-2 border-b border-line-soft px-4 py-2">
        <h2 className="flex-1 text-base font-semibold">Settings</h2>
        <button type="button" aria-label="Close settings" onClick={onClose} className={quiet}>×</button>
      </div>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
      {problem && <p className="rounded-control bg-bad/13 px-2 py-1 text-bad">{problem}</p>}

      <div className="space-y-2">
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
          {shown.length === 0 && <li className="text-muted">None</li>}
        </ul>
        {offered.length > 0 && (
          <div className="space-y-1">
            <p className="text-xs text-muted">Add</p>
            {offered.map((entry) => (
              <button key={entry.address} type="button" aria-label={`Add ${labelOf(entry)}`} onClick={() => void setApps([...addresses, entry.address])}
                className="flex w-full items-center gap-2 rounded-control px-1.5 py-0.5 text-left hover:bg-surface-2">
                <span className="text-muted">+</span>
                <span className="min-w-0 flex-1 truncate">{labelOf(entry)}</span>
                {entry.handle && installedHere.has(entry.appId) && <span className="text-xs text-muted">also here</span>}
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
          {workspace.shortcuts.length === 0 && <li className="text-muted">None</li>}
        </ul>
        {focused && !focused.deleted && !focusedListed && (
          <button type="button" data-testid="add-shortcut" className="w-full rounded-control border border-dashed border-line px-2 py-1 text-left text-muted hover:bg-surface-2"
            onClick={() => void update({ shortcuts: [...workspace.shortcuts.map((s) => ({ label: s.label ?? s.address, address: s.address })), { label: focused.title || focused.path, address: focusedAddress }] })}>
            + Add “{focused.title || focused.path}”
          </button>
        )}
      </div>

      {connections.length > 0 && (
        <div className={section}>
          <h3 className="font-medium">Connections</h3>
          <ul data-testid="settings-connections" className="space-y-1">
            {connections.map((d) => (
              <li key={d.backend_id} className="flex items-center gap-2">
                <span className={`h-2 w-2 rounded-full ${d.available ? 'bg-good' : 'bg-bad'}`} />
                <span className="min-w-0 flex-1 truncate">{d.handle ?? d.backend_id}</span>
                <span className="text-xs text-muted">{d.available ? 'Answered' : d.cause ?? 'Unavailable'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Appearance />
      </div>
      <Account />
    </aside>
  );
}
