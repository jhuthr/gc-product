import { createContext, useContext, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  EntityView, Loading, SkeletonLines, SkeletonList, UserMenu, defineView, entityPath, useEntities, useEntity, useEntityQuery,
  useViewState,
} from '@graphcore/react-kernel';

import { DeleteDialog } from './Delete';
import { DocumentPane } from './DocumentView';
import { StacksStrategies } from './generated/strategies';
import { ShareDialog } from './Share';
import {
  BackIcon, Button, ChevronIcon, DIAGRAM, DOCUMENT, DiagramIcon, DocIcon, DotsIcon, ExternalIcon, FOLDER, FolderIcon, IconButton, Menu,
  PlusIcon, Problem, STACK, ShareIcon, TextInput, TrashIcon, XIcon, byName, errorText, kernel, nameOf,
  useOpenElsewhere, useStrategy, type FolderEntity, type StackEntity,
} from './shared';

type Kind = 'folder' | 'document';
interface Creating { inside: string; kind: Kind }

interface Tree {
  expanded: string[];
  selected: string | null;
  creating: Creating | null;
  toggle: (id: string) => void;
  select: (id: string | null) => void;
  create: (creating: Creating | null) => void;
}
const TreeContext = createContext<Tree | null>(null);
const useTree = () => useContext(TreeContext)!;

/** A stack or a folder: its tree on the left, the selected document filling the rest. */
function Collection({ entityId }: { entityId?: string | null }) {
  const root = useEntity(entityId, { suspend: true }) as StackEntity | FolderEntity | null;
  const [state, update] = useViewState<{ expanded: string[]; selected: string | null }>({ expanded: [], selected: null });
  const [creating, setCreating] = useState<Creating | null>(null);
  if (!root || root.deleted || root.forbidden) {
    return <p className="stacks-app p-6 text-sm text-muted">This stack was deleted, or it isn’t shared with you.</p>;
  }
  const tree: Tree = {
    expanded: state.expanded,
    selected: state.selected,
    creating,
    toggle: (id) => void update({
      expanded: state.expanded.includes(id) ? state.expanded.filter((x) => x !== id) : [...state.expanded, id],
    }),
    select: (selected) => void update({ selected }),
    create: (next) => {
      setCreating(next);
      if (next && next.inside !== root.entity_id && !state.expanded.includes(next.inside)) {
        void update({ expanded: [...state.expanded, next.inside] });
      }
    },
  };

  return (
    <TreeContext.Provider value={tree}>
      <div className="stacks-app flex h-full flex-col bg-canvas text-fg md:flex-row">
        <aside aria-label="Stack contents"
          className="flex max-h-[50vh] shrink-0 flex-col border-b border-line bg-surface md:max-h-none md:w-80 md:border-b-0 md:border-r">
          <SidebarHeading root={root} />
          <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
            <DropTarget into={root.entity_id} className="min-h-full">
              <Loading fallback={<SkeletonList rows={5} />}>
                <Level parentId={root.entity_id} depth={0} />
              </Loading>
            </DropTarget>
          </div>
          <div className="hidden border-t border-line px-3 py-2 md:block"><UserMenu placement="above" /></div>
        </aside>
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Loading fallback={<div className="p-8"><SkeletonLines count={10} /></div>}>
            <Reader root={root} />
          </Loading>
        </main>
      </div>
    </TreeContext.Provider>
  );
}

