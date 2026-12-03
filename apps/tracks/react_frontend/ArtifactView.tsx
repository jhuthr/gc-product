// An artifact: what a work item puts up for review. Its links shown inline, its reviews, and the talk about it.
import { createContext, useContext, useState } from 'react';
import {
  EntityView, Loading, OpenLink, SkeletonCard, SkeletonLines, defineView, entityPath, useAuth, useEntities, useEntity, useEntityQuery,
  useHost, useViewState,
} from '@graphcore/react-kernel';

import { Threads } from './Comments';
import { ArtifactTypeBadge, EntityLink, Person, ReviewPill, TypeBadge, When, useAct, usePersonName, useProjectOf, useVocabulary, type Vocabulary } from './data';
import { TracksStrategies } from './generated/strategies';
import {
  ARTIFACT, REVIEW, inOrder, linkKind, prettyUrl, reviewStatus, usable, type ArtifactEntity, type ProjectEntity, type ReviewEntity,
  type WorkItemEntity,
} from './model';
import { DeleteDialog, PageHeader, PersonPicker } from './parts';
import {
  AppRoot, ArtifactIcon, Button, CheckIcon, ClockIcon, DotsIcon, ExternalIcon, Field, LinkIcon, Markdown, Menu, Modal, Notice, PencilIcon, Picker,
  Problem, ReviewIcon, SectionTitle, Tabs, TextArea, TextInput, TrashIcon, Unavailable, UndoIcon, errorText, isConflict,
} from './ui';
import { LinkList } from './WorkItemView';

/** True inside a view that places the artifact in a pane of its own, such as the inbox: the page header is left out. */
export const EmbeddedContext = createContext(false);

function ArtifactPage({ entityId }: { entityId?: string | null }) {
  const artifact = useEntity(entityId, { suspend: true }) as ArtifactEntity | null;
  const item = useEntity(artifact?.parent_id ?? undefined, { suspend: true }) as WorkItemEntity | null;
  const project = useProjectOf(artifact);
  if (!usable(artifact) || !project) return <Unavailable what="artifact" />;
  return <Artifact artifact={artifact} item={usable(item) ? item : null} project={project} />;
}

