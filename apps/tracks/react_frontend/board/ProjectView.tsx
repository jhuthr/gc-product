// A project's page: its boards as tabs, each one column per horizon with its own filters; an item opens as a
// page over the board; and the project's settings (horizons, and each type's stages).

import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineView, useAuth, useEntity, useHost, useViewState } from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { useShownInAddress } from '../hooks/address';
import { useAgents, useBoard, useNamer, usePeople } from '../hooks/board';
import { useNow, useWidth } from '../hooks/device';
import { Detail, type Panes } from '../item/Detail';
import {
  PROJECT, WORK_ITEM, compact, isPersonal, labelsOf, landing, layout, narrowing, sameFilter, usable, type Filter,
  type ProjectEntity, type WorkItemEntity,
} from '../model';
import { LayoutBuilder } from '../settings/LayoutBuilder';
import { Settings } from '../settings/Settings';
import { DeleteDialog, ShareDialog } from '../shell/dialogs';
import { PageHeader } from '../shell/PageHeader';
import { ShortcutSheet, useShortcuts } from '../shell/shortcuts';
import { Button, EmptyState, IconButton, Unavailable } from '../ui';
import { Menu } from '../ui/floating';
import { BoardIcon, DotsIcon, GearIcon, PlusIcon, ShareIcon, TrashIcon } from '../ui/icons';
import { AppRoot } from '../ui/toasts';
import { Board, BoardSkeleton } from './Board';
import { BoardTabs } from './BoardTabs';
import { FilterBar } from './FilterBar';
import { ItemList, NothingPicked, listed } from './List';

// A board with no filter of its own: one object, so what is laid out from it does not look changed.
const NO_FILTER: Filter = {};

/**
 * A project's page. It does not read who is signed in: `useAuth` redraws whoever calls it each time any entity
 * arrives in this window (it holds the list of every entity the window has), and a window of the workspace
 * receives one for every strategy the workspace runs, such as a window dropped. The page is handed `me`,
 * and is drawn again only for what it reads itself.
 */
