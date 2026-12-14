// A work item, laid out as trackers lay out an issue: what it is, what is inside and attached, and the talk about it.
import { useMemo, useRef, useState } from 'react';
import {
  EntityPicker, Loading, OpenLink, SkeletonCard, SkeletonLines, defineView, entityPath, findEntityId, useEditable, useEntities, useEntity,
  useEntityQuery, useHost, webPath,
} from '@graphcore/react-kernel';

import { Threads } from './Comments';
import {
  ArtifactTypeBadge, EntityLink, ItemLink, PeekContext, ReviewPill, StatusMark, TypeBadge, When, useAct, useProjectOf, useReviewStatuses,
  useVocabulary, type Vocabulary,
} from './data';
import { TracksStrategies } from './generated/strategies';
import { AssigneeButton, MoveDialog, NewItemRow, StatusPicker, typeOptions, useBoards, useProjectItems } from './items';
import {
  ARTIFACT, PROJECT, WORK_ITEM, humanize, inOrder, isHttpsUrl, linkKind, pathOf, plural, prettyUrl, usable, type ArtifactEntity,
  type ProjectEntity, type WorkItemEntity,
} from './model';
import { DeleteDialog, PageHeader, takesWithIt, useOpenElsewhere } from './parts';
import {
  AppRoot, ArtifactIcon, Button, DotsIcon, ExternalIcon, Field, IconButton, LinkIcon, Markdown, Menu, Modal, MoveIcon, Notice, PencilIcon,
  Picker, PlusIcon, Problem, SectionTitle, TextArea, TextInput, TrashIcon, Unavailable, XIcon, errorText, isConflict, useToast,
} from './ui';

function WorkItemPage({ entityId }: { entityId?: string | null }) {
  const item = useEntity(entityId, { suspend: true }) as WorkItemEntity | null;
  const project = useProjectOf(item);
  if (!usable(item) || !project) return <Unavailable what="work item" />;
  return <WorkItem item={item} project={project} />;
}

/** What can be done to an item from its menu, with the dialogs those open. */
function ItemMenu({ item, projectId, onDeleted }: { item: WorkItemEntity; projectId: string; onDeleted: () => void }) {
  const toast = useToast();
  const items = useProjectItems(projectId);
  const [dialog, setDialog] = useState<'move' | 'delete' | null>(null);
  const descendants = items.filter((i) => (i.ancestor_ids ?? []).includes(item.entity_id)).length;
  return (
    <>
      <Menu label="More for this item" icon={<DotsIcon />} items={[
        { label: 'Copy link', icon: <LinkIcon />, onSelect: () => void navigator.clipboard?.writeText(window.location.origin + webPath(entityPath(item.entity_id))).then(() => toast.say('Link copied')) },
        { label: 'Move', icon: <MoveIcon />, onSelect: () => setDialog('move') },
        { label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
      ]} />
      {dialog === 'move' && <MoveDialog items={[item]} projectId={projectId} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog ids={[item.entity_id]} title={`Delete “${item.title}”?`} what={takesWithIt(descendants)} onClose={() => setDialog(null)} onDeleted={onDeleted} />
      )}
    </>
  );
}

/**
 * Lets the page inside it show a work item over itself: a click on an item's link there opens the item in a
 * dialog, to read or change without leaving the page, with a button that opens it on its own.
 */
export function ItemPeeks({ children }: { children: React.ReactNode }) {
  const [itemId, setItemId] = useState<string | null>(null);
  return (
    <PeekContext.Provider value={setItemId}>
      {children}
      {itemId && <Peek key={itemId} itemId={itemId} onClose={() => setItemId(null)} />}
    </PeekContext.Provider>
  );
}

