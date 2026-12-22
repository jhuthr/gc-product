// The app's front page: the viewer's sandboxes, the ones shared with them, their environments and their secrets.
import { useState, type KeyboardEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  OpenLink, OwnChrome, SkeletonList, UserMenu, defineView, entityPath, equal, preloadEntityQuery, useAuth, useEntities, useEntityQuery,
  useHost, webPath,
} from '@graphcore/react-kernel';

import {
  CreateDialog, DeleteDialog, EnvironmentDialog, SHARING_AN_ENVIRONMENT, SHARING_A_SANDBOX, SecretDialog, ShareDialog, type Offer,
} from './dialogs';
import { SandboxStrategies } from './generated/strategies';
import { errorText, useCompact, useNow, useStrategy, useOptions, useTitle } from './hooks';
import {
  ENVIRONMENT, PHASE_LABEL, PHASE_TONE, SANDBOX, SECRET, environmentLine, environmentName, expiresSoon, expiryLine, nameOf,
  phaseOf, summaryLine, type EnvironmentEntity, type SandboxEntity, type SecretEntity,
} from './model';
import {
  Button, DotsIcon, Empty, EnvironmentIcon, ExternalIcon, IconButton, KeyIcon, Menu, Notice, PencilIcon, Pill, PlayIcon, PlusIcon,
  Problem, SandboxIcon, ShareIcon, StopIcon, TrashIcon,
} from './ui';

type Section = 'mine' | 'shared' | 'environments' | 'secrets';
const SECTIONS: { id: Section; label: string }[] = [
  { id: 'mine', label: 'My sandboxes' }, { id: 'shared', label: 'Shared with me' },
  { id: 'environments', label: 'Environments' }, { id: 'secrets', label: 'Secrets' },
];

const byName = <T extends { name?: string | null; entity_id: string }>(entities: T[]): T[] =>
  [...entities].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || a.entity_id.localeCompare(b.entity_id));

/** Running first, then by name: what is costing money is never below the fold. */
const inOrder = (sandboxes: SandboxEntity[]): SandboxEntity[] =>
  byName(sandboxes).sort((a, b) => Number(phaseOf(b) !== 'stopped' && phaseOf(b) !== 'gone') - Number(phaseOf(a) !== 'stopped' && phaseOf(a) !== 'gone'));

