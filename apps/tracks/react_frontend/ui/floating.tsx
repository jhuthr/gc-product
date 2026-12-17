// Panels that float over the page: menus, pickers, popovers and modals. Arrow keys move between their rows;
// Escape and a click outside close them.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

import { FOCUS, IconButton } from '../ui';
import { CheckIcon, ChevronIcon, XIcon } from './icons';

// --- menus and pickers ----------------------------------------------------

type Place = React.CSSProperties;

/** Where a floating list goes against the window: under its button, or above it near the bottom edge. */
function placeBy(button: HTMLElement, rows: number, align: 'start' | 'end', matchWidth = false): Place {
  const box = button.getBoundingClientRect();
  const height = Math.min(320, 16 + rows * 34);
  const upward = window.innerHeight - box.bottom < height + 8 && box.top > window.innerHeight - box.bottom;
  return {
    position: 'fixed',
    ...(upward ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }),
    ...(align === 'end' ? { right: Math.max(8, window.innerWidth - box.right) } : { left: Math.max(8, Math.min(box.left, window.innerWidth - 232)) }),
    ...(matchWidth ? { minWidth: box.width } : {}),
    maxHeight: Math.max(120, (upward ? box.top : window.innerHeight - box.bottom) - 16),
  };
}

function useFloating(open: boolean, close: () => void, root: React.RefObject<HTMLElement | null>, button: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); close(); button.current?.focus(); }
    };
    const scrolled = (e: Event) => { if (!root.current?.contains(e.target as Node)) close(); };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', scrolled, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', scrolled, true);
    };
  }, [open, close, root, button]);
}

function arrowKeys(e: React.KeyboardEvent, root: HTMLElement | null, selector: string) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  const all = [...(root?.querySelectorAll<HTMLElement>(selector) ?? [])];
  const now = all.indexOf(document.activeElement as HTMLElement);
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
    : (now + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length;
  all[next]?.focus({ preventScroll: false });
}

interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean }

/** A button that opens a short list of actions beside it, placed against the window so nothing clips it. */
export function Menu({ label, icon, items, heading, align = 'end', className = '', buttonClassName = '' }: {
  label: string; icon: ReactNode; items: MenuItem[]; heading?: ReactNode; align?: 'start' | 'end'; className?: string; buttonClassName?: string;
}) {
  const [at, setAt] = useState<Place | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = at !== null;
  const close = useCallback(() => setAt(null), []);
  useFloating(open, close, root, button);
  useEffect(() => { if (open) root.current?.querySelector<HTMLElement>('[role=menuitem]:not([disabled])')?.focus({ preventScroll: true }); }, [open]);
  if (!items.length) return null;
  return (
    <div ref={root} className={className} onClick={(e) => e.stopPropagation()}>
      <IconButton ref={button} label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : setAt(placeBy(button.current!, items.length + (heading ? 2 : 0), align)))}
        className={`${open ? 'bg-surface-2 text-fg' : ''} ${buttonClassName}`}>
        {icon}
      </IconButton>
      {open && (
        <div id={id} role="menu" aria-label={label} onKeyDown={(e) => arrowKeys(e, root.current, '[role=menuitem]:not([disabled])')} style={at}
          className="z-50 min-w-44 max-w-72 overflow-y-auto rounded-window border border-line bg-surface p-1 shadow-lg">
          {heading && <div role="presentation" className="mb-1 border-b border-line-soft px-2 pb-2 pt-1.5 text-sm">{heading}</div>}
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
              onClick={() => { close(); button.current?.focus(); item.onSelect(); }}
              className={`flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-sm outline-none touch:h-tap hover:bg-surface-2 focus:bg-surface-2 disabled:opacity-45 ${item.danger ? 'text-bad' : 'text-fg'}`}>
              <span className={item.danger ? 'text-bad' : 'text-muted'}>{item.icon}</span>{item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export interface Option<V extends string = string> { value: V; label: string; icon?: ReactNode; hint?: string }

/**
 * A control that shows its value and opens a list to change it: one choice, or several with `multiple`.
 * The list is a listbox, so arrow keys move, Enter or Space chooses and Escape closes.
 */
export function Picker<V extends string = string>({
  label, options, value, onChange, multiple = false, placeholder = 'Choose', disabled, className = '', render, align = 'start', filterable,
}: {
  label: string; options: Option<V>[]; value: V | V[] | null; onChange: (value: V) => void; multiple?: boolean;
  placeholder?: string; disabled?: boolean; className?: string; align?: 'start' | 'end'; filterable?: boolean;
  /** Draws the closed control's content, in place of the chosen option's icon and label. */
  render?: (chosen: Option<V>[]) => ReactNode;
}) {
  const [at, setAt] = useState<Place | null>(null);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = at !== null;
  const close = useCallback(() => { setAt(null); setQuery(''); }, []);
  useFloating(open, close, root, button);
  const chosenValues = value === null ? [] : Array.isArray(value) ? value : [value];
  const chosen = options.filter((option) => chosenValues.includes(option.value));
  const searching = filterable ?? options.length > 8;
  const listed = query ? options.filter((option) => option.label.toLowerCase().includes(query.toLowerCase())) : options;
  useEffect(() => {
    if (!open) return;
    const target = root.current?.querySelector<HTMLElement>(searching ? 'input' : '[role=option][aria-selected=true]')
      ?? root.current?.querySelector<HTMLElement>('[role=option]');
    target?.focus({ preventScroll: true });
  }, [open, searching]);
  return (
    <div ref={root} className={`min-w-0 ${className}`} onClick={(e) => e.stopPropagation()}>
      <button ref={button} type="button" disabled={disabled} title={label} aria-haspopup="listbox"
        aria-label={chosen.length ? `${label}: ${chosen.map((option) => option.label).join(', ')}` : label} aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => (open ? close() : setAt(placeBy(button.current!, options.length + (searching ? 1 : 0), align, true)))}
        className={`flex h-7.5 w-full min-w-0 items-center gap-1.5 rounded-control border border-line bg-surface px-2 text-left text-sm text-fg transition-colors touch:min-h-tap hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-surface ${FOCUS}`}>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate">
          {render ? render(chosen) : chosen.length
            ? (multiple && chosen.length > 1 ? `${chosen.length} chosen` : <>{chosen[0].icon}<span className="truncate">{chosen[0].label}</span></>)
            : <span className="text-muted">{placeholder}</span>}
        </span>
        <span className="text-muted"><ChevronIcon open /></span>
      </button>
      {open && (
        <div style={at} className="z-50 flex min-w-52 flex-col overflow-hidden rounded-window border border-line bg-surface shadow-lg"
          onKeyDown={(e) => arrowKeys(e, root.current, searching ? 'input, [role=option]' : '[role=option]')}>
          {searching && (
            <div className="border-b border-line-soft p-1">
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter" aria-label={`Filter ${label.toLowerCase()}`}
                className="h-7 w-full rounded-control bg-surface-2 px-2 text-sm text-fg outline-none placeholder:text-muted touch:h-tap" />
            </div>
          )}
          <div id={id} role="listbox" aria-label={label} aria-multiselectable={multiple || undefined} className="overflow-y-auto p-1">
            {listed.map((option) => {
              const on = chosenValues.includes(option.value);
              return (
                <button key={option.value} type="button" role="option" aria-selected={on}
                  onClick={() => { onChange(option.value); if (!multiple) { close(); button.current?.focus(); } }}
                  className="flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-sm text-fg outline-none touch:h-tap hover:bg-surface-2 focus:bg-surface-2">
                  {option.icon && <span aria-hidden className="flex shrink-0">{option.icon}</span>}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  {option.hint && <span className="text-xs text-muted">{option.hint}</span>}
                  <span className={`text-accent ${on ? '' : 'invisible'}`}><CheckIcon /></span>
                </button>
              );
            })}
            {!listed.length && <p className="px-2 py-1.5 text-sm text-muted">Nothing matches.</p>}
          </div>
        </div>
      )}
    </div>
  );
}

// --- popovers ---------------------------------------------------------------

/**
 * A button that opens a panel beside it. The panel is placed against the window, closes on Escape or a press
 * outside, and gives focus back to its button. `children` gets `close`.
 */
export function Popover({ trigger, children, label, align = 'start', width = 'w-64', className = '' }: {
  trigger: (props: { open: boolean; toggle: () => void; ref: React.RefObject<HTMLButtonElement | null>; id: string }) => ReactNode;
  children: (close: () => void) => ReactNode; label: string; align?: 'start' | 'end'; width?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties>({});
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  const close = useCallback(() => { setOpen(false); button.current?.focus({ preventScroll: true }); }, []);

  useLayoutEffect(() => {
    if (!open || !button.current) return;
    const box = button.current.getBoundingClientRect();
    const below = window.innerHeight - box.bottom;
    const upward = below < 260 && box.top > below;
    setPlace({
      position: 'fixed',
      ...(upward ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }),
      ...(align === 'end' ? { right: Math.max(8, window.innerWidth - box.right) } : { left: Math.max(8, Math.min(box.left, window.innerWidth - 8 - (panel.current?.offsetWidth ?? 256))) }),
      maxHeight: Math.max(160, (upward ? box.top : below) - 16),
    });
    const first = panel.current?.querySelector<HTMLElement>('[data-autofocus]') ?? panel.current?.querySelector<HTMLElement>('input, button, [tabindex="0"]');
    first?.focus({ preventScroll: true });
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node) && !panel.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const gone = () => setOpen(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    window.addEventListener('resize', gone);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', key, true); window.removeEventListener('resize', gone); };
  }, [open, close]);

  const arrows = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const all = [...(panel.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])];
    if (!all.length) return;
    e.preventDefault();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : e.key === 'ArrowDown' ? Math.min(all.length - 1, at + 1) : at <= 0 ? -1 : at - 1;
    if (next < 0) panel.current?.querySelector<HTMLElement>('input')?.focus(); else all[next].focus();
  };

  return (
    <div ref={root} className={`min-w-0 ${className}`} onClick={(e) => e.stopPropagation()}>
      {trigger({ open, toggle: () => setOpen((now) => !now), ref: button, id })}
      {/* On the page's body: an ancestor that moves or clips (a column, a card being dragged) would otherwise misplace it. */}
      {open && createPortal(
        <div ref={panel} id={id} role="dialog" aria-label={label} data-popover style={place} onKeyDown={arrows}
          className={`tracks-pop z-50 flex max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-window border border-line bg-surface shadow-lg ${width}`}>
          {children(close)}
        </div>, document.body)}
    </div>
  );
}