function Peek({ itemId, onClose }: { itemId: string; onClose: () => void }) {
  const item = useEntity(itemId) as WorkItemEntity | null;
  const { label, openElsewhere } = useOpenElsewhere();
  const gone = !!item && !usable(item);
  return (
    <Modal title={usable(item) ? item.title : 'Work item'} onClose={onClose} width="max-w-6xl" bodyClassName="h-[80vh] overflow-y-auto bg-canvas"
      actions={!gone && (
        <>
          <Button size="sm" onClick={() => { openElsewhere(entityPath(itemId)); onClose(); }}><ExternalIcon />{label}</Button>
          {usable(item) && <Loading fallback={null}><PeekMenu item={item} onDeleted={onClose} /></Loading>}
        </>
      )}>
      <Loading fallback={<div className="mx-auto grid max-w-6xl gap-6 p-8 lg:grid-cols-[minmax(0,1fr)_18rem]"><SkeletonCard lines={5} /><SkeletonCard lines={4} /></div>}>
        {gone ? <Unavailable what="work item" /> : <PeekBody itemId={itemId} />}
      </Loading>
    </Modal>
  );
}

function PeekMenu({ item, onDeleted }: { item: WorkItemEntity; onDeleted: () => void }) {
  const project = useProjectOf(item);
  return project ? <ItemMenu item={item} projectId={project.entity_id} onDeleted={onDeleted} /> : null;
}

function PeekBody({ itemId }: { itemId: string }) {
  const item = useEntity(itemId, { suspend: true }) as WorkItemEntity | null;
  const project = useProjectOf(item);
  if (!usable(item) || !project) return <Unavailable what="work item" />;
  return <ItemBody item={item} project={project} />;
}

function WorkItem({ item, project }: { item: WorkItemEntity; project: ProjectEntity }) {
  const projectId = project.entity_id;
  const items = useProjectItems(projectId);
  const host = useHost();
  const byId = useMemo(() => new Map(items.map((i) => [i.entity_id, i])), [items]);
  const path = pathOf(item, byId);
  const parentPath = entityPath(item.parent_id ?? projectId);

  return (
    <AppRoot className="flex h-full flex-col bg-canvas text-fg">
      <PageHeader back={{ to: parentPath, label: path.length ? `Back to ${path[path.length - 1].title}` : `Back to ${project.name}` }}
        title={
          <nav aria-label="Where this item is" className="flex min-w-0 items-center gap-1.5 text-sm text-muted">
            <OpenLink to={entityPath(projectId)} className="min-w-0 truncate hover:text-fg hover:underline">{project.name}</OpenLink>
            {path.map((ancestor) => (
              <span key={ancestor.entity_id} className="flex min-w-0 items-center gap-1.5 max-md:hidden">
                <span aria-hidden>/</span>
                <OpenLink to={entityPath(ancestor.entity_id)} className="truncate hover:text-fg hover:underline" title={ancestor.title}>{ancestor.title}</OpenLink>
              </span>
            ))}
          </nav>
        }>
        <ItemMenu item={item} projectId={projectId} onDeleted={() => void host.open(parentPath)} />
      </PageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto"><ItemBody item={item} project={project} /></div>
    </AppRoot>
  );
}

/** Everything about one work item below its page's bar: on its own page, and in the dialog a project opens it in. */
function ItemBody({ item, project }: { item: WorkItemEntity; project: ProjectEntity }) {
  const projectId = project.entity_id;
  const vocabulary = useVocabulary(projectId);
  const items = useProjectItems(projectId);
  const children = inOrder(items.filter((i) => i.parent_id === item.entity_id));
  // Narrow: title, details, then the rest. Wide: details in a column on the right.
  return (
        <div className="mx-auto grid w-full max-w-6xl grid-cols-1 items-start gap-5 px-3 py-5 sm:px-5 lg:grid-cols-[minmax(0,1fr)_18rem] lg:gap-x-8">
          <div className="flex min-w-0 flex-col gap-2">
            <div className="flex items-center gap-2"><TypeBadge slug={item.type} vocabulary={vocabulary} /><span className="text-xs text-muted">Opened <When at={item.opened_at} /></span></div>
            <Title item={item} />
          </div>
          <aside aria-label="Details" className="flex min-w-0 flex-col gap-3 rounded-window border border-line bg-surface p-3 lg:col-start-2 lg:row-span-2 lg:row-start-1">
            <SidePanel item={item} project={project} vocabulary={vocabulary} />
          </aside>
          <main className="flex min-w-0 flex-col gap-6 lg:col-start-1">
            <Description item={item} />
            <section aria-label="Child items" className="flex flex-col gap-1.5">
              <ChildItems item={item} items={children} vocabulary={vocabulary} projectId={projectId} />
            </section>
            <section aria-label="Artifacts" className="flex flex-col gap-1.5">
              <Loading fallback={<SkeletonLines count={2} />}><Artifacts item={item} vocabulary={vocabulary} /></Loading>
            </section>
            <section aria-label="Activity" className="flex flex-col gap-2">
              <SectionTitle>Activity</SectionTitle>
              <Loading fallback={<SkeletonLines count={3} />}><Threads subjectId={item.entity_id} empty="No comments yet. Start the conversation below." /></Loading>
            </section>
          </main>
        </div>
  );
}

