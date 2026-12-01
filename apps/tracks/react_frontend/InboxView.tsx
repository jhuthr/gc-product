// The review inbox: what waits on the reader, what they wait on, and what was decided lately, across every project.
import { useMemo } from 'react';
import {
  EntityView, Loading, SkeletonCard, SkeletonList, allOf, anyOf, defineView, equal, preloadEntityQuery, range, useAuth, useEntities,
  useEntityQuery, useViewState,
} from '@graphcore/react-kernel';

import { EmbeddedContext } from './ArtifactView';
import { ArtifactTypeBadge, Avatar, TypeBadge, When, usePersonName, useVocabularies } from './data';
import {
  PROJECT, REVIEW, buildInbox, usable, type ArtifactEntity, type InboxRow, type ProjectEntity, type ReviewEntity, type WorkItemEntity,
} from './model';
import { PageHeader } from './parts';
import { AppRoot, BackIcon, Button, ChevronIcon, Count, EmptyState, InboxIcon, Pill } from './ui';

type ListKey = 'needs' | 'waiting' | 'decided';
const TITLES: Record<ListKey, string> = { needs: 'Needs my review', waiting: 'Waiting on others', decided: 'Recently decided' };
const EMPTY: Record<ListKey, string> = {
  needs: 'Nothing is waiting on you.',
  waiting: 'You aren’t waiting on anyone.',
  decided: 'No decisions in the last seven days.',
};

const HOUR = 3_600_000;

function Inbox() {
  const { principalEntityId } = useAuth();
  const me = principalEntityId ?? '';
  const [state, update] = useViewState<{ selected: string | null; list: ListKey | null; collapsed: ListKey[] }>({ selected: null, list: null, collapsed: [] });
  // Rounded to the hour, so the query stays the same from one render to the next.
  const since = useMemo(() => new Date(Math.floor(Date.now() / HOUR) * HOUR - 7 * 24 * HOUR).toISOString(), []);
  const queries = [
    { typeIds: [REVIEW], where: allOf(equal('reviewer', me), equal('decision', null)), all: true },
    { typeIds: [REVIEW], where: anyOf(allOf(equal('requested_by', me), equal('decision', null)), allOf(equal('decision', 'changes_requested'), equal('decided_by', me))), all: true },
    { typeIds: [REVIEW], where: range('decided_at', { gte: since }), all: true },
  ];
  queries.forEach(preloadEntityQuery);
  const needs = useEntityQuery({ ...queries[0], suspend: true });
  const waiting = useEntityQuery({ ...queries[1], suspend: true });
  const decided = useEntityQuery({ ...queries[2], suspend: true });
  const reviews = useEntities([...new Set([...needs.ids, ...waiting.ids, ...decided.ids])], { suspend: true }).filter(usable) as ReviewEntity[];
  // Each review's artifact, work item, top item and project, loaded together.
  const around = useEntities([...new Set(reviews.flatMap((review) => review.ancestor_ids ?? []))], { suspend: true });
  const byId = useMemo(() => new Map(around.map((entity) => [entity.entity_id, entity])), [around]);
  const artifacts = new Map(around.filter((e) => reviews.some((r) => r.parent_id === e.entity_id)).map((e) => [e.entity_id, e as ArtifactEntity]));
  const inbox = buildInbox(reviews, artifacts, me);
  const lists: [ListKey, InboxRow[]][] = [['needs', inbox.needsMyReview], ['waiting', inbox.waitingOnOthers], ['decided', inbox.recentlyDecided]];
  const every = lists.flatMap(([, rows]) => rows);
  const selected = every.find(({ review }) => review.entity_id === state.selected) ?? null;
  const nothing = every.length === 0;

  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      <PageHeader back={{ to: '/tracks', label: 'All projects' }} title={<h1 className="truncate text-base font-semibold tracking-tight">Review inbox</h1>} />
      {nothing ? (
        <div className="mx-auto w-full max-w-xl p-6">
          <EmptyState icon={<InboxIcon />} title="Your inbox is clear">
            When someone asks you to review an artifact, it shows here. So do the reviews you’ve asked for and what was decided this week.
          </EmptyState>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Reviews" className={`min-h-0 w-full shrink-0 flex-col overflow-y-auto border-line bg-surface md:flex md:w-96 md:border-r ${selected ? 'hidden' : 'flex'}`}>
            {lists.map(([key, rows]) => {
              const collapsed = state.collapsed.includes(key);
              return (
                <section key={key} aria-label={TITLES[key]} className="border-b border-line">
                  <h2>
                    <button type="button" aria-expanded={!collapsed}
                      onClick={() => void update({ collapsed: collapsed ? state.collapsed.filter((k) => k !== key) : [...state.collapsed, key] })}
                      className="flex h-9 w-full items-center gap-2 bg-surface-2/60 px-3 text-left text-xs font-semibold uppercase tracking-wide text-muted outline-none hover:text-fg focus-visible:bg-surface-2">
                      <ChevronIcon open={!collapsed} /><span className="flex-1">{TITLES[key]}</span>
                      {key === 'needs' && rows.length > 0 ? <span className="rounded-full bg-accent px-1.5 text-xs tabular-nums text-on-accent">{rows.length}</span> : <Count>{rows.length}</Count>}
                    </button>
                  </h2>
                  {!collapsed && (rows.length === 0 ? <p className="px-3 py-3 text-sm text-muted">{EMPTY[key]}</p> : (
                    <ul>
                      {rows.map((row) => (
                        <Row key={row.review.entity_id} row={row} list={key} byId={byId} me={me} selected={row.review.entity_id === state.selected && (state.list ?? key) === key}
                          onSelect={() => void update({ selected: row.review.entity_id, list: key })} />
                      ))}
                    </ul>
                  ))}
                </section>
              );
            })}
          </nav>
          <section aria-label="Selected artifact" className={`min-h-0 min-w-0 flex-1 flex-col md:flex ${selected ? 'flex' : 'hidden'}`}>
            {selected ? (
              <>
                <div className="flex h-10 shrink-0 items-center border-b border-line bg-surface px-2 md:hidden">
                  <Button kind="ghost" onClick={() => void update({ selected: null })}><BackIcon />Inbox</Button>
                </div>
                <div className="min-h-0 flex-1">
                  <EmbeddedContext.Provider value>
                    <Loading fallback={<div className="mx-auto flex max-w-4xl flex-col gap-4 p-8"><SkeletonCard lines={4} /></div>}>
                      <EntityView key={selected.artifact.entity_id} entityId={selected.artifact.entity_id} className="h-full" />
                    </Loading>
                  </EmbeddedContext.Provider>
                </div>
              </>
            ) : (
              <div className="m-auto max-w-sm p-6 text-center text-sm text-muted">Choose a review on the left to read its artifact and decide.</div>
            )}
          </section>
        </div>
      )}
    </AppRoot>
  );
}

