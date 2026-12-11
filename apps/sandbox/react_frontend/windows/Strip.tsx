// A row of tabs above a window's bar: a browser's pages, a terminal's shells. Each can be chosen and closed,
// and the last button adds one. A tab list holds only tabs, so a tab is closed as the WAI-ARIA tabs pattern has
// it: its × for a pointer, the Delete key for a tab that has the focus.
import type { ReactNode } from 'react';

import { IconButton, PlusIcon, XIcon } from '../ui';

export interface StripItem { id: string; label: string; icon?: ReactNode }

export function Strip({ label, items, active, onPick, onClose, onAdd, addLabel, closeLabel, closable = () => true, disabled = false }: {
  /** What the row is, for a screen reader: `Tabs`, `Shells`. */
  label: string;
  items: StripItem[];
  active: string | null;
  onPick: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: () => void;
  addLabel: string;
  closeLabel: (item: StripItem) => string;
  /** Whether an item can be closed from here; one that cannot has no close button. */
  closable?: (item: StripItem) => boolean;
  disabled?: boolean;
}) {
  return (
    <div className="flex h-9.5 shrink-0 items-end gap-0.5 overflow-x-auto border-b border-line bg-surface-2 px-1.5 pt-1">
      <div role="tablist" aria-label={label} className="flex min-w-0 items-end gap-0.5">
        {items.map((item) => {
          const selected = item.id === active;
          const canClose = closable(item) && !disabled;
          return (
            <button key={item.id} type="button" role="tab" aria-selected={selected} disabled={disabled}
              aria-keyshortcuts={canClose ? 'Delete' : undefined}
              aria-description={canClose ? `${closeLabel(item)} with Delete` : undefined}
              title={item.label}
              onClick={() => onPick(item.id)}
              onKeyDown={(event) => {
                if (canClose && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); onClose(item.id); }
              }}
              className={`group/tab flex h-8 max-w-52 min-w-0 shrink-0 items-center gap-1.5 rounded-t-control border border-b-0 pl-2.5 text-left text-xs outline-none focus-visible:underline disabled:opacity-60 ${canClose ? 'pr-0.5' : 'pr-2.5'} ${selected ? 'border-line bg-surface text-fg' : 'border-transparent text-muted hover:bg-surface/60 hover:text-fg'}`}>
              {item.icon}
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
              {canClose && (
                // For a pointer only: the keyboard closes the tab with Delete, and a tab holds no control of its own.
                <span aria-hidden title={closeLabel(item)} data-close={item.id}
                  onClick={(event) => { event.stopPropagation(); onClose(item.id); }}
                  className={`flex size-6 shrink-0 items-center justify-center rounded-control text-muted hover:bg-fg/8 hover:text-fg ${selected ? '' : 'opacity-0 group-hover/tab:opacity-100'}`}>
                  <XIcon />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <IconButton label={addLabel} disabled={disabled} onClick={onAdd} className="mb-0.5"><PlusIcon /></IconButton>
    </div>
  );
}