/** The title: click it, or press Enter on it, to rename; Enter saves, Escape puts it back. */
function Title({ item }: { item: WorkItemEntity }) {
  const [draft, setDraft] = useState<string | null>(null);
  const { act } = useAct();
  const save = async () => {
    const title = (draft ?? '').trim();
    if (!title || title === item.title) { setDraft(null); return; }
    if (await act(TracksStrategies.updateWorkItem(item.entity_id, { title }))) setDraft(null);
  };
  if (draft === null) {
    return (
      <h1 className="group/title flex items-start gap-1 text-xl font-bold leading-snug tracking-tight text-balance">
        <span className="min-w-0 break-words">{item.title}</span>
        <IconButton label="Rename" onClick={() => setDraft(item.title)} className="mt-0.5 opacity-60 group-hover/title:opacity-100 touch:opacity-100"><PencilIcon /></IconButton>
      </h1>
    );
  }
  return (
    <TextInput autoFocus aria-label="Title" value={draft} maxLength={255} onChange={(e) => setDraft(e.target.value)} onBlur={save}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); setDraft(null); } }}
      className="h-9 w-full text-lg font-semibold" />
  );
}

/**
 * The description: a draft over the live item. Only a change to the description itself, made while the draft is
 * open, is a conflict: it shows beside the unsaved text. A change to any other field (a status, an assignee) is
 * not, since saving a description sets nothing else. A save is made against the version on screen, so a change
 * that has not arrived yet is still refused rather than overwritten.
 */
function Description({ item }: { item: WorkItemEntity }) {
  const { value, edit, reset, editing } = useEditable(item, (it) => ({ description: ((it as WorkItemEntity).description ?? '') }));
  const { attempt, busy } = useAct();
  const [open, setOpen] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [problem, setProblem] = useState<unknown>(null);
  const writing = open || editing;
  const theirs = item.description ?? '';
  // The saved text the draft started from: it follows the item until the first keystroke, then holds.
  const started = useRef(theirs);
  if (!editing) started.current = theirs;
  const changedUnderneath = theirs !== started.current;
  const differs = (conflict || changedUnderneath) && theirs !== value.description;
  const save = async () => {
    setProblem(null);
    try {
      await attempt(TracksStrategies.updateWorkItem(item.entity_id, { description: value.description, base_version: item.version }));
      reset(); setOpen(false); setConflict(false);
    } catch (error) {
      if (isConflict(error)) setConflict(true); else setProblem(error);
    }
  };
  const discard = () => { reset(); setOpen(false); setConflict(false); setProblem(null); };

  return (
    <section aria-label="Description" className="flex flex-col gap-1.5">
      <SectionTitle action={!writing && <Button size="sm" kind="ghost" onClick={() => setOpen(true)}><PencilIcon />Edit</Button>}>Description</SectionTitle>
      {!writing ? (
        item.description
          ? <div className="rounded-window border border-line bg-surface p-3"><Markdown>{item.description}</Markdown></div>
          : (
            <button type="button" onClick={() => setOpen(true)}
              className="rounded-window border border-dashed border-line px-3 py-4 text-left text-sm text-muted outline-none hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent">
              Add a description: what this is, why it matters, and how you’ll know it’s done.
            </button>
          )
      ) : (
        <div className="flex flex-col gap-2">
          {differs && (
            <Notice tone="warn">Someone changed this description while you were writing. Yours is kept below; theirs is beside it.</Notice>
          )}
          {conflict && !differs && (
            <Notice tone="warn">This item changed as you saved. Your text is kept; save again.</Notice>
          )}
          <div className={`grid gap-3 ${differs ? 'md:grid-cols-2' : ''}`}>
            <TextArea aria-label="Description" autoFocus value={value.description} minRows={6} maxRows={24} placeholder="Markdown works."
              onChange={(e) => edit({ description: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); }
                if (e.key === 'Escape' && value.description === theirs) { e.preventDefault(); discard(); }
              }} />
            {differs && (
              <div aria-label="The newer description" className="flex flex-col gap-1.5 rounded-control border border-line bg-surface-2/50 p-2.5">
                <span className="text-xs font-medium text-muted">Now saved</span>
                <Markdown>{theirs || '*Empty*'}</Markdown>
              </div>
            )}
          </div>
          <Problem>{problem ? errorText(problem) : null}</Problem>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="mr-auto text-xs text-muted">Markdown works. Ctrl+Enter to save.</span>
            <Button onClick={discard}>{differs ? 'Use theirs' : 'Cancel'}</Button>
            <Button kind="primary" disabled={busy} onClick={() => void save()}>{differs ? 'Save mine over it' : 'Save'}</Button>
          </div>
        </div>
      )}
    </section>
  );
}

