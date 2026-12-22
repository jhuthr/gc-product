import { useState } from 'react';
import {
  OpenLink, OwnChrome, SkeletonList, defineView, entityPath, equal, preloadEntityQuery, useAuth, useEntities, useEntityQuery,
  useHost, useViewState,
} from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { PROJECT, usable, type ProjectEntity } from '../model';
import { DeleteDialog, ShareDialog } from '../shell/dialogs';
import { PageHeader, useOpenElsewhere } from '../shell/PageHeader';
import { ShortcutSheet, useShortcuts } from '../shell/shortcuts';
import { Button, EmptyState, Field, IconButton, Tabs, TextArea, TextInput } from '../ui';
import { Menu, Modal } from '../ui/floating';
import { DotsIcon, ExternalIcon, PlusIcon, ProjectIcon, ShareIcon, TrashIcon } from '../ui/icons';
import { AppRoot } from '../ui/toasts';

type Section = 'mine' | 'shared';

const byName = (projects: ProjectEntity[]) =>
  [...projects].sort((a, b) => a.name.localeCompare(b.name) || a.entity_id.localeCompare(b.entity_id));

function Home() {
  const { principalEntityId: me } = useAuth();
  const [state, update] = useViewState<{ section: Section }>({ section: 'mine' });
  const [creating, setCreating] = useState(false);
  const [help, setHelp] = useState(false);
  const mineQuery = { typeIds: [PROJECT], where: equal('owner', me ?? ''), all: true };
  const sharedQuery = { typeIds: [PROJECT], grantedToMe: true, all: true };
  preloadEntityQuery(mineQuery);
  preloadEntityQuery(sharedQuery);
  const mineFound = useEntityQuery({ ...mineQuery, suspend: true });
  const sharedFound = useEntityQuery({ ...sharedQuery, suspend: true });
  const mine = byName(useEntities(mineFound.ids).filter(usable) as ProjectEntity[]);
  const mineIds = new Set(mine.map((project) => project.entity_id));
  const shared = byName((useEntities(sharedFound.ids).filter(usable) as ProjectEntity[])
    .filter((project) => !mineIds.has(project.entity_id)));
  const shown = state.section === 'mine' ? mine : shared;
  useShortcuts({ c: (e) => { e.preventDefault(); setCreating(true); }, '?': () => setHelp(true) });

  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      <PageHeader title={<OwnChrome><h1 className="truncate text-base font-bold tracking-tight">Tracks</h1></OwnChrome>}>
        <Button kind="primary" onClick={() => setCreating(true)}><PlusIcon />New project</Button>
      </PageHeader>
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-4 py-6 sm:px-6">
          <Tabs label="Projects" value={state.section} onChange={(section) => void update({ section })} className="border-b border-line"
            tabs={[{ value: 'mine', label: 'My projects', count: mine.length }, { value: 'shared', label: 'Shared with me', count: shared.length }]} />
          {shown.length === 0 ? (
            state.section === 'mine' ? (
              <EmptyState icon={<ProjectIcon />} title="No projects yet"
                action={<Button kind="primary" onClick={() => setCreating(true)}><PlusIcon />New project</Button>}>
                A project is a board of work for people and agents: what is now, next and later, and how far along each item is.
              </EmptyState>
            ) : (
              <EmptyState icon={<ShareIcon />} title="Nothing shared with you">
                When someone gives you a role on a project, it appears here.
              </EmptyState>
            )
          ) : (
            <ul aria-label={state.section === 'mine' ? 'My projects' : 'Shared with me'}
              className="rounded-window border border-line bg-surface shadow-xs [&>li:first-child]:rounded-t-window [&>li:last-child]:rounded-b-window">
              {shown.map((project) => <ProjectRow key={project.entity_id} project={project} own={state.section === 'mine'} />)}
            </ul>
          )}
        </div>
      </main>
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
      {help && <ShortcutSheet onClose={() => setHelp(false)} shortcuts={[['c', 'New project'], ['?', 'Show shortcuts']]} />}
    </AppRoot>
  );
}

function ProjectRow({ project, own }: { project: ProjectEntity; own: boolean }) {
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const { label: elsewhere, openElsewhere } = useOpenElsewhere();
  return (
    <li className="flex items-center gap-1 border-b border-line-soft pr-2 last:border-b-0 hover:bg-surface-2/60">
      <OpenLink to={entityPath(project.entity_id)} className="flex min-w-0 flex-1 items-center gap-3 px-4 py-3 outline-none focus-visible:bg-surface-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent"><ProjectIcon /></span>
        <span className="flex min-w-0 flex-col">
          <span className="truncate text-sm font-semibold">{project.name}</span>
          <span className="truncate text-xs text-muted">{project.description || 'No description'}</span>
        </span>
      </OpenLink>
      {own && <IconButton label={`Share ${project.name}`} onClick={() => setDialog('share')}><ShareIcon /></IconButton>}
      <Menu label={`More for ${project.name}`} icon={<DotsIcon />} items={[
        { label: elsewhere, icon: <ExternalIcon />, onSelect: () => openElsewhere(entityPath(project.entity_id)) },
        ...(own ? [{ label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') }] : []),
      ]} />
      {dialog === 'share' && <ShareDialog entityId={project.entity_id} name={project.name} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog ids={[project.entity_id]} title={`Delete “${project.name}”?`} onClose={() => setDialog(null)}
          what="the project with every work item in it, what their stages produced, and their comments" />
      )}
    </li>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const { act, busy } = useAct();
  const host = useHost();
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return;
    const created = await act<{ project_id: string }>(TracksStrategies.createProject(null, { name: name.trim(), description: description.trim() || undefined }));
    if (created) { onClose(); void host.open(entityPath(created.project_id)); }
  };
  return (
    <Modal title="New project" onClose={onClose} width="max-w-md">
      <form onSubmit={create} className="flex flex-col gap-3">
        <Field label="Name" htmlFor="new-project-name">
          <TextInput id="new-project-name" autoFocus required maxLength={255} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="Such as Website relaunch" />
        </Field>
        <Field label="Description" htmlFor="new-project-description" hint="Optional. One line on what this project is for.">
          <TextArea id="new-project-description" minRows={2} maxRows={6} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy || !name.trim()}>Create project</Button>
        </div>
      </form>
    </Modal>
  );
}

export const HomeView = defineView('tracks.home', Home, {
  label: 'Tracks',
  fallback: <div className="mx-auto max-w-4xl p-8"><SkeletonList rows={6} detail /></div>,
});
