// The layout builder: how an item of one type looks when it is open, built on a picture of the item itself.
// Tabs are added from the palette, dragged into order on the picture (an item opens on the first), and the
// selected tab is set in the inspector beside it. Nothing is saved until Save; Reset goes back to what the
// type's stages suggest.

import { useMemo, useRef, useState, type ReactNode } from 'react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, arrayMove, horizontalListSortingStrategy, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import {
  LINKABLE, SECTIONS, defaultLayout, keyFrom, layoutOf, linkable, sameLayout, tabName, type Attachable, type Board,
  type Layout, type Section, type Tab, type TabKind, type WorkItemTypeEntity,
} from '../model';
import { Button, FOCUS, IconButton, LABEL } from '../ui';
import { Menu, Modal } from '../ui/floating';
import { BackIcon, DotsIcon, PlusIcon, TabIcon, UndoIcon } from '../ui/icons';
import { TypeMark } from '../ui/marks';
import { BUILT_IN, KEY, drafted, kindOf, plain, type Draft } from './layoutDraft';
import { TabPreview } from './LayoutPreview';
import { Inspector } from './TabInspector';

export function LayoutBuilder({ board, type, onClose }: { board: Board; type: WorkItemTypeEntity; onClose: () => void }) {
  const { act, busy } = useAct();
  const saved = useMemo(() => layoutOf(type), [type]);
  const savedDefault = !type.layout?.tabs?.length;
  const savedAttaches = type.attaches ?? [];
  const [tabs, setTabs] = useState<Draft[]>(() => saved.tabs.map(drafted));
  const [sections, setSections] = useState<Section[]>(saved.sections);
  const [attaches, setAttaches] = useState<Attachable[]>(savedAttaches);
  const [isDefault, setIsDefault] = useState(savedDefault);
  const [selected, setSelected] = useState(() => tabs[0].uid);
  const [leaving, setLeaving] = useState(false);
  // Keys of linked tabs added here follow their name until someone edits the key; keys already saved never move by themselves.
  const fresh = useRef(new Set<string>());
  const savedKeys = useRef(new Map(tabs.filter((each) => each.kind === 'linked').map((each) => [each.uid, each.key!])));

  const layout: Layout = { tabs: tabs.map(plain), sections };
  const dirty = !sameLayout(layout, saved) || isDefault !== savedDefault || [...attaches].sort().join() !== [...savedAttaches].sort().join();
  const tab = tabs.find((each) => each.uid === selected) ?? tabs[0];
  const at = tabs.indexOf(tab);
  const keys = tabs.filter((each) => each.kind === 'linked').map((each) => each.key!);
  const problem = tabs.some((each) => each.kind === 'linked' && (!KEY.test(each.key ?? '') || keys.filter((key) => key === each.key).length > 1));
  const used = board.items.filter((item) => item.type === type.slug).length;

  const edit = (next: Draft[]) => { setTabs(next); setIsDefault(false); };
  const change = (patch: Partial<Tab>) => edit(tabs.map((each) => (each.uid === tab.uid ? { ...each, ...patch } : each)));
  const move = (from: number, to: number) => edit(arrayMove(tabs, from, to));
  const add = (kind: TabKind, accepts: string | null = null) => {
    const name = kind === 'linked' ? linkable(accepts).name : '';
    const next = drafted(kind === 'linked' ? { kind, name, key: keyFrom(name, keys), accepts } : { kind, name });
    if (kind === 'linked') fresh.current.add(next.uid);
    edit([...tabs, next]);
    setSelected(next.uid);
  };
  const remove = () => {
    if (tab.kind === 'overview') return;
    if (tab.kind === 'sandbox') setAttaches(attaches.filter((each) => each !== 'sandbox'));
    const rest = tabs.filter((each) => each.uid !== tab.uid);
    edit(rest);
    setSelected(rest[Math.max(0, at - 1)].uid);
  };
  const reset = () => {
    const next = defaultLayout({ stages: type.stages, attaches }).tabs.map(drafted);
    setTabs(next); setSections(SECTIONS.map((each) => each.id)); setIsDefault(true); setSelected(next[0].uid);
  };
  const save = async () => {
    if (problem) return;
    const done = await act(TracksStrategies.updateWorkItemType(type.entity_id, { layout: isDefault ? {} : layout, attaches }));
    if (done) onClose();
  };
  const leave = () => (dirty ? setLeaving(true) : onClose());
  const has = (kind: TabKind) => tabs.some((each) => each.kind === kind);
  const addable = [
    ...BUILT_IN.map((kind) => ({ key: kind, kind, accepts: null as string | null, name: kindOf(kind).name, hint: kindOf(kind).hint, taken: has(kind) })),
    ...LINKABLE.map((each) => ({ key: `linked:${each.value}`, kind: 'linked' as TabKind, accepts: each.value, name: each.name, hint: each.hint, taken: false })),
  ];
  const addMenu = addable.filter((each) => !each.taken).map((each) => ({
    label: each.kind === 'linked' ? `Linked ${each.name.toLowerCase()}` : each.name, icon: <TabIcon tab={{ kind: each.kind, accepts: each.accepts }} />, onSelect: () => add(each.kind, each.accepts),
  }));

  return (
    <section data-builder aria-label={`${type.name} layout`} className="tracks-fade absolute inset-0 z-40 flex min-h-0 flex-col bg-canvas"
      onKeyDown={(e) => { if (e.key === 'Escape' && !e.defaultPrevented && !leaving) { e.stopPropagation(); leave(); } }}>
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface pl-2 pr-3 pt-safe">
        <IconButton label="Back" onClick={leave}><BackIcon /></IconButton>
        <TypeMark type={type} />
        <h1 className="min-w-0 truncate text-base font-bold tracking-tight">{type.name} layout</h1>
        {dirty && <span className="hidden shrink-0 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-muted sm:inline">Unsaved</span>}
        <span className="flex-1" />
        <span className="hidden text-xs text-muted lg:inline">{used ? `${used} ${used === 1 ? 'item uses' : 'items use'} it` : 'No item uses it yet'}</span>
        <Button kind="ghost" className="max-md:hidden" disabled={isDefault} onClick={reset} title="Go back to the tabs this type's stages suggest"><UndoIcon />Reset to default</Button>
        <Button className="max-md:hidden" onClick={leave}>Cancel</Button>
        <span className="md:hidden"><Menu label="More" icon={<DotsIcon />} items={[{ label: 'Reset to default', icon: <UndoIcon />, onSelect: reset }, { label: 'Cancel', onSelect: leave }]} /></span>
        <Button kind="primary" disabled={!dirty || busy || problem} onClick={() => void save()}>Save</Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden">
        <aside aria-label="Add a tab" className="hidden w-64 shrink-0 flex-col gap-5 overflow-y-auto border-r border-line bg-surface p-4 lg:flex">
          <Palette title="Built in" items={addable.filter((each) => each.kind !== 'linked')} onAdd={add} />
          <Palette title="Linked from elsewhere" items={addable.filter((each) => each.kind === 'linked')} onAdd={add}
            note="Each item links its own: a design doc, a diagram, a spec. It stays where it lives." />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col gap-3 px-3 py-4 md:px-8 md:py-8 lg:overflow-y-auto">
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className={`${LABEL} text-muted`}>Preview</h2>
              <p className="text-xs text-muted">Drag tabs to reorder. Items open on the first tab.</p>
            </div>
            <MockItem type={type} tabs={tabs} selected={tab} onSelect={setSelected} onMove={move} addMenu={addMenu}>
              <TabPreview tab={tab} type={type} sections={sections} tabs={tabs} />
            </MockItem>
          </div>
        </main>

        <aside aria-label="Selected tab" className="w-full shrink-0 border-t border-line bg-surface lg:w-80 lg:overflow-y-auto lg:border-l lg:border-t-0">
          <Inspector key={tab.uid} tab={tab} at={at} count={tabs.length} keys={keys} fresh={fresh.current.has(tab.uid)} savedKey={savedKeys.current.get(tab.uid)}
            sections={sections} onSections={(next) => { setSections(next); setIsDefault(false); }}
            sandbox={attaches.includes('sandbox')} onSandbox={(on) => setAttaches(on ? [...new Set([...attaches, 'sandbox' as const])] : attaches.filter((each) => each !== 'sandbox'))}
            onChange={(patch) => {
              if ('key' in patch) fresh.current.delete(tab.uid);
              const follow = tab.kind === 'linked' && 'name' in patch && fresh.current.has(tab.uid);
              change(follow ? { ...patch, key: keyFrom(patch.name || linkable(tab.accepts).name, keys.filter((key) => key !== tab.key)) } : patch);
            }}
            onMove={(to) => move(at, to)} onRemove={remove} />
        </aside>
      </div>

      {leaving && (
        <Modal title="Discard your changes?" onClose={() => setLeaving(false)} width="max-w-sm"
          footer={<><Button onClick={() => setLeaving(false)}>Keep editing</Button><Button kind="danger" autoFocus onClick={onClose}>Discard</Button></>}>
          <p className="text-sm text-muted">The {type.name} layout goes back to how it was saved.</p>
        </Modal>
      )}
    </section>
  );
}

