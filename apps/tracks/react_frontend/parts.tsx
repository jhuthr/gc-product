// Pieces several Tracks views share: the page header, dialogs, shortcuts and the people picker.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AccessPanel, EntityPicker, OpenLink, useAccess, useAuth, useEntities, useHost, useWebSocketConsumer, webPath, type Entity, type StrategyRequest,
} from '@graphcore/react-kernel';

import { Avatar, kernel, useAct, usePersonName } from './data';
import { plural, usable } from './model';
import { BackIcon, Button, InboxIcon, Menu, Modal, Problem, SignOutIcon, TracksIcon, errorText } from './ui';

/** Who is signed in, and signing out. */
function AccountMenu() {
  const { isAuthenticated, username, principalEntityId, logout } = useAuth();
  const known = usePersonName(principalEntityId);
  const name = known === 'Someone' || known === 'No one' ? username || 'Signed in' : known;
  if (!isAuthenticated) return null;
  return (
    <Menu label={`Account: ${name}`} icon={<Avatar id={principalEntityId} />} buttonClassName="rounded-full"
      heading={<><p className="truncate font-medium text-fg" title={name}>{name}</p><p className="text-xs text-muted">Signed in</p></>}
      items={[{ label: 'Sign out', icon: <SignOutIcon />, onSelect: () => void logout() }]} />
  );
}

/** Opens an address beside this one: a new window in a workspace, a new tab on its own. */
export function useOpenElsewhere(): { label: string; openElsewhere: (address: string) => void } {
  const { hosted, open } = useHost();
  return hosted
    ? { label: 'Open in new window', openElsewhere: (address) => void open(address) }
    : { label: 'Open in new tab', openElsewhere: (address) => void window.open(webPath(address), '_blank', 'noopener') };
}

/**
 * The one bar at the top of every Tracks page: where you are, the page's sections when it has them (`tabs`),
 * the page's own actions, the inbox and the user.
 */
export function PageHeader({ back, title, tabs, children, inboxCount }: {
  back?: { to: string; label: string } | null; title: ReactNode; tabs?: ReactNode; children?: ReactNode; inboxCount?: number;
}) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-3 pb-1.5 pt-safe-or-1.5">
      {back ? (
        <OpenLink to={back.to} aria-label={back.label} title={back.label}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted touch:size-tap hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          <BackIcon />
        </OpenLink>
      ) : (
        <span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-accent text-on-accent"><TracksIcon /></span>
      )}
      <div className={`flex min-w-0 items-center gap-2 ${tabs ? 'max-w-[40%] shrink' : 'flex-1'}`}>{title}</div>
      {tabs && <><span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line" />{tabs}<span className="flex-1" /></>}
      {children}
      <OpenLink to="/tracks/inbox" title="Review inbox" aria-label={inboxCount ? `Inbox, ${inboxCount} waiting for your review` : 'Inbox'}
        className="relative inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-control px-2 text-sm touch:min-h-tap font-medium text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
        <InboxIcon /><span className="hidden sm:inline">Inbox</span>
        {!!inboxCount && <span aria-hidden data-count={inboxCount} className="tracks-count rounded-full bg-accent px-1.5 text-xs font-semibold tabular-nums text-on-accent" />}
      </OpenLink>
      {/* Inside a project the account menu gives way on a phone; it stays on the home page. */}
      <div className={back ? 'max-sm:hidden' : ''}><AccountMenu /></div>
    </header>
  );
}

/** Who can open a project, and in what role: the kernel's own access panel, in a dialog. */
export function ShareDialog({ entityId, name, onClose }: { entityId: string; name: string; onClose: () => void }) {
  const { sendStrategyRequest } = useWebSocketConsumer();
  return (
    <Modal title={`Share “${name}”`} onClose={onClose}>
      <p className="mb-3 text-sm text-muted">A role on the project reaches everything in it: work items, boards, artifacts and comments.</p>
      <AccessPanel entityId={entityId} sendStrategyRequest={sendStrategyRequest} />
    </Modal>
  );
}

/**
 * Asks before deleting, and says what goes with it. `request` is the strategy that deletes one of `ids`: the
 * kernel's delete unless the type has its own, such as a custom status. A refusal shows in the dialog.
 */
