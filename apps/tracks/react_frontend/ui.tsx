// Tracks' controls, on the shared tokens (docs/APP_STYLING.md): no raw colours, both themes.
import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode,
} from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { StrategyError } from '@graphcore/react-kernel';

export const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** What a refused or failed strategy says to the person, in plain words for each kernel error code. */
export function errorText(error: unknown): string {
  if (error instanceof StrategyError) {
    if (error.code === 'forbidden') return 'You don’t have permission to do that here.';
    if (error.code === 'not_found') return 'That no longer exists, or it isn’t shared with you.';
    if (error.code === 'strategy_failed') return 'Something went wrong on our side. Try again.';
  }
  const message = (error as Error)?.message || '';
  if (/timed? ?out|connection/i.test(message)) return 'The connection dropped before that was saved. Try again.';
  return message.replace(/^Invalid param_config for \w+: /, '') || 'Something went wrong.';
}

export const isConflict = (error: unknown): error is StrategyError =>
  error instanceof StrategyError && (error.code === 'conflict' || error.code === 'precondition_failed');

// --- buttons and inputs ----------------------------------------------------

type Kind = 'primary' | 'secondary' | 'ghost' | 'danger';
const KIND: Record<Kind, string> = {
  primary: 'bg-fg text-on-fg hover:bg-fg/85 shadow-xs',
  secondary: 'border border-line bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
  danger: 'bg-bad text-on-app hover:bg-bad/90',
};

export function Button({ kind = 'secondary', size = 'md', className = '', ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind; size?: 'sm' | 'md' }) {
  return (
    <button type="button" {...props}
      className={`inline-flex ${size === 'sm' ? 'h-6.5 px-2 text-xs' : 'h-7.5 px-3 text-sm'} touch:min-h-tap items-center justify-center gap-1.5 whitespace-nowrap rounded-control font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS} ${KIND[kind]} ${className}`} />
  );
}

