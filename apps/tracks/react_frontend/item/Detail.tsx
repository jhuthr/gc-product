// One item, as a page over the board (Escape goes back). Its head says what it is, how far along it is and
// whose move it is; under it are its tabs, as its type lays them out (model/layout.ts, layoutOf): its stages, the
// overview, the agent's conversation, its artifacts, its sandbox, and what it links to elsewhere. On a wide
// screen the reader can split the item to keep a second tab in sight beside the first.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Loading } from '@graphcore/react-kernel';

import { TracksStrategies } from '../generated/strategies';
import { kernel, useAct } from '../hooks/act';
import {
  ancestorsOf, childrenOf, descendantsOf, labelOf, layoutOf, stateOf, tabId, tabName, typeOf, type Board, type Tab,
  type WorkItemEntity,
} from '../model';
import { DeleteDialog, takesWithIt } from '../shell/dialogs';
import { Pane } from '../shell/Pane';
import { FOCUS, IconButton } from '../ui';
import { Menu } from '../ui/floating';
import { BackIcon, CheckIcon, DotsIcon, LinkIcon, PanelIcon, TabIcon, TrashIcon, XIcon } from '../ui/icons';
import { TypeMark } from '../ui/marks';
import { useToast } from '../ui/toasts';
import { AgentPanel, AttachedPanel, useConversations } from './Agent';
import { Head, Title } from './Head';
import { LinkedPanel } from './Linked';
import { Overview } from './Overview';
import { ArtifactsPanel } from './stages/ArtifactsPanel';
import { StagesPanel } from './stages/StagesPanel';

/** Which tabs a reader has open on items of one type, kept in their browser: one, or two side by side. */
export interface Panes { main: string; side: string | null; ratio?: number }