function Home() {
  const { principalEntityId: me } = useAuth();
  // The tab is in the address (`?tab=shared`): it survives a reload and a link, and saving it writes nothing,
  // so it works as well for someone who has only been shared a sandbox and may create nothing here.
  const [search, setSearch] = useSearchParams();
  const asked = search.get('tab');
  const section: Section = SECTIONS.find(({ id }) => id === asked)?.id ?? 'mine';
  const choose = (id: Section) => setSearch(id === 'mine' ? {} : { tab: id }, { replace: true });
  /** Arrow keys, Home and End move between the tabs, as in any tab strip; Tab moves on to the panel. */
  const moveTab = (event: KeyboardEvent) => {
    const order = SECTIONS.map(({ id }) => id);
    const at = order.indexOf(section);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: order.length - 1 }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    const next = order[(to + order.length) % order.length];
    choose(next);
    document.getElementById(`sandbox-tab-${next}`)?.focus();
  };
  const [dialog, setDialog] = useState<'create' | 'secret' | 'environment' | null>(null);
  /** The environment a new sandbox is to be created from, when one was chosen before the dialog opened. */
  const [from, setFrom] = useState<string | null>(null);
  const create = (environmentId: string | null = null) => { setFrom(environmentId); setDialog('create'); };
  const navigate = useNavigate();
  const { hosted, open } = useHost();
  const now = useNow();
  const offer = useOptions();
  useTitle('Sandboxes');

  const mineQuery = { typeIds: [SANDBOX], where: equal('owner', me ?? ''), all: true };
  const sharedQuery = { typeIds: [SANDBOX], grantedToMe: true, all: true };
  const secretsQuery = { typeIds: [SECRET], where: equal('owner', me ?? ''), all: true };
  const environmentsQuery = { typeIds: [ENVIRONMENT], where: equal('owner', me ?? ''), all: true };
  const sharedEnvironmentsQuery = { typeIds: [ENVIRONMENT], grantedToMe: true, all: true };
  preloadEntityQuery(mineQuery);
  preloadEntityQuery(sharedQuery);
  preloadEntityQuery(secretsQuery);
  preloadEntityQuery(environmentsQuery);
  preloadEntityQuery(sharedEnvironmentsQuery);
  const mine = inOrder(useEntities(useEntityQuery({ ...mineQuery, suspend: true }).ids) as SandboxEntity[]);
  const mineIds = new Set(mine.map((sandbox) => sandbox.entity_id));
  const shared = inOrder((useEntities(useEntityQuery({ ...sharedQuery, suspend: true }).ids) as SandboxEntity[])
    .filter((sandbox) => !mineIds.has(sandbox.entity_id)));
  const secrets = byName(useEntities(useEntityQuery({ ...secretsQuery, suspend: true }).ids) as SecretEntity[]);
  const ownEnvironments = byName(useEntities(useEntityQuery({ ...environmentsQuery, suspend: true }).ids) as EnvironmentEntity[]);
  const ownEnvironmentIds = new Set(ownEnvironments.map((each) => each.entity_id));
  // Mine first, then the ones shared with me: every one of them is one I can create a sandbox from.
  const environments = [
    ...ownEnvironments,
    ...byName((useEntities(useEntityQuery({ ...sharedEnvironmentsQuery, suspend: true }).ids) as EnvironmentEntity[])
      .filter((each) => !ownEnvironmentIds.has(each.entity_id))),
  ].filter((each) => !each.deleted && !each.forbidden);
  const count: Record<Section, number> = {
    mine: mine.length, shared: shared.length, environments: environments.length, secrets: secrets.length,
  };
  const expiring = mine.filter((sandbox) => expiresSoon(sandbox, now));

  return (
    <div className="sandbox-app flex h-full flex-col overflow-y-auto bg-surface text-fg">
      <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6">
        <div className="flex flex-wrap items-center gap-3">
          <OwnChrome>
            <span className="flex size-9 shrink-0 items-center justify-center rounded-window bg-accent text-on-accent"><SandboxIcon size={18} /></span>
            {/* Wide enough to read: on a narrow page the buttons go under it and do not squeeze it. */}
            <div className="flex min-w-0 flex-[1_1_14rem] flex-col">
              <h1 className="text-xl font-bold tracking-tight">Sandboxes</h1>
              <p className="text-sm text-muted">Linux machines of your own, for you and your agents to work in.</p>
            </div>
          </OwnChrome>
          <div className="ml-auto flex items-center gap-3">
            <Button kind="primary" className="h-9" onClick={() => create()}><PlusIcon />New sandbox</Button>
            <UserMenu />
          </div>
        </div>

        {expiring.length > 0 && (
          <Notice tone="warn">
            <p className="font-medium">
              {expiring.length === 1 ? `${nameOf(expiring[0])} is about to lose its saved state` : `${expiring.length} sandboxes are about to lose their saved state`}
            </p>
            <ul className="mt-1 flex flex-col gap-0.5 text-muted">
              {expiring.map((sandbox) => (
                <li key={sandbox.entity_id}>
                  {expiring.length > 1 && <OpenLink to={entityPath(sandbox.entity_id)} className="font-medium text-fg underline underline-offset-2">{nameOf(sandbox)}</OpenLink>}
                  {expiring.length > 1 && ': '}{expiryLine(sandbox, now)}
                </li>
              ))}
            </ul>
          </Notice>
        )}

        <div role="tablist" aria-label="Sandboxes, environments and secrets" onKeyDown={moveTab} className="flex gap-1 overflow-x-auto border-b border-line">
          {SECTIONS.map(({ id, label }) => {
            const on = section === id;
            return (
              <button key={id} role="tab" type="button" id={`sandbox-tab-${id}`} aria-selected={on} aria-controls="sandbox-panel"
                tabIndex={on ? 0 : -1} onClick={() => choose(id)}
                className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 px-2.5 pb-2.5 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent sm:px-3 ${on ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`}>
                {label}
                {/* On a phone the tabs fit only without their counts. */}
                <span className={`hidden rounded-full px-1.5 text-xs tabular-nums sm:inline ${on ? 'bg-accent/12 text-accent' : 'bg-surface-2 text-muted'}`}>{count[id]}</span>
              </button>
            );
          })}
        </div>

        <div role="tabpanel" id="sandbox-panel" aria-labelledby={`sandbox-tab-${section}`} className="flex flex-col gap-4">
          {section === 'secrets' ? (
            <Secrets secrets={secrets} offer={offer} onAdd={() => setDialog('secret')} />
          ) : section === 'environments' ? (
            <Environments environments={environments} me={me ?? ''} offer={offer} onAdd={() => setDialog('environment')} onUse={create} />
          ) : section === 'mine' && mine.length === 0 ? (
            <Empty title="No sandboxes yet" action={<Button onClick={() => create()}><PlusIcon />New sandbox</Button>}>
              A sandbox is a Linux machine with Docker that you open in a terminal, an editor and a browser, or hand to an
              agent. It stops by itself when nothing uses it, and starts again as it was left.
            </Empty>
          ) : section === 'shared' && shared.length === 0 ? (
            <Empty title="Nothing is shared with you">When someone shares a sandbox with you, it appears here.</Empty>
          ) : (
            <ul className="rounded-window border border-line bg-surface shadow-xs [&>li:first-child]:rounded-t-window [&>li:last-child]:rounded-b-window">
              {(section === 'mine' ? mine : shared).map((sandbox) => <Row key={sandbox.entity_id} sandbox={sandbox} now={now} />)}
            </ul>
          )}
        </div>
      </main>
      {dialog === 'create' && (
        <CreateDialog offer={offer} environments={environments} from={from} onClose={() => setDialog(null)}
          onCreated={(id) => {
            setDialog(null);
            // In a workspace the new sandbox opens in a window of its own, and this list stays where it is.
            if (hosted) void open(entityPath(id));
            else navigate(entityPath(id));
          }} />
      )}
      {dialog === 'secret' && <SecretDialog offer={offer} onClose={() => setDialog(null)} />}
      {dialog === 'environment' && <EnvironmentDialog offer={offer} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Row({ sandbox, now }: { sandbox: SandboxEntity; now: number }) {
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const { run, busy, error } = useStrategy();
  const { hosted, open } = useHost();
  const phase = phaseOf(sandbox);
  const name = nameOf(sandbox);
  const on = phase === 'running' || phase === 'starting';
  const soon = expiresSoon(sandbox, now);
  const phone = useCompact('(max-width: 639px)');
  const pill = <Pill tone={PHASE_TONE[phase]} working={phase === 'starting' || phase === 'stopping'}>{PHASE_LABEL[phase]}</Pill>;
  return (
    <li className="flex flex-col border-b border-line-soft last:border-b-0 hover:bg-surface-2/60">
      <div className="flex items-center gap-1 pr-2">
        <OpenLink to={entityPath(sandbox.entity_id)} className="flex min-w-0 flex-1 items-center gap-3 py-3 pl-3 pr-1 outline-none sm:px-4 focus-visible:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent"><SandboxIcon /></span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-semibold">{name}</span>
              {/* On a phone the status sits beside the name, so the line under it keeps the width. */}
              {phone && <span className="shrink-0">{pill}</span>}
            </span>
            {/* On a phone the line wraps rather than hide when the sandbox stops or loses its state. */}
            <span className={`text-xs sm:truncate ${soon ? 'text-warn' : 'text-muted'}`}>{summaryLine(sandbox, now)}</span>
          </span>
          {!phone && pill}
        </OpenLink>
        {phase !== 'gone' && (
          <IconButton label={on ? `Stop ${name}` : `Start ${name}`} disabled={busy}
            onClick={() => void run(on ? SandboxStrategies.stop(sandbox.entity_id, {}) : SandboxStrategies.start(sandbox.entity_id))}>
            {on ? <StopIcon /> : <PlayIcon />}
          </IconButton>
        )}
        <Menu label={`More for ${name}`} icon={<DotsIcon />} items={[
          {
            label: hosted ? 'Open in new window' : 'Open in new tab', icon: <ExternalIcon />,
            onSelect: () => (hosted ? void open(entityPath(sandbox.entity_id)) : void window.open(webPath(entityPath(sandbox.entity_id)), '_blank', 'noopener')),
          },
          { label: 'Share', icon: <ShareIcon />, onSelect: () => setDialog('share') },
          { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
        ]} />
      </div>
      {error && <div className="px-4 pb-3"><Problem>{errorText(error)}</Problem></div>}
      {dialog === 'share' && <ShareDialog entityId={sandbox.entity_id} name={name} onClose={() => setDialog(null)}>{SHARING_A_SANDBOX}</ShareDialog>}
      {dialog === 'delete' && (
        <DeleteDialog entityId={sandbox.entity_id} title={`Delete “${name}”?`} onClose={() => setDialog(null)}>
          This deletes the sandbox with its machine, its saved disk and the record of its runs. It can’t be undone.
        </DeleteDialog>
      )}
    </li>
  );
}

function Environments({ environments, me, offer, onAdd, onUse }: {
  environments: EnvironmentEntity[]; me: string; offer: Offer; onAdd: () => void; onUse: (environmentId: string) => void;
}) {
  const [dialog, setDialog] = useState<{ kind: 'edit' | 'share' | 'delete'; environment: EnvironmentEntity } | null>(null);
  if (environments.length === 0) {
    return (
      <Empty title="No environments yet" action={<Button onClick={onAdd}><PlusIcon />New environment</Button>}>
        An environment is what your sandboxes are created from: a script that sets each one up, such as cloning a
        repository and installing what it needs, so a new sandbox is ready to work in without doing it by hand.
      </Empty>
    );
  }
  // The dialog shows the environment as it is now, not as it was when the dialog opened.
  const current = dialog && (environments.find((each) => each.entity_id === dialog.environment.entity_id) ?? dialog.environment);
  return (
    <>
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted">
          What a sandbox is created from. Its setup script runs once in each new sandbox, with the secrets of whoever creates it.
        </p>
        <Button onClick={onAdd}><PlusIcon />New environment</Button>
      </div>
      <ul className="rounded-window border border-line bg-surface shadow-xs">
        {environments.map((environment) => {
          const name = environmentName(environment);
          return (
            <li key={environment.entity_id} className="flex items-center gap-3 border-b border-line-soft py-2.5 pl-4 pr-2 last:border-b-0">
              <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent"><EnvironmentIcon /></span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-semibold">{name}</span>
                <span className="text-xs text-muted sm:truncate">
                  {environment.owner !== me && 'Shared with you · '}{environmentLine(environment)}
                </span>
              </span>
              <Button aria-label={`New sandbox from ${name}`} onClick={() => onUse(environment.entity_id)}><PlusIcon />New sandbox</Button>
              <Menu label={`More for ${name}`} icon={<DotsIcon />} items={[
                { label: 'Edit', icon: <PencilIcon />, onSelect: () => setDialog({ kind: 'edit', environment }) },
                { label: 'Share', icon: <ShareIcon />, onSelect: () => setDialog({ kind: 'share', environment }) },
                { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog({ kind: 'delete', environment }) },
              ]} />
            </li>
          );
        })}
      </ul>
      {dialog?.kind === 'edit' && current && <EnvironmentDialog offer={offer} editing={current} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'share' && current && (
        <ShareDialog entityId={current.entity_id} name={environmentName(current)} onClose={() => setDialog(null)}>{SHARING_AN_ENVIRONMENT}</ShareDialog>
      )}
      {dialog?.kind === 'delete' && current && (
        <DeleteDialog entityId={current.entity_id} title={`Delete “${environmentName(current)}”?`} onClose={() => setDialog(null)}>
          Sandboxes already created from it are kept as they are. No new sandbox can be created from it. It can’t be undone.
        </DeleteDialog>
      )}
    </>
  );
}

function Secrets({ secrets, offer, onAdd }: { secrets: SecretEntity[]; offer: Offer; onAdd: () => void }) {
  const [dialog, setDialog] = useState<{ kind: 'replace' | 'delete'; secret: SecretEntity } | null>(null);
  if (secrets.length === 0) {
    return (
      <Empty title="No secrets yet" action={<Button onClick={onAdd}><PlusIcon />Add a secret</Button>}>
        Store a token once, such as your Claude subscription’s or a GitHub token, and every sandbox you create can use
        it. A sandbox never holds the value: it is put in only on requests to the hosts you name.
      </Empty>
    );
  }
  return (
    <>
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted">
          Your sandboxes use these without holding them. Each is put in only on requests to its hosts.
        </p>
        <Button onClick={onAdd}><PlusIcon />Add a secret</Button>
      </div>
      <ul className="rounded-window border border-line bg-surface shadow-xs">
        {secrets.map((secret) => (
          <li key={secret.entity_id} className="flex items-center gap-3 border-b border-line-soft py-2.5 pl-4 pr-2 last:border-b-0">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-surface-2 text-muted"><KeyIcon /></span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate font-mono text-sm font-medium">{secret.name}</span>
              <span className="truncate text-xs text-muted">Sent to {(secret.hosts ?? []).join(', ') || 'no host'}</span>
            </span>
            <Menu label={`More for ${secret.name}`} icon={<DotsIcon />} items={[
              { label: 'Replace the value', icon: <KeyIcon />, onSelect: () => setDialog({ kind: 'replace', secret }) },
              { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog({ kind: 'delete', secret }) },
            ]} />
          </li>
        ))}
      </ul>
      {dialog?.kind === 'replace' && <SecretDialog offer={offer} replacing={dialog.secret} onClose={() => setDialog(null)} />}
      {dialog?.kind === 'delete' && (
        <DeleteDialog entityId={dialog.secret.entity_id} title={`Delete ${dialog.secret.name}?`} onClose={() => setDialog(null)}>
          Your sandboxes lose it shortly after, running ones included, and it is deleted from the provider’s store. It
          can’t be undone.
        </DeleteDialog>
      )}
    </>
  );
}

export const HomeView = defineView('sandbox.home', Home, {
  label: 'Sandboxes',
  entry: true,
  fallback: <div className="mx-auto max-w-4xl p-8"><SkeletonList rows={5} detail /></div>,
});
