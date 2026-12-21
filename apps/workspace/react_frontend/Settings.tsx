import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ADMIN_ROUTE, useAuth, useEntity, useIsDeploymentAdmin } from '@graphcore/react-kernel';

import { addressOn } from './addresses';
import { chooseTheme, readTheme, type ThemeChoice } from './appearance';
import { AppIcon } from './Dock';
import { WorkspaceStrategies } from './generated/strategies';
import { useWindowTitle } from './titles';
import {
  AccountIcon, AppearanceIcon, AppsIcon, CheckIcon, CloseIcon, ConnectionsIcon, DownIcon, MirrorIcon, MoonIcon, NextIcon,
  PlusIcon, ShortcutIcon, SunIcon, SystemIcon, UpIcon,
} from './icons';
import {
  catalogEntries, errorText, labelOf, shownApps, useShell,
  type AppEntry, type WindowEntity, type WorkspaceEntity,
} from './shared';

type Section = 'apps' | 'shortcuts' | 'connections' | 'mirror' | 'appearance' | 'account';

const SECTIONS: Array<{ group: string; items: Array<{ id: Section; label: string; icon: ReactNode; about: string }> }> = [
  {
    group: 'Workspace',
    items: [
      { id: 'apps', label: 'Apps', icon: <AppsIcon />, about: 'The apps in this workspace’s dock, in order.' },
      { id: 'shortcuts', label: 'Shortcuts', icon: <ShortcutIcon />, about: 'Pages kept in the dock, one click away.' },
      { id: 'connections', label: 'Connections', icon: <ConnectionsIcon />, about: 'Other deployments this one reaches. Their apps can be added to the dock.' },
      { id: 'mirror', label: 'Agent mirror', icon: <MirrorIcon />, about: 'A strip beside the workspace and every window that opens what an agent connected as you reads there.' },
    ],
  },
  {
    group: 'Personal',
    items: [
      { id: 'appearance', label: 'Appearance', icon: <AppearanceIcon />, about: 'Light, dark or your system’s setting, in this browser.' },
      { id: 'account', label: 'Account', icon: <AccountIcon />, about: 'The account you are signed in with.' },
    ],
  },
];

const card = 'divide-y divide-fg/6 overflow-hidden rounded-[8px] border border-fg/10';
const row = 'flex h-11 items-center gap-3 px-3';
const iconButton = 'flex h-7 w-7 shrink-0 touch:size-tap items-center justify-center rounded-control text-muted hover:bg-fg/8 hover:text-fg disabled:pointer-events-none disabled:opacity-25';
const button = 'flex h-7.5 shrink-0 touch:min-h-tap items-center gap-1.5 rounded-control border border-fg/12 bg-raised px-2.5 text-[13px] font-medium text-fg hover:bg-fg/5';
const chip = 'shrink-0 rounded-full border border-fg/12 px-1.5 text-[11px] leading-[18px] text-muted';
const heading = 'text-xs font-medium text-muted';

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-[8px] border border-dashed border-fg/15 px-3 py-6 text-center text-[13px] text-muted">{children}</p>;
}

function AppName({ entry }: { entry: AppEntry }) {
  return (
    <>
      <AppIcon entry={entry} size="row" />
      <span className="min-w-0 truncate">{entry.label}</span>
      {entry.handle && <span className={chip}>{entry.handle}</span>}
    </>
  );
}

