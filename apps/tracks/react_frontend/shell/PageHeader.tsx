// The header every Tracks page has: where it is, and the reader's account.

import { type ReactNode } from 'react';
import { OpenLink, OwnChrome, useAuth, useHost, webPath } from '@graphcore/react-kernel';

import { usePersonName } from '../hooks/board';
import { Menu } from '../ui/floating';
import { BackIcon, SignOutIcon, TracksIcon } from '../ui/icons';
import { Avatar } from '../ui/marks';

/** Who is signed in, and signing out. A hosted page's session is its host's, as with the kernel's UserMenu. */
function AccountMenu() {
  const { isAuthenticated, username, principalEntityId, logout } = useAuth();
  const { hosted } = useHost();
  const known = usePersonName(principalEntityId);
  const name = known === 'Someone' || known === 'No one' ? username || 'Signed in' : known;
  if (hosted || !isAuthenticated) return null;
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
 * the page's own actions and the user. Under a host the app's badge and the account give way to the host's.
 */
export function PageHeader({ back, title, tabs, children }: {
  back?: { to: string; label: string } | null; title: ReactNode; tabs?: ReactNode; children?: ReactNode;
}) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-surface px-3 pb-1.5 pt-safe-or-1.5">
      {back ? (
        <OpenLink to={back.to} aria-label={back.label} title={back.label}
          className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted touch:size-tap hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          <BackIcon />
        </OpenLink>
      ) : (
        <OwnChrome><span className="flex size-7 shrink-0 items-center justify-center rounded-control bg-accent text-on-accent"><TracksIcon /></span></OwnChrome>
      )}
      <div className={`flex min-w-0 items-center gap-2 ${tabs ? 'flex-1 md:max-w-[40%] md:flex-initial md:shrink' : 'flex-1'}`}>{title}</div>
      {/* On a phone the tabs take a row of their own under the title and its actions. */}
      {tabs && <><span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line max-md:hidden" /><div className="flex min-w-0 max-md:order-last max-md:w-full">{tabs}</div><span className="flex-1 max-md:hidden" /></>}
      {children}
      {/* Inside a project the account menu gives way on phones and tablets, where the tabs need the room; it stays on the home page. */}
      <OwnChrome><div className={back ? 'max-lg:hidden' : ''}><AccountMenu /></div></OwnChrome>
    </header>
  );
}
