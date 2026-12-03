// What Tracks' views read and how they write: vocabulary, people, review status and strategy runs.
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import {
  OpenLink, StrategyRequests, entityPath, useEntities, useEntity, useEntityQuery, useWebSocketConsumer, type Entity,
  type StrategyRequest,
} from '@graphcore/react-kernel';

import {
  ARTIFACT_TYPE, BUILTIN_SET, PROJECT, REVIEW_LABEL, STATUS, WORK_ITEM_TYPE, bySlug, exactTime, ago, humanize, initials, offered,
  reviewStatus, tintOf, usable, type ArtifactEntity, type ArtifactTypeEntity, type ProjectEntity, type ReviewEntity,
  type ReviewStatus, type StatusEntity, type TypeColor, type WorkItemTypeEntity,
} from './model';
import { Pill, TypeGlyph, useToast, ArtifactIcon } from './ui';

// --- strategies ------------------------------------------------------------

/** The kernel's own strategies, which have no generated builders. */
export const kernel = {
  remove: (entityId: string): StrategyRequest => ({ strategy_name: 'DeleteEntity', target_entity_id: entityId, param_config: {} }),
  reparent: (entityId: string, parentId: string): StrategyRequest =>
    ({ strategy_name: 'ReparentChild', target_entity_id: entityId, param_config: { parent_id: parentId } }),
  before: (entityId: string, siblingId: string) => StrategyRequests.moveChildBefore(entityId, siblingId) as StrategyRequest,
  after: (entityId: string, siblingId: string) => StrategyRequests.moveChildAfter(entityId, siblingId) as StrategyRequest,
  first: (entityId: string): StrategyRequest => ({ strategy_name: 'ReorderChild', target_entity_id: entityId, param_config: { to_start: true } }),
};

/** Drops the params a form left undefined, so a request names only what it changes. */
export function only<T extends StrategyRequest>(request: T): T {
  const params = Object.fromEntries(Object.entries(request.param_config ?? {}).filter(([, value]) => value !== undefined));
  return { ...request, param_config: params };
}

/**
 * Runs strategies for a control that saves as it changes. `act` resolves to the run's result, or to null
 * when it is refused, and says why in a toast: nothing fails silently. `busy` is true while any run is out.
 */
export function useAct() {
  const { sendStrategyRequest } = useWebSocketConsumer();
  const toast = useToast();
  const [pending, setPending] = useState(0);
  const act = useCallback(async <R = Record<string, unknown>>(request: StrategyRequest, options: { quiet?: boolean } = {}): Promise<R | null> => {
    setPending((n) => n + 1);
    try {
      return ((await sendStrategyRequest(only(request), { awaitResponse: true })) ?? {}) as R;
    } catch (error) {
      if (!options.quiet) toast.fail(error);
      return null;
    } finally {
      setPending((n) => n - 1);
    }
  }, [sendStrategyRequest, toast]);
  /** Like `act`, but throws the refusal, for a caller that handles a conflict itself. */
  const attempt = useCallback(async <R = Record<string, unknown>>(request: StrategyRequest): Promise<R> => {
    setPending((n) => n + 1);
    try {
      return ((await sendStrategyRequest(only(request), { awaitResponse: true })) ?? {}) as R;
    } finally {
      setPending((n) => n - 1);
    }
  }, [sendStrategyRequest]);
  return { act, attempt, busy: pending > 0 };
}

// --- vocabulary ------------------------------------------------------------

export interface Vocabulary {
  types: WorkItemTypeEntity[];
  artifactTypes: ArtifactTypeEntity[];
  statuses: StatusEntity[];
  type: (slug: string) => WorkItemTypeEntity | undefined;
  artifactType: (slug: string) => ArtifactTypeEntity | undefined;
  status: (slug: string) => StatusEntity | undefined;
  isBuiltIn: (entity: Entity) => boolean;
}

const VOCABULARY = { typeIds: [BUILTIN_SET, WORK_ITEM_TYPE, ARTIFACT_TYPE, STATUS], all: true };

/**
 * Every type and status the reader can see, read once: the built-in ones and each readable project's own.
 * `of(projectId)` is what that project's controls list. A view that spans projects resolves each row's
 * slugs against the row's own project.
 */
