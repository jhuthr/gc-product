// What an item links to elsewhere (WorkItem.links): a design doc in its stack, a diagram in its folder, another
// work item. A linked tab shows the entity its key names, drawn by its own app's view; with nothing linked it
// offers to find one. The entity stays where it is and keeps its own access, so someone who cannot read it
// sees that something is linked, not what.

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { EntityView, Loading, useEntities, useEntity, useEntityQuery, type Entity } from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { LINKABLE, ago, idFromLink, linkable, tabName, usable, type Tab, type WorkItemEntity } from '../model';
import { useShownEntity } from '../shell/Pane';
import { FOCUS, IconButton } from '../ui';
import { Popover } from '../ui/floating';
import { LinkIcon, SearchIcon, TypeIcon, XIcon } from '../ui/icons';
import { EntityLink } from '../ui/marks';
import { useToast } from '../ui/toasts';

const typeName = (entity: Entity) => linkable(entity.entity_type_id ?? null).name;

/**
 * Finds an entity to link: the readable ones of the type the tab accepts, the most recently changed first,
 * filtered as you type; or one pasted as a link.
 */
function EntityPicker({ accepts, exclude = [], onPick, busy = false }: {
  accepts: string | null | undefined; exclude?: string[]; onPick: (id: string) => void; busy?: boolean;
}) {
  const types = accepts ? [accepts] : LINKABLE.flatMap((each) => (each.value ? [each.value] : []));
  const { ids, loading } = useEntityQuery({ typeIds: types, all: true });
  const entities = useEntities(ids).filter(usable).filter((each) => !exclude.includes(each.entity_id));
  const parents = useEntities([...new Set(entities.map((each) => each.parent_id).filter((id): id is string => !!id))]);
  const parentName = useMemo(() => new Map(parents.filter(usable).map((each) => [each.entity_id, each.display_name ?? ''])), [parents]);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const pasted = idFromLink(query);
  const words = query.trim().toLowerCase();
  const shown = (pasted ? [] : entities)
    .filter((each) => !words || (each.display_name ?? '').toLowerCase().includes(words))
    .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
    .slice(0, 60);
  const choices = pasted ? [pasted] : shown.map((each) => each.entity_id);
  const now = Date.now();
  const pick = (id: string | undefined) => { if (id && !busy) onPick(id); };
  const what = linkable(accepts);

  return (
    <div className="flex w-full flex-col overflow-hidden rounded-window border border-line bg-surface text-left shadow-xs">
      <div className="relative border-b border-line-soft">
        <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"><SearchIcon /></span>
        <input data-autofocus type="search" value={query} aria-label={`Find ${what.a}`} placeholder={`Find ${what.a}, or paste a link`} autoComplete="off"
          role="combobox" aria-expanded aria-controls="tracks-entity-choices" aria-activedescendant={choices[active] ? `pick-${active}` : undefined}
          onChange={(e) => { setQuery(e.target.value); setActive(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const next = Math.max(0, Math.min(choices.length - 1, active + (e.key === 'ArrowDown' ? 1 : -1)));
              setActive(next);
              list.current?.querySelector(`#pick-${next}`)?.scrollIntoView({ block: 'nearest' });
            } else if (e.key === 'Enter') { e.preventDefault(); pick(choices[active]); }
          }}
          className="h-11 w-full bg-transparent pl-9 pr-3 text-base text-fg outline-none placeholder:text-muted md:h-10 md:text-sm" />
      </div>
      <ul ref={list} id="tracks-entity-choices" role="listbox" aria-label={`${what.name} to link`} className="max-h-72 overflow-y-auto p-1">
        {pasted && (
          <li id="pick-0" role="option" aria-selected={active === 0}>
            <button type="button" disabled={busy} onClick={() => pick(pasted)}
              className={`flex min-h-tap w-full items-center gap-2.5 rounded-control px-2.5 text-left text-sm md:min-h-9 ${active === 0 ? 'bg-surface-2' : 'hover:bg-surface-2'}`}>
              <span className="text-muted"><LinkIcon /></span><span className="min-w-0 flex-1 truncate">Link the pasted address</span>
              <span className="truncate font-mono text-[11px] text-muted">{pasted.replace('gc://', '')}</span>
            </button>
          </li>
        )}
        {shown.map((each, index) => {
          const parent = each.parent_id ? parentName.get(each.parent_id) : '';
          return (
            <li key={each.entity_id} id={`pick-${index}`} role="option" aria-selected={active === index}>
              <button type="button" disabled={busy} onClick={() => pick(each.entity_id)} onMouseEnter={() => setActive(index)}
                className={`flex min-h-tap w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left md:min-h-9 ${active === index ? 'bg-surface-2' : ''}`}>
                <span className="shrink-0 text-muted"><TypeIcon type={each.entity_type_id} /></span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm text-fg">{each.display_name || 'Untitled'}</span>
                  <span className="truncate text-xs text-muted">{[!accepts && typeName(each), parent && `in ${parent}`].filter(Boolean).join(' · ')}</span>
                </span>
                {each.updated_at && <span className="shrink-0 text-xs text-muted">{ago(each.updated_at, now)}</span>}
              </button>
            </li>
          );
        })}
        {!pasted && !shown.length && (
          <li className="px-3 py-6 text-center text-sm text-muted">
            {loading ? 'Looking…' : words ? `Nothing you can open matches “${query.trim()}”.` : `There is no ${what.name.toLowerCase()} you can open yet.`}
          </li>
        )}
      </ul>
    </div>
  );
}

