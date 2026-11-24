import { useState } from 'react';
import {
  OpenLink, SkeletonList, allOf, defineView, entityPath, equal, preloadEntityQuery, useAuth, useEntities,
  useEntityQuery, useHost, useViewState,
} from '@graphcore/react-kernel';

import { StacksStrategies } from './generated/strategies';
import {
  AppHeader, Button, DOCUMENT, DocIcon, Problem, STACK, StackIcon, TextInput, byName, errorText, nameOf, useStrategy,
  type StackEntity,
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
    <div className="flex h-full flex-col bg-canvas text-fg">
      <AppHeader />
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6">
        <NewStack />
        <div role="tablist" aria-label="Stacks" className="flex gap-1 border-b border-line">
          {(['mine', 'shared'] as Section[]).map((section) => (
            <button
              key={section} role="tab" type="button" aria-selected={state.section === section}
              onClick={() => void update({ section })}
              className={`-mb-px border-b-2 px-3 pb-2 text-sm font-medium ${state.section === section ? 'border-fg text-fg' : 'border-transparent text-muted hover:text-fg'}`}
            >
              {section === 'mine' ? `My stacks (${mine.length})` : `Shared with me (${shared.length})`}
            </button>
          ))}
        </div>
        {shown.length === 0 ? (
          <p className="rounded-window border border-dashed border-line bg-surface px-4 py-8 text-center text-sm text-muted">
            {state.section === 'mine'
              ? 'You have no stacks yet. Name one above to start writing.'
              : 'Nothing has been shared with you. When someone shares a stack or a document with you, it appears here.'}
          </p>
        ) : (
          <ul className="overflow-hidden rounded-window border border-line bg-surface">
            {shown.map((entity) => (
              <li key={entity.entity_id} className="border-b border-line-soft last:border-b-0">
                <OpenLink to={entityPath(entity.entity_id)} className="flex items-start gap-3 px-4 py-2.5 hover:bg-surface-2">
                  <span className="pt-0.5">{entity.entity_type_id === STACK ? <StackIcon /> : <DocIcon />}</span>
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-medium">{nameOf(entity)}</span>
                    {(entity as StackEntity).description && (
                      <span className="truncate text-xs text-muted">{(entity as StackEntity).description}</span>
                    )}
                  </span>
                </OpenLink>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

function NewStack() {
  const [name, setName] = useState('');
  const { run, busy, error } = useStrategy();
  const { open } = useHost();
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    const created = await run<{ stack_id: string }>(StacksStrategies.createStack(null, { name: name.trim() }));
    if (created) { setName(''); void open(entityPath(created.stack_id)); }
  };
  return (
    <form onSubmit={create} className="flex flex-col gap-2">
      <div className="flex gap-2">
        <label htmlFor="new-stack-name" className="sr-only">New stack name</label>
        <TextInput id="new-stack-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name a new stack, such as Team handbook" className="flex-1" />
        <Button kind="primary" type="submit" disabled={busy || !name.trim()}>Create stack</Button>
      </div>
      <Problem>{error && errorText(error)}</Problem>
    </form>
  );
}

export const HomeView = defineView('stacks.home', Home, {
  label: 'Stacks',
  fallback: <div className="p-6"><SkeletonList rows={6} /></div>,
});
