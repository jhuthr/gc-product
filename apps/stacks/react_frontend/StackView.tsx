import { createContext, memo, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  EntityView, Loading, SkeletonLines, SkeletonList, UserMenu, defineView, entityPath, useEntities, useEntity, useEntityQuery,
  useViewState,
} from '@graphcore/react-kernel';

import { CopyStatus, copyIdItem, useCopy } from './copy';
import { DeleteDialog } from './Delete';
import { DocumentPane } from './DocumentView';
import { MoveDialog, moveRequest } from './Move';
import { StacksStrategies } from './generated/strategies';
import { ShareDialog } from './Share';
import { LIMITS, PanelIcon, ROOMY_READING, ResizeHandle, panelKeyLabel, shownWidth, useLayout, usePanelKey, useWidth } from './layout';
import {
  BackIcon, Button, ChevronIcon, ContentsIcon, DIAGRAM, DOCUMENT, DiagramIcon, DocIcon, DotsIcon, ExternalIcon, FOLDER, FolderIcon, IconButton, Menu,
  MoveIcon, PlusIcon, Problem, STACK, ShareIcon, TextInput, TrashIcon, XIcon, byName, errorText, kernel, nameOf,
  useOpenElsewhere, useStrategy, type FolderEntity, type StackEntity,
  LABEL, TOUCH,
} from './shared';

type Kind = 'folder' | 'document';
interface Creating { inside: string; kind: Kind }

interface TreeState {
  expanded: string[];
  selected: string | null;
  creating: Creating | null;
}
interface TreeActions {
  toggle: (id: string) => void;
  select: (id: string | null) => void;
  create: (creating: Creating | null) => void;
}
// Two contexts: the actions never change, so a row that only acts does not re-render when the selection moves.
const StateContext = createContext<TreeState | null>(null);
const ActionsContext = createContext<TreeActions | null>(null);
const useTreeState = () => useContext(StateContext)!;
const useTreeActions = () => useContext(ActionsContext)!;

type Watch = (element: Element, seen: () => void) => () => void;
/** Tells a row when it comes near the visible part of the tree; null where the browser cannot tell, and every row renders. */
const WatchContext = createContext<Watch | null>(null);

/** One observer for the tree's rows, made on first use, rooted at the tree's scroll box. */
function watcher(scroller: () => Element | null): Watch | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  let observer: IntersectionObserver | null = null;
  const waiting = new Map<Element, () => void>();
  return (element, seen) => {
    observer ??= new IntersectionObserver((entries) => entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      waiting.get(entry.target)?.();
      waiting.delete(entry.target);
      observer!.unobserve(entry.target);
    }), { root: scroller(), rootMargin: '600px 0px' });
    waiting.set(element, seen);
    observer.observe(element);
    return () => {
      waiting.delete(element);
      observer?.unobserve(element);
    };
  };
}

const SHOWS = 'shows';
const ID_SEGMENTS = /^([0-9a-hjkmnp-tv-z]{10})\/([0-9a-hjkmnp-tv-z]{12})$/;

/** The entity a page's `shows` parameter names (`?shows=<backend id>/<local id>`), or null. */
export function shownIn(search: URLSearchParams): string | null {
  const match = ID_SEGMENTS.exec(search.get(SHOWS) ?? '');
  return match ? `gc://${match[1]}/${match[2]}` : null;
}

/**
 * Keeps the selected document in the page's address, as `?shows=`, so a workspace window names it and
 * the address opens it again. A new address selects what it names; a new selection replaces the address.
 */
