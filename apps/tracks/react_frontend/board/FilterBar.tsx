// The bar over a board: what it is scoped to, which types it shows, who and which state it filters to, and
// the search. A change shows at once; Save keeps it on the board.

import { useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';

import {
  STATE_GROUPS, ancestorsOf, labelOf, narrowing, parentTree, progressOf, toggled, typeOf, type Board,
  type BoardViewEntity, type Filter, type StateGroup,
} from '../model';
import { Button, FOCUS, IconButton, TextInput } from '../ui';
import { CheckList, Popover, ROW, type Option } from '../ui/floating';
import { PanelIcon, SearchIcon, SmallChevron, TreeIcon, XIcon } from '../ui/icons';
import { Face, Progress, TypeMark } from '../ui/marks';
import { BoardMenu, ShownAs } from './BoardTabs';

// --- one filter ------------------------------------------------------------

/**
 * A filter's button. Unset it is a quiet word; set it shows what it holds, with its own clear button, so the bar
 * reads as a sentence about what the board shows.
 */
function FilterButton({ name, summary, onClear, children, width, pinned = false }: {
  name: string; summary: ReactNode | null; onClear?: () => void; children: (close: () => void) => ReactNode; width?: string;
  /** Always drawn as set: the types a board shows are part of what it is. */
  pinned?: boolean;
}) {
  const set = summary !== null;
  return (
    <Popover label={name} width={width} trigger={({ open, toggle, ref, id }) => (
      <span className={`inline-flex h-7 max-w-64 items-center rounded-control text-sm ${set || pinned ? 'border border-line bg-surface' : ''}`}>
        <button ref={ref} type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
          className={`inline-flex h-full min-w-0 items-center gap-1 rounded-control pl-2 ${set && onClear ? 'pr-1' : 'pr-1.5'} transition-colors hover:bg-surface-2 ${set || pinned ? 'text-fg' : 'text-muted hover:text-fg'} ${open ? 'bg-surface-2' : ''} ${FOCUS}`}>
          <span className={set ? 'text-muted' : 'font-medium'}>{name}</span>
          {set && <span className="min-w-0 truncate font-medium">{summary}</span>}
          <span className="text-muted"><SmallChevron /></span>
        </button>
        {set && onClear && (
          <button type="button" onClick={onClear} aria-label={`Clear ${name.toLowerCase()} filter`} title="Clear"
            className={`inline-flex h-full w-6 items-center justify-center rounded-r-control border-l border-line text-muted hover:bg-surface-2 hover:text-fg ${FOCUS}`}>
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"><path d="m4 4 8 8M12 4l-8 8" /></svg>
          </button>
        )}
      </span>
    )}>
      {children}
    </Popover>
  );
}

const summarize = (labels: string[], noun: string): string | null =>
  labels.length === 0 ? null : labels.length <= 2 ? labels.join(', ') : `${labels.length} ${noun}`;

// --- the bar ---------------------------------------------------------------

export function FilterBar({ board, views, active, onActive, filter, saved, sharedBoard, onFilter, people, agents, labels, query, onQuery, onOpen, onSave, narrow, searchRef }: {
  board: Board; views: BoardViewEntity[]; active: BoardViewEntity | null; onActive: (id: string) => void; filter: Filter; saved: Filter | null; sharedBoard: boolean; onFilter: (filter: Filter | null) => void;
  people: { id: string; name: string }[]; agents: { id: string; name: string }[]; labels: string[];
  query: string; onQuery: (query: string) => void; onOpen: (id: string) => void; onSave: () => void; narrow: boolean;
  searchRef: React.RefObject<HTMLInputElement | null>;
}) {
  const set = (patch: Partial<Filter>) => onFilter({ ...filter, ...patch });
  const dirty = saved !== null;
  const me = board.me;
  const nameOf = (id: string, from: { id: string; name: string }[]) => (id === 'me' || id === me ? 'Me' : from.find((each) => each.id === id)?.name.split(/[\s@]/)[0] ?? 'Someone');
  const owners = filter.owners ?? [];
  const types = filter.types ?? [];

  const typeChoices: Option[] = board.types.map((type) => ({ value: type.slug, label: type.name, icon: <TypeMark type={type} />, hint: type.stages.length ? `${type.stages.length} stages` : undefined }));
  const shownTypes = types.length ? board.types.filter((type) => types.includes(type.slug)) : board.types;
  const typeSummary = !types.length || shownTypes.length === board.types.length ? 'All'
    : shownTypes.length <= 2 ? shownTypes.map((type) => type.name).join(', ') : `${shownTypes.length} of ${board.types.length}`;
  // "Me" stands for whoever is looking, so a shared board such as "My reviews" works for everyone.
  const ownerValue = owners.map((id) => (id === me ? 'me' : id));
  const toggleOwner = (id: string) => set({ owners: toggled(ownerValue, id) });

  const [searching, setSearching] = useState(false);
  const finding = narrow && (searching || !!query);
  return (
    <div className={`flex shrink-0 items-center gap-x-1.5 gap-y-1.5 border-b border-line bg-surface px-3 py-1.5 ${narrow ? '' : 'flex-wrap'}`}>
      {/* On a phone the filters are one row that scrolls sideways, and the search opens over it. */}
      <div className={narrow ? `flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&>*]:shrink-0 ${finding ? 'hidden' : ''}` : 'contents'}>
      <Scope board={board} filter={filter} onScope={(scope) => set({ scope })} onOpen={onOpen} />
      <span aria-hidden className="mx-1 h-4 w-px bg-line" />

      <FilterButton name="Types" pinned summary={typeSummary} width="w-60">
        {() => (
          <CheckList label="Types on this board" choices={typeChoices} value={types.length ? types : board.types.map((type) => type.slug)}
            onToggle={(slug) => {
              const now = types.length ? types : board.types.map((type) => type.slug);
              const next = toggled(now, slug);
              if (next.length) set({ types: next.length === board.types.length ? [] : next });
            }} />
        )}
      </FilterButton>
      <FilterButton name="Owner" summary={summarize(ownerValue.map((id) => nameOf(id, people)), 'people')} onClear={() => set({ owners: [] })} width="w-56">
        {() => <CheckList label="Owner" value={ownerValue} onToggle={toggleOwner}
          choices={[{ value: 'me', label: 'Me', icon: <Face id={me} /> }, ...people.filter((person) => person.id !== me).map((person) => ({ value: person.id, label: person.name, icon: <Face id={person.id} /> }))]} />}
      </FilterButton>
      <FilterButton name="Agent" summary={summarize((filter.agents ?? []).map((id) => (id === 'none' ? 'None' : nameOf(id, agents))), 'agents')} onClear={() => set({ agents: [] })} width="w-52">
        {() => <CheckList label="Agent" value={filter.agents ?? []} onToggle={(id) => set({ agents: toggled(filter.agents ?? [], id) })}
          choices={[...agents.map((agent) => ({ value: agent.id, label: agent.name, icon: <Face id={agent.id} agent /> })), { value: 'none', label: 'No agent', icon: <Face id={null} agent /> }]} />}
      </FilterButton>
      <FilterButton name="State" summary={summarize(STATE_GROUPS.filter((group) => (filter.states ?? []).includes(group.value)).map((group) => group.label), 'states')} onClear={() => set({ states: [] })} width="w-60">
        {() => <CheckList label="State" value={filter.states ?? []} onToggle={(value) => set({ states: toggled(filter.states ?? [], value as StateGroup) })} choices={STATE_GROUPS} />}
      </FilterButton>
      {labels.length > 0 && (
        <FilterButton name="Label" summary={summarize(filter.labels ?? [], 'labels')} onClear={() => set({ labels: [] })} width="w-48">
          {() => <CheckList label="Label" value={filter.labels ?? []} onToggle={(label) => set({ labels: toggled(filter.labels ?? [], label) })} choices={labels.map((label) => ({ value: label, label }))} />}
        </FilterButton>
      )}
      {narrowing(filter) > 0 && (
        <button type="button" onClick={() => onFilter({ types })} className={`h-7 rounded-control px-2 text-sm font-medium text-muted hover:bg-surface-2 hover:text-fg ${FOCUS}`}>Clear</button>
      )}

      <span className="flex-1" />
      {dirty && (
        <span className="tracks-fade flex items-center gap-1">
          <Button size="sm" kind="ghost" onClick={() => onFilter(null)} title="Go back to the board as it was saved">Reset</Button>
          <Button size="sm" onClick={onSave} title={sharedBoard ? 'Keep these filters on the board, for everyone on the project' : 'Keep these filters on your board'}>{sharedBoard ? 'Save for everyone' : 'Save'}</Button>
        </span>
      )}
      </div>
      {active && !finding && <ShownAs view={active} />}
      {active && !finding && <BoardMenu board={board} views={views} active={active} filter={filter} onActive={onActive} />}
      {narrow && !finding && <IconButton label="Search items on the board" onClick={() => { flushSync(() => setSearching(true)); searchRef.current?.focus(); }}><SearchIcon /></IconButton>}
      <div className={`relative ${narrow ? (finding ? 'min-w-0 flex-1' : 'hidden') : 'w-48'}`}>
        <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-muted"><SearchIcon /></span>
        <TextInput ref={searchRef} type="search" aria-label="Search items on the board" placeholder="Search" value={query} onChange={(e) => onQuery(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') { onQuery(''); e.currentTarget.blur(); } }} className="h-7 w-full pl-7.5" />
      </div>
      {narrow && finding && <IconButton label="Close search" onClick={() => { onQuery(''); setSearching(false); }}><XIcon /></IconButton>}
    </div>
  );
}

// --- scope -----------------------------------------------------------------

/**
 * What the board is scoped to. Unscoped it offers the parents to pick from; scoped it is a breadcrumb up the tree,
 * the subtree's progress, and the way to open the parent itself, which may not be a card on this board.
 */
function Scope({ board, filter, onScope, onOpen }: { board: Board; filter: Filter; onScope: (id: string | null) => void; onOpen: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const scope = filter.scope ? board.byId.get(filter.scope) ?? null : null;
  const tree = parentTree(board);
  const listed = query ? tree.filter(({ item }) => `${labelOf(board.project, item)} ${item.title}`.toLowerCase().includes(query.toLowerCase())) : tree;
  const picker = (close: () => void) => (
    <>
      <div className="border-b border-line-soft p-1">
        <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a parent" aria-label="Find a parent"
          className="h-7 w-full rounded-control bg-surface-2 px-2 text-sm text-fg outline-none placeholder:text-muted" />
      </div>
      <div className="overflow-y-auto p-1">
        {!query && <button type="button" data-row onClick={() => { onScope(null); close(); }} className={`${ROW} ${scope ? '' : 'font-semibold'}`}>Everything</button>}
        {listed.map(({ item, depth }) => {
          const progress = progressOf(board, item.entity_id);
          return (
            <button key={item.entity_id} type="button" data-row onClick={() => { onScope(item.entity_id); setQuery(''); close(); }} style={{ paddingLeft: 8 + (query ? 0 : depth * 16) }}
              className={`${ROW} ${scope?.entity_id === item.entity_id ? 'bg-accent/10 font-semibold' : ''}`}>
              <TypeMark type={typeOf(board, item.type)} />
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
              <Progress done={progress.done} total={progress.total} />
            </button>
          );
        })}
        {!listed.length && <p className="px-2 py-1.5 text-sm text-muted">{tree.length ? 'Nothing matches.' : 'No item has items under it yet.'}</p>}
      </div>
    </>
  );
  const crumb = `inline-flex h-7 min-w-0 items-center gap-1.5 rounded-control px-1.5 text-sm transition-colors hover:bg-surface-2 ${FOCUS}`;

  if (!scope) {
    return (
      <Popover label="Scope the board to a parent" width="w-96" trigger={({ open, toggle, ref, id }) => (
        <button ref={ref} type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
          className={`${crumb} font-medium text-muted hover:text-fg ${open ? 'bg-surface-2' : ''}`}>
          <TreeIcon />Everything<SmallChevron />
        </button>
      )}>{picker}</Popover>
    );
  }
  const progress = progressOf(board, scope.entity_id);
  return (
    <nav aria-label="Board scope" className="flex min-w-0 items-center">
      <span className="mr-0.5 text-muted"><TreeIcon /></span>
      {ancestorsOf(board, scope.entity_id).map((item) => (
        <span key={item.entity_id} className="hidden min-w-0 items-center md:flex">
          <button type="button" onClick={() => onScope(item.entity_id)} title={`Widen to ${item.title}`} className={`${crumb} text-muted hover:text-fg`}><span className="max-w-40 truncate">{item.title}</span></button>
          <span aria-hidden className="text-muted/70">/</span>
        </span>
      ))}
      <Popover label="Scope the board to a parent" width="w-96" trigger={({ open, toggle, ref, id }) => (
        <button ref={ref} type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
          className={`${crumb} font-semibold text-fg ${open ? 'bg-surface-2' : ''}`}>
          <TypeMark type={typeOf(board, scope.type)} /><span className="max-w-56 truncate">{scope.title}</span><SmallChevron />
        </button>
      )}>{picker}</Popover>
      <Progress done={progress.done} total={progress.total} className="mx-1.5" />
      <IconButton label={`Open ${scope.title}`} onClick={() => onOpen(scope.entity_id)} className="size-6.5"><PanelIcon /></IconButton>
      <IconButton label="Show everything" onClick={() => onScope(null)} className="size-6.5"><XIcon /></IconButton>
    </nav>
  );
}
