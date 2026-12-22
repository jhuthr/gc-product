import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  OwnChrome, SkeletonList, UserMenu, allOf, defineView, entityPath, equal, preloadEntityQuery, useAuth, useEntities,
  useEntityQuery, useViewState,
} from '@graphcore/react-kernel';

import { CopyStatus, copyIdItem, useCopy } from './copy';
import { DeleteDialog } from './Delete';
import { MoveDialog } from './Move';
import { StacksStrategies } from './generated/strategies';
import { ShareDialog } from './Share';
import {
  Button, DOCUMENT, DocIcon, DotsIcon, ExternalIcon, IconButton, Menu, MoveIcon, Problem, STACK, ShareIcon, StackIcon,
  TextInput, TrashIcon, XIcon, byName, errorText, nameOf, useOpenElsewhere, useStrategy, type StackEntity,
} from './shared';

type Section = 'mine' | 'shared';

function Home() {
  const { principalEntityId: me } = useAuth();
  const [state, update] = useViewState<{ section: Section }>({ section: 'mine' });
  const mineQuery = { typeIds: [STACK], where: allOf(equal('parent_id', null), equal('owner', me ?? '')), all: true };
  const sharedQuery = { typeIds: [STACK, DOCUMENT], grantedToMe: true, all: true };
  preloadEntityQuery(mineQuery);
  preloadEntityQuery(sharedQuery);
  const mine = byName(useEntities(useEntityQuery({ ...mineQuery, suspend: true }).ids) as StackEntity[]);
  const shared = byName(useEntities(useEntityQuery({ ...sharedQuery, suspend: true }).ids));
  const shown = state.section === 'mine' ? mine : shared;

  return (
    <div className="stacks-app flex h-full flex-col overflow-y-auto bg-canvas text-fg">
      <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 pb-safe-or-8 pt-safe-or-5 sm:px-6 sm:py-8">
        <OwnChrome>
          {/* On a phone the description runs under the whole row, so the title and the account keep their room. */}
          <header className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:gap-y-0">
            <span className="flex size-9 items-center justify-center rounded-window bg-accent text-on-accent sm:row-span-2"><StackIcon /></span>
            <h1 className="text-xl font-bold tracking-tight">Stacks</h1>
            <div className="min-w-0 sm:col-start-3 sm:row-span-2 sm:row-start-1"><UserMenu /></div>
            <p className="col-span-3 text-sm text-muted sm:col-span-1 sm:col-start-2">Documents in folders, shared with your team and discussed in comments.</p>
          </header>
        </OwnChrome>
        <NewStack />
        <div role="tablist" aria-label="Stacks" className="flex gap-1 border-b border-line">
          {(['mine', 'shared'] as Section[]).map((section) => {
            const on = state.section === section;
            return (
              <button key={section} role="tab" type="button" aria-selected={on} onClick={() => void update({ section })}
                className={`-mb-px flex shrink-0 items-center gap-2 border-b-2 px-3 pb-2.5 text-sm font-medium transition-colors touch:min-h-tap ${on ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg'}`}>
                {section === 'mine' ? 'My stacks' : 'Shared with me'}
                <span className={`rounded-full px-1.5 text-xs tabular-nums ${on ? 'bg-accent/12 text-accent' : 'bg-surface-2 text-muted'}`}>
                  {section === 'mine' ? mine.length : shared.length}
                </span>
              </button>
            );
          })}
        </div>
        {shown.length === 0 ? (
          <p className="rounded-window border border-dashed border-line bg-surface px-4 py-10 text-center text-sm text-muted">
            {state.section === 'mine'
              ? 'You have no stacks yet. Name one above to start writing.'
              : 'Nothing has been shared with you. When someone shares a stack or a document with you, it appears here.'}
          </p>
        ) : (
          <ul className="rounded-window border border-line bg-surface shadow-xs [&>li:first-child]:rounded-t-window [&>li:last-child]:rounded-b-window">
            {shown.map((entity) => <Item key={entity.entity_id} entity={entity as StackEntity} />)}
          </ul>
        )}
      </main>
    </div>
  );
}

function Item({ entity }: { entity: StackEntity }) {
  const [dialog, setDialog] = useState<'share' | 'delete' | 'move' | null>(null);
  const { label, openElsewhere } = useOpenElsewhere();
  const { state: copied, copy } = useCopy();
  const isStack = entity.entity_type_id === STACK;
  return (
    <li className="group/item flex items-center gap-1 border-b border-line-soft pr-2 last:border-b-0 hover:bg-surface-2/60">
      <Link to={entityPath(entity.entity_id)} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 outline-none focus-visible:bg-surface-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent">
          {isStack ? <StackIcon /> : <DocIcon />}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">{nameOf(entity)}</span>
          <span className="truncate text-xs text-muted">{entity.description || (isStack ? 'Stack' : 'Document')}</span>
        </span>
      </Link>
      <IconButton label={`Share ${nameOf(entity)}`} onClick={() => setDialog('share')}><ShareIcon /></IconButton>
      <span className="relative">
        <Menu label={`More for ${nameOf(entity)}`} icon={<DotsIcon />} items={[
          ...(isStack ? [] : [{ label: 'Move to…', icon: <MoveIcon />, onSelect: () => setDialog('move') }]),
          { label, icon: <ExternalIcon />, onSelect: () => openElsewhere(entityPath(entity.entity_id)) },
          copyIdItem(copy, entity.entity_id, entity.entity_type_id),
          { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
        ]} />
        <CopyStatus state={copied} className="top-full right-0 mt-1" />
      </span>
      {dialog === 'move' && <MoveDialog entry={entity} onClose={() => setDialog(null)} />}
      {dialog === 'share' && <ShareDialog entityId={entity.entity_id} name={nameOf(entity)} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog entityId={entity.entity_id} name={nameOf(entity)} onClose={() => setDialog(null)}
          what={isStack ? 'the stack with every folder, document and comment in it' : 'the document and its comments'} />
      )}
    </li>
  );
}

function NewStack() {
  const [name, setName] = useState('');
  const { run, busy, error } = useStrategy();
  const navigate = useNavigate();
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    const created = await run<{ stack_id: string }>(StacksStrategies.createStack(null, { name: name.trim() }));
    if (created) navigate(entityPath(created.stack_id));
  };
  return (
    <form onSubmit={create} className="flex flex-col gap-2">
      <div className="flex gap-2">
        <label htmlFor="new-stack-name" className="sr-only">New stack name</label>
        <div className="relative flex min-w-0 flex-1">
          <TextInput id="new-stack-name" value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setName('')}
            placeholder="Name a new stack, such as Team handbook" className="h-9 flex-1 pr-9" />
          {name && (
            <IconButton label="Clear" onClick={() => setName('')} className="absolute right-1 top-1/2 -translate-y-1/2"><XIcon /></IconButton>
          )}
        </div>
        <Button kind="primary" type="submit" disabled={busy || !name.trim()} className="h-9">Create stack</Button>
      </div>
      <Problem>{error && errorText(error)}</Problem>
    </form>
  );
}

export const HomeView = defineView('stacks.home', Home, {
  label: 'Stacks',
  fallback: <div className="mx-auto max-w-4xl p-8"><SkeletonList rows={6} /></div>,
});