function ChildItems({ item, items, vocabulary, projectId }: { item: WorkItemEntity; items: WorkItemEntity[]; vocabulary: Vocabulary; projectId: string }) {
  const [adding, setAdding] = useState(false);
  const done = items.filter((child) => child.status === 'completed').length;
  return (
    <>
      <SectionTitle count={items.length || undefined} action={<Button size="sm" kind="ghost" onClick={() => setAdding(true)}><PlusIcon />Add</Button>}>
        Child items{items.length > 0 && <span className="ml-2 font-normal normal-case tracking-normal">{done} of {items.length} completed</span>}
      </SectionTitle>
      {(items.length > 0 || adding) && (
        <ul className="rounded-window border border-line bg-surface">
          {items.map((child) => (
            <li key={child.entity_id} className="flex min-h-9 items-center gap-2 border-b border-line-soft px-2.5 py-1 text-sm last:border-b-0">
              <TypeBadge slug={child.type} vocabulary={vocabulary} compact />
              <ItemLink id={child.entity_id} className={`min-w-0 flex-1 truncate rounded-control outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${child.status === 'completed' ? 'text-muted line-through decoration-line' : ''}`}>{child.title}</ItemLink>
              <div className="w-36 shrink-0 max-sm:hidden [&_button]:h-6.5 [&_button]:border-transparent [&_button]:bg-transparent"><StatusPicker item={child} vocabulary={vocabulary} /></div>
              <span className="sm:hidden"><StatusMark slug={child.status} /></span>
              <AssigneeButton item={child} projectId={projectId} />
            </li>
          ))}
          {adding && <li className="p-1.5"><NewItemRow parentId={item.entity_id} parentType={item.type} vocabulary={vocabulary} onClose={() => setAdding(false)} /></li>}
        </ul>
      )}
      {items.length === 0 && !adding && <p className="text-sm text-muted">Break this down into smaller items when it helps.</p>}
    </>
  );
}