function Artifact({ artifact, item, project }: { artifact: ArtifactEntity; item: WorkItemEntity | null; project: ProjectEntity }) {
  const embedded = useContext(EmbeddedContext);
  const vocabulary = useVocabulary(project.entity_id);
  const host = useHost();
  const [dialog, setDialog] = useState<'edit' | 'delete' | null>(null);
  const { ids } = useEntityQuery({ typeIds: [REVIEW], parentId: artifact.entity_id, all: true, suspend: true });
  const reviews = inOrder(useEntities(ids).filter(usable) as ReviewEntity[]).filter((review) => review.parent_id === artifact.entity_id);
  const latest = reviews.find((review) => review.entity_id === artifact.latest_review) ?? null;
  const earlier = reviews.filter((review) => review !== latest).reverse();
  const top = useTopItem(item, project.entity_id);
  const itemPath = entityPath(item?.entity_id ?? project.entity_id);
  const menu = (
    <Menu label="More for this artifact" icon={<DotsIcon />} items={[
      { label: 'Edit title, type and links', icon: <PencilIcon />, onSelect: () => setDialog('edit') },
      ...(embedded ? [{ label: 'Open on its own', icon: <ExternalIcon />, onSelect: () => void host.open(entityPath(artifact.entity_id)) }] : []),
      { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
    ]} />
  );

  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      {!embedded && (
        <PageHeader back={{ to: itemPath, label: item ? `Back to ${item.title}` : `Back to ${project.name}` }}
          title={
            <nav aria-label="Where this artifact is" className="flex min-w-0 items-center gap-1.5 text-sm text-muted">
              <OpenLink to={entityPath(project.entity_id)} className="min-w-0 truncate hover:text-fg hover:underline">{project.name}</OpenLink>
              {item && <><span aria-hidden>/</span><OpenLink to={itemPath} className="truncate hover:text-fg hover:underline">{item.title}</OpenLink></>}
            </nav>
          }>{menu}</PageHeader>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-5 px-3 py-5 sm:px-5">
          <header className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <ArtifactTypeBadge slug={artifact.type} vocabulary={vocabulary} />
              <ReviewPill status={reviewStatus(latest)} latestReview={artifact.latest_review} />
              <span className="text-xs text-muted">Attached <When at={artifact.attached_at} /></span>
              <span className="flex-1" />
              {embedded && menu}
            </div>
            <h1 className="break-words text-xl font-semibold leading-snug tracking-tight text-balance">{artifact.title || 'Untitled artifact'}</h1>
            {item && (
              <p className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-muted">
                <span>For</span><TypeBadge slug={item.type} vocabulary={vocabulary} compact />
                <EntityLink id={item.entity_id} className="min-w-0 truncate font-medium text-fg">{item.title}</EntityLink>
                {top && top.entity_id !== item.entity_id && <><span>in</span><EntityLink id={top.entity_id} className="min-w-0 truncate">{top.title}</EntityLink></>}
                {embedded && <><span>·</span><EntityLink id={project.entity_id} className="truncate">{project.name}</EntityLink></>}
              </p>
            )}
          </header>

          <ReviewCard artifact={artifact} latest={latest} projectId={project.entity_id} />

          {earlier.length > 0 && (
            <section aria-label="Earlier reviews" className="flex flex-col gap-1.5">
              <SectionTitle count={earlier.length}>Earlier reviews</SectionTitle>
              <ul className="rounded-window border border-line bg-surface">
                {earlier.map((review) => <li key={review.entity_id} className="border-b border-line-soft px-3 py-2 last:border-b-0"><ReviewLine review={review} /></li>)}
              </ul>
            </section>
          )}

          <Links artifact={artifact} onEdit={() => setDialog('edit')} />

          <section aria-label="Comments" className="flex flex-col gap-2">
            <SectionTitle>Comments</SectionTitle>
            <Loading fallback={<SkeletonLines count={3} />}><Threads subjectId={artifact.entity_id} order="open-first" empty="No comments yet. Ask a question or leave feedback below." /></Loading>
          </section>
        </div>
      </div>
      {dialog === 'edit' && <EditDialog artifact={artifact} vocabulary={vocabulary} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog ids={[artifact.entity_id]} title={`Delete “${artifact.title || 'this artifact'}”?`} what="the artifact with its reviews and comments. What it links to is not deleted"
          onClose={() => setDialog(null)} onDeleted={() => { if (!embedded) void host.open(itemPath); }} />
      )}
    </AppRoot>
  );
}

/** The work item's ancestor that sits directly in the project. */
function useTopItem(item: WorkItemEntity | null, projectId: string): WorkItemEntity | null {
  const ancestors = item?.ancestor_ids ?? [];
  const topId = ancestors[ancestors.indexOf(projectId) + 1] ?? null;
  const top = useEntity(topId && topId !== item?.entity_id ? topId : undefined) as WorkItemEntity | null;
  return usable(top) ? top : null;
}

/** The latest review and what can be done about it. */
function ReviewCard({ artifact, latest, projectId }: { artifact: ArtifactEntity; latest: ReviewEntity | null; projectId: string }) {
  const { principalEntityId: me } = useAuth();
  const { act, attempt, busy } = useAct();
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<unknown>(null);
  const [overtaken, setOvertaken] = useState(false);
  const reviewer = usePersonName(latest?.reviewer, me);
  const open = !!latest && latest.decision === null;
  const mine = open && latest.reviewer === me;

  const decide = async (decision: 'approved' | 'changes_requested') => {
    if (!latest) return;
    setProblem(null);
    try {
      // The person asked decides with the strategy that needs only read access, so a viewer asked to review can.
      const decideAs = mine ? TracksStrategies.decideAsReviewer : TracksStrategies.decideReview;
      await attempt(decideAs(latest.entity_id, { decision, note: decision === 'changes_requested' ? (note ?? '').trim() : undefined, base_version: latest.version }));
      setNote(null); setOvertaken(false);
    } catch (error) {
      if (isConflict(error)) setOvertaken(true); else setProblem(error);
    }
  };

  return (
    <section aria-label="Review" className="flex flex-col gap-3 rounded-window border border-line bg-surface p-3.5 shadow-xs">
      {overtaken && (
        <Notice tone="warn">Someone else decided this review while you were looking. This is how it stands now{note ? '; your note is kept below' : ''}.</Notice>
      )}
      {!latest && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-surface-2 text-muted"><ArtifactIcon /></span>
          <p className="min-w-0 flex-1 basis-48 text-sm"><span className="font-semibold">Draft.</span> <span className="text-muted">Not sent for review yet.</span></p>
          <Button kind="primary" disabled={busy} onClick={() => setPicking(true)}><ReviewIcon />Request review</Button>
        </div>
      )}
      {open && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-warn/13 text-warn"><ClockIcon /></span>
            <div className="flex min-w-0 flex-1 basis-48 flex-col text-sm">
              <span className="font-semibold">{mine ? 'Waiting on your review' : `Waiting on ${reviewer}`}</span>
              <span className="flex flex-wrap items-center gap-1 text-xs text-muted">Requested by <Person id={latest.requested_by} me={me} /> <When at={latest.requested_at} /></span>
            </div>
            <Button kind="ghost" disabled={busy} onClick={() => setPicking(true)}>Change reviewer</Button>
          </div>
          {note === null ? (
            <div className="flex flex-wrap gap-2">
              <Button kind="primary" disabled={busy} onClick={() => void decide('approved')}><CheckIcon />Approve</Button>
              <Button disabled={busy} onClick={() => setNote('')}><UndoIcon />Request changes</Button>
              {!mine && <span className="self-center text-xs text-muted">The review asks {reviewer}; anyone who can edit the project can decide it.</span>}
            </div>
          ) : (
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); if (note.trim()) void decide('changes_requested'); }}>
              <Field label="What needs to change" htmlFor={`note-${artifact.entity_id}`} hint="The author sees this note on the artifact. It can’t be edited later.">
                <TextArea id={`note-${artifact.entity_id}`} autoFocus required minRows={3} value={note} onChange={(e) => setNote(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && note.trim()) { e.preventDefault(); void decide('changes_requested'); } }} />
              </Field>
              <div className="flex justify-end gap-2">
                <Button onClick={() => { setNote(null); setProblem(null); }}>Cancel</Button>
                <Button kind="primary" type="submit" disabled={busy || !note.trim()}>Request changes</Button>
              </div>
            </form>
          )}
        </>
      )}
      {latest && latest.decision !== null && (
        <>
          <ReviewLine review={latest} large />
          {note !== null && overtaken && (
            <div className="flex flex-col gap-1 rounded-control bg-surface-2 p-2.5">
              <span className="text-xs font-medium text-muted">Your unsent note</span>
              <p className="whitespace-pre-wrap text-sm">{note}</p>
              <Button size="sm" kind="ghost" className="self-start" onClick={() => { setNote(null); setOvertaken(false); }}>Discard</Button>
            </div>
          )}
          <div>
            <Button kind={latest.decision === 'changes_requested' ? 'primary' : 'secondary'} disabled={busy} onClick={() => setPicking(true)}>
              <ReviewIcon />{latest.decision === 'changes_requested' ? 'Request review again' : 'Request another review'}
            </Button>
          </div>
        </>
      )}
      <Problem>{problem ? errorText(problem) : null}</Problem>
      {picking && (
        <PersonPicker projectId={projectId} value={open ? latest.reviewer : (me ?? null)} title={open ? 'Change reviewer' : 'Who should review this?'}
          onClose={() => setPicking(false)}
          onPick={(person) => { if (person) { setOvertaken(false); void act(TracksStrategies.requestReview(artifact.entity_id, { reviewer: person })); } }} />
      )}
    </section>
  );
}