function SidebarHeading({ root }: { root: StackEntity | FolderEntity }) {
  const isStack = root.entity_type_id === STACK;
  const navigate = useNavigate();
  const { create } = useTree();
  const [name, setName] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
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

function Level({ parentId, depth }: { parentId: string; depth: number }) {
  const { expanded, creating } = useTree();
  const { ids } = useEntityQuery({ typeIds: [FOLDER, DOCUMENT, DIAGRAM], parentId, all: true, suspend: true });
  const children = useEntities(ids);
  const folders = byName(children.filter((c) => c.entity_type_id === FOLDER));
  const documents = byName(children.filter((c) => c.entity_type_id === DOCUMENT));
  const diagrams = byName(children.filter((c) => c.entity_type_id === DIAGRAM));
  const here = creating?.inside === parentId ? creating : null;
  return (
    <ul role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Contents' : undefined} className="flex flex-col gap-px">
      {here && <CreateRow parentId={parentId} kind={here.kind} depth={depth} />}
      {depth === 0 && children.length === 0 && !here && (
        <li className="px-3 py-6 text-center text-sm text-muted">Empty. Use + to add a document or folder.</li>
      )}
      {[...folders, ...documents, ...diagrams].map((child) => {
        const isFolder = child.entity_type_id === FOLDER;
        const open = expanded.includes(child.entity_id);
        return (
          <li key={child.entity_id} role="treeitem" aria-expanded={isFolder ? open : undefined}>
            <Row entityId={child.entity_id} depth={depth} isFolder={isFolder} open={open} />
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

function Row({ entityId, depth, isFolder, open }: { entityId: string; depth: number; isFolder: boolean; open: boolean }) {
  const entity = useEntity(entityId);
  const { selected, select, toggle, create } = useTree();
  const { label, openElsewhere } = useOpenElsewhere();
  const [dialog, setDialog] = useState<'share' | 'delete' | null>(null);
  const isSelected = selected === entityId;
  const name = nameOf(entity);
  return (
    <div
      draggable onDragStart={(e) => e.dataTransfer.setData('text/x-stacks-entity', entityId)}
      aria-selected={isSelected}
      className={`group/row flex h-8.5 items-center gap-0.5 rounded-control pr-1 text-sm transition-colors ${isSelected ? 'bg-accent/10 font-medium text-fg' : 'text-fg hover:bg-surface-2'}`}
      style={{ paddingLeft: depth * 16 + 4 }}
    >
      <button type="button" onClick={() => { if (isFolder) toggle(entityId); else select(entityId); }}
        className="flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-control pl-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-accent/40">
        <span className="flex w-3.5 justify-center text-muted">{isFolder && <ChevronIcon open={open} />}</span>
        <span className={isSelected ? 'text-accent' : 'text-muted'}>{isFolder ? <FolderIcon open={open} /> : entity?.entity_type_id === DIAGRAM ? <DiagramIcon /> : <DocIcon />}</span>
        <span className="truncate">{name}</span>
      </button>
      <span className={`flex items-center transition-opacity ${isSelected ? 'opacity-100' : 'opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100'}`}>
        {isFolder && (
          <Menu label={`New in ${name}`} icon={<PlusIcon />} items={[
            { label: 'New document', icon: <DocIcon />, onSelect: () => create({ inside: entityId, kind: 'document' }) },
            { label: 'New folder', icon: <FolderIcon />, onSelect: () => create({ inside: entityId, kind: 'folder' }) },
          ]} />
        )}
        <IconButton label={`Delete ${name}`} onClick={() => setDialog('delete')} className="hover:text-bad"><TrashIcon /></IconButton>
        <Menu label={`More for ${name}`} icon={<DotsIcon />} items={[
          ...(isFolder ? [] : [{ label: 'Share', icon: <ShareIcon />, onSelect: () => setDialog('share') }]),
          { label, icon: <ExternalIcon />, onSelect: () => openElsewhere(entityPath(entityId)) },
        ]} />
      </span>
      {dialog === 'share' && <ShareDialog entityId={entityId} name={name} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog entityId={entityId} name={name} onClose={() => setDialog(null)}
          onDeleted={() => { if (isSelected) select(null); }}
          what={isFolder ? 'the folder with everything in it' : 'the document and its comments'} />
      )}
    </div>
  );
}

/** Names a new folder or document in place, where it will appear in the tree. */
function CreateRow({ parentId, kind, depth }: { parentId: string; kind: Kind; depth: number }) {
  const { create, select } = useTree();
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
      <form onSubmit={submit} className="flex h-8.5 items-center gap-1 pr-1" style={{ paddingLeft: depth * 16 + 24 }}>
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

/** Moving a document or folder: drop it onto a folder, or onto the stack. */
function DropTarget({ into, children, className = '' }: { into: string; children: React.ReactNode; className?: string }) {
  const [over, setOver] = useState(false);
  const { run, error } = useStrategy();
  return (
    <div
      onDragOver={(e) => { if (e.dataTransfer.types.includes('text/x-stacks-entity')) { e.preventDefault(); e.stopPropagation(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault(); e.stopPropagation(); setOver(false);
        const moved = e.dataTransfer.getData('text/x-stacks-entity');
        if (moved && moved !== into) void run(kernel.move(moved, into));
      }}
      className={`${className} rounded-control ${over ? 'bg-accent/8 outline-1 outline-dashed outline-accent/50' : ''}`}
    >
      {children}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

/** The selected document, or the stack's overview when nothing is selected. */
function Reader({ root }: { root: StackEntity | FolderEntity }) {
  const { selected } = useTree();
  const entity = useEntity(selected, { suspend: true });
  if (entity && entity.entity_type_id === DOCUMENT && !entity.deleted && !entity.forbidden) {
    return <DocumentPane entityId={entity.entity_id} />;
  }
  if (entity && entity.entity_type_id === DIAGRAM && !entity.deleted && !entity.forbidden) {
    return <div className="px-6 py-6 lg:px-8"><EntityView entityId={entity.entity_id} context={[root.entity_id]} inline /></div>;
  }
  return <Overview root={root} />;
}

function Overview({ root }: { root: StackEntity | FolderEntity }) {
  const isStack = root.entity_type_id === STACK;
  const description = isStack ? (root as StackEntity).description : '';
  const [draft, setDraft] = useState<string | null>(null);
  const { run, busy, error } = useStrategy();
  return (
    <div className="flex max-w-3xl flex-col gap-4 px-8 py-10">
      <h1 className="text-2xl font-semibold tracking-tight">{nameOf(root)}</h1>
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
          <label htmlFor="stack-description" className="text-xs font-medium text-muted">Description</label>
          <textarea id="stack-description" autoFocus rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
            className="rounded-control border border-line bg-surface p-2.5 text-sm focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20" />
          <span className="flex gap-1.5">
            <Button kind="primary" type="submit" disabled={busy}>Save</Button>
            <Button onClick={() => setDraft(null)}>Cancel</Button>
          </span>
        </form>
      ))}
      <Problem>{error && errorText(error)}</Problem>
      <p className="text-sm text-muted">Choose a document on the left to read it, or use + to add one. Drag a document onto a folder to move it.</p>
    </div>
  );
}

const fallback = (
  <div className="flex h-full">
    <div className="w-80 border-r border-line p-3"><SkeletonList rows={8} /></div>
    <div className="flex-1 p-8"><SkeletonLines count={10} /></div>
  </div>
);

export const StackView = defineView('stacks.stack', Collection, { defaultFor: [STACK], label: 'Stack', fallback });
export const FolderView = defineView('stacks.folder', Collection, { defaultFor: [FOLDER], label: 'Folder', fallback });