export function Detail({ board, id, now, name, people, agents, labels, onClose, onOpen, onScope, onEditType, onLayout, width, panes, onPanes, beside = false, backTo = 'Board' }: {
  board: Board; id: string; now: number; name: (id: string | null) => string;
  people: { id: string; name: string }[]; agents: { id: string; name: string }[]; labels: string[];
  onClose: () => void; onOpen: (id: string) => void; onScope: (id: string | null) => void; onEditType: (slug: string) => void;
  onLayout: (slug: string) => void; width: number; panes: Panes | null; onPanes: (panes: Panes) => void;
  /** Open beside a list rather than over the board: it fills its place, and there is no way back to show. */
  beside?: boolean;
  /** What the back button goes back to. */
  backTo?: string;
}) {
  const item = board.byId.get(id);
  const { act } = useAct();
  const toast = useToast();
  const [deleting, setDeleting] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!item) onClose(); }, [item, onClose]);
  const type = item ? typeOf(board, item.type) : null;
  const layout = type ? layoutOf(type) : null;
  const tabs = layout?.tabs ?? [];
  const find = (tab: string | null | undefined) => tabs.find((each) => tabId(each) === tab) ?? null;
  const main = find(panes?.main) ?? tabs[0];
  // Two tabs side by side only where there is room for both.
  const roomy = width >= 1080;
  const side = roomy && main && panes?.side && panes.side !== tabId(main) ? find(panes.side) : null;
  const ratio = Math.min(64, Math.max(28, panes?.ratio ?? 42));
  const set = (next: Partial<Panes>) => onPanes({ main: tabId(main), side: side ? tabId(side) : null, ratio, ...next });
  /** Opening, in one pane, the tab the other pane shows swaps the two. */
  const openMain = (tab: string) => set(side && tab === tabId(side) ? { main: tab, side: tabId(main) } : { main: tab });
  const openSide = (tab: string) => set(tab === tabId(main) ? { main: side ? tabId(side) : tabId(main), side: tab } : { side: tab });
  const split = () => {
    const pick = tabs.find((each) => each.kind === 'agent' && each !== main) ?? tabs.find((each) => each !== main);
    if (pick) set({ side: tabId(pick) });
  };

  // Delete or Backspace asks to delete the open item; 1–9 open its tabs. Neither while something is typed or a dialog is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
      if (document.querySelector('dialog[open], [role=menu], [role=listbox], [data-builder]')) return;
      const tab = /^[1-9]$/.test(event.key) ? tabs[Number(event.key) - 1] : null;
      if (tab) { event.preventDefault(); openMain(tabId(tab)); return; }
      if (event.key !== 'Delete' && event.key !== 'Backspace') return;
      event.preventDefault();
      setDeleting(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  if (!item || !type || !layout || !main) return null;
  const state = stateOf(board, item, now);
  const label = labelOf(board.project, item);
  const children = childrenOf(board, id);
  const under = new Set([id, ...descendantsOf(board, id).map((each) => each.entity_id)]);
  const heading = (
    <>
      <TypeMark type={type} /><span className="shrink-0 font-mono text-[11px] text-muted">{label}</span>
      <span className="min-w-0 truncate font-semibold tracking-tight">{item.title}</span>
    </>
  );
  const shown = (tab: string) => tabId(main) === tab || (!!side && tabId(side) === tab);
  // Where the stages are: their own tab, or else first on the overview.
  const stagesAt = find('stages') ? 'stages' : 'overview';
  /** Shows the stage the item is in. */
  const toStage = () => {
    if (!shown(stagesAt)) openMain(stagesAt);
    window.setTimeout(() => document.querySelector<HTMLElement>('[data-detail] [aria-current="step"]')?.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
  };
  const copy = () => void navigator.clipboard?.writeText(`${window.location.origin}/e/${id.replace('gc://', '')}`).then(() => toast.say(`Link to ${label} copied`), () => undefined);
  const drag = (event: React.PointerEvent) => {
    const box = frame.current?.getBoundingClientRect();
    if (!box) return;
    event.preventDefault();
    const move = (at: PointerEvent) => set({ ratio: Math.round(((box.right - at.clientX) / box.width) * 100) });
    const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); document.body.style.removeProperty('user-select'); };
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  };
  const body = (tab: Tab) => (
    <Loading fallback={<div className="flex flex-col gap-3 p-6"><div className="tracks-shimmer h-5 w-1/3 rounded-control" /><div className="tracks-shimmer h-24 rounded-control" /></div>}>
      {tab.kind === 'stages' ? <StagesPanel key={`st-${id}`} board={board} item={item} state={state} now={now} name={name} onTab={openMain} onEditType={onEditType} />
        : tab.kind === 'overview' ? <Overview board={board} item={item} layout={layout} state={state} now={now} name={name} people={people} agents={agents} labels={labels} onOpen={onOpen} onScope={onScope} onEditType={onEditType} onTab={openMain} />
        : tab.kind === 'agent' ? <AgentPanel key={`a-${id}`} board={board} item={item} agents={agents} now={now} name={name} />
          : tab.kind === 'artifacts' ? <ArtifactsPanel key={`h-${id}`} board={board} item={item} state={state} now={now} name={name} />
            : tab.kind === 'sandbox' ? <AttachedPanel key={`s-${id}`} board={board} item={item} kind="sandbox" title={tabName(tab)} />
              : <LinkedPanel key={`${tabId(tab)}-${id}`} item={item} tab={tab} />}
    </Loading>
  );

  return (
    <section aria-label={`${label}: ${item.title}`} data-detail tabIndex={-1}
      className={`flex min-h-0 flex-col bg-surface outline-none ${beside ? 'min-w-0 flex-1' : 'tracks-fade absolute inset-0 z-30'}`}
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented) { e.stopPropagation(); onClose(); } }}>
      <header className="flex h-11 shrink-0 items-center gap-1.5 border-b border-line-soft pl-2 pr-2">
        {!beside && (
          <>
            <button type="button" onClick={onClose} title={`Back to the ${backTo.toLowerCase()} (Esc)`}
              className={`inline-flex h-7.5 shrink-0 items-center gap-1 rounded-control pl-1 pr-2 text-sm font-medium text-muted touch:min-h-tap hover:bg-surface-2 hover:text-fg ${FOCUS}`}>
              <BackIcon />{backTo}
            </button>
            <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-line" />
          </>
        )}
        <nav aria-label="Items above" className="flex min-w-0 flex-1 items-center text-xs text-muted">
          {ancestorsOf(board, id).map((parent) => (
            <span key={parent.entity_id} className="flex min-w-0 items-center">
              <button type="button" onClick={() => onOpen(parent.entity_id)} title={`Open ${parent.title}`} className={`min-w-0 truncate rounded-control hover:text-fg hover:underline ${FOCUS}`}>{parent.title}</button>
              <span aria-hidden className="px-1.5 text-muted/70">/</span>
            </span>
          ))}
          <span className="flex shrink-0 items-center gap-1.5"><TypeMark type={type} /><span className="font-mono text-[11px] text-fg">{label}</span></span>
        </nav>
        <IconButton label="Copy a link to this item" onClick={copy}><LinkIcon /></IconButton>
        <Menu label="Item actions" icon={<DotsIcon />} items={[
          item.done_at ? { label: 'Reopen', onSelect: () => void act(TracksStrategies.reopenWorkItem(id)) }
            : { label: 'Mark done', icon: <CheckIcon />, onSelect: () => void act(TracksStrategies.completeWorkItem(id)) },
          ...(children.length ? [{ label: 'Show what is under it on the board', onSelect: () => onScope(id) }] : []),
          { label: `Customize the ${type.name} layout`, icon: <PanelIcon />, onSelect: () => onLayout(type.slug) },
          { label: 'Delete (Del)', icon: <TrashIcon />, danger: true, onSelect: () => setDeleting(true) },
        ]} />
        <IconButton label="Close" onClick={onClose}><XIcon /></IconButton>
      </header>

      <div className="flex shrink-0 flex-col gap-2.5 px-4 pb-3 pt-4 md:px-6">
        <Title key={id} value={item.title} onSave={(title) => void act(TracksStrategies.updateWorkItem(id, { title }))} />
        <Head board={board} item={item} state={state} now={now} name={name} agents={agents} onStage={toStage} quiet={shown(stagesAt)}
          onAgent={() => { if (find('agent') && !shown('agent')) openMain('agent'); }} />
      </div>

      <div ref={frame} className="flex min-h-0 flex-1 border-t border-line">
        <Pane label={side ? 'Left side' : 'Item'} heading={heading} className="flex-1"
          strip={(actions, full) => (
            <TabStrip label={side ? 'Tabs on the left' : 'Tabs'} tabs={tabs} current={main} other={full ? null : side} item={item} onPick={openMain} numbered
              end={<span className="mb-1.5 flex items-center gap-1">
                {roomy && tabs.length > 1 && !side && !full && (
                  <button type="button" onClick={split} title="Show a second tab beside this one"
                    className={`inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-control px-2 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg ${FOCUS}`}>
                    <PanelIcon />Split view
                  </button>
                )}
                {actions}
              </span>} />
          )}>
          <div role="tabpanel" aria-label={tabName(main)} className="min-h-0 flex-1">{body(main)}</div>
        </Pane>
        {side && (
          <>
            <div role="separator" aria-orientation="vertical" aria-label="Resize the two sides" onPointerDown={drag}
              className="group/split relative w-px shrink-0 cursor-col-resize bg-line before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-['']">
              <span aria-hidden className="absolute inset-y-0 -left-px w-[3px] bg-accent opacity-0 transition-opacity group-hover/split:opacity-100" />
            </div>
            <Pane label="Right side" heading={heading} style={{ width: `${ratio}%` }} className="shrink-0"
              strip={(actions, full) => (
                <TabStrip label="Tabs on the right" tabs={tabs} current={side} other={full ? null : main} item={item} onPick={openSide}
                  end={<span className="mb-1.5 flex items-center gap-1">{actions}{!full && <IconButton label="Close the right side" onClick={() => set({ side: null })}><XIcon /></IconButton>}</span>} />
              )}>
              <div role="tabpanel" aria-label={tabName(side)} className="min-h-0 flex-1">{body(side)}</div>
            </Pane>
          </>
        )}
      </div>
      {deleting && (
        <DeleteDialog ids={[id]} title={`Delete ${label}?`} what={takesWithIt(under.size - 1)} onClose={() => setDeleting(false)} onDeleted={onClose} request={kernel.remove} />
      )}
    </section>
  );
}

