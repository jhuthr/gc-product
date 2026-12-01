// A project: its outline, boards, pipeline and settings.
import { useMemo, useState } from 'react';
import { Loading, SkeletonList, defineView, useAuth, useEntities, useEntity, useHost, useViewState } from '@graphcore/react-kernel';

import { BoardPane, BoardSkeleton, NewBoardDialog } from './BoardView';
import { ArtifactTypeBadge, EntityLink, Person, ReviewPill, TypeBadge, When, useReviewStatuses, useVocabulary, type Vocabulary } from './data';
import { useWaitingOnMe } from './HomeView';
import { useBoards, useProjectArtifacts, useProjectItems } from './items';
import {
  PROJECT, REVIEW_LABEL, flatOrder, plural, usable, type ArtifactEntity, type ProjectEntity, type ReviewEntity, type ReviewStatus,
  type WorkItemEntity,
} from './model';
import { Outline } from './Outline';
import { DeleteDialog, PageHeader, ShareDialog } from './parts';
import { Settings } from './Settings';
import {
  AppRoot, BoardIcon, Button, DotsIcon, EmptyState, GearIcon, Menu, PipelineIcon, PlusIcon, ShareIcon, Tabs, TrashIcon, Unavailable,
} from './ui';

type Tab = 'outline' | 'boards' | 'pipeline' | 'settings';