/** The dock's apps: their order, the ones taken off it, and the ones a connection offers. */
function Apps({ workspace, update }: { workspace: WorkspaceEntity; update: Update }) {
  const { catalog } = useShell();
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

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <div className="flex h-7.5 items-center justify-between">
          <h3 className={heading}>In the dock</h3>
          {workspace.apps != null && <button type="button" title="Show this deployment’s apps again" onClick={() => void setApps(null)} className={button}>Reset</button>}
        </div>
        {shown.length === 0 ? <Empty>No apps in the dock</Empty> : (
          <ul data-testid="settings-apps" className={card}>
            {shown.map((entry, i) => (
              <li key={entry.address} className={row}>
                <AppName entry={entry} />
                <span className="flex-1" />
                <span className="flex shrink-0 items-center">
                <button type="button" aria-label={`Move ${labelOf(entry)} up`} title="Move up" disabled={i === 0} onClick={() => move(i, -1)} className={iconButton}><UpIcon /></button>
                <button type="button" aria-label={`Move ${labelOf(entry)} down`} title="Move down" disabled={i === shown.length - 1} onClick={() => move(i, 1)} className={iconButton}><DownIcon /></button>
                <button type="button" aria-label={`Remove ${labelOf(entry)}`} title="Remove from the dock" onClick={() => void setApps(addresses.filter((a) => a !== entry.address))} className={iconButton}><CloseIcon /></button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {offered.length > 0 && (
        <div className="space-y-2">
          <h3 className={`${heading} flex h-7.5 items-center`}>Available</h3>
          <div className={card}>
            {offered.map((entry) => (
              <button key={entry.address} type="button" aria-label={`Add ${labelOf(entry)}`} onClick={() => void setApps([...addresses, entry.address])}
                className={`${row} group w-full text-left hover:bg-fg/4`}>
                <AppName entry={entry} />
                {entry.handle && installedHere.has(entry.appId) && <span className="shrink-0 text-xs text-muted">also here</span>}
                <span className="flex-1" />
                <span className="flex shrink-0 items-center gap-1 text-xs font-medium text-muted group-hover:text-fg"><PlusIcon size={14} />Add</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** The dock's shortcuts, and the page of the last focused window to add as one. */
function Shortcuts({ workspace, update }: { workspace: WorkspaceEntity; update: Update }) {
  const focused = useEntity(workspace.focused_window_id) as WindowEntity | null;
  const address = focused ? addressOn(focused.backend_id, focused.path) : '';
  const offered = focused && !focused.deleted && !workspace.shortcuts.some((s) => s.address === address);
  const name = useWindowTitle(focused);
  const kept = workspace.shortcuts.map((s) => ({ label: s.label ?? s.address, address: s.address }));

  return (
    <div className="space-y-3">
      {workspace.shortcuts.length === 0 ? <Empty>No shortcuts</Empty> : (
        <ul className={card}>
          {workspace.shortcuts.map((shortcut) => (
            <li key={shortcut.address} className={row}>
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-control bg-fg/6 text-muted"><ShortcutIcon size={14} /></span>
              <span className="max-w-[45%] shrink-0 truncate">{shortcut.label}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted" title={shortcut.address}>{shortcut.address}</span>
              <button type="button" aria-label={`Remove shortcut ${shortcut.label}`} title="Remove" className={iconButton}
                onClick={() => void update({ shortcuts: workspace.shortcuts.filter((s) => s.address !== shortcut.address) })}><CloseIcon /></button>
            </li>
          ))}
        </ul>
      )}
      {offered && (
        <button type="button" data-testid="add-shortcut" className={`${button} max-w-full`}
          onClick={() => void update({ shortcuts: [...kept, { label: name, address }] })}>
          <PlusIcon size={14} /><span className="truncate">Add “{name}”</span>
        </button>
      )}
    </div>
  );
}

/** The deployments the catalog reaches, and whether each answered. */
function Connections() {
  const { catalog } = useShell();
  const connections = catalog?.deployments.filter((d) => !d.home) ?? [];
  if (connections.length === 0) return <Empty>No connections</Empty>;
  return (
    <ul data-testid="settings-connections" className={card}>
      {connections.map((d) => (
        <li key={d.backend_id} className={row}>
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-control bg-fg/6 text-[11px] font-semibold text-muted">{(d.handle ?? d.backend_id).charAt(0).toUpperCase()}</span>
          <span className="min-w-0 flex-1 truncate">{d.handle ?? d.backend_id}</span>
          <span className={`flex shrink-0 items-center gap-1.5 rounded-full px-2 text-xs leading-5 ${d.available ? 'bg-good/13 text-good' : 'bg-bad/13 text-bad'}`}>
            <span className="h-1.5 w-1.5 rounded-full bg-current" />{d.available ? 'Answered' : d.cause ?? 'Unavailable'}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The workspace's one agent mirror switch: every window offers the mirror, or none does. */
function AgentMirrorSetting({ workspace, update }: { workspace: WorkspaceEntity; update: Update }) {
  const on = workspace.agent_mirror === true;
  return (
    <div className="space-y-3">
      <div className={card}>
        <button type="button" role="switch" aria-checked={on} data-testid="agent-mirror-switch"
          onClick={() => void update({ agent_mirror: !on })} className={`${row} w-full text-left hover:bg-fg/4`}>
          <span className="min-w-0 flex-1">Offer the agent mirror in every window</span>
          <span aria-hidden className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${on ? 'bg-fg' : 'bg-fg/15'}`}>
            <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-raised shadow-sm transition-[left] ${on ? 'left-[18px]' : 'left-0.5'}`} />
          </span>
        </button>
      </div>
      <p className="text-[13px] text-muted">
        The workspace and each window get a thin strip on the right edge (a window's runs along the bottom on a
        phone). Click it, or press Alt+Shift+A there, to open the text an agent reads, with an estimate of its tokens; close it
        the same way. Nothing is read while it is closed, and it shows nothing an agent signed in as you could not read.
      </p>
    </div>
  );
}

// The two themes' own colors (react_frontend/src/theme.css), so each preview shows its theme whichever one is on.
const PREVIEWS = {
  light: { canvas: '#DCDDDA', surface: '#FFFFFF', bar: '#5061B3', line: '#E1E2DF', ink: '#111213' },
  dark: { canvas: '#0C0D0E', surface: '#151618', bar: '#97ACFA', line: '#2A2C30', ink: '#F3F3F2' },
};

function Preview({ theme, className = '' }: { theme: keyof typeof PREVIEWS; className?: string }) {
  const c = PREVIEWS[theme];
  return (
    <svg aria-hidden viewBox="0 0 160 96" preserveAspectRatio="xMidYMid slice" className={className}>
      <rect width="160" height="96" fill={c.canvas} />
      <rect x="18" y="14" width="86" height="54" rx="2" fill={c.surface} stroke={c.line} />
      <path d="M18 16a2 2 0 0 1 2-2h82a2 2 0 0 1 2 2v8H18z" fill={c.bar} />
      <rect x="26" y="33" width="42" height="4" rx="2" fill={c.ink} opacity="0.75" />
      <rect x="26" y="42" width="62" height="3" rx="1.5" fill={c.ink} opacity="0.25" />
      <rect x="26" y="49" width="50" height="3" rx="1.5" fill={c.ink} opacity="0.25" />
      <rect x="92" y="30" width="54" height="40" rx="2" fill={c.surface} stroke={c.line} />
      <rect x="100" y="39" width="30" height="3" rx="1.5" fill={c.ink} opacity="0.25" />
      <rect x="56" y="78" width="48" height="12" rx="2" fill={c.surface} stroke={c.line} />
    </svg>
  );
}

const THEMES: Array<{ choice: ThemeChoice; label: string; icon: ReactNode }> = [
  { choice: 'light', label: 'Light', icon: <SunIcon size={14} /> },
  { choice: 'dark', label: 'Dark', icon: <MoonIcon size={14} /> },
  { choice: 'system', label: 'System', icon: <SystemIcon size={14} /> },
];

/** Light, dark or the system's, for every page of this origin. */
function Appearance() {
  const [theme, setTheme] = useState(readTheme);
  return (
    <div role="group" aria-label="Appearance" className="grid grid-cols-3 gap-3">
      {THEMES.map(({ choice, label, icon }) => {
        const chosen = theme === choice;
        return (
          <button key={choice} type="button" aria-pressed={chosen} onClick={() => { chooseTheme(choice); setTheme(choice); }}
            className={`group rounded-[6px] border p-1.5 text-left transition-colors ${chosen ? 'border-fg ring-1 ring-fg' : 'border-fg/12 hover:border-fg/30'}`}>
            <span className="relative block aspect-[5/3] overflow-hidden rounded-[3px] ring-1 ring-inset ring-fg/10">
              <Preview theme={choice === 'dark' ? 'dark' : 'light'} className="absolute inset-0 h-full w-full" />
              {choice === 'system' && (
                <span className="absolute inset-y-0 right-0 w-1/2 overflow-hidden">
                  <Preview theme="dark" className="absolute inset-y-0 right-0 h-full w-[200%]" />
                </span>
              )}
            </span>
            <span className={`flex items-center gap-1.5 px-1 pb-0.5 pt-2 text-[13px] ${chosen ? 'font-medium text-fg' : 'text-muted group-hover:text-fg'}`}>
              {icon}<span className="flex-1">{label}</span>{chosen && <CheckIcon size={14} />}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Who is signed in, the admin pages for a deployment admin, and signing out. */
function Account() {
  const { isAuthenticated, username, principalEntityId, logout } = useAuth();
  const admin = useIsDeploymentAdmin(isAuthenticated);
  const user = useEntity(principalEntityId) as { username?: string } | null;
  const name = user?.username || username || '';
  if (!isAuthenticated) return <Empty>Not signed in</Empty>;
  return (
    <div data-testid="settings-account" className={card}>
      <div className="flex items-center gap-3 p-3">
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-fg/8 text-base font-semibold text-fg">{(name || '?').charAt(0).toUpperCase()}</span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" title={name}>{name || 'Signed in'}</p>
          {admin && <p className="text-xs text-muted">Deployment admin</p>}
        </div>
        <button type="button" onClick={() => void logout()} className={button}>Sign out</button>
      </div>
      {admin && (
        <a href={ADMIN_ROUTE} className={`${row} hover:bg-fg/4`}>
          <span className="flex-1">Admin</span>
          <span className="text-muted"><NextIcon /></span>
        </a>
      )}
    </div>
  );
}

type Update = (params: Parameters<typeof WorkspaceStrategies.updateWorkspace>[1]) => Promise<void>;

/** A workspace's apps, shortcuts, connections and agent mirror, and the person's appearance and account, in a dialog over the canvas. */
export function Settings({ workspace, onClose }: { workspace: WorkspaceEntity; onClose: () => void }) {
  const { catalog, run } = useShell();
  const [section, setSection] = useState<Section>('apps');
  const [problem, setProblem] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  const update: Update = (params) =>
    run(WorkspaceStrategies.updateWorkspace(workspace.entity_id, params)).then(() => setProblem(null), (e) => setProblem(errorText(e)));

  useEffect(() => {
    dialog.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    // A framed app that takes the keyboard while the dialog is open gives it back, so Esc still closes.
    const keep = () => setTimeout(() => {
      if (dialog.current && !dialog.current.contains(document.activeElement)) dialog.current.focus();
    });
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', keep);
    document.addEventListener('focusin', keep);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', keep);
      document.removeEventListener('focusin', keep);
    };
  }, [onClose]);

  const down = catalog?.deployments.some((d) => !d.home && !d.available) ?? false;
  const shown = SECTIONS.flatMap((g) => g.items).find((s) => s.id === section)!;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center md:p-4">
      <div aria-hidden data-testid="settings-scrim" onClick={onClose} className="gc-scrim absolute inset-0" />
      <div ref={dialog} role="dialog" aria-modal="true" aria-label="Workspace settings" data-testid="settings" tabIndex={-1}
        className="gc-dialog relative flex h-full w-full flex-col overflow-hidden bg-raised pt-safe text-sm text-fg outline-none md:h-[540px] md:max-h-full md:w-[760px] md:max-w-full md:flex-row md:rounded-window md:pt-0">
        {/* On a phone the dialog fills the screen and its sections are a row of tabs that scrolls sideways. */}
        <nav aria-label="Settings sections" className="scrollbar-none flex shrink-0 gap-1 overflow-x-auto border-b border-fg/8 bg-surface-2 p-2 md:w-[208px] md:flex-col md:gap-5 md:overflow-visible md:border-b-0 md:border-r md:p-3">
          <div className="hidden items-center gap-2 px-2 pt-1.5 md:flex">
            <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] bg-fg text-[11px] font-semibold text-on-fg">{(workspace.name || 'W').charAt(0).toUpperCase()}</span>
            <span className="min-w-0 truncate font-semibold tracking-tight">{workspace.name || 'Workspace'}</span>
          </div>
          {SECTIONS.map(({ group, items }) => (
            <div key={group} className="flex gap-1 md:block md:space-y-0.5">
              <p className="hidden px-2 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted md:block">{group}</p>
              {items.map((s) => (
                <button key={s.id} type="button" aria-current={section === s.id ? 'page' : undefined} onClick={() => setSection(s.id)}
                  className={`flex h-tap shrink-0 items-center gap-2 whitespace-nowrap rounded-control px-3 text-[13px] md:h-8 md:w-full md:gap-2.5 md:px-2 ${section === s.id ? 'bg-fg/8 font-medium text-fg' : 'text-muted hover:bg-fg/5 hover:text-fg'}`}>
                  {s.icon}
                  <span className="text-left md:flex-1">{s.label}</span>
                  {s.id === 'connections' && down && <span title="A connection did not answer" className="h-1.5 w-1.5 rounded-full bg-bad" />}
                </button>
              ))}
            </div>
          ))}
        </nav>

        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-start gap-3 px-4 pb-4 pt-4 md:px-6 md:pt-5">
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold tracking-tight">{shown.label}</h2>
              <p className="mt-0.5 text-[13px] text-muted">{shown.about}</p>
            </div>
            <button type="button" aria-label="Close settings" title="Close (esc)" onClick={onClose} className={`${iconButton} -mr-2 -mt-1 touch:-mt-2.5`}><CloseIcon /></button>
          </div>
          <div className="scroll-contained min-h-0 flex-1 overflow-y-auto px-4 pb-safe-or-6 md:px-6 md:pb-6">
            {problem && <p role="alert" className="mb-3 rounded-control bg-bad/13 px-2.5 py-1.5 text-[13px] text-bad">{problem}</p>}
            {section === 'apps' && <Apps workspace={workspace} update={update} />}
            {section === 'shortcuts' && <Shortcuts workspace={workspace} update={update} />}
            {section === 'connections' && <Connections />}
            {section === 'mirror' && <AgentMirrorSetting workspace={workspace} update={update} />}
            {section === 'appearance' && <Appearance />}
            {section === 'account' && <Account />}
          </div>
        </div>
      </div>
    </div>
  );
}