export function useVocabularies(): { of: (projectId: string | null | undefined) => Vocabulary } {
  const { ids } = useEntityQuery({ ...VOCABULARY, suspend: true });
  const all = useEntities(ids).filter(usable);
  return useMemo(() => {
    const builtins = new Set(all.filter((e) => e.entity_type_id === BUILTIN_SET).map((e) => e.entity_id));
    const builtIn = all.filter((e) => builtins.has(e.parent_id ?? ''));
    const cache = new Map<string, Vocabulary>();
    const of = (projectId: string | null | undefined): Vocabulary => {
      const key = projectId ?? '';
      if (!cache.has(key)) {
        const own = all.filter((e) => projectId && e.parent_id === projectId);
        const list = <T extends Entity & { slug: string }>(typeId: string) =>
          offered(builtIn.filter((e) => e.entity_type_id === typeId) as T[], own.filter((e) => e.entity_type_id === typeId) as T[]);
        const types = list<WorkItemTypeEntity>(WORK_ITEM_TYPE);
        const artifactTypes = list<ArtifactTypeEntity>(ARTIFACT_TYPE);
        const statuses = list<StatusEntity>(STATUS);
        const [typeBy, artifactBy, statusBy] = [bySlug(types), bySlug(artifactTypes), bySlug(statuses)];
        cache.set(key, {
          types, artifactTypes, statuses,
          type: (slug) => typeBy.get(slug), artifactType: (slug) => artifactBy.get(slug), status: (slug) => statusBy.get(slug),
          isBuiltIn: (entity) => builtins.has(entity.parent_id ?? ''),
        });
      }
      return cache.get(key)!;
    };
    return { of };
    // The list is rebuilt when any entry changes: its etags name every version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [all.map((e) => `${e.entity_id}:${e.version}`).join()]);
}

export const useVocabulary = (projectId: string | null | undefined): Vocabulary => useVocabularies().of(projectId);

/** The project an entity is in, from its ancestors; null while it has none the reader can see. */
export function useProjectOf(entity: Entity | null | undefined): ProjectEntity | null {
  const self = entity?.entity_type_id === PROJECT ? entity : null;
  const ancestors = useEntities(self ? [] : (entity?.ancestor_ids ?? []), { suspend: true });
  return (self ?? ancestors.find((ancestor) => ancestor.entity_type_id === PROJECT && usable(ancestor)) ?? null) as ProjectEntity | null;
}

/** Each artifact's review status, read from its latest review, loaded together. */
export function useReviewStatuses(artifacts: ArtifactEntity[], options: { suspend?: boolean } = {}): Map<string, ReviewStatus> {
  const ids = artifacts.map((artifact) => artifact.latest_review).filter((id): id is string => !!id);
  const reviews = new Map(useEntities(ids, options.suspend ? { suspend: true } : undefined).map((review) => [review.entity_id, review as ReviewEntity]));
  return new Map(artifacts.map((artifact) => {
    const latest = artifact.latest_review ? reviews.get(artifact.latest_review) : null;
    return [artifact.entity_id, artifact.latest_review && !latest ? 'in_review' : reviewStatus(latest)];
  }));
}

// --- badges ----------------------------------------------------------------

/** A tint for a type badge or an avatar: whole class names, so Tailwind finds them. */
export const TINT: Record<TypeColor, string> = {
  none: 'bg-surface-2 text-muted',
  ember: 'tracks-tint-ember',
  saffron: 'tracks-tint-saffron',
  moss: 'tracks-tint-moss',
  lagoon: 'tracks-tint-lagoon',
  harbor: 'tracks-tint-harbor',
  cobalt: 'tracks-tint-cobalt',
};
export const SWATCH: Record<TypeColor, string> = {
  none: 'bg-app-none', ember: 'bg-app-ember', saffron: 'bg-app-saffron', moss: 'bg-app-moss',
  lagoon: 'bg-app-lagoon', harbor: 'bg-app-harbor', cobalt: 'bg-app-cobalt',
};

/** A work item type: its glyph on its tint, and its name unless `compact`. A slug that no longer resolves says so. */
export function TypeBadge({ slug, vocabulary, compact = false }: { slug: string; vocabulary: Vocabulary; compact?: boolean }) {
  const type = vocabulary.type(slug);
  const name = type?.name ?? humanize(slug);
  const title = type ? name : `${name}: this type was removed from the project`;
  if (compact) {
    return (
      <span title={title} role="img" aria-label={name}
        className={`inline-flex size-5 shrink-0 items-center justify-center rounded-control ${TINT[type?.color ?? 'none']} ${type ? '' : 'border border-dashed border-line'}`}>
        <TypeGlyph name={type?.icon ?? ''} />
      </span>
    );
  }
  return (
    <span title={title}
      className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-control pl-1 pr-1.5 text-xs font-medium ${TINT[type?.color ?? 'none']} ${type ? '' : 'border border-dashed border-line'}`}>
      <TypeGlyph name={type?.icon ?? ''} />{name}
    </span>
  );
}

/** A status: its name in a neutral badge, with a mark that fills as work moves along. */
export function StatusBadge({ slug, vocabulary }: { slug: string; vocabulary: Vocabulary }) {
  const status = vocabulary.status(slug);
  return (
    <Pill title={status ? undefined : 'This status was removed from the project'} className={status ? '' : 'border border-dashed border-line'}>
      <StatusMark slug={slug} />{status?.name ?? humanize(slug)}
    </Pill>
  );
}

/** A small ring for a status: empty, half, full, or barred. Custom statuses draw the half ring. */
export function StatusMark({ slug }: { slug: string }) {
  const full = slug === 'completed';
  const blocked = slug === 'blocked';
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden className={`shrink-0 ${full ? 'text-good' : blocked ? 'text-bad' : slug === 'not_started' ? 'text-muted' : 'text-warn'}`}>
      <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
      {full && <circle cx="6" cy="6" r="2.6" fill="currentColor" />}
      {blocked && <path d="M3.6 6h4.8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
      {!full && !blocked && slug !== 'not_started' && <path d="M6 3.4a2.6 2.6 0 0 1 0 5.2Z" fill="currentColor" />}
    </svg>
  );
}

export function ArtifactTypeBadge({ slug, vocabulary }: { slug: string; vocabulary: Vocabulary }) {
  const type = vocabulary.artifactType(slug);
  return (
    <span title={type ? undefined : 'This artifact type was removed from the project'}
      className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-control bg-surface-2 pl-1 pr-1.5 text-xs font-medium text-muted ${type ? '' : 'border border-dashed border-line'}`}>
      <ArtifactIcon />{type?.name ?? humanize(slug)}
    </span>
  );
}

const REVIEW_TONE: Record<ReviewStatus, 'good' | 'warn' | undefined> = { draft: undefined, in_review: 'warn', approved: 'good' };

/** An artifact's review status. A draft whose last review asked for changes says so. */
export function ReviewPill({ status, latestReview }: { status: ReviewStatus; latestReview?: string | null }) {
  const latest = useEntity(status === 'draft' ? latestReview ?? undefined : undefined) as ReviewEntity | null;
  if (status === 'draft' && usable(latest) && latest.decision === 'changes_requested') return <Pill tone="bad">Changes requested</Pill>;
  return <Pill tone={REVIEW_TONE[status]}>{REVIEW_LABEL[status]}</Pill>;
}

// --- people and time -------------------------------------------------------

export function usePersonName(id: string | null | undefined, me?: string | null): string {
  const person = useEntity(id ?? undefined);
  if (!id) return 'No one';
  if (me && id === me) return 'You';
  return (usable(person) && person.display_name) || 'Someone';
}

export function Avatar({ id, size = 'md' }: { id: string | null | undefined; size?: 'sm' | 'md' }) {
  const person = useEntity(id ?? undefined);
  const name = (usable(person) && person.display_name) || '?';
  return (
    <span aria-hidden title={name} data-initials={id ? initials(name) : ''}
      className={`tracks-initials inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${size === 'sm' ? 'size-5 text-[10px]' : 'size-7 text-xs'} ${id ? TINT[tintOf(id)] : 'border border-dashed border-line text-muted'}`} />
  );
}

export function Person({ id, me }: { id: string | null | undefined; me?: string | null }) {
  const name = usePersonName(id, me);
  return <span className="inline-flex min-w-0 items-center gap-1.5"><Avatar id={id} size="sm" /><span className="truncate">{name}</span></span>;
}

/** How long ago, with the exact moment on hover. */
export function When({ at }: { at: string | null | undefined }) {
  if (!at) return null;
  return <time dateTime={at} title={exactTime(at)} className="whitespace-nowrap">{ago(at)}</time>;
}

/** A link that whoever hosts the view opens: a window in a workspace, the page on its own. */
/** Shows a work item over the page it was opened from. Null where there is no such page, and a link opens the item itself. */
export const PeekContext = createContext<((itemId: string) => void) | null>(null);
export const usePeek = () => useContext(PeekContext);

/**
 * A link to a work item. A plain click shows the item over this page when the page can (`PeekContext`);
 * a modified click, or a page that cannot, opens it as any other link does.
 */
export function ItemLink({ id, children, className = '', title, tabIndex }: { id: string; children: ReactNode; className?: string; title?: string; tabIndex?: number }) {
  const peek = usePeek();
  return (
    <OpenLink to={entityPath(id)} title={title} tabIndex={tabIndex} className={className}
      onClick={(event) => {
        if (!peek || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        peek(id);
      }}>
      {children}
    </OpenLink>
  );
}

export function EntityLink({ id, children, className = '', title }: { id: string; children: ReactNode; className?: string; title?: string }) {
  return (
    <OpenLink to={entityPath(id)} title={title}
      className={`rounded-control outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${className}`}>
      {children}
    </OpenLink>
  );
}
