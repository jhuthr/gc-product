// A project: its outline and boards, and its settings.
import { useState } from 'react';
import { Loading, SkeletonList, defineView, useEntity, useHost, useViewState } from '@graphcore/react-kernel';

import { BoardPane, BoardSkeleton, NewBoardDialog } from './BoardView';
import { useVocabulary } from './data';
import { useWaitingOnMe } from './HomeView';
import { useBoards, useProjectItems } from './items';
import { PROJECT, usable, type ProjectEntity } from './model';
import { Outline } from './Outline';
import { DeleteDialog, PageHeader, ShareDialog } from './parts';
import { Settings } from './Settings';
import { AppRoot, BoardIcon, Button, DotsIcon, EmptyState, GearIcon, Menu, PlusIcon, ShareIcon, Tabs, TrashIcon, Unavailable } from './ui';
import { ItemPeeks } from './WorkItemView';

// Settings is a page of the project too, reached from its menu and not from a tab.
type Tab = 'outline' | 'boards' | 'settings';
const SECTIONS: { value: Tab; label: string }[] = [{ value: 'outline', label: 'Outline' }, { value: 'boards', label: 'Boards' }];

function ProjectPage({ entityId }: { entityId?: string | null }) {
  const project = useEntity(entityId, { suspend: true }) as ProjectEntity | null;
  const [state, update] = useViewState<{ tab: Tab; expanded: string[]; board: string | null }>({ tab: 'outline', expanded: [], board: null });
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const host = useHost();
  const waiting = useWaitingOnMe();
  if (!usable(project)) return <Unavailable what="project" />;
  // A tab this page no longer has, kept from an earlier visit, shows the outline.
  const tab: Tab = state.tab === 'boards' || state.tab === 'settings' ? state.tab : 'outline';
  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      <ItemPeeks>
      <PageHeader back={{ to: '/tracks', label: 'All projects' }} inboxCount={waiting}
        title={<h1 className="truncate text-base font-semibold tracking-tight" title={project.description || undefined}>{project.name}</h1>}
        tabs={<Tabs kind="pill" label="Project sections" value={tab === 'settings' ? null : tab} onChange={(next) => void update({ tab: next })} tabs={SECTIONS} />}>
        <Button onClick={() => setDialog('share')}><ShareIcon /><span className="max-sm:hidden">Share</span></Button>
        <Menu label="More for this project" icon={<DotsIcon />} items={[
          { label: 'Settings', icon: <GearIcon />, onSelect: () => void update({ tab: 'settings' }) },
          { label: 'Delete project', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
        ]} />
      </PageHeader>
      <div role={tab === 'settings' ? 'region' : 'tabpanel'} aria-label={tab} className="flex min-h-0 flex-1 flex-col">
        <Loading fallback={tab === 'boards' ? <BoardSkeleton /> : <div className="mx-auto w-full max-w-5xl p-6"><SkeletonList rows={8} detail={tab !== 'outline'} /></div>}>
          {tab === 'outline' && <OutlineTab project={project} expanded={state.expanded} onExpanded={(expanded) => void update({ expanded })} />}
          {tab === 'boards' && <BoardsTab project={project} selected={state.board} onSelect={(board) => void update({ board })} />}
          {tab === 'settings' && <Settings project={project} />}
        </Loading>
      </div>
      </ItemPeeks>
      {dialog === 'share' && <ShareDialog entityId={project.entity_id} name={project.name} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog ids={[project.entity_id]} title={`Delete “${project.name}”?`} onClose={() => setDialog(null)} onDeleted={() => void host.open('/tracks')}
          what="the project with every work item, board, artifact and comment in it" />
      )}
    </AppRoot>
  );
}

function OutlineTab({ project, expanded, onExpanded }: { project: ProjectEntity; expanded: string[]; onExpanded: (ids: string[]) => void }) {
  const items = useProjectItems(project.entity_id);
  const vocabulary = useVocabulary(project.entity_id);
  return <Outline project={project} items={items} vocabulary={vocabulary} expanded={expanded} onExpanded={onExpanded} />;
}

function BoardsTab({ project, selected, onSelect }: { project: ProjectEntity; selected: string | null; onSelect: (id: string | null) => void }) {
  const boards = useBoards(project.entity_id, true);
  const vocabulary = useVocabulary(project.entity_id);
  const [creating, setCreating] = useState(false);
  const board = boards.find((b) => b.entity_id === selected) ?? boards[0] ?? null;
  return (
    <>
      {boards.length === 0 ? (
        <div className="mx-auto w-full max-w-3xl p-6">
          <EmptyState icon={<BoardIcon />} title="No boards yet" action={<Button kind="primary" onClick={() => setCreating(true)}><PlusIcon />New board</Button>}>
            A board shows this project’s work items in columns by status. Make one for the whole project, or one per type of work.
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="flex shrink-0 items-center gap-2 border-b border-line bg-surface px-3">
            <Tabs label="Boards" value={board!.entity_id} onChange={onSelect} className="min-w-0 flex-1 pt-1"
              tabs={boards.map((b) => ({ value: b.entity_id, label: b.name }))} />
            <Button size="sm" onClick={() => setCreating(true)}><PlusIcon />New board</Button>
          </div>
          <Loading fallback={<BoardSkeleton />}><BoardPane key={board!.entity_id} board={board!} project={project} /></Loading>
        </>
      )}
      {creating && <NewBoardDialog projectId={project.entity_id} vocabulary={vocabulary} onClose={() => setCreating(false)} onCreated={onSelect} />}
    </>
  );
}

export const ProjectView = defineView('tracks.project', ProjectPage, {
  defaultFor: [PROJECT],
  label: 'Project',
  fallback: <div className="mx-auto max-w-5xl p-8"><SkeletonList rows={8} /></div>,
});