function Row({ row, list, byId, me, selected, onSelect }: {
  row: InboxRow; list: ListKey; byId: Map<string, { entity_id: string; entity_type_id?: string }>; me: string; selected: boolean; onSelect: () => void;
}) {
  const { review, artifact } = row;
  const vocabularies = useVocabularies();
  const ancestors = (review.ancestor_ids ?? []).map((id) => byId.get(id)).filter(Boolean);
  const project = ancestors.find((entity) => entity!.entity_type_id === PROJECT) as ProjectEntity | undefined;
  const item = byId.get(artifact.parent_id ?? '') as WorkItemEntity | undefined;
  const chain = review.ancestor_ids ?? [];
  const top = project ? byId.get(chain[chain.indexOf(project.entity_id) + 1] ?? '') as WorkItemEntity | undefined : undefined;
  const vocabulary = vocabularies.of(project?.entity_id);
  const who = list === 'decided' ? review.decided_by : list === 'needs' ? review.requested_by : review.decision ? review.requested_by : review.reviewer;
  const name = usePersonName(who, me);
  const what = list === 'decided' ? (review.decision === 'approved' ? `${name} approved` : `${name} requested changes`)
    : list === 'needs' ? `${name} asked` : review.decision ? `You asked ${name} for changes` : `Waiting on ${name}`;
  return (
    <li>
      <button type="button" onClick={onSelect} aria-current={selected || undefined}
        className={`flex w-full flex-col gap-1.5 border-b border-line-soft px-3 py-2.5 text-left outline-none last:border-b-0 hover:bg-surface-2/70 focus-visible:bg-surface-2 ${selected ? 'bg-accent/10 shadow-[inset_2px_0_0_var(--color-accent)]' : ''}`}>
        <span className="flex min-w-0 items-center gap-2">
          <ArtifactTypeBadge slug={artifact.type} vocabulary={vocabulary} />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{artifact.title || 'Untitled artifact'}</span>
          {list === 'decided' && <Pill tone={review.decision === 'approved' ? 'good' : undefined}>{review.decision === 'approved' ? 'Approved' : 'Changes'}</Pill>}
        </span>
        {usable(item) && (
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <TypeBadge slug={item.type} vocabulary={vocabulary} compact /><span className="min-w-0 truncate text-fg">{item.title}</span>
            {usable(top) && top.entity_id !== item.entity_id && <span className="min-w-0 shrink truncate">in {top.title}</span>}
            {usable(project) && <><span aria-hidden>·</span><span className="min-w-0 shrink-[2] truncate">{project.name}</span></>}
          </span>
        )}
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
          <Avatar id={who} size="sm" /><span className="min-w-0 truncate">{what}</span>
          <span aria-hidden>·</span><When at={list === 'decided' ? review.decided_at : review.requested_at} />
        </span>
      </button>
    </li>
  );
}

export const InboxView = defineView('tracks.inbox', Inbox, {
  label: 'Review inbox',
  fallback: (
    <div className="flex h-full gap-6 p-6">
      <SkeletonList rows={6} detail className="w-96 max-md:w-full" />
      <SkeletonCard lines={6} className="flex-1 max-md:hidden" />
    </div>
  ),
});