/** A square button holding one icon; `label` is what it says to a screen reader and on hover. */
export function IconButton({ label, className = '', children, ref, ...props }:
  React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" aria-label={label} title={label} {...props}
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted transition-colors touch:min-h-tap touch:min-w-tap hover:bg-surface-2 hover:text-fg disabled:opacity-45 ${FOCUS} ${className}`}>
      {children}
    </button>
  );
}

const FIELD = 'min-w-0 rounded-control border border-line bg-surface text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:opacity-60';

export function TextInput({ className = '', ref, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  return <input ref={ref} {...props} className={`h-7.5 px-2.5 touch:min-h-tap ${FIELD} ${className}`} />;
}

/** A text area that grows with what is typed, up to `maxRows`. */
export function TextArea({ className = '', minRows = 3, maxRows = 16, ref, ...props }:
  React.TextareaHTMLAttributes<HTMLTextAreaElement> & { minRows?: number; maxRows?: number; ref?: React.Ref<HTMLTextAreaElement> }) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const area = own.current;
    if (!area) return;
    area.style.height = 'auto';
    const line = parseFloat(getComputedStyle(area).lineHeight) || 20;
    area.style.height = `${Math.min(Math.max(area.scrollHeight + 2, minRows * line + 14), maxRows * line + 14)}px`;
  }, [props.value, minRows, maxRows]);
  return (
    <textarea {...props}
      ref={(node) => { own.current = node; if (typeof ref === 'function') ref(node); else if (ref) (ref as React.RefObject<HTMLTextAreaElement | null>).current = node; }}
      className={`w-full resize-none px-2.5 py-1.5 leading-5 ${FIELD} ${className}`} />
  );
}

export function Field({ label, hint, children, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="text-xs font-medium text-muted">{label}</label>
      {children}
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="tracks-tint-bad rounded-control px-2.5 py-1.5 text-sm">{children}</p>;
}

export function Notice({ tone = 'info', children, action }: { tone?: 'info' | 'warn'; children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className={`flex flex-wrap items-center gap-2 rounded-control px-2.5 py-1.5 text-sm ${tone === 'warn' ? 'tracks-tint-warn' : 'bg-surface-2 text-muted'}`}>
      <span className="min-w-0 flex-1">{children}</span>{action}
    </div>
  );
}

/** A status pill: the colour as text on the same colour at about 13%. Neutral when no tone is given. */
export function Pill({ tone, children, className = '', title }: {
  tone?: 'good' | 'warn' | 'bad' | 'info'; children: ReactNode; className?: string; title?: string;
}) {
  const tones = { good: 'tracks-tint-good', warn: 'tracks-tint-warn', bad: 'tracks-tint-bad', info: 'tracks-tint-info' };
  return (
    <span title={title} className={`inline-flex h-5 max-w-full shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-xs font-medium ${tone ? tones[tone] : 'bg-surface-2 text-muted'} ${className}`}>
      {children}
    </span>
  );
}

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-window border border-dashed border-line bg-surface px-6 py-10 text-center">
      {icon && <span className="flex size-9 items-center justify-center rounded-window bg-accent/10 text-accent">{icon}</span>}
      <p className="text-sm font-semibold">{title}</p>
      {children && <p className="max-w-md text-sm text-muted">{children}</p>}
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

/** What a view shows in place of an entity that is gone or not shared with the reader. */
export function Unavailable({ what }: { what: string }) {
  return (
    <div className="tracks-app flex h-full items-center justify-center bg-canvas p-6 text-fg">
      <EmptyState title={`This ${what} isn’t available`}>
        It was deleted, or it isn’t shared with you. Ask whoever sent you here to share its project.
      </EmptyState>
    </div>
  );
}

// --- floating lists --------------------------------------------------------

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

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean }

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

export interface Tab<V extends string = string> { value: V; label: string; count?: number }

const TAB = {
  // The underline is drawn inside the tab, so the row is exactly as tall as its tabs and never scrolls up and down.
  underline: { tab: 'px-2.5 pb-2 pt-1.5 touch:min-h-tap', on: 'font-semibold text-fg shadow-[inset_0_-3px_0_var(--color-accent)]', off: 'text-muted hover:text-fg' },
  pill: { tab: 'h-7.5 rounded-control px-2.5 touch:min-h-tap', on: 'bg-surface-2 text-fg', off: 'text-muted hover:bg-surface-2/60 hover:text-fg' },
};

/**
 * A row of tabs: arrow keys move between them. The active one is underlined in the accent, or filled when the
 * row sits in a bar beside other controls (`pill`). `value` may name no tab, when the page shows something else.
 */
export function Tabs<V extends string>({ label, tabs, value, onChange, kind = 'underline', className = '' }: {
  label: string; tabs: Tab<V>[]; value: V | null; onChange: (value: V) => void; kind?: keyof typeof TAB; className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    const at = Math.max(0, tabs.findIndex((tab) => tab.value === value));
    const next = tabs[(at + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
    onChange(next.value);
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-tab="${next.value}"]`)?.focus());
  };
  return (
    <div ref={root} role="tablist" aria-label={label} onKeyDown={move} className={`flex gap-1 overflow-x-auto overflow-y-hidden ${className}`}>
      {tabs.map((tab, index) => {
        const on = tab.value === value;
        const none = !tabs.some((each) => each.value === value);
        return (
          <button key={tab.value} role="tab" type="button" data-tab={tab.value} aria-selected={on} tabIndex={on || (none && index === 0) ? 0 : -1}
            onClick={() => onChange(tab.value)}
            className={`flex shrink-0 items-center gap-1.5 text-sm font-medium outline-none transition-colors focus-visible:bg-surface-2 ${TAB[kind].tab} ${on ? TAB[kind].on : TAB[kind].off}`}>
            {tab.label}
            {tab.count !== undefined && (
              <span className={`rounded-full px-1.5 text-xs tabular-nums ${on ? 'tracks-tint-accent' : 'bg-surface-2 text-muted'}`}>{tab.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

// --- toasts ----------------------------------------------------------------

interface Toast { id: number; text: string; tone: 'plain' | 'bad'; action?: { label: string; run: () => void } }
interface Toasts { say: (text: string, action?: Toast['action']) => void; fail: (error: unknown) => void }
const ToastContext = createContext<Toasts | null>(null);

/** Says something brief at the bottom of the frame, and reads it to a screen reader. */
export function useToast(): Toasts {
  return useContext(ToastContext) ?? { say: () => undefined, fail: () => undefined };
}

/**
 * An app view's root element: sets the accent, and holds the toasts of everything inside it. A view placed
 * inside another Tracks view shares the outer one's toasts.
 */
export function AppRoot({ children, className = '', ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const outer = useContext(ToastContext);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const api = useMemo<Toasts>(() => {
    const push = (toast: Omit<Toast, 'id'>) => {
      const id = next.current++;
      setToasts((now) => [...now.slice(-2), { ...toast, id }]);
      window.setTimeout(() => setToasts((now) => now.filter((t) => t.id !== id)), toast.tone === 'bad' ? 8000 : 5000);
    };
    return { say: (text, action) => push({ text, action, tone: 'plain' }), fail: (error) => push({ text: errorText(error), tone: 'bad' }) };
  }, []);
  if (outer) return <div {...props} className={`tracks-app ${className}`}>{children}</div>;
  return (
    <ToastContext.Provider value={api}>
      <div {...props} className={`tracks-app relative ${className}`}>
        {children}
        <div aria-live="polite" role="status" className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex flex-col items-center gap-2 px-4">
          {toasts.map((toast) => (
            <div key={toast.id}
              className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-window border px-3 py-2 text-sm shadow-lg ${toast.tone === 'bad' ? 'border-bad/30 bg-surface text-bad' : 'border-line bg-fg text-on-fg'}`}>
              <span className="min-w-0 flex-1">{toast.text}</span>
              {toast.action && (
                <button type="button" className={`shrink-0 rounded-control px-1.5 font-semibold underline underline-offset-2 ${FOCUS}`}
                  onClick={() => { toast.action!.run(); setToasts((now) => now.filter((t) => t.id !== toast.id)); }}>
                  {toast.action.label}
                </button>
              )}
              <button type="button" aria-label="Dismiss" className={`shrink-0 rounded-control opacity-70 hover:opacity-100 ${FOCUS}`}
                onClick={() => setToasts((now) => now.filter((t) => t.id !== toast.id))}><XIcon /></button>
            </div>
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

// --- text ------------------------------------------------------------------

/** Markdown as people wrote it: GitHub flavoured, links opening in a new tab. */
export function Markdown({ children, className = '' }: { children: string; className?: string }) {
  return (
    <div className={`tracks-prose ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}
        components={{ a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" /> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

/** A group or section label: the technical voice, for structure only (docs/APP_STYLING.md, Type). */
export const LABEL = 'font-mono text-[11px] font-semibold uppercase tracking-[0.06em]';

/** A count that lines up in a column. */
export const Count = ({ children }: { children: ReactNode }) =>
  <span className="rounded-full bg-surface-2 px-1.5 text-xs tabular-nums text-muted">{children}</span>;

export function SectionTitle({ children, count, action }: { children: ReactNode; count?: number; action?: ReactNode }) {
  return (
    <div className="flex h-7 items-center gap-2">
      <h2 className={`${LABEL} text-muted`}>{children}</h2>
      {count !== undefined && <Count>{count}</Count>}
      <span className="flex-1" />
      {action}
    </div>
  );
}

// --- icons -----------------------------------------------------------------

const icon = (path: ReactNode, size = 16) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
    {path}
  </svg>
);

export const TracksIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M2.5 4h7M2.5 8h11M2.5 12h5M12 3l1.5 1.5L12 6M10 11l1.5 1.5L10 14" />, size);
export const ProjectIcon = () => icon(<path d="M2 4.5h4.5L8 6h6v7H2v-8.5ZM2 8h12" />);
export const BackIcon = () => icon(<path d="M10 3 5 8l5 5" />);
export const ChevronIcon = ({ open = false }: { open?: boolean }) => icon(<path d={open ? 'm4 6 4 4 4-4' : 'm6 4 4 4-4 4'} />, 14);
export const PlusIcon = () => icon(<path d="M8 3v10M3 8h10" />);
export const XIcon = () => icon(<path d="m4 4 8 8M12 4l-8 8" />);
export const CheckIcon = () => icon(<path d="m3 8.5 3 3 7-7" />);
export const TrashIcon = () => icon(<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.75 6.5v4.5M9.25 6.5v4.5" />);
export const ShareIcon = () => icon(<path d="M8 10V2.5M5 5.5l3-3 3 3M3.5 8v5.5h9V8" />);
export const ExternalIcon = () => icon(<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" />);
export const CommentIcon = () => icon(<path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5V3.5Z" />);
export const PencilIcon = () => icon(<path d="m10.5 2.5 3 3-8 8H2.5v-3l8-8ZM9 4l3 3" />);
export const MoveIcon = () => icon(<path d="M2.5 4.5h4L8 6h5.5v6.5h-11v-8ZM6.5 9.5h4M9 8l1.5 1.5L9 11" />);
export const InboxIcon = () => icon(<path d="M2 9.5 4 3h8l2 6.5v3.5H2V9.5Zm0 0h3.5l1 1.5h3l1-1.5H14" />);
export const BoardIcon = () => icon(<path d="M2.5 2.5h3v11h-3zM7 2.5h3v7H7zM11.5 2.5h2v9h-2z" />);
export const OutlineIcon = () => icon(<path d="M2.5 4h2M6.5 4h7M4.5 8h2M8.5 8h5M4.5 12h2M8.5 12h5" />);
export const GearIcon = () => icon(<><circle cx="8" cy="8" r="2" /><path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2" /></>);
export const LinkIcon = () => icon(<path d="M6.5 9.5a2.5 2.5 0 0 0 3.5 0l2.5-2.5A2.5 2.5 0 0 0 9 3.5L8 4.5M9.5 6.5a2.5 2.5 0 0 0-3.5 0L3.5 9A2.5 2.5 0 0 0 7 12.5l1-1" />);
export const GripIcon = () => (
  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden fill="currentColor" className="shrink-0">
    <circle cx="6" cy="4" r="1.1" /><circle cx="10" cy="4" r="1.1" /><circle cx="6" cy="8" r="1.1" /><circle cx="10" cy="8" r="1.1" /><circle cx="6" cy="12" r="1.1" /><circle cx="10" cy="12" r="1.1" />
  </svg>
);
export const DotsIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0">
    <circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" />
  </svg>
);
export const SearchIcon = () => icon(<><circle cx="7" cy="7" r="4" /><path d="m10 10 3.5 3.5" /></>);
export const ArtifactIcon = () => icon(<path d="M4 1.5h5.5l3 3v10H4v-13Zm5.5 0v3h3M6 8h4.5M6 10.5h4.5" />);
export const ReviewIcon = () => icon(<><circle cx="8" cy="8" r="5.5" /><path d="m5.5 8.2 1.8 1.8 3.2-3.6" /></>);
export const ClockIcon = () => icon(<><circle cx="8" cy="8" r="5.5" /><path d="M8 5v3.2l2 1.3" /></>);
export const UndoIcon = () => icon(<path d="M3 6.5h6.5a3 3 0 0 1 0 6H6M3 6.5 5.5 4M3 6.5 5.5 9" />);
export const SignOutIcon = () => icon(<path d="M6.5 2.5h-4v11h4M10 5l3 3-3 3M13 8H6" />);
export const UserIcon = () => icon(<><circle cx="8" cy="5.5" r="2.5" /><path d="M3 13.5c.6-2.4 2.6-3.5 5-3.5s4.4 1.1 5 3.5" /></>);

/** A work item type's glyph, by the icon name its type carries; anything unknown draws a plain square. */
export function TypeGlyph({ name }: { name: string }) {
  switch (name) {
    case 'epic': return icon(<path d="M9 1.5 3.5 9H8l-1 5.500L12.5 7H8l1-5.500Z" />, 14);
    case 'feature': return icon(<path d="m8 2 1.8 3.7 4.1.6-3 2.9.7 4.100L8 11.400l-3.6 1.9.7-4.1-3-2.9 4.1-.600L8 2Z" />, 14);
    case 'story': return icon(<path d="M4 2.500h8v11l-4-2.8-4 2.800v-11Z" />, 14);
    case 'task': return icon(<><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="m5.5 8.2 1.8 1.8 3.2-3.6" /></>, 14);
    case 'bug': return icon(<><ellipse cx="8" cy="9" rx="3.2" ry="4" /><path d="M6 4.5 5 3M10 4.5 11 3M4.8 8H2.500M13.5 8h-2.300M5 11.500l-2 1.500M11 11.500l2 1.500M8 6.500v6" /></>, 14);
    case 'flask': return icon(<path d="M6 2h4M6.5 2v4L3 12.500a1 1 0 0 0 .9 1.500h8.200a1 1 0 0 0 .9-1.500L9.5 6V2M5 10h6" />, 14);
    case 'flag': return icon(<path d="M3.5 14V2.500h8l-1.5 3 1.5 3h-8" />, 14);
    case 'wrench': return icon(<path d="M13 4.500a3 3 0 0 1-4 2.800L4.5 12a1.2 1.2 0 0 1-1.7-1.700L7.5 5.800a3 3 0 0 1 3.8-3.600L9.5 4l.5 1.5 1.5.5 1.5-1.500Z" />, 14);
    case 'chat': return icon(<path d="M2.5 3.500h11v7.500H7l-3 2.500V11H2.500V3.500Z" />, 14);
    case 'doc': return icon(<path d="M4 1.500h5.500l3 3v10H4v-13Zm5.5 0v3h3" />, 14);
    default: return icon(<rect x="3" y="3" width="10" height="10" rx="2.5" />, 14);
  }
}
/** The glyphs a custom type can choose from, by name. */
export const TYPE_ICONS = ['epic', 'feature', 'story', 'task', 'bug', 'flask', 'flag', 'wrench', 'chat', 'doc', 'square'];