/** One decided (or withdrawn) review in a line: what was decided, by whom, when, and the note. */
function ReviewLine({ review, large = false }: { review: ReviewEntity; large?: boolean }) {
  const { principalEntityId: me } = useAuth();
  const approved = review.decision === 'approved';
  const label = review.decision === null ? 'Review requested, then replaced' : approved ? 'Approved' : 'Changes requested';
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {large && (
          <span className={`flex size-8 shrink-0 items-center justify-center rounded-control ${approved ? 'bg-good/13 text-good' : 'bg-surface-2 text-muted'}`}>
            {approved ? <CheckIcon /> : <UndoIcon />}
          </span>
        )}
        <span className={`text-sm font-semibold ${approved ? 'text-good' : ''}`}>{label}</span>
        <span className="flex flex-wrap items-center gap-1 text-xs text-muted">
          {review.decision !== null
            ? <>by <Person id={review.decided_by} me={me} /> <When at={review.decided_at} /></>
            : <>of <Person id={review.reviewer} me={me} /> <When at={review.requested_at} /></>}
        </span>
      </div>
      {review.note && <blockquote className="border-l-2 border-line pl-3"><Markdown>{review.note}</Markdown></blockquote>}
    </div>
  );
}

/** The artifact's links in order, as tabs when there are several, the selected one shown inline. */
function Links({ artifact, onEdit }: { artifact: ArtifactEntity; onEdit: () => void }) {
  const [state, update] = useViewState<{ link: number }>({ link: 0 });
  const links = artifact.links ?? [];
  const index = Math.min(Math.max(0, state.link), Math.max(0, links.length - 1));
  const names = new Map(useEntities(links.filter((link) => linkKind(link, artifact.entity_id) === 'entity')).map((entity) => [entity.entity_id, entity]));
  const label = (link: string, at: number): string => {
    if (linkKind(link, artifact.entity_id) === 'url') return prettyUrl(link);
    const entity = names.get(link);
    return (usable(entity) && entity.display_name) || `Link ${at + 1}`;
  };
  return (
    <section aria-label="Links" className="flex flex-col gap-2">
      <SectionTitle count={links.length > 1 ? links.length : undefined} action={<Button size="sm" kind="ghost" onClick={onEdit}><PencilIcon />Edit links</Button>}>
        {links.length === 1 ? 'Link' : 'Links'}
      </SectionTitle>
      {links.length === 0 && <p className="rounded-window border border-dashed border-line px-3 py-4 text-center text-sm text-muted">This artifact links to nothing yet.</p>}
      {links.length > 1 && (
        <Tabs label="Links" value={String(index)} onChange={(value) => void update({ link: Number(value) })} className="border-b border-line"
          tabs={links.map((link, at) => ({ value: String(at), label: label(link, at) }))} />
      )}
      {links[index] && <LinkPane key={links[index]} link={links[index]} here={artifact.entity_id} title={artifact.title} />}
    </section>
  );
}

