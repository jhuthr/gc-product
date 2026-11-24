import { useState } from 'react';
import {
  AccessPanel, Loading, OpenLink, SkeletonLines, SkeletonList, defineView, entityPath, useEntities,
  useEntity, useEntityQuery, useViewState, useWebSocketConsumer,
} from '@graphcore/react-kernel';

import { DocumentPane } from './DocumentView';
import { StacksStrategies } from './generated/strategies';
import {
  AppHeader, Button, DOCUMENT, DocIcon, FOLDER, FolderIcon, Problem, STACK, TextInput, byName, errorText, kernel,
  nameOf, useStrategy, type FolderEntity, type StackEntity,
} from './shared';

interface TreeState { expanded: string[]; selected: string | null }

/** A stack or a folder: its tree on the left, the selected document on the right. */
function Collection({ entityId }: { entityId?: string | null }) {
  const root = useEntity(entityId, { suspend: true }) as StackEntity | FolderEntity | null;
  const [state, update] = useViewState<TreeState>({ expanded: [], selected: null });
  const [sharing, setSharing] = useState(false);
  const { sendStrategyRequest } = useWebSocketConsumer();
  if (!root) return <p className="p-6 text-sm text-muted">This stack was deleted, or it isn’t shared with you.</p>;
  const isStack = root.entity_type_id === STACK;

  const toggle = (id: string) => void update({
    expanded: state.expanded.includes(id) ? state.expanded.filter((x) => x !== id) : [...state.expanded, id],
  });

  return (
    <div className="flex h-full flex-col bg-canvas text-fg">
      <AppHeader
        trail={[{ label: nameOf(root) }]}
        actions={isStack && <Button onClick={() => setSharing(!sharing)} aria-expanded={sharing}>Share</Button>}
      />
      {sharing && (
        <div className="border-b border-line bg-surface px-4 py-3">
          <AccessPanel entityId={root.entity_id} sendStrategyRequest={sendStrategyRequest} />
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="flex max-h-[45vh] shrink-0 flex-col border-b border-line bg-surface md:max-h-none md:w-72 md:border-b-0 md:border-r">
          <RootHeading root={root} />
          <Creator root={root} selected={state.selected} onCreated={(id, inside) => void update({
            selected: id, expanded: inside === root.entity_id || state.expanded.includes(inside) ? state.expanded : [...state.expanded, inside],
          })} />
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" onDragOver={(e) => e.preventDefault()}>
            <DropTarget into={root.entity_id}>
              <Loading fallback={<SkeletonList rows={5} />}>
                <Level parentId={root.entity_id} depth={0} state={state} toggle={toggle} select={(selected) => void update({ selected })} />
              </Loading>
            </DropTarget>
          </div>
        </aside>
        <section className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Loading fallback={<div className="p-6"><SkeletonLines count={8} /></div>}>
            <Reader selected={state.selected} root={root} />
          </Loading>
        </section>
      </div>
    </div>
  );
}

/** The selected document, or the stack's overview when a folder or nothing is selected. */
function Reader({ selected, root }: { selected: string | null; root: StackEntity | FolderEntity }) {
  const entity = useEntity(selected, { suspend: true });
  if (entity && entity.entity_type_id === DOCUMENT && !entity.deleted && !entity.forbidden) {
    return <DocumentPane entityId={entity.entity_id} />;
  }
  return <Overview root={root} />;
}

function RootHeading({ root }: { root: StackEntity | FolderEntity }) {
  const isStack = root.entity_type_id === STACK;
  const [name, setName] = useState<string | null>(null);
  const { run, error } = useStrategy();
  const save = async () => {
    if (name === null) return;
    const next = name.trim();
    setName(null);
    if (!next || next === nameOf(root)) return;
    await run(isStack ? StacksStrategies.updateStack(root.entity_id, { name: next }) : StacksStrategies.renameFolder(root.entity_id, { name: next }));
  };
  return (
    <div className="flex flex-col gap-1 px-3 pb-2 pt-3">
      {name === null ? (
        <button type="button" onClick={() => setName(nameOf(root))} title="Rename"
          className="truncate text-left text-base font-semibold tracking-tight hover:underline">
          {nameOf(root)}
        </button>
      ) : (
        <TextInput autoFocus aria-label="Name" value={name} onChange={(e) => setName(e.target.value)}
          onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setName(null); }} />
      )}
      {!isStack && root.parent_id && (
        <OpenLink to={entityPath(root.parent_id)} className="text-xs text-muted hover:text-fg hover:underline">Up one level</OpenLink>
      )}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

/** Creates a folder or document in the selected folder, else at the root. */
function Creator({ root, selected, onCreated }: {
  root: StackEntity | FolderEntity; selected: string | null; onCreated: (id: string, inside: string) => void;
}) {
  const chosen = useEntity(selected) as FolderEntity | null;
  const inside = chosen?.entity_type_id === FOLDER ? chosen.entity_id
    : chosen?.parent_id && chosen.entity_type_id === DOCUMENT ? chosen.parent_id : root.entity_id;
  const insideEntity = useEntity(inside);
  const [making, setMaking] = useState<'folder' | 'document' | null>(null);
  const [name, setName] = useState('');
  const { run, busy, error } = useStrategy();
  const create = async (event: React.FormEvent) => {
    event.preventDefault();
    const label = name.trim();
    if (!label || !making) return;
    const done = making === 'folder'
      ? await run<{ folder_id: string }>(StacksStrategies.createFolder(inside, { name: label }))
      : await run<{ document_id: string }>(StacksStrategies.createDocument(inside, { title: label, body: `# ${label}\n\n` }));
    if (done) {
      setMaking(null); setName('');
      onCreated('folder_id' in done ? done.folder_id : done.document_id, inside);
    }
  };
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft px-3 pb-3">
      {making ? (
        <form onSubmit={create} className="flex flex-col gap-2">
          <label htmlFor="new-item-name" className="text-xs text-muted">
            New {making} in {nameOf(insideEntity)}
          </label>
          <div className="flex gap-1.5">
            <TextInput id="new-item-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} className="flex-1"
              placeholder={making === 'folder' ? 'Policies' : 'Expenses'} onKeyDown={(e) => e.key === 'Escape' && setMaking(null)} />
            <Button kind="primary" type="submit" disabled={busy || !name.trim()}>Create</Button>
          </div>
        </form>
      ) : (
        <div className="flex gap-1.5">
          <Button onClick={() => setMaking('document')} className="flex-1 justify-center">New document</Button>
          <Button onClick={() => setMaking('folder')} className="flex-1 justify-center">New folder</Button>
        </div>
      )}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

function Level({ parentId, depth, state, toggle, select }: {
  parentId: string; depth: number; state: TreeState; toggle: (id: string) => void; select: (id: string) => void;
}) {
  const { ids } = useEntityQuery({ typeIds: [FOLDER, DOCUMENT], parentId, all: true, suspend: true });
  const children = useEntities(ids);
  const folders = byName(children.filter((c) => c.entity_type_id === FOLDER));
  const documents = byName(children.filter((c) => c.entity_type_id === DOCUMENT));
  if (depth === 0 && children.length === 0) {
    return <p className="px-2 py-4 text-sm text-muted">Empty. Create a document to start writing.</p>;
  }
  return (
    <ul role={depth === 0 ? 'tree' : 'group'} aria-label={depth === 0 ? 'Contents' : undefined}>
      {[...folders, ...documents].map((child) => {
        const isFolder = child.entity_type_id === FOLDER;
        const open = state.expanded.includes(child.entity_id);
        return (
          <li key={child.entity_id} role="treeitem" aria-expanded={isFolder ? open : undefined} aria-selected={state.selected === child.entity_id}>
            <Row entityId={child.entity_id} depth={depth} isFolder={isFolder} open={open}
              selected={state.selected === child.entity_id}
              onClick={() => { select(child.entity_id); if (isFolder) toggle(child.entity_id); }} />
            {isFolder && open && (
              <DropTarget into={child.entity_id}>
                <Loading fallback={<div style={{ paddingLeft: (depth + 1) * 16 + 8 }}><SkeletonList rows={2} /></div>}>
                  <Level parentId={child.entity_id} depth={depth + 1} state={state} toggle={toggle} select={select} />
                </Loading>
              </DropTarget>
            )}
          </li>
        );
      })}
      {depth > 0 && children.length === 0 && (
        <li className="py-1 text-xs text-muted" style={{ paddingLeft: depth * 16 + 30 }}>Empty</li>
      )}
    </ul>
  );
}

function Row({ entityId, depth, isFolder, open, selected, onClick }: {
  entityId: string; depth: number; isFolder: boolean; open: boolean; selected: boolean; onClick: () => void;
}) {
  const entity = useEntity(entityId);
  const [confirming, setConfirming] = useState(false);
  const { run, error, clearError } = useStrategy();
  return (
    <div className="group/row">
      <div
        draggable onDragStart={(e) => e.dataTransfer.setData('text/x-stacks-entity', entityId)}
        className={`flex h-8.5 items-center gap-1.5 rounded-control pr-1 text-sm ${selected ? 'bg-surface-2 font-medium' : 'hover:bg-surface-2'}`}
        style={{ paddingLeft: depth * 16 + 8 }}
      >
        <button type="button" onClick={onClick} className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
          {isFolder ? <FolderIcon open={open} /> : <DocIcon />}
          <span className="truncate">{nameOf(entity)}</span>
        </button>
        <OpenLink to={entityPath(entityId)} title="Open on its own" aria-label={`Open ${nameOf(entity)} on its own`}
          className="hidden rounded-control px-1 text-xs text-muted hover:text-fg group-hover/row:inline focus:inline">↗</OpenLink>
        <button type="button" onClick={() => setConfirming(true)} aria-label={`Delete ${nameOf(entity)}`}
          className="hidden rounded-control px-1 text-xs text-muted hover:text-bad group-hover/row:inline focus:inline">Delete</button>
      </div>
      {confirming && (
        <div className="my-1 flex flex-col gap-1.5 rounded-control border border-line bg-surface-2 p-2 text-xs" style={{ marginLeft: depth * 16 + 8 }}>
          <span>Delete {nameOf(entity)}{isFolder ? ' and everything in it' : ' and its comments'}? This can’t be undone.</span>
          <span className="flex gap-1.5">
            <Button kind="primary" onClick={async () => { if (await run(kernel.remove(entityId))) setConfirming(false); }}>Delete</Button>
            <Button onClick={() => { setConfirming(false); clearError(); }}>Keep it</Button>
          </span>
          <Problem>{error && errorText(error)}</Problem>
        </div>
      )}
    </div>
  );
}

/** Moving a document or folder: drop it onto a folder, or onto the root. */
function DropTarget({ into, children }: { into: string; children: React.ReactNode }) {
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
      className={over ? 'rounded-control bg-surface-2 outline-1 outline-dashed outline-line' : undefined}
    >
      {children}
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

function Overview({ root }: { root: StackEntity | FolderEntity }) {
  const isStack = root.entity_type_id === STACK;
  const description = isStack ? (root as StackEntity).description : '';
  const [draft, setDraft] = useState<string | null>(null);
  const { run, busy, error } = useStrategy();
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-3 px-6 py-8">
      <h1 className="text-lg font-semibold tracking-tight">{nameOf(root)}</h1>
      {isStack && (draft === null ? (
        <div className="flex flex-col items-start gap-2">
          <p className="whitespace-pre-wrap text-sm text-muted">{description || 'No description yet.'}</p>
          <Button kind="ghost" onClick={() => setDraft(description)}>{description ? 'Edit description' : 'Add a description'}</Button>
        </div>
      ) : (
        <form className="flex flex-col gap-2" onSubmit={async (e) => {
          e.preventDefault();
          if (await run(StacksStrategies.updateStack(root.entity_id, { description: draft }))) setDraft(null);
        }}>
          <label htmlFor="stack-description" className="text-xs text-muted">Description</label>
          <textarea id="stack-description" autoFocus rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
            className="rounded-control border border-line bg-surface p-2.5 text-sm focus:border-fg focus:outline-none" />
          <span className="flex gap-1.5">
            <Button kind="primary" type="submit" disabled={busy}>Save</Button>
            <Button onClick={() => setDraft(null)}>Cancel</Button>
          </span>
        </form>
      ))}
      <Problem>{error && errorText(error)}</Problem>
      <p className="text-sm text-muted">Pick a document on the left to read it, or create one. Drag a document onto a folder to move it.</p>
    </div>
  );
}

const fallback = (
  <div className="flex h-full">
    <div className="w-72 border-r border-line p-3"><SkeletonList rows={8} /></div>
    <div className="flex-1 p-6"><SkeletonLines count={10} /></div>
  </div>
);

export const StackView = defineView('stacks.stack', Collection, { defaultFor: [STACK], label: 'Stack', fallback });
export const FolderView = defineView('stacks.folder', Collection, { defaultFor: [FOLDER], label: 'Folder', fallback });