function Palette({ title, items, onAdd, note }: {
  title: string; note?: string; onAdd: (kind: TabKind, accepts: string | null) => void;
  items: { key: string; kind: TabKind; accepts: string | null; name: string; hint: string; taken: boolean }[];
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <h2 className={`${LABEL} px-1 text-muted`}>{title}</h2>
      {note && <p className="px-1 pb-1 text-xs text-muted">{note}</p>}
      {items.map((each) => (
        <button key={each.key} type="button" disabled={each.taken} onClick={() => onAdd(each.kind, each.accepts)} title={each.hint}
          className={`group flex items-center gap-2.5 rounded-control border border-line-soft px-2.5 py-2 text-left transition-colors enabled:hover:border-line enabled:hover:bg-surface-2 disabled:cursor-default ${FOCUS}`}>
          <span className={`flex size-8 shrink-0 items-center justify-center rounded-control ${each.taken ? 'bg-surface-2 text-muted/70' : 'bg-accent/10 text-accent'}`}>
            <TabIcon tab={{ kind: each.kind, accepts: each.accepts }} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className={`truncate text-sm font-medium ${each.taken ? 'text-muted' : 'text-fg'}`}>{each.name}</span>
            <span className="truncate text-xs text-muted">{each.taken ? 'Added' : each.hint}</span>
          </span>
          {!each.taken && <span aria-hidden className="text-muted opacity-0 transition-opacity group-hover:opacity-100"><PlusIcon /></span>}
        </button>
      ))}
    </div>
  );
}