function ProjectPage({ entityId }: { entityId?: string | null }) {
  const project = useEntity(entityId, { suspend: true }) as ProjectEntity | null;
  const [state, update] = useViewState<{ tab: Tab; expanded: string[]; board: string | null }>({ tab: 'outline', expanded: [], board: null });
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const host = useHost();
  const waiting = useWaitingOnMe();
  if (!usable(project)) return <Unavailable what="project" />;
  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      <PageHeader back={{ to: '/tracks', label: 'All projects' }} inboxCount={waiting}
        title={<h1 className="truncate text-base font-semibold tracking-tight" title={project.description || undefined}>{project.name}</h1>}>
        <Button onClick={() => setDialog('share')}><ShareIcon /><span className="max-sm:hidden">Share</span></Button>
        <Menu label="More for this project" icon={<DotsIcon />} items={[
          { label: 'Settings', icon: <GearIcon />, onSelect: () => void update({ tab: 'settings' }) },
          { label: 'Delete project', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
        ]} />
      </PageHeader>
      <Tabs label="Project sections" value={state.tab} onChange={(tab) => void update({ tab })} className="shrink-0 border-b border-line bg-surface px-3 pt-1"
        tabs={[{ value: 'outline', label: 'Outline' }, { value: 'boards', label: 'Boards' }, { value: 'pipeline', label: 'Pipeline' }, { value: 'settings', label: 'Settings' }]} />
      <div role="tabpanel" aria-label={state.tab} className="flex min-h-0 flex-1 flex-col">
        <Loading fallback={state.tab === 'boards' ? <BoardSkeleton /> : <div className="mx-auto w-full max-w-5xl p-6"><SkeletonList rows={8} detail={state.tab !== 'outline'} /></div>}>
          {state.tab === 'outline' && <OutlineTab project={project} expanded={state.expanded} onExpanded={(expanded) => void update({ expanded })} />}
          {state.tab === 'boards' && <BoardsTab project={project} selected={state.board} onSelect={(board) => void update({ board })} />}
          {state.tab === 'pipeline' && <Pipeline project={project} />}
          {state.tab === 'settings' && <Settings project={project} />}
        </Loading>
      </div>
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

const STATUSES: ReviewStatus[] = ['in_review', 'draft', 'approved'];

/** A project's artifacts with their review status, by work item. */
function Pipeline({ project }: { project: ProjectEntity }) {
  const { principalEntityId: me } = useAuth();
  const vocabulary = useVocabulary(project.entity_id);
  const items = useProjectItems(project.entity_id);
  const artifacts = useProjectArtifacts(project.entity_id, true);
  const statusOf = useReviewStatuses(artifacts, { suspend: true });
  const [only, setOnly] = useState<ReviewStatus | 'all'>('all');
  const reviews = new Map(useEntities(artifacts.map((a) => a.latest_review ?? '').filter(Boolean)).map((review) => [review.entity_id, review as ReviewEntity]));
  const counts = Object.fromEntries(STATUSES.map((status) => [status, artifacts.filter((a) => statusOf.get(a.entity_id) === status).length])) as Record<ReviewStatus, number>;
  const groups = useMemo(() => {
    const byItem = new Map<string, ArtifactEntity[]>();
    for (const artifact of artifacts) {
      if (only !== 'all' && statusOf.get(artifact.entity_id) !== only) continue;
      byItem.set(artifact.parent_id ?? '', [...(byItem.get(artifact.parent_id ?? '') ?? []), artifact]);
    }
    return flatOrder(items).filter((item) => byItem.has(item.entity_id)).map((item) => ({ item, artifacts: byItem.get(item.entity_id)! }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifacts.map((a) => `${a.entity_id}:${a.version}:${statusOf.get(a.entity_id)}`).join(), items, only]);

  if (artifacts.length === 0) {
    return (
      <div className="mx-auto w-full max-w-3xl p-6">
        <EmptyState icon={<PipelineIcon />} title="No artifacts yet">
          An artifact is a document, design or pull request attached to a work item for review. Open a work item and attach one; it shows here with its review status.
        </EmptyState>
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 px-3 py-4 sm:px-4">
        <Tabs label="Review status" value={only} onChange={setOnly} className="border-b border-line"
          tabs={[{ value: 'all', label: 'All', count: artifacts.length }, ...STATUSES.map((status) => ({ value: status, label: REVIEW_LABEL[status], count: counts[status] }))]} />
        {groups.length === 0 && (
          <p className="py-6 text-center text-sm text-muted">
            {only === 'all' ? 'No artifacts right now.' : `No artifacts are ${REVIEW_LABEL[only].toLowerCase()} right now.`}
          </p>
        )}
        {groups.map(({ item, artifacts: list }) => <PipelineGroup key={item.entity_id} item={item} artifacts={list} vocabulary={vocabulary} statusOf={statusOf} reviews={reviews} me={me ?? null} />)}
        <p className="text-xs text-muted">{plural(artifacts.length, 'artifact')} across {plural(new Set(artifacts.map((a) => a.parent_id)).size, 'work item')}.</p>
      </div>
    </div>
  );
}

function PipelineGroup({ item, artifacts, vocabulary, statusOf, reviews, me }: {
  item: WorkItemEntity; artifacts: ArtifactEntity[]; vocabulary: Vocabulary; statusOf: Map<string, ReviewStatus>; reviews: Map<string, ReviewEntity>; me: string | null;
}) {
  return (
    <section aria-label={item.title} className="rounded-window border border-line bg-surface shadow-xs">
      <header className="flex min-h-10 items-center gap-2 border-b border-line-soft px-3 py-1.5">
        <TypeBadge slug={item.type} vocabulary={vocabulary} compact />
        <EntityLink id={item.entity_id} className="min-w-0 truncate text-sm font-semibold">{item.title}</EntityLink>
      </header>
      <ul>
        {artifacts.map((artifact) => {
          const status = statusOf.get(artifact.entity_id) ?? 'draft';
          const review = artifact.latest_review ? reviews.get(artifact.latest_review) : undefined;
          return (
            <li key={artifact.entity_id} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line-soft px-3 py-2 text-sm last:border-b-0">
              <ArtifactTypeBadge slug={artifact.type} vocabulary={vocabulary} />
              <EntityLink id={artifact.entity_id} className="min-w-0 flex-1 basis-40 truncate font-medium">{artifact.title || 'Untitled artifact'}</EntityLink>
              <span className="flex items-center gap-2 text-xs text-muted">
                {review && status === 'in_review' && <><span>waiting on</span><Person id={review.reviewer} me={me} /><When at={review.requested_at} /></>}
                {review && review.decision && <><span>{review.decision === 'approved' ? 'approved by' : 'changes requested by'}</span><Person id={review.decided_by} me={me} /><When at={review.decided_at} /></>}
                {!review && <span>not sent for review</span>}
              </span>
              <ReviewPill status={status} latestReview={artifact.latest_review} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export const ProjectView = defineView('tracks.project', ProjectPage, {
  defaultFor: [PROJECT],
  label: 'Project',
  fallback: <div className="mx-auto max-w-5xl p-8"><SkeletonList rows={8} /></div>,
});