/**
 * A pane's tabs. The tab the other pane shows stays listed, marked, and opening it swaps the two. The agent's
 * tab pulses while a conversation in the item is running.
 */
function TabStrip({ label, tabs, current, other, item, onPick, numbered = false, end }: {
  label: string; tabs: Tab[]; current: Tab; other: Tab | null; item: WorkItemEntity; onPick: (tab: string) => void; numbered?: boolean; end?: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const running = useConversations(item.entity_id).some((each) => each.status === 'running');
  const move = (event: React.KeyboardEvent) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const at = tabs.indexOf(current);
    const next = tabs[(at + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    onPick(tabId(next));
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-tab="${tabId(next)}"]`)?.focus());
  };
  return (
    <div className="flex h-11 shrink-0 items-end gap-2 border-b border-line-soft pl-2 pr-2 md:pl-4">
      <div ref={root} role="tablist" aria-label={label} onKeyDown={move} className="-mb-px flex min-w-0 flex-1 items-end overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
        {tabs.map((tab, index) => {
          const on = tab === current;
          const elsewhere = tab === other;
          return (
            <button key={tabId(tab)} role="tab" type="button" data-tab={tabId(tab)} aria-selected={on} tabIndex={on ? 0 : -1} onClick={() => onPick(tabId(tab))}
              title={`${tabName(tab)}${numbered && index < 9 ? ` (${index + 1})` : ''}${elsewhere ? ': open on the other side' : ''}`}
              className={`flex h-11 shrink-0 items-center gap-1.5 border-b-[3px] px-2.5 text-sm outline-none transition-colors focus-visible:bg-surface-2 ${on ? 'border-accent font-semibold text-fg' : `border-transparent font-medium hover:text-fg ${elsewhere ? 'text-muted/70' : 'text-muted'}`}`}>
              <span aria-hidden className={on ? 'text-accent' : ''}><TabIcon tab={tab} /></span>
              {tabName(tab)}
              {tab.kind === 'agent' && running && <span aria-label="working" className="tracks-pulse size-1.5 rounded-full bg-accent" />}
              {elsewhere && <span className="sr-only">, open on the other side</span>}
            </button>
          );
        })}
      </div>
      {end}
    </div>
  );
}