/** A picture of an item of the type, with its real stages, whose tabs are the layout being built. */
function MockItem({ type, tabs, selected, onSelect, onMove, addMenu, children }: {
  type: WorkItemTypeEntity; tabs: Draft[]; selected: Draft; onSelect: (uid: string) => void; onMove: (from: number, to: number) => void;
  addMenu: { label: string; icon: ReactNode; onSelect: () => void }[]; children: ReactNode;
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  const end = (event: DragEndEvent) => {
    const from = tabs.findIndex((each) => each.uid === event.active.id);
    const to = tabs.findIndex((each) => each.uid === event.over?.id);
    if (from >= 0 && to >= 0 && from !== to) onMove(from, to);
  };
  const stages = [...type.stages.map((stage) => stage.name), 'Done'];
  return (
    <div className="overflow-hidden rounded-window border border-line bg-surface shadow-[0_12px_32px_-16px_color-mix(in_srgb,var(--color-fg)_35%,transparent)]">
      <div aria-hidden className="flex h-9 items-center gap-2 border-b border-line-soft px-3 text-xs text-muted">
        <BackIcon /><span>Board</span><span className="mx-1 h-3.5 w-px bg-line" /><TypeMark type={type} />
        <span className="font-mono text-[11px] text-fg">{type.slug.slice(0, 4).toUpperCase()}-12</span>
      </div>
      <div aria-hidden className="flex flex-col gap-2.5 px-4 pb-3 pt-4 md:px-5">
        <p className="text-lg font-bold tracking-tight text-fg md:text-xl">An example {type.name.toLowerCase()}</p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-surface-2 px-2.5 text-xs font-semibold text-fg"><span className="size-1.5 rounded-full bg-accent" />In progress</span>
          {type.stages.length > 0 && (
            <ol className="flex min-w-0 items-center overflow-hidden text-xs">
              {stages.map((stage, index) => (
                <li key={`${stage}-${index}`} className="flex shrink-0 items-center">
                  {index > 0 && <span className={`mx-1.5 h-px w-3 ${index <= 1 ? 'bg-fg/40' : 'bg-fg/15'}`} />}
                  <span className={`flex items-center gap-1.5 ${index === 1 ? 'font-semibold text-fg' : 'text-muted'}`}>
                    <span className={`size-3 rounded-full border-[1.5px] ${index < 1 ? 'border-transparent bg-fg/55' : index === 1 ? 'border-accent' : 'border-fg/25'}`} />{stage}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
      <div className="flex h-11 items-end gap-1 border-y border-line-soft pl-2 pr-1.5 md:pl-3">
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={end}>
          <SortableContext items={tabs.map((each) => each.uid)} strategy={horizontalListSortingStrategy}>
            <div role="tablist" aria-label="Tabs, in order" className="-mb-px flex min-w-0 flex-1 items-end overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
              {tabs.map((each, index) => <MockTab key={each.uid} tab={each} first={index === 0} on={each === selected} onSelect={() => onSelect(each.uid)} />)}
            </div>
          </SortableContext>
        </DndContext>
        {addMenu.length > 0 && (
          <span className="mb-1.5 shrink-0">
            <Menu label="Add a tab" heading="Add a tab" icon={<span className="flex items-center gap-1 px-1 text-xs font-medium"><PlusIcon />Tab</span>} buttonClassName="w-auto" items={addMenu} />
          </span>
        )}
      </div>
      {/* On a phone the picture is cut short, so the selected tab's settings stay near it. */}
      <div aria-label={`Preview of the ${tabName(selected)} tab`}
        className="@container min-h-[22rem] bg-surface max-md:max-h-[22rem] max-md:overflow-hidden max-md:[mask-image:linear-gradient(to_bottom,black_75%,transparent)]">{children}</div>
    </div>
  );
}

function MockTab({ tab, first, on, onSelect }: { tab: Draft; first: boolean; on: boolean; onSelect: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: tab.uid });
  return (
    <button ref={setNodeRef} type="button" {...attributes} {...listeners} role="tab" aria-selected={on} aria-roledescription="draggable tab" onClick={onSelect}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      title={first ? `${tabName(tab)}: items open on this tab` : `${tabName(tab)}: drag to reorder`}
      className={`relative flex h-11 shrink-0 cursor-grab touch-none items-center gap-1.5 border-b-[3px] px-2.5 text-sm outline-none transition-colors active:cursor-grabbing focus-visible:bg-surface-2
        ${on ? 'border-accent font-semibold text-fg' : 'border-transparent font-medium text-muted hover:text-fg'} ${isDragging ? 'z-10 rounded-t-control bg-surface-2 shadow-sm' : ''}`}>
      <span aria-hidden className={on ? 'text-accent' : ''}><TabIcon tab={tab} /></span>
      {tabName(tab)}
      {first && <span className="rounded-full bg-surface-2 px-1.5 text-[10px] font-medium text-muted">opens first</span>}
    </button>
  );
}