function Artifacts({ item, vocabulary }: { item: WorkItemEntity; vocabulary: Vocabulary }) {
  const { ids } = useEntityQuery({ typeIds: [ARTIFACT], parentId: item.entity_id, all: true, suspend: true });
  const artifacts = inOrder(useEntities(ids).filter(usable) as ArtifactEntity[]).filter((artifact) => artifact.parent_id === item.entity_id);
  const statusOf = useReviewStatuses(artifacts);
  const [attaching, setAttaching] = useState(false);
  return (
    <>
      <SectionTitle count={artifacts.length || undefined} action={<Button size="sm" kind="ghost" onClick={() => setAttaching(true)}><PlusIcon />Attach</Button>}>Artifacts</SectionTitle>
      {artifacts.length > 0 ? (
        <ul className="rounded-window border border-line bg-surface">
          {artifacts.map((artifact) => (
            <li key={artifact.entity_id} className="flex min-h-9 flex-wrap items-center gap-2 border-b border-line-soft px-2.5 py-1.5 text-sm last:border-b-0">
              <ArtifactTypeBadge slug={artifact.type} vocabulary={vocabulary} />
              <EntityLink id={artifact.entity_id} className="min-w-0 flex-1 basis-32 truncate font-medium">{artifact.title || 'Untitled artifact'}</EntityLink>
              <span className="text-xs text-muted">{plural(artifact.links.length, 'link')}</span>
              <ReviewPill status={statusOf.get(artifact.entity_id) ?? 'draft'} latestReview={artifact.latest_review} />
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-muted">Attach the document, design or pull request this item produces, then send it for review.</p>}
      {attaching && <AttachDialog itemId={item.entity_id} vocabulary={vocabulary} onClose={() => setAttaching(false)} />}
    </>
  );
}

/** Turns what was pasted into a link an artifact can hold: an entity of this deployment, or an https URL. */
/** The entity a pasted identifier or address in the web app points at: `gc://…`, `/e/…`, or a full address of this app. */
export function entityIn(text: string): string | null {
  const pasted = text.trim();
  const found = findEntityId(pasted);
  if (found) return found;
  const at = /\/e\/([0-9a-z]{10})\/([0-9a-z]{12})(?![0-9A-Za-z])/.exec(pasted);
  const here = pasted.startsWith('/') || (typeof window !== 'undefined' && pasted.startsWith(window.location.origin));
  return at && here ? `gc://${at[1]}/${at[2]}` : null;
}

export function linkFrom(text: string): string | null {
  const pasted = text.trim();
  if (!pasted) return null;
  return entityIn(pasted) ?? (isHttpsUrl(pasted) ? pasted : null);
}

/** A list of links being put together: paste a URL or a link to something in this deployment. */
export function LinkList({ links, onChange }: { links: string[]; onChange: (links: string[]) => void }) {
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const add = () => {
    const link = linkFrom(text);
    if (!link) { setBad(true); return; }
    if (!links.includes(link)) onChange([...links, link]);
    setText(''); setBad(false);
  };
  return (
    <div className="flex flex-col gap-1.5">
      {links.length > 0 && (
        <ul className="flex flex-col gap-1">
          {links.map((link) => (
            <li key={link} className="flex h-8 items-center gap-2 rounded-control border border-line pl-2.5 pr-1 text-sm">
              <LinkIcon /><LinkLabel link={link} />
              <IconButton label="Remove this link" onClick={() => onChange(links.filter((l) => l !== link))} className="size-6.5"><XIcon /></IconButton>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-1.5">
        <TextInput aria-label="Link to add" placeholder="Paste an https:// URL, or a link to a document here" value={text} className="flex-1"
          aria-invalid={bad || undefined} onChange={(e) => { setText(e.target.value); setBad(false); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }} />
        <Button onClick={add} disabled={!text.trim()}>Add link</Button>
      </div>
      {bad && <p role="alert" className="text-xs text-bad">That isn’t an https:// URL or a link to something in this deployment.</p>}
    </div>
  );
}

function LinkLabel({ link }: { link: string }) {
  const kind = linkKind(link, link);
  const entity = useEntity(kind === 'url' ? undefined : link);
  const text = kind === 'url' ? prettyUrl(link) : usable(entity) ? (entity.display_name || 'Untitled') : link;
  return <span className="min-w-0 flex-1 truncate" title={link}>{text}</span>;
}

function AttachDialog({ itemId, vocabulary, onClose }: { itemId: string; vocabulary: Vocabulary; onClose: () => void }) {
  const [chosen, setType] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [links, setLinks] = useState<string[]>([]);
  // Until a type is picked, a pull request link suggests the pull request type.
  const looksLikePr = /\/(pull|pulls|merge_requests)\/\d+/.test(links[0] ?? '') && vocabulary.artifactTypes.some((t) => t.slug === 'pr');
  const type = chosen ?? (looksLikePr ? 'pr' : vocabulary.artifactTypes[0]?.slug ?? '');
  // An empty title takes the first link's name, which only a readable entity here has.
  const first = useEntity(links[0] && linkKind(links[0], itemId) === 'entity' ? links[0] : undefined);
  const needsTitle = links.length > 0 && !(usable(first) && first.display_name);
  const [problem, setProblem] = useState<unknown>(null);
  const { attempt, busy } = useAct();
  const host = useHost();
  const attach = async (event: React.FormEvent) => {
    event.preventDefault();
    setProblem(null);
    try {
      const created = await attempt<{ artifact_id: string }>(TracksStrategies.attachArtifact(itemId, { type, links, title: title.trim() || undefined }));
      onClose();
      if (created.artifact_id && host.select) void host.select(entityPath(created.artifact_id));
    } catch (error) {
      setProblem(error);
    }
  };
  return (
    <Modal title="Attach an artifact" onClose={onClose}>
      <form onSubmit={attach} className="flex flex-col gap-3">
        <Field label="Type">
          <Picker label="Artifact type" value={type} onChange={setType}
            options={vocabulary.artifactTypes.map((t) => ({ value: t.slug, label: t.name, icon: <ArtifactIcon /> }))} />
        </Field>
        <Field label="Links" hint="What reviewers read: a document or diagram here, or a URL such as a pull request. The first link shows first.">
          <LinkList links={links} onChange={setLinks} />
        </Field>
        <Field label="Title" htmlFor="artifact-title"
          hint={needsTitle ? 'Required: the first link is a URL, or something here you can’t open, so it has no name to take.'
            : 'Optional. Left empty, it takes the name of the first linked document.'}>
          <TextInput id="artifact-title" value={title} maxLength={255} required={needsTitle} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Problem>{problem ? errorText(problem) : null}</Problem>
        <div className="flex justify-end gap-2 pt-1">
          <Button onClick={onClose}>Cancel</Button>
          <Button kind="primary" type="submit" disabled={busy || !type || links.length === 0 || (needsTitle && !title.trim())}>Attach</Button>
        </div>
      </form>
    </Modal>
  );
}

function SidePanel({ item, project, vocabulary }: { item: WorkItemEntity; project: ProjectEntity; vocabulary: Vocabulary }) {
  const { act } = useAct();
  const boards = useBoards(project.entity_id);
  const type = vocabulary.type(item.type);
  const offBoards = boards.length > 0 && !boards.some((board) => board.statuses.includes(item.status) && (!board.types.length || board.types.includes(item.type)));
  return (
    <>
      <Field label="Status">
        <StatusPicker item={item} vocabulary={vocabulary} />
        {offBoards && <p className="text-xs text-warn">No board in this project shows this status for this type, so the item is on none of them.</p>}
        {!vocabulary.status(item.status) && <p className="text-xs text-warn">This status was removed from the project. Choose another.</p>}
      </Field>
      <Field label="Type">
        <Picker label={`Type of ${item.title}`} value={item.type} options={typeOptions(vocabulary, item.type)}
          onChange={(slug) => { if (slug !== item.type) void act(TracksStrategies.updateWorkItem(item.entity_id, { type: slug })); }} />
        {!type && <p className="text-xs text-warn">The type “{humanize(item.type)}” was removed from the project. Choose another.</p>}
      </Field>
      <Field label="Assignee"><AssigneeButton item={item} projectId={project.entity_id} showName /></Field>
      {(type?.custom_fields ?? []).map((field) => (
        <CustomFieldInput key={field.name} item={item} name={field.name} label={field.label} />
      ))}
      <References item={item} />
    </>
  );
}

function CustomFieldInput({ item, name, label }: { item: WorkItemEntity; name: string; label: string }) {
  const saved = String((item.fields ?? {})[name] ?? '');
  const [value, setValue] = useState<string | null>(null);
  const { act } = useAct();
  const save = async () => {
    if (value === null || value === saved) { setValue(null); return; }
    await act(TracksStrategies.updateWorkItem(item.entity_id, { fields: { ...(item.fields ?? {}), [name]: value } }));
    setValue(null);
  };
  const id = `field-${name}`;
  return (
    <Field label={label} htmlFor={id}>
      <TextInput id={id} value={value ?? saved} placeholder="Empty" onChange={(e) => setValue(e.target.value)} onBlur={save}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.stopPropagation(); setValue(null); } }} />
    </Field>
  );
}

/** What the item refers to, in order: each opens where its host decides, or says why it can’t be shown. */
function References({ item }: { item: WorkItemEntity }) {
  const refs = item.refs ?? [];
  const local = refs.filter((ref) => linkKind(ref, item.entity_id) === 'entity');
  const loaded = new Map(useEntities(local).map((entity) => [entity.entity_id, entity]));
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const { act } = useAct();
  const add = async (id: string | null) => {
    if (!id) { setBad(true); return; }
    if (refs.includes(id) || await act(TracksStrategies.updateWorkItem(item.entity_id, { refs: [...refs, id] }))) { setText(''); setBad(false); setAdding(false); }
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center">
        <span className="flex-1 text-xs font-medium text-muted">References</span>
        <IconButton label="Add a reference" onClick={() => setAdding(!adding)} className="size-6.5"><PlusIcon /></IconButton>
      </div>
      {refs.length === 0 && !adding && <p className="text-xs text-muted">Nothing referenced.</p>}
      <ul className="flex flex-col gap-0.5">
        {refs.map((ref) => {
          const entity = loaded.get(ref);
          const remote = linkKind(ref, item.entity_id) === 'remote';
          const ok = usable(entity);
          return (
            <li key={ref} className="flex min-h-7 items-center gap-1.5 text-sm">
              {ok ? (
                <EntityLink id={ref} className="min-w-0 flex-1 truncate" title={kindOf(entity.entity_type_id)}>
                  <span className="text-xs text-muted">{kindOf(entity.entity_type_id)} </span>{entity.display_name || 'Untitled'}
                </EntityLink>
              ) : (
                <span className="flex min-w-0 flex-1 flex-col">
                  <code className="truncate font-mono text-xs">{ref}</code>
                  <span className="text-xs text-muted">{remote ? 'On another deployment' : loaded.get(ref)?.forbidden ? 'Not shared with you' : 'Deleted, or not shared with you'}</span>
                </span>
              )}
              {remote && <OpenLink to={entityPath(ref)} aria-label="Open the reference" className="text-muted hover:text-fg"><ExternalIcon /></OpenLink>}
              <IconButton label="Remove this reference" onClick={() => void act(TracksStrategies.updateWorkItem(item.entity_id, { refs: refs.filter((r) => r !== ref) }))}
                className="size-6.5"><XIcon /></IconButton>
            </li>
          );
        })}
      </ul>
      {adding && (
        <div className="flex flex-col gap-1.5 rounded-control border border-line p-2">
          <EntityPicker typeIds={[WORK_ITEM, ARTIFACT, PROJECT]} exclude={[item.entity_id, ...refs]} onPick={(entity) => void add(entity.entity_id)}
            placeholder="Search items and artifacts" autoFocus />
          <div className="flex gap-1.5">
            <TextInput aria-label="Paste a link or identifier" placeholder="Or paste a link" value={text} className="flex-1" aria-invalid={bad || undefined}
              onChange={(e) => { setText(e.target.value); setBad(false); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void add(entityIn(text)); } if (e.key === 'Escape') { e.stopPropagation(); setAdding(false); } }} />
            <Button onClick={() => void add(entityIn(text))} disabled={!text.trim()}>Add</Button>
          </div>
          {bad && <p role="alert" className="text-xs text-bad">That isn’t a link to something in a deployment.</p>}
        </div>
      )}
    </div>
  );
}

/** An entity type as a word: `stacks.Document` reads "Document". */
const kindOf = (typeId: string | undefined): string => (typeId ?? '').split('.').pop()?.replace(/([a-z])([A-Z])/g, '$1 $2') ?? '';

export const WorkItemView = defineView('tracks.work_item', WorkItemPage, {
  defaultFor: [WORK_ITEM],
  label: 'Work item',
  fallback: <div className="mx-auto max-w-4xl p-8"><SkeletonCard lines={6} /></div>,
});
