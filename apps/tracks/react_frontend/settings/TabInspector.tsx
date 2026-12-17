// The layout builder's inspector: the selected tab's name, what it links, its sections and its position.

import { arrayMove } from '@dnd-kit/sortable';

import { LINKABLE, SECTIONS, linkable, tabName, type Section, type Tab } from '../model';
import { Button, IconButton, LABEL, TextInput, Toggle } from '../ui';
import { Picker } from '../ui/floating';
import { ChevronIcon, TabIcon, TrashIcon, TypeIcon } from '../ui/icons';
import { KEY, kindOf, type Draft } from './layoutDraft';

export function Inspector({ tab, at, count, keys, fresh, savedKey, sections, onSections, sandbox, onSandbox, onChange, onMove, onRemove }: {
  tab: Draft; at: number; count: number; keys: string[]; fresh: boolean; savedKey?: string;
  sections: Section[]; onSections: (sections: Section[]) => void; sandbox: boolean; onSandbox: (on: boolean) => void;
  onChange: (patch: Partial<Tab>) => void; onMove: (to: number) => void; onRemove: () => void;
}) {
  const what = linkable(tab.accepts);
  const own = tab.kind === 'linked' ? what.name : kindOf(tab.kind).name;
  const taken = tab.kind === 'linked' && keys.filter((key) => key === tab.key).length > 1;
  const badKey = tab.kind === 'linked' && !KEY.test(tab.key ?? '');
  const hidden = SECTIONS.filter((each) => !sections.includes(each.id));
  const label = 'flex flex-col gap-1.5 text-xs font-medium text-muted';

  return (
    <div className="flex flex-col gap-5 p-4 md:p-5">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-accent/10 text-accent"><TabIcon tab={tab} /></span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="truncate text-base font-semibold tracking-tight">{tabName(tab)}</h2>
          <p className="text-xs text-muted">{tab.kind === 'linked' ? `Shows the ${what.name.toLowerCase()} each item links. It stays where it lives, with its own access.` : kindOf(tab.kind).hint}</p>
        </div>
      </div>

      <label className={label}>Name
        <TextInput value={tab.name} placeholder={own} maxLength={40} onChange={(e) => onChange({ name: e.target.value })} className="text-base md:text-sm" />
      </label>

      {tab.kind === 'linked' && (
        <>
          <div className={label}>Links to
            <Picker label="What it links to" value={tab.accepts ?? 'any'} onChange={(value) => onChange({ accepts: value === 'any' ? null : value })}
              options={LINKABLE.map((each) => ({ value: each.value ?? 'any', label: each.name, icon: <TypeIcon type={each.value} /> }))} />
          </div>
          <label className={label}>Key
            <TextInput value={tab.key ?? ''} spellCheck={false} aria-invalid={taken || badKey} maxLength={32}
              onChange={(e) => onChange({ key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') })} className="font-mono text-base md:text-sm" />
            <span className={`font-normal ${taken || badKey ? 'text-bad' : 'text-muted'}`}>
              {taken ? 'Another tab already shows this key.' : badKey ? 'A letter first, then letters, digits and _.' : fresh ? 'Follows the name until you change it. Each item keeps its link under this key; agents read it by this name.' : 'Each item keeps its link under this key; agents read it by this name.'}
            </span>
          </label>
          {savedKey && tab.key !== savedKey && !taken && !badKey && (
            <p className="rounded-control bg-warn/13 px-3 py-2 text-xs text-fg">Items that already link a {what.name.toLowerCase()} keep it under <code className="font-mono">{savedKey}</code>, so this tab will show empty on them.</p>
          )}
        </>
      )}

      {tab.kind === 'sandbox' && (
        <div className="flex items-start justify-between gap-3 rounded-control border border-line-soft p-3">
          <div className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Make one when the item starts</span>
            <span className="text-xs text-muted">Otherwise the tab offers to add one by hand.</span>
          </div>
          <Toggle on={sandbox} onChange={onSandbox} label="Make a sandbox when the owner starts an item" />
        </div>
      )}

      {tab.kind === 'overview' && (
        <div className="flex flex-col gap-2">
          <h3 className={`${LABEL} text-muted`}>Sections</h3>
          <ul className="flex flex-col gap-1">
            {sections.map((section, index) => (
              <li key={section} className="flex h-10 items-center gap-2 rounded-control border border-line-soft pl-2.5 pr-1">
                <input type="checkbox" checked aria-label={`Show ${SECTIONS.find((each) => each.id === section)!.name}`} onChange={() => onSections(sections.filter((each) => each !== section))} className="size-4 accent-[var(--color-accent)]" />
                <span className="min-w-0 flex-1 truncate text-sm">{SECTIONS.find((each) => each.id === section)!.name}</span>
                <IconButton label="Move up" disabled={index === 0} onClick={() => onSections(arrayMove(sections, index, index - 1))}><span className="-rotate-90"><ChevronIcon /></span></IconButton>
                <IconButton label="Move down" disabled={index === sections.length - 1} onClick={() => onSections(arrayMove(sections, index, index + 1))}><span className="rotate-90"><ChevronIcon /></span></IconButton>
              </li>
            ))}
            {hidden.map((each) => (
              <li key={each.id} className="flex h-10 items-center gap-2 rounded-control border border-dashed border-line-soft pl-2.5 pr-1 text-muted">
                <input type="checkbox" checked={false} aria-label={`Show ${each.name}`} onChange={() => onSections([...sections, each.id])} className="size-4 accent-[var(--color-accent)]" />
                <span className="min-w-0 flex-1 truncate text-sm">{each.name}</span><span className="pr-2 text-xs">Hidden</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">The details (horizon, owner, agent, labels) always show beside them. Without a Stages tab, the stages come first here.</p>
        </div>
      )}

      <div className="flex flex-col gap-2 border-t border-line-soft pt-4">
        <h3 className={`${LABEL} text-muted`}>Position</h3>
        <div className="flex items-center gap-2">
          <span className="flex-1 text-sm">{at === 0 ? 'First: items open on this tab' : `Tab ${at + 1} of ${count}`}</span>
          <IconButton label="Move left" disabled={at === 0} onClick={() => onMove(at - 1)}><span className="rotate-180"><ChevronIcon /></span></IconButton>
          <IconButton label="Move right" disabled={at === count - 1} onClick={() => onMove(at + 1)}><ChevronIcon /></IconButton>
        </div>
        {at > 0 && <Button size="sm" className="self-start" onClick={() => onMove(0)}>Open items on this tab</Button>}
      </div>

      <div className="border-t border-line-soft pt-4">
        {tab.kind === 'overview'
          ? <p className="text-xs text-muted">Every item keeps its overview.</p>
          : <Button kind="ghost" className="-ml-2 text-bad" onClick={onRemove}><TrashIcon />Remove this tab</Button>}
      </div>
    </div>
  );
}