export function DeleteDialog({ ids, title, what, onClose, onDeleted, request = kernel.remove }: {
  ids: string[]; title: string; what: string; onClose: () => void; onDeleted?: () => void;
  request?: (id: string) => StrategyRequest;
}) {
  const { attempt, busy } = useAct();
  const [error, setError] = useState<unknown>(null);
  const remove = async () => {
    try {
      for (const id of ids) await attempt(request(id));
      onClose();
      onDeleted?.();
    } catch (failure) {
      setError(failure);
    }
  };
  return (
    <Modal title={title} onClose={onClose} width="max-w-md"
      footer={<><Button onClick={onClose}>Cancel</Button><Button kind="danger" disabled={busy} autoFocus onClick={remove}>Delete</Button></>}>
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted">This deletes {what}. It can’t be undone.</p>
        <Problem>{error ? errorText(error) : null}</Problem>
      </div>
    </Modal>
  );
}

/** What deleting a work item takes with it, in words. */
export const takesWithIt = (descendants: number): string =>
  descendants ? `the item, the ${plural(descendants, 'item')} inside it, and their artifacts and comments` : 'the item with its artifacts and comments';

/**
 * Runs `handlers` on single-key shortcuts while nothing is being typed into and no dialog is open.
 * Keys are matched as typed ("c", "/", "?", "Escape", "j").
 */
export function useShortcuts(handlers: Record<string, (event: KeyboardEvent) => void>, enabled = true) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if (typing && event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      const handler = latest.current[event.key];
      if (handler) handler(event);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}

export function ShortcutSheet({ shortcuts, onClose }: { shortcuts: [string, string][]; onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width="max-w-sm">
      <dl className="flex flex-col gap-2">
        {shortcuts.map(([keys, does]) => (
          <div key={keys} className="flex items-center gap-3 text-sm">
            <dt className="flex w-24 shrink-0 gap-1">
              {keys.split(' ').map((key) => (
                <kbd key={key} className="rounded-control border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg">{key}</kbd>
              ))}
            </dt>
            <dd className="text-muted">{does}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}

/**
 * Picks a person. It lists the people who already have a role on the project when the reader may see
 * them, and searches everyone otherwise: the kernel decides who the reader can find.
 */
export function PersonPicker({ projectId, value, onPick, onClose, title, allowNone = false }: {
  projectId: string | null; value: string | null; onPick: (id: string | null) => void; onClose: () => void; title: string; allowNone?: boolean;
}) {
  const { principalEntityId: me } = useAuth();
  const { sendStrategyRequest } = useWebSocketConsumer();
  const access = useAccess(projectId ?? '', sendStrategyRequest);
  const known = [...new Set([me ?? '', ...access.grants.map((grant) => grant.subject_id)])].filter((id) => id && id !== '*');
  const people = useEntities(known).filter(usable).filter((person) => access.subjectTypeIds.length === 0
    || !person.entity_type_id || !/Group$/.test(person.entity_type_id));
  const choose = (id: string | null) => { onPick(id); onClose(); };
  return (
    <Modal title={title} onClose={onClose} width="max-w-sm">
      <div className="flex flex-col gap-3">
        <ul className="flex flex-col" aria-label="People on this project">
          {people.map((person: Entity) => (
            <li key={person.entity_id}>
              <button type="button" onClick={() => choose(person.entity_id)} aria-pressed={person.entity_id === value}
                className={`flex h-9 w-full items-center gap-2 rounded-control px-2 text-left text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent ${person.entity_id === value ? 'bg-accent/10' : ''}`}>
                <Avatar id={person.entity_id} size="sm" />
                <span className="min-w-0 flex-1 truncate">{person.display_name}{person.entity_id === me ? ' (you)' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Someone else</span>
          <EntityPicker typeIds={access.subjectTypeIds.filter((type) => !/Group$/.test(type)).length
            ? access.subjectTypeIds.filter((type) => !/Group$/.test(type)) : ['graphcore.User']}
            exclude={people.map((person) => person.entity_id)} onPick={(entity) => choose(entity.entity_id)}
            labelFor={access.subjectLabel} placeholder="Search people" />
          <p className="text-xs text-muted">They need a role on the project to open what you send them.</p>
        </div>
        {allowNone && value && <Button onClick={() => choose(null)} className="self-start">Clear</Button>}
      </div>
    </Modal>
  );
}