/** A tab with nothing in it yet: what would be here, and the move that puts it here. */
export function Blank({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 overflow-y-auto px-4 py-10 text-center md:px-8">
      {icon && <span className="flex size-11 items-center justify-center rounded-window bg-surface-2 text-muted">{icon}</span>}
      <div className="flex max-w-md flex-col gap-1">
        <p className="text-base font-semibold tracking-tight">{title}</p>
        {children && <p className="text-sm text-muted">{children}</p>}
      </div>
      {action}
    </div>
  );
}

/**
 * A linked tab: the entity the item links to under the tab's key, given the whole tab by its own app, under a
 * bar that names it and offers to open it elsewhere, change it or unlink it.
 */
export function LinkedPanel({ item, tab }: { item: WorkItemEntity; tab: Tab }) {
  const { act, busy } = useAct();
  const toast = useToast();
  const key = tab.key!;
  const target = item.links?.[key] ?? null;
  const entity = useEntity(target ?? undefined);
  const readable = !!target && usable(entity);
  const gone = !!entity?.deleted;
  useShownEntity(readable ? target : null);
  const what = linkable(tab.accepts);
  const name = tabName(tab);
  const link = async (id: string | null) => {
    const before = target;
    if (await act(TracksStrategies.setLink(item.entity_id, { key, entity_id: id })) && id === null && before) {
      toast.say(`Unlinked the ${name.toLowerCase()}`, { label: 'Undo', run: () => void act(TracksStrategies.setLink(item.entity_id, { key, entity_id: before })) });
    }
  };

  if (!target) {
    return (
      <Blank icon={<TypeIcon type={tab.accepts} />} title={`No ${name.toLowerCase()} linked yet`}
        action={<div className="w-full max-w-lg"><Loading fallback={<div className="tracks-shimmer h-40 rounded-window" />}><EntityPicker accepts={tab.accepts} exclude={[item.entity_id]} busy={busy} onPick={(id) => void link(id)} /></Loading></div>}>
        Link {what.a} from anywhere. It stays where it is, with its own access; this item only points to it.
      </Blank>
    );
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line-soft pl-3 pr-1.5 touch:h-12">
        <span className="shrink-0 text-muted"><TypeIcon type={readable ? entity.entity_type_id : tab.accepts} /></span>
        <span className="min-w-0 truncate text-sm font-medium">{readable ? entity.display_name || 'Untitled' : `A ${what.name.toLowerCase()} you cannot open`}</span>
        {readable && <span className="hidden shrink-0 text-xs text-muted sm:inline">{typeName(entity)}</span>}
        <span className="flex-1" />
        <Popover label={`Link another ${what.name.toLowerCase()}`} align="end" width="w-[min(28rem,calc(100vw-1rem))]" trigger={({ open, toggle, ref, id }) => (
          <button ref={ref} type="button" onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
            className={`inline-flex h-7 items-center rounded-control px-2 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg touch:min-h-tap ${open ? 'bg-surface-2 text-fg' : ''} ${FOCUS}`}>Change</button>
        )}>
          {(close) => <EntityPicker accepts={tab.accepts} exclude={[item.entity_id, target]} busy={busy} onPick={(id) => { close(); void link(id); }} />}
        </Popover>
        <IconButton label={`Unlink the ${name.toLowerCase()}`} disabled={busy} onClick={() => void link(null)}><XIcon /></IconButton>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {readable ? (
          <Loading fallback={<div className="p-6"><div className="tracks-shimmer h-32 rounded-window" /></div>}>
            <Framed type={entity.entity_type_id}><EntityView key={target} entityId={target} context={[item.entity_id]} slot={`linked-${key}`} className="h-full" /></Framed>
          </Loading>
        ) : (
          <Blank icon={<TypeIcon type={tab.accepts} />} title={gone ? `The linked ${what.name.toLowerCase()} was deleted` : `You cannot open this ${what.name.toLowerCase()}`}>
            {gone ? 'Link another one, or unlink it.' : 'It is linked here, but it is not shared with you. Ask whoever owns it to share it.'}
          </Blank>
        )}
      </div>
    </div>
  );
}

/** A document reads as a page on the canvas; anything else takes the tab as its own app draws it. */
function Framed({ type, children }: { type: string | null | undefined; children: ReactNode }) {
  if (type !== 'stacks.Document') return <>{children}</>;
  return (
    <div className="h-full overflow-y-auto bg-canvas px-3 py-4 md:px-6 md:py-6">
      <div className="mx-auto max-w-4xl">{children}</div>
    </div>
  );
}

/** What links to nothing yet, for a reader without a way to change it: the overview's list of what is linked. */
export function LinkedList({ item, tabs, onOpen }: { item: WorkItemEntity; tabs: Tab[]; onOpen: (key: string) => void }) {
  const links = Object.entries(item.links ?? {});
  const entities = useEntities(links.map(([, id]) => id));
  if (!links.length) return null;
  const byId = new Map(entities.filter(usable).map((each) => [each.entity_id, each]));
  return (
    <ul className="flex flex-col gap-0.5">
      {links.map(([key, id]) => {
        const tab = tabs.find((each) => each.kind === 'linked' && each.key === key);
        const entity = byId.get(id);
        return (
          <li key={key} className="flex min-w-0 items-center gap-2 text-sm">
            <span className="shrink-0 text-muted"><TypeIcon type={entity?.entity_type_id ?? tab?.accepts} /></span>
            {tab ? (
              <button type="button" onClick={() => onOpen(key)} className={`min-w-0 truncate rounded-control text-left hover:underline ${FOCUS}`}>{entity?.display_name || tabName(tab)}</button>
            ) : entity ? <EntityLink id={id} className="min-w-0 truncate">{entity.display_name || 'Untitled'}</EntityLink> : <span className="min-w-0 truncate text-muted">Something you cannot open</span>}
            <span className="shrink-0 font-mono text-[11px] text-muted">{key}</span>
          </li>
        );
      })}
    </ul>
  );
}