function useSelectedInAddress(selected: string | null, select: (id: string) => void) {
  const [search, setSearch] = useSearchParams();
  const asked = shownIn(search);
  const seen = useRef<string | null | undefined>(undefined);
  const choose = useRef(select);
  choose.current = select;
  useEffect(() => {
    const before = seen.current;
    seen.current = asked;
    if (asked && asked !== before && asked !== selected) {
      choose.current(asked);
      return;
    }
    if (asked === selected) return;
    setSearch((now) => {
      const next = new URLSearchParams(now);
      if (selected) next.set(SHOWS, selected.replace(/^gc:\/\//, ''));
      else next.delete(SHOWS);
      return next;
    }, { replace: true });
  }, [asked, selected, setSearch]);
}

/** A stack or a folder: its tree on the left, the selected document filling the rest. */
function Collection({ entityId }: { entityId?: string | null }) {
  const root = useEntity(entityId, { suspend: true }) as StackEntity | FolderEntity | null;
  const [state, update] = useViewState<{ expanded: string[]; selected: string | null }>({ expanded: [], selected: null });
  useSelectedInAddress(state.selected, (selected) => void update({ selected }));
  const [creating, setCreating] = useState<Creating | null>(null);
  // Narrower than 768px (the view's own width, so a small workspace window counts) one pane shows at a time:
  // the tree until something is chosen, then the reader, with the tree in a drawer.
  const box = useRef<HTMLDivElement>(null);
  const boxWidth = useWidth(box);
  const narrow = boxWidth > 0 ? boxWidth < 768 : typeof window !== 'undefined' && window.innerWidth < 768;
  const [drawer, setDrawer] = useState(false);
  const [layout, setLayout] = useLayout();
  const contentsWidth = shownWidth('contents', layout.contents.width, boxWidth || 1280);
  // In a window too small for the tree and a readable document, the tree hides on its own; brought back by
  // hand, it stays for this visit without changing the stored layout.
  const fits = !boxWidth || boxWidth - contentsWidth >= ROOMY_READING;
  const [forced, setForced] = useState(false);
  const contentsOpen = layout.contents.open && (fits || forced);
  const showContents = () => { setForced(true); setLayout({ contents: { open: true } }); };
  const hideContents = () => { setForced(false); setLayout({ contents: { open: false } }); };
  usePanelKey('contents', () => (narrow ? setDrawer((open) => !open) : contentsOpen ? hideContents() : showContents()));
  const latest = useRef({ state, update, rootId: entityId });
  latest.current = { state, update, rootId: entityId };
  const actions = useMemo<TreeActions>(() => ({
    toggle: (id) => {
      const { state: now, update: save } = latest.current;
      void save({ expanded: now.expanded.includes(id) ? now.expanded.filter((x) => x !== id) : [...now.expanded, id] });
    },
    select: (selected) => {
      setDrawer(false);
      void latest.current.update({ selected });
    },
    create: (next) => {
      const { state: now, update: save, rootId } = latest.current;
      setCreating(next);
      if (next && next.inside !== rootId && !now.expanded.includes(next.inside)) {
        void save({ expanded: [...now.expanded, next.inside] });
      }
    },
  }), []);
  const tree = useMemo<TreeState>(
    () => ({ expanded: state.expanded, selected: state.selected, creating }),
    [state.expanded, state.selected, creating],
  );
  const scroller = useRef<HTMLDivElement>(null);
  const [watch] = useState(() => watcher(() => scroller.current));
  const reading = state.selected !== null;
  if (!root || root.deleted || root.forbidden) {
    return <p className="stacks-app p-6 text-sm text-muted">This stack was deleted, or it isn’t shared with you.</p>;
  }

  return (
    <ActionsContext.Provider value={actions}>
    <StateContext.Provider value={tree}>
    <WatchContext.Provider value={watch}>
      <div ref={box} className={`stacks-app flex h-full bg-canvas text-fg ${narrow ? 'flex-col' : 'flex-row'}`}>
        {narrow && reading && drawer && <div aria-hidden className="gc-overlay-scrim z-40" onClick={() => setDrawer(false)} />}
        {!narrow && !contentsOpen && (
          <div className="flex w-10 shrink-0 flex-col items-center border-r border-line bg-surface py-2.5">
            <IconButton label={`Show contents (${panelKeyLabel('contents')})`} aria-expanded={false}
              onClick={showContents}><PanelIcon side="left" /></IconButton>
          </div>
        )}
        <aside aria-label="Stack contents" style={!narrow && contentsOpen ? { width: contentsWidth } : undefined} className={!narrow
          ? (contentsOpen ? 'relative flex shrink-0 flex-col border-r border-line bg-surface' : 'hidden')
          : !reading ? 'flex min-h-0 flex-1 flex-col bg-surface pt-safe' : drawer ? 'gc-drawer z-50' : 'hidden'}>
          {!narrow && contentsOpen && (
            <ResizeHandle side="left" label="Resize contents" width={contentsWidth} min={LIMITS.contents.min}
              max={shownWidth('contents', LIMITS.contents.max, boxWidth || 1280)}
              onResize={(width, done) => setLayout({ contents: { width } }, { persist: done })} />
          )}
          <SidebarHeading root={root} onDismiss={narrow && reading ? () => setDrawer(false) : undefined}
            onCollapse={!narrow ? hideContents : undefined} />
          <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            <DropTarget into={root.entity_id} className="min-h-full">
              <Loading fallback={<SkeletonList rows={5} />}>
                <Level parentId={root.entity_id} depth={0} />
              </Loading>
            </DropTarget>
          </div>
          {!narrow && <div className="border-t border-line px-3 py-2"><UserMenu placement="above" /></div>}
        </aside>
        <main className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${narrow && !reading ? 'hidden' : ''}`}>
          {narrow && reading && (
            <div className="sticky top-0 z-10 flex items-center gap-1 border-b border-line bg-surface px-2 pb-1 pt-safe-or-1">
              <IconButton label="Show contents" aria-expanded={drawer} onClick={() => setDrawer(true)}><ContentsIcon /></IconButton>
              <button type="button" onClick={() => setDrawer(true)} className="min-h-tap min-w-0 flex-1 truncate rounded-control px-1 text-left text-sm font-semibold tracking-tight">
                {nameOf(root)}
              </button>
              <IconButton label="Close document" onClick={() => actions.select(null)}><XIcon /></IconButton>
            </div>
          )}
          <Loading fallback={<div className="p-8"><SkeletonLines count={10} /></div>}>
            <Reader root={root} />
          </Loading>
        </main>
      </div>
    </WatchContext.Provider>
    </StateContext.Provider>
    </ActionsContext.Provider>
  );
}

function SidebarHeading({ root, onDismiss, onCollapse }: { root: StackEntity | FolderEntity; onDismiss?: () => void; onCollapse?: () => void }) {
  const isStack = root.entity_type_id === STACK;
  const navigate = useNavigate();
  const { create } = useTreeActions();
  const [name, setName] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const { state: copied, copy } = useCopy();
  const { run, error } = useStrategy();
  const save = async () => {
    if (name === null) return;
    const next = name.trim();
    setName(null);
    if (!next || next === nameOf(root)) return;
    await run(isStack ? StacksStrategies.updateStack(root.entity_id, { name: next }) : StacksStrategies.renameFolder(root.entity_id, { name: next }));
  };
  return (
    <div className="flex flex-col gap-1 border-b border-line px-2 py-2.5">
      <div className="flex items-center gap-1">
        <IconButton label={isStack ? 'Back to all stacks' : 'Up one level'}
          onClick={() => navigate(isStack || !root.parent_id ? '/stacks' : entityPath(root.parent_id))}>
          <BackIcon />
        </IconButton>
        {name === null ? (
          <button type="button" onClick={() => setName(nameOf(root))} title="Rename"
            className="min-w-0 flex-1 truncate rounded-control px-1.5 py-1 text-left text-[15px] font-semibold tracking-tight hover:bg-surface-2">
            {nameOf(root)}
          </button>
        ) : (
          <TextInput autoFocus aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} className="flex-1"
            onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setName(null); }} />
        )}
        {isStack && <IconButton label="Share this stack" onClick={() => setSharing(true)}><ShareIcon /></IconButton>}
        <Menu label="New" icon={<PlusIcon />} items={[
          { label: 'New document', icon: <DocIcon />, onSelect: () => create({ inside: root.entity_id, kind: 'document' }) },
          { label: 'New folder', icon: <FolderIcon />, onSelect: () => create({ inside: root.entity_id, kind: 'folder' }) },
        ]} />
        <span className="relative">
          <Menu label={`More for ${nameOf(root)}`} icon={<DotsIcon />} items={[copyIdItem(copy, root.entity_id, root.entity_type_id)]} />
          <CopyStatus state={copied} className="top-full right-0 mt-1" />
        </span>
        {onDismiss && <IconButton label="Hide contents" onClick={onDismiss}><XIcon /></IconButton>}
        {onCollapse && <IconButton label={`Hide contents (${panelKeyLabel('contents')})`} aria-expanded onClick={onCollapse}><PanelIcon side="left" /></IconButton>}
      </div>
      {isStack && <Description stack={root as StackEntity} />}
      <Problem>{error && errorText(error)}</Problem>
      {sharing && <ShareDialog entityId={root.entity_id} name={nameOf(root)} onClose={() => setSharing(false)} />}
    </div>
  );
}

/** A stack's description under its name: click it to edit, Enter or leaving the box saves. */
function Description({ stack }: { stack: StackEntity }) {
  const [draft, setDraft] = useState<string | null>(null);
  const { run, error } = useStrategy();
  const save = async () => {
    if (draft === null) return;
    const next = draft.trim();
    setDraft(null);
    if (next !== (stack.description ?? '')) await run(StacksStrategies.updateStack(stack.entity_id, { description: next }));
  };
  if (draft !== null) {
    return (
      <div className="px-1.5">
        <label htmlFor="stack-description" className="sr-only">Description</label>
        <textarea id="stack-description" autoFocus rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void save(); } if (e.key === 'Escape') setDraft(null); }}
          placeholder="What this stack is for"
          className="w-full resize-none rounded-control border border-accent bg-surface p-2 text-xs leading-relaxed focus:outline-none focus:ring-2 focus:ring-accent/20" />
        <Problem>{error && errorText(error)}</Problem>
      </div>
    );
  }
  return (
    <button type="button" onClick={() => setDraft(stack.description ?? '')} title="Edit description"
      className={`mx-1.5 line-clamp-3 rounded-control px-1.5 py-0.5 text-left text-xs leading-relaxed hover:bg-surface-2 ${stack.description ? 'text-muted' : 'text-muted/70 italic'}`}>
      {stack.description || 'Add a description'}
    </button>
  );
}

const KIND_ORDER = [FOLDER, DOCUMENT, DIAGRAM];

function Level({ parentId, depth }: { parentId: string; depth: number }) {
  const { expanded, selected, creating } = useTreeState();
  const { ids } = useEntityQuery({ typeIds: KIND_ORDER, parentId, all: true, suspend: true });
  const children = useEntities(ids);
  // Folders, then documents, then diagrams, each by name.
  const sorted = useMemo(
    () => KIND_ORDER.flatMap((kind) => byName(children.filter((c) => c.entity_type_id === kind))),
    [children],
  );
  const here = creating?.inside === parentId ? creating : null;
  return (
    <ul role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Contents' : undefined} className="flex flex-col gap-px">
      {here && <CreateRow parentId={parentId} kind={here.kind} depth={depth} />}
      {depth === 0 && children.length === 0 && !here && (
        <li className="px-3 py-6 text-center text-sm text-muted">Empty. Use + to add a document or folder.</li>
      )}
      {sorted.map((child) => {
        const isFolder = child.entity_type_id === FOLDER;
        const open = expanded.includes(child.entity_id);
        return (
          <li key={child.entity_id} role="treeitem" aria-expanded={isFolder ? open : undefined}>
            <TreeRow entityId={child.entity_id} depth={depth} isFolder={isFolder} open={open}
              isSelected={selected === child.entity_id} name={nameOf(child)} kind={child.entity_type_id ?? ""} />
            {isFolder && open && (
              <DropTarget into={child.entity_id}>
                <Loading fallback={<div style={{ paddingLeft: (depth + 1) * 16 + 8 }}><SkeletonList rows={2} /></div>}>
                  <Level parentId={child.entity_id} depth={depth + 1} />
                </Loading>
              </DropTarget>
            )}
          </li>
        );
      })}
      {depth > 0 && children.length === 0 && !here && (
        <li className="py-1 text-xs text-muted" style={{ paddingLeft: (depth + 1) * 16 + 14 }}>Empty</li>
      )}
    </ul>
  );
}

interface RowProps { entityId: string; depth: number; isFolder: boolean; open: boolean; isSelected: boolean }

const rowIcon = (kind: string | undefined, isFolder: boolean, open: boolean) =>
  isFolder ? <FolderIcon open={open} /> : kind === DIAGRAM ? <DiagramIcon /> : <DocIcon />;

/**
 * A row of the tree. Until it comes near the visible part of the tree it is
 * drawn as its name alone, without its controls, so a long stack renders only
 * the rows on screen. Once drawn in full it stays so.
 */
const TreeRow = memo(function TreeRow({ name, kind, ...row }: RowProps & { name: string; kind: string }) {
  const watch = useContext(WatchContext);
  const [seen, setSeen] = useState(() => !watch || row.isSelected);
  const placeholder = useRef<HTMLDivElement>(null);
  useEffect(() => (seen || !watch || !placeholder.current ? undefined : watch(placeholder.current, () => setSeen(true))), [seen, watch]);
  if (seen || row.isSelected) return <Row {...row} kind={kind} />;
  return (
    <div ref={placeholder} className="flex h-8.5 items-center gap-1.5 pl-1 pr-1 text-sm text-fg touch:h-tap" style={{ paddingLeft: row.depth * 16 + 8 }}>
      <span className="flex w-3.5 shrink-0 justify-center text-muted">{row.isFolder && <ChevronIcon open={row.open} />}</span>
      <span className="shrink-0 text-muted">{rowIcon(kind, row.isFolder, row.open)}</span>
      <span className="truncate">{name}</span>
    </div>
  );
});

function Row({ entityId, depth, isFolder, open, isSelected, kind }: RowProps & { kind: string }) {
  const entity = useEntity(entityId);
  const { select, toggle, create } = useTreeActions();
  const { label, openElsewhere } = useOpenElsewhere();
  const [dialog, setDialog] = useState<'share' | 'delete' | 'move' | null>(null);
  const { state: copied, copy } = useCopy();
  const name = nameOf(entity);
  const drop = useDrop(entityId);
  return (
    <>
    <div
      {...(isFolder ? drop.handlers : {})}
      draggable onDragStart={(e) => {
        e.dataTransfer.setData('text/x-stacks-entity', entityId);
        e.dataTransfer.setData('text/x-stacks-type', entity?.entity_type_id ?? DOCUMENT);
        e.dataTransfer.effectAllowed = 'move';
      }}
      aria-selected={isSelected}
      className={`group/row relative flex h-8.5 items-center gap-0.5 rounded-control pr-1 text-sm transition-colors touch:h-tap ${drop.over && isFolder ? 'bg-accent/10 outline-1 outline-dashed outline-accent/50' : isSelected ? 'bg-accent/10 font-medium text-fg' : 'text-fg hover:bg-surface-2'}`}
      style={{ paddingLeft: depth * 16 + 4 }}
    >
      <button type="button" onClick={() => { if (isFolder) toggle(entityId); else select(entityId); }}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-control pl-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
        {/* Fixed widths: the chevron's slot is empty on a document, and a long title would otherwise squeeze it. */}
        <span className="flex w-3.5 shrink-0 justify-center text-muted">{isFolder && <ChevronIcon open={open} />}</span>
        <span className={`shrink-0 ${isSelected ? 'text-accent' : 'text-muted'}`}>{rowIcon(kind, isFolder, open)}</span>
        <span className="truncate">{name}</span>
      </button>
      {/* With a mouse the row's actions show on hover; on a touch screen there is no hover, so they always show. */}
      <span className={`flex items-center transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 touch:opacity-100'}`}>
        {isFolder && (
          <Menu label={`New in ${name}`} icon={<PlusIcon />} items={[
            { label: 'New document', icon: <DocIcon />, onSelect: () => create({ inside: entityId, kind: 'document' }) },
            { label: 'New folder', icon: <FolderIcon />, onSelect: () => create({ inside: entityId, kind: 'folder' }) },
          ]} />
        )}
        {/* On a touch screen Delete moves into the menu, so the row keeps room for its name. */}
        <IconButton label={`Delete ${name}`} onClick={() => setDialog('delete')} className="hover:text-bad touch:hidden"><TrashIcon /></IconButton>
        <Menu label={`More for ${name}`} icon={<DotsIcon />} items={[
          ...(isFolder ? [] : [{ label: 'Share', icon: <ShareIcon />, onSelect: () => setDialog('share') }]),
          { label: 'Move to…', icon: <MoveIcon />, onSelect: () => setDialog('move') },
          { label, icon: <ExternalIcon />, onSelect: () => openElsewhere(entityPath(entityId)) },
          copyIdItem(copy, entityId, kind),
          ...(TOUCH.matches ? [{ label: 'Delete', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') }] : []),
        ]} />
      </span>
      {/* Outside the actions, which fade once the pointer leaves the row, and inside it, so the tree's scroll box never clips it. */}
      <CopyStatus state={copied} className="top-1/2 right-9 -translate-y-1/2" />
      {dialog === 'move' && entity && <MoveDialog entry={entity} onClose={() => setDialog(null)} />}
      {dialog === 'share' && <ShareDialog entityId={entityId} name={name} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog entityId={entityId} name={name} onClose={() => setDialog(null)}
          onDeleted={() => { if (isSelected) select(null); }}
          what={isFolder ? 'the folder with everything in it' : 'the document and its comments'} />
      )}
    </div>
    {isFolder && <Problem>{drop.error && errorText(drop.error)}</Problem>}
    </>
  );
}

/** Names a new folder or document in place, where it will appear in the tree. */
function CreateRow({ parentId, kind, depth }: { parentId: string; kind: Kind; depth: number }) {
  const { create, select } = useTreeActions();
  const [name, setName] = useState('');
  const { run, busy, error } = useStrategy();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = name.trim();
    if (!label) return;
    const done = kind === 'folder'
      ? await run<{ folder_id: string }>(StacksStrategies.createFolder(parentId, { name: label }))
      : await run<{ document_id: string }>(StacksStrategies.createDocument(parentId, { title: label, body: `# ${label}\n\n` }));
    if (!done) return;
    create(null);
    if ('document_id' in done) select(done.document_id);
  };
  return (
    <li className="flex flex-col gap-1">
      <form onSubmit={submit} className="flex h-8.5 items-center gap-1 pr-1 touch:h-tap" style={{ paddingLeft: depth * 16 + 24 }}>
        <span className="text-accent">{kind === 'folder' ? <FolderIcon /> : <DocIcon />}</span>
        <label htmlFor="new-tree-item" className="sr-only">{kind === 'folder' ? 'Folder name' : 'Document title'}</label>
        <TextInput id="new-tree-item" autoFocus value={name} onChange={(e) => setName(e.target.value)} className="h-7 flex-1"
          placeholder={kind === 'folder' ? 'Folder name' : 'Document title'} onKeyDown={(e) => e.key === 'Escape' && create(null)} />
        <Button kind="primary" type="submit" disabled={busy || !name.trim()} className="h-7 px-2.5">Add</Button>
        <IconButton label="Cancel" onClick={() => create(null)}><XIcon /></IconButton>
      </form>
      <Problem>{error && errorText(error)}</Problem>
    </li>
  );
}

/** What a drop onto `into` does: moves the dragged document, folder or diagram there, and says why when it can't. */
function useDrop(into: string) {
  const [over, setOver] = useState(false);
  const { run, error } = useStrategy();
  const handlers = {
    onDragOver: (e: React.DragEvent) => {
      if (e.dataTransfer.types.includes('text/x-stacks-entity')) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'move'; setOver(true); }
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.stopPropagation(); setOver(false);
      const moved = e.dataTransfer.getData('text/x-stacks-entity');
      if (moved && moved !== into) void run(moveRequest({ entity_id: moved, entity_type_id: e.dataTransfer.getData('text/x-stacks-type') }, into));
    },
  };
  return { over, error, handlers };
}

/** Moving a document or folder: drop it onto a folder, or onto the stack. */
function DropTarget({ into, children, className = '' }: { into: string; children: React.ReactNode; className?: string }) {
  const { over, error, handlers } = useDrop(into);
  return (
    <div {...handlers} className={`${className} rounded-control ${over ? 'bg-accent/8 outline-1 outline-dashed outline-accent/50' : ''}`}>
      {children}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

/** The selected document, or the stack's overview when nothing is selected. */
function Reader({ root }: { root: StackEntity | FolderEntity }) {
  const { selected } = useTreeState();
  const entity = useEntity(selected, { suspend: true });
  if (entity && entity.entity_type_id === DOCUMENT && !entity.deleted && !entity.forbidden) {
    return <DocumentPane entityId={entity.entity_id} />;
  }
  if (entity && entity.entity_type_id === DIAGRAM && !entity.deleted && !entity.forbidden) {
    return <div className="px-4 py-5 sm:px-6 sm:py-6 lg:px-8"><EntityView entityId={entity.entity_id} context={[root.entity_id]} inline /></div>;
  }
  return <Overview root={root} />;
}

function Overview({ root }: { root: StackEntity | FolderEntity }) {
  const isStack = root.entity_type_id === STACK;
  const description = isStack ? (root as StackEntity).description : '';
  const [draft, setDraft] = useState<string | null>(null);
  const { run, busy, error } = useStrategy();
  return (
    <div className="flex max-w-3xl flex-col gap-4 px-4 py-6 sm:px-8 sm:py-10">
      <h1 className="text-2xl font-bold tracking-tight">{nameOf(root)}</h1>
      {isStack && (draft === null ? (
        <div className="flex flex-col items-start gap-2">
          <p className="whitespace-pre-wrap text-[15px] text-muted">{description || 'No description yet.'}</p>
          <Button kind="ghost" className="-ml-3" onClick={() => setDraft(description)}>{description ? 'Edit description' : 'Add a description'}</Button>
        </div>
      ) : (
        <form className="flex flex-col gap-2" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(StacksStrategies.updateStack(root.entity_id, { description: draft }))) setDraft(null);
        }}>
          <label htmlFor="stack-description" className={`${LABEL} text-muted`}>Description</label>
          <textarea id="stack-description" autoFocus rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
            className="rounded-control border border-line bg-surface p-2.5 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20" />
          <span className="flex gap-1.5">
            <Button kind="primary" type="submit" disabled={busy}>Save</Button>
            <Button onClick={() => setDraft(null)}>Cancel</Button>
          </span>
        </form>
      ))}
      <Problem>{error && errorText(error)}</Problem>
      <p className="text-sm text-muted">Choose a document on the left to read it, or use + to add one. Drag a document or folder onto a folder to move it, or use Move to… to send it to another stack.</p>
    </div>
  );
}

const fallback = (
  <div className="flex h-full">
    <div className="hidden w-80 border-r border-line p-3 md:block"><SkeletonList rows={8} /></div>
    <div className="flex-1 p-8"><SkeletonLines count={10} /></div>
  </div>
);

export const StackView = defineView('stacks.stack', Collection, { for: { default: [STACK] }, label: 'Stack', fallback });
export const FolderView = defineView('stacks.folder', Collection, { for: { default: [FOLDER] }, label: 'Folder', fallback });