const ProjectBoard = memo(function ProjectBoard({ project, initialItem, me }: { project: ProjectEntity; initialItem?: string | null; me: string | null }) {
  const { board, views } = useBoard(project, me);
  const [saved, save] = useViewState<{ view: string | null; doneOpen: boolean }>({ view: null, doneOpen: false });
  // Filter changes not yet saved to a view: kept in this browser, per view, so they survive a reload.
  // Also kept here: which panels the reader has open on items of each type.
  const [device, setDevice] = useViewState<{ drafts: Record<string, Filter>; panes?: Record<string, Panes> }>({ drafts: {}, panes: {} }, { keep: 'device' });
  const drafts = device.drafts ?? {};
  const setDrafts = (next: { drafts: Record<string, Filter> }) => setDevice({ ...device, ...next });
  const [frame, width] = useWidth<HTMLDivElement>();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(initialItem ?? null);
  useShownInAddress(selected, setSelected, initialItem ?? null);
  const [adding, setAdding] = useState<string | null>(null);
  const [settings, setSettings] = useState<string | null | false>(false);
  // The type whose layout is being built, and whether its settings were open before.
  const [building, setBuilding] = useState<{ slug: string; fromSettings: boolean } | null>(null);
  const [dialog, setDialog] = useState<'share' | 'delete' | 'help' | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const host = useHost();
  const { act } = useAct();
  const now = useNow();
  const name = useNamer(board);
  const people = usePeople(board);
  const agents = useAgents(board);
  const labels = labelsOf(board);
  const narrow = width < 720;

  const active = views.find((view) => view.entity_id === saved.view) ?? views[0] ?? null;
  const key = active?.entity_id ?? 'none';
  const base: Filter = active?.filter ?? NO_FILTER;
  const filter: Filter = drafts[key] ?? base;
  const dirty = !!drafts[key] && !sameFilter(drafts[key], base);
  const setFilter = (next: Filter | null) => {
    const rest = Object.fromEntries(Object.entries(drafts).filter(([id]) => id !== key));
    void setDrafts({ drafts: next && !sameFilter(next, base) ? { ...rest, [key]: compact(next) } : rest });
  };
  // The same function every render, so the cards it is handed to are not drawn again for it.
  const current = useRef({ setFilter, filter });
  current.current = { setFilter, filter };
  const scope = useCallback((id: string | null) => current.current.setFilter({ ...current.current.filter, scope: id }), []);
  const saveView = async () => {
    if (active && await act(TracksStrategies.updateBoardView(active.entity_id, { filter: compact(filter) }))) setFilter(null);
  };

  // A board shown as a list has the item picked open beside it, where there is room for both.
  const asList = active?.shown_as === 'list';
  const beside = asList && width >= 900;
  const listWidth = Math.min(400, Math.max(300, Math.round(width * 0.3)));
  const groups = asList ? listed(board, filter, query, now) : [];
  const lanes = useMemo(() => layout(board, filter, query, now), [board, filter, query, now]);
  const shown = Object.values(lanes).reduce((sum, items) => sum + items.length, 0);
  const total = board.items.length;
  // A new item goes where the project takes new work in: its intake, when it has one.
  const first = landing(project);
  const firstName = project.horizons.find((horizon) => horizon.id === first)?.name ?? 'the board';

  useEffect(() => { if (selected) requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-detail]')?.focus({ preventScroll: true })); }, [selected]);
  const close = useCallback(() => {
    setSelected((id) => { if (id) requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card="${id}"]`)?.focus({ preventScroll: true })); return null; });
  }, []);

  useShortcuts({
    c: (e) => { if (selected) return; e.preventDefault(); setAdding(first); },
    '/': (e) => { if (selected) return; e.preventDefault(); search.current?.focus(); },
    '?': () => setDialog('help'),
    Escape: () => { if (adding) setAdding(null); else if (selected) close(); },
  }, !building && settings === false);

  return (
    <div ref={frame} className="relative flex h-full min-h-0 flex-col">
      <PageHeader back={{ to: '/tracks', label: 'All projects' }}
        title={<h1 className="truncate text-base font-bold tracking-tight" title={project.description || undefined}>{project.name}</h1>}
        tabs={<BoardTabs board={board} views={views} active={active} filter={filter} now={now} onActive={(id) => void save({ view: id })} />}>
        <Button onClick={() => setAdding(first)} className="max-md:hidden"><PlusIcon />New item</Button>
        <IconButton label="New item" onClick={() => setAdding(first)} className="md:hidden"><PlusIcon /></IconButton>
        <Menu label="Project options" icon={<DotsIcon />} items={[
          { label: 'Project settings', icon: <GearIcon />, onSelect: () => setSettings(null) },
          { label: 'Share', icon: <ShareIcon />, onSelect: () => setDialog('share') },
          { label: 'Keyboard shortcuts', onSelect: () => setDialog('help') },
          { label: 'Delete project', icon: <TrashIcon />, danger: true, onSelect: () => setDialog('delete') },
        ]} />
      </PageHeader>
      <FilterBar board={board} views={views} active={active} onActive={(id) => void save({ view: id })} filter={filter} saved={dirty ? base : null} sharedBoard={!!active && !isPersonal(active)} onFilter={setFilter} people={people} agents={agents} labels={labels}
        query={query} onQuery={setQuery} onOpen={setSelected} onSave={() => void saveView()} narrow={narrow} searchRef={search} />

      <div className="relative flex min-h-0 flex-1">
        {asList ? (
          <>
            <ItemList board={board} groups={groups} now={now} name={name} selected={selected} onOpen={setSelected}
              className={beside ? 'shrink-0 border-r border-line' : 'flex-1'} width={beside ? listWidth : undefined}
              empty={<EmptyState icon={<BoardIcon />} title={query ? `Nothing matches “${query}”` : total ? 'Nothing here right now' : 'Nothing in this project yet'}
                action={narrowing(filter) > 0 || query ? <Button onClick={() => { setQuery(''); setFilter({ types: filter.types }); }}>Clear filters</Button> : undefined}>
                {total ? 'When an item matches this board, it shows here.' : 'Add an item to start.'}
              </EmptyState>} />
            {beside && (selected && board.byId.has(selected) ? (
              <Detail key="detail" beside board={board} id={selected} now={now} name={name} people={people} agents={agents} labels={labels} onClose={close} onOpen={setSelected}
                onScope={(id) => { scope(id); setSelected(null); }} onEditType={(slug) => setSettings(slug)} onLayout={(slug) => setBuilding({ slug, fromSettings: false })} width={width - listWidth}
                panes={device.panes?.[board.byId.get(selected)!.type] ?? null} onPanes={(panes) => void setDevice({ ...device, panes: { ...device.panes, [board.byId.get(selected)!.type]: panes } })} />
            ) : <NothingPicked count={groups.reduce((sum, group) => sum + group.items.length, 0)} />)}
          </>
        ) : (
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          {total === 0 && !adding ? (
            <div className="flex flex-1 items-center justify-center bg-canvas p-6">
              <EmptyState icon={<BoardIcon />} title="Nothing on this board yet"
                action={<Button kind="primary" onClick={() => setAdding(first)}><span className="text-accent"><PlusIcon /></span>Add the first item</Button>}>
                New items land in {firstName}. Move each to the horizon that says when you mean to do it; how far along it is shows on its card.
              </EmptyState>
            </div>
          ) : total > 0 && shown === 0 && !adding ? (
            <div className="flex flex-1 items-center justify-center bg-canvas p-6">
              <EmptyState title={query ? `Nothing matches “${query}”` : 'Nothing matches these filters'}
                action={<span className="flex flex-wrap justify-center gap-2">
                  {query && <Button onClick={() => setQuery('')}>Clear search</Button>}
                  {narrowing(filter) > 0 && <Button onClick={() => setFilter({ types: filter.types })}>Clear filters</Button>}
                  {(filter.types?.length ?? 0) > 0 && !query && <Button onClick={() => setFilter({ ...filter, types: [] })}>Show all types</Button>}
                  <Button kind="ghost" onClick={() => setAdding(first)}><PlusIcon />Add an item</Button>
                </span>} />
            </div>
          ) : (
            <Board board={board} filter={filter} now={now} lanes={lanes} narrow={narrow} selected={selected} name={name} adding={adding} onAdding={setAdding}
              doneOpen={saved.doneOpen} onDoneOpen={(open) => void save({ doneOpen: open })} onOpen={setSelected} onScope={scope} />
          )}
        </main>
        )}
      </div>

      {selected && board.byId.has(selected) && !beside && (
        <Detail key="detail" backTo={asList ? 'List' : 'Board'} board={board} id={selected} now={now} name={name} people={people} agents={agents} labels={labels} onClose={close} onOpen={setSelected}
          onScope={(id) => { scope(id); setSelected(null); }} onEditType={(slug) => setSettings(slug)} onLayout={(slug) => setBuilding({ slug, fromSettings: false })} width={width}
          panes={device.panes?.[board.byId.get(selected)!.type] ?? null} onPanes={(panes) => void setDevice({ ...device, panes: { ...device.panes, [board.byId.get(selected)!.type]: panes } })} />
      )}
      {settings !== false && <Settings board={board} initial={settings} onClose={() => setSettings(false)} onLayout={(slug) => { setSettings(false); setBuilding({ slug, fromSettings: true }); }} />}
      {building && board.types.some((each) => each.slug === building.slug) && (
        <LayoutBuilder key={building.slug} board={board} type={board.types.find((each) => each.slug === building.slug)!}
          onClose={() => { if (building.fromSettings) setSettings(building.slug); setBuilding(null); }} />
      )}
      {dialog === 'share' && <ShareDialog entityId={project.entity_id} name={project.name} onClose={() => setDialog(null)} />}
      {dialog === 'delete' && (
        <DeleteDialog ids={[project.entity_id]} title={`Delete “${project.name}”?`} onClose={() => setDialog(null)} onDeleted={() => void host.open('/tracks')}
          what="the project with every work item in it, what their stages produced, and their comments" />
      )}
      {dialog === 'help' && (
        <ShortcutSheet onClose={() => setDialog(null)} shortcuts={[
          ['C', `Add an item to ${firstName}`], ['/', 'Search'], ['↑ ↓ ← →', 'Move between cards'], ['Enter', 'Open the focused card'], ['Del', 'Delete the focused card or the open item'], ['Esc', 'Back to the board from an item'], ['1 – 9', 'Switch tabs in the open item'],
          ['Shift ← →', 'Move the card to another horizon'], ['Shift ↑ ↓', 'Reorder the card in its horizon'], ['?', 'Show shortcuts'],
        ]} />
      )}
    </div>
  );
});

function ProjectPage({ entityId }: { entityId?: string | null }) {
  const project = useEntity(entityId, { suspend: true }) as ProjectEntity | null;
  const { principalEntityId } = useAuth();
  if (!usable(project)) return <Unavailable what="project" />;
  return <AppRoot className="h-full overflow-hidden bg-canvas text-fg"><ProjectBoard key={project.entity_id} project={project} me={principalEntityId ?? null} /></AppRoot>;
}

/** A work item's own address shows its project's board with the item open beside it. */
function WorkItemPage({ entityId }: { entityId?: string | null }) {
  const item = useEntity(entityId, { suspend: true }) as WorkItemEntity | null;
  const project = useEntity(item?.parent_id ?? undefined, { suspend: true }) as ProjectEntity | null;
  const { principalEntityId } = useAuth();
  if (!usable(item) || !usable(project)) return <Unavailable what="work item" />;
  return <AppRoot className="h-full overflow-hidden bg-canvas text-fg"><ProjectBoard key={project.entity_id} project={project} initialItem={item.entity_id} me={principalEntityId ?? null} /></AppRoot>;
}

export const ProjectView = defineView('tracks.project', ProjectPage, { for: { default: [PROJECT] }, label: 'Board', fallback: <BoardSkeleton /> });
export const WorkItemView = defineView('tracks.work_item', WorkItemPage, { for: { default: [WORK_ITEM] }, label: 'Work item', fallback: <BoardSkeleton /> });