export const ROW = 'flex min-h-8 w-full items-center gap-2 rounded-control px-2 py-1 text-left text-sm text-fg outline-none hover:bg-surface-2 focus-visible:bg-surface-2';

/** A list to tick several of, with a filter box when it is long. */
export function CheckList({ label, choices, value, onToggle, footer }: {
  label: string; choices: Option[]; value: string[]; onToggle: (value: string) => void; footer?: ReactNode;
}) {
  const [query, setQuery] = useState('');
  const listed = query ? choices.filter((choice) => choice.label.toLowerCase().includes(query.toLowerCase())) : choices;
  return (
    <>
      {choices.length > 7 && (
        <div className="border-b border-line-soft p-1">
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filter" aria-label={`Filter ${label.toLowerCase()}`}
            className="h-7 w-full rounded-control bg-surface-2 px-2 text-sm text-fg outline-none placeholder:text-muted" />
        </div>
      )}
      <div role="menu" aria-label={label} className="overflow-y-auto p-1">
        {listed.map((choice) => {
          const on = value.includes(choice.value);
          return (
            <button key={choice.value} type="button" data-row role="menuitemcheckbox" aria-checked={on} onClick={() => onToggle(choice.value)} className={ROW}>
              <Tick on={on} />
              {choice.icon && <span aria-hidden className="flex">{choice.icon}</span>}
              <span className="min-w-0 flex-1 truncate">{choice.label}</span>
              {choice.hint && <span className="text-xs tabular-nums text-muted">{choice.hint}</span>}
            </button>
          );
        })}
        {!listed.length && <p className="px-2 py-1.5 text-sm text-muted">Nothing matches.</p>}
      </div>
      {footer && <div className="border-t border-line-soft p-1">{footer}</div>}
    </>
  );
}

export const Tick = ({ on }: { on: boolean }) => (
  <span aria-hidden className={`flex size-3.5 shrink-0 items-center justify-center rounded-[3px] border ${on ? 'border-fg bg-fg text-on-fg' : 'border-muted/60'}`}>
    {on && <svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m3 8.5 3 3 7-7" /></svg>}
  </span>
);

// --- dialogs -----------------------------------------------------------------

/**
 * A dialog is its own backdrop. A click dismisses only when the press began on the backdrop too, so a drag
 * from a text box out past the edge keeps it open, as does any selection inside it. Mirrors the kernel's
 * `useBackdropDismiss`; use that one once the pinned kernel release ships it.
 */
function useBackdropDismiss(onClose: () => void) {
  const began = useRef(false);
  return {
    onMouseDown(event: ReactMouseEvent<HTMLElement>) {
      began.current = event.target === event.currentTarget;
    },
    onClick(event: ReactMouseEvent<HTMLElement>) {
      const pressed = began.current;
      began.current = false;
      if (!pressed || event.target !== event.currentTarget) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
      onClose();
    },
  };
}

/** A modal dialog: Escape or the X closes it, focus stays inside while it is open and returns after. */
export function Modal({ title, onClose, children, width = 'max-w-lg', footer, actions, bodyClassName = 'max-h-[70dvh] overflow-y-auto p-4' }: {
  title: string; onClose: () => void; children: ReactNode; width?: string; footer?: ReactNode;
  /** Controls beside the X, such as opening what the dialog shows on its own. */
  actions?: ReactNode; bodyClassName?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const backdrop = useBackdropDismiss(onClose);
  useEffect(() => {
    const dialog = ref.current;
    const before = document.activeElement as HTMLElement | null;
    if (dialog && !dialog.open) dialog.showModal?.();
    return () => { before?.focus?.({ preventScroll: true }); };
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      {...backdrop} onKeyDown={(e) => e.stopPropagation()}
      className={`tracks-app m-auto w-[calc(100%-2rem)] ${width} rounded-window border border-line bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/30`}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <h2 id={id} className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{title}</h2>
        {actions}
        <IconButton label="Close" onClick={onClose}><XIcon /></IconButton>
      </div>
      <div className={bodyClassName}>{children}</div>
      {footer && <div className="flex justify-end gap-2 border-t border-line px-4 py-3">{footer}</div>}
    </dialog>
  );
}