/** Types whose view is as tall as what it shows, where every other type's fills the space it is given. */
const FLOWING = new Set(['stacks.Document']);

function LinkPane({ link, here, title }: { link: string; here: string; title: string }) {
  const kind = linkKind(link, here);
  const entity = useEntity(kind === 'entity' ? link : undefined);
  const card = 'flex flex-wrap items-center gap-3 rounded-window border border-line bg-surface p-3.5';
  if (kind === 'url') {
    return (
      <a href={link} target="_blank" rel="noreferrer noopener" className={`${card} outline-none hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent`}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent"><LinkIcon /></span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm font-semibold">{title || prettyUrl(link)}</span>
          <span className="truncate text-xs text-muted">{link}</span>
        </span>
        <span className="flex items-center gap-1 text-sm font-medium text-accent">Open in a new tab<ExternalIcon /></span>
      </a>
    );
  }
  if (kind === 'remote' || (entity && !usable(entity))) {
    return (
      <div className={card}>
        <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-surface-2 text-muted"><LinkIcon /></span>
        <span className="flex min-w-0 flex-1 basis-48 flex-col">
          <span className="truncate text-sm font-semibold">{title || 'Linked entity'}</span>
          <span className="text-xs text-muted">
            {kind === 'remote' ? 'This is on another deployment, so it can’t be shown here.' : entity?.forbidden ? 'This isn’t shared with you. Ask its owner for access.' : 'This was deleted, or it isn’t shared with you.'}
          </span>
        </span>
        <OpenLink to={entityPath(link)} className="flex items-center gap-1 text-sm font-medium text-accent hover:underline">Open its address<ExternalIcon /></OpenLink>
      </div>
    );
  }
  // A document reads as part of this page, at its own length. Any other entity's view is a page that fills the box it is given.
  const flows = usable(entity) && FLOWING.has(entity.entity_type_id ?? '');
  return (
    <div className={`flex flex-col overflow-hidden rounded-window border border-line bg-surface ${flows ? '' : 'h-[70vh] min-h-96'}`}>
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line-soft bg-surface-2/60 px-2.5 text-xs text-muted">
        <span className="min-w-0 flex-1 truncate">{usable(entity) ? entity.display_name : 'Loading'}</span>
        <OpenLink to={entityPath(link)} className="flex items-center gap-1 font-medium hover:text-fg hover:underline">Open<ExternalIcon /></OpenLink>
      </div>
      <div className={`tracks-embed min-h-0 flex-1 ${flows ? '' : 'overflow-auto'}`}>
        <Loading fallback={<div className="p-6"><SkeletonLines count={10} /></div>}><EntityView entityId={link} context={[here]} className={flows ? '' : 'h-full'} /></Loading>
      </div>
    </div>
  );
}

function EditDialog({ artifact, vocabulary, onClose }: { artifact: ArtifactEntity; vocabulary: Vocabulary; onClose: () => void }) {
  const [title, setTitle] = useState(artifact.title ?? '');
  const [type, setType] = useState(artifact.type);
  const [links, setLinks] = useState<string[]>(artifact.links ?? []);
  const [problem, setProblem] = useState<unknown>(null);
  const { attempt, busy } = useAct();
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setProblem(null);
    const changes = {
      title: title.trim() !== artifact.title ? title.trim() : undefined,
      type: type !== artifact.type ? type : undefined,
      links: links.join() !== (artifact.links ?? []).join() ? links : undefined,
    };
    if (Object.values(changes).every((value) => value === undefined)) { onClose(); return; }
    try {
      await attempt(TracksStrategies.updateArtifact(artifact.entity_id, changes));
      onClose();
    } catch (error) {
      setProblem(error);
    }
  };
  const options = vocabulary.artifactTypes.map((t) => ({ value: t.slug, label: t.name, icon: <ArtifactIcon /> }));
  return (
    <Modal title="Edit artifact" onClose={onClose}>
      <form onSubmit={save} className="flex flex-col gap-3">
        <Field label="Title" htmlFor="edit-artifact-title">
          <TextInput id="edit-artifact-title" autoFocus required maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label="Type">
          <Picker label="Artifact type" value={type} onChange={setType}
            options={vocabulary.artifactType(type) ? options : [...options, { value: type, label: `${type} (removed)`, icon: <ArtifactIcon /> }]} />
        </Field>
        <Field label="Links" hint="The first link shows first."><LinkList links={links} onChange={setLinks} /></Field>
        <Problem>{problem ? errorText(problem) : null}</Problem>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy || !title.trim() || links.length === 0}>Save</Button>
        </div>
      </form>
    </Modal>
  );
}

export const ArtifactView = defineView('tracks.artifact', ArtifactPage, {
  defaultFor: [ARTIFACT],
  label: 'Artifact',
  fallback: <div className="mx-auto flex max-w-4xl flex-col gap-4 p-8"><SkeletonCard lines={3} /><SkeletonLines count={10} /></div>,
});
