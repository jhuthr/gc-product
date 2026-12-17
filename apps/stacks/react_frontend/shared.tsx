import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { StrategyError, useStrategy, webPath, useHost, type Entity } from '@graphcore/react-kernel';

/** A group or section label: the technical voice, for structure only (docs/APP_STYLING.md, Type). */
export const LABEL = 'font-mono text-[11px] font-semibold uppercase tracking-[0.06em]';

export const STACK = 'stacks.Stack';
export const FOLDER = 'stacks.Folder';
export const DOCUMENT = 'stacks.Document';
export const COMMENT = 'stacks.Comment';
/** Diagrams app's type: Stacks admits diagrams in stacks and folders (DIAGRAMS_TDD.md). */
export const DIAGRAM = 'diagrams.Diagram';

export interface StackEntity extends Entity { name: string; description: string }
export interface FolderEntity extends Entity { name: string }
export interface DocumentEntity extends Entity { title: string; body: string; version: number }
export interface CommentEntity extends Entity {
  body: string;
  owner?: string | null;
  anchor: { quote: string; prefix?: string; suffix?: string; start: number; version?: number } | null;
  resolved: boolean | null;
}

export const nameOf = (entity: Entity | null | undefined): string =>
  (entity as FolderEntity | null)?.name || (entity as DocumentEntity | null)?.title || entity?.display_name || 'Untitled';

export const byName = <T extends Entity>(entities: T[]): T[] =>
  [...entities].sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.entity_id.localeCompare(b.entity_id));

export function errorText(error: unknown): string {
  if (error instanceof StrategyError && error.code === 'forbidden') return 'You don’t have permission to do that here.';
  return (error as Error)?.message || 'Something went wrong.';
}

/** The kernel's own strategies, which have no generated builders. */
export const kernel = {
  move: (entityId: string, parentId: string) =>
    ({ strategy_name: 'ReparentChild', target_entity_id: entityId, param_config: { parent_id: parentId } }),
  remove: (entityId: string) => ({ strategy_name: 'DeleteEntity', target_entity_id: entityId, param_config: {} }),
};

export { useStrategy };

/** Opens an address beside this one: a new window in a workspace, a new tab on its own. */
export function useOpenElsewhere(): { label: string; openElsewhere: (address: string) => void } {
  const { hosted, open } = useHost();
  return hosted
    ? { label: 'Open in new window', openElsewhere: (address) => void open(address) }
    : { label: 'Open in new tab', openElsewhere: (address) => void window.open(webPath(address), '_blank', 'noopener') };
}

// --- controls --------------------------------------------------------------

type Kind = 'primary' | 'secondary' | 'ghost' | 'danger';
const KIND: Record<Kind, string> = {
  primary: 'bg-fg text-on-fg hover:bg-fg/85 shadow-xs',
  secondary: 'border border-line bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
  danger: 'bg-bad text-on-app hover:bg-bad/90',
};
const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

export function Button({ kind = 'secondary', className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind }) {
  return (
    <button type="button" {...props}
      className={`inline-flex h-7.5 items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 text-sm font-medium touch:min-h-tap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS} ${KIND[kind]} ${className}`} />
  );
}

/** A square button holding one icon; `label` is what it says to a screen reader and on hover. */
export function IconButton({ label, className = '', children, ref, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" aria-label={label} title={label} {...props}
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted touch:min-h-tap touch:min-w-tap transition-colors hover:bg-surface-2 hover:text-fg disabled:opacity-45 ${FOCUS} ${className}`}>
      {children}
    </button>
  );
}

export function TextInput({ className = '', ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input {...props}
      className={`h-7.5 min-w-0 rounded-control border border-line bg-surface px-2.5 text-sm text-fg touch:min-h-tap placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 ${className}`} />
  );
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="rounded-control bg-bad/10 px-2.5 py-1.5 text-sm text-bad">{children}</p>;
}

// --- touch -----------------------------------------------------------------

/** A touch screen: its controls are tap-sized and hover-only affordances always show (`touch:` in layout.css). */
export const TOUCH: { matches: boolean } = typeof window === 'undefined' || typeof window.matchMedia !== 'function'
  ? { matches: false } : window.matchMedia('(pointer: coarse)');

/** Below `md`: Stacks shows one pane at a time, with the tree in a drawer and comments in a sheet. */
export function useNarrow(query = '(max-width: 767px)'): boolean {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(query).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const media = window.matchMedia(query);
    const change = () => setNarrow(media.matches);
    change();
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [query]);
  return narrow;
}

/** A sheet that rises from the bottom of a phone's screen over a scrim (layout.css); Escape or the scrim closes it. */
export function Sheet({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);
  return createPortal(
    <div className="stacks-app text-fg">
      <div aria-hidden className="gc-overlay-scrim z-40" onClick={onClose} />
      <section role="dialog" aria-label={label} className="gc-sheet z-50">
        <span aria-hidden className="gc-sheet-grip" />
        <div className="flex items-center gap-2 px-4 pb-2">
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{label}</h2>
          <IconButton label={`Close ${label.toLowerCase()}`} onClick={onClose}><XIcon /></IconButton>
        </div>
        <div className="scroll-contained min-h-0 flex-1 overflow-y-auto px-4 pb-4">{children}</div>
      </section>
    </div>,
    document.body,
  );
}

// --- menus and dialogs -----------------------------------------------------

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean }

/**
 * A button that opens a short list of actions beside it. The list is placed
 * against the window, so no scrolling or clipping container cuts it off; near
 * the bottom of the window it opens upward.
 */
export function Menu({ label, icon, items, align = 'end', className = '' }: {
  label: string; icon: ReactNode; items: MenuItem[]; align?: 'start' | 'end'; className?: string;
}) {
  const [at, setAt] = useState<React.CSSProperties | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = at !== null;
  const place = () => {
    const box = button.current!.getBoundingClientRect();
    const upward = window.innerHeight - box.bottom < 48 + items.length * (TOUCH.matches ? 44 : 36);
    setAt({
      position: 'fixed',
      ...(upward ? { bottom: window.innerHeight - box.top + 4 } : { top: box.bottom + 4 }),
      ...(align === 'end' ? { right: window.innerWidth - box.right } : { left: box.left }),
    });
  };
  useEffect(() => {
    if (!open) return;
    const close = () => setAt(null);
    const away = (e: Event) => { if (!root.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); button.current?.focus(); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    root.current?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
    const now = all.indexOf(document.activeElement as HTMLElement);
    all[(now + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus({ preventScroll: true });
  };
  return (
    <div ref={root} className={className} onClick={(e) => e.stopPropagation()}>
      <IconButton ref={button} label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={id}
        onClick={() => (open ? setAt(null) : place())} className={open ? 'bg-surface-2 text-fg' : ''}>
        {icon}
      </IconButton>
      {open && (
        <div id={id} role="menu" onKeyDown={move} style={at}
          className="z-50 min-w-44 rounded-window border border-line bg-surface p-1 shadow-lg">
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" onClick={() => { setAt(null); item.onSelect(); }}
              className={`flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-sm outline-none touch:h-tap focus:bg-surface-2 hover:bg-surface-2 ${item.danger ? 'text-bad' : 'text-fg'}`}>
              <span className="text-muted">{item.icon}</span>{item.label}
            </button>
          ))}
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

/** A modal dialog: Escape or the X closes it, and focus stays inside while it is open. */
export function Modal({ title, onClose, children, width = 'max-w-lg' }: { title: string; onClose: () => void; children: ReactNode; width?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const backdrop = useBackdropDismiss(onClose);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal?.();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      {...backdrop}
      className={`stacks-app m-auto w-[calc(100%-2rem)] ${width} rounded-window border border-line bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/30`}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <h2 id={id} className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{title}</h2>
        <IconButton label="Close" onClick={onClose}><XIcon /></IconButton>
      </div>
      <div className="max-h-[70dvh] overflow-y-auto p-4">{children}</div>
    </dialog>
  );
}

// --- icons -----------------------------------------------------------------

const icon = (path: ReactNode, size = 16) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
    {path}
  </svg>
);

export const StackIcon = () => icon(<path d="M2 5.5 8 2.5l6 3-6 3-6-3Zm0 2.75 6 3 6-3M2 11l6 3 6-3" />);
export const FolderIcon = ({ open = false }: { open?: boolean }) => icon(open
  ? <path d="M1.5 12.5v-9h4l1.5 1.5h5.5v2M1.5 12.5h11l2-5.5H3.5l-2 5.5Z" />
  : <path d="M1.5 3.5h4l1.5 1.5h7.5v7.5h-13v-9Z" />);
export const DiagramIcon = () => icon(<path d="M2.5 2.5h4v3.5h-4zM9.5 10h4v3.5h-4zM4.5 6v5.75h5" />);
export const DocIcon = () => icon(<path d="M3.5 1.5h6l3 3v10h-9v-13Zm6 0v3h3M5.5 8h5M5.5 10.5h5" />);
export const BackIcon = () => icon(<path d="M10 3 5 8l5 5" />);
export const ChevronIcon = ({ open = false }: { open?: boolean }) =>
  icon(<path d={open ? 'm4 6 4 4 4-4' : 'm6 4 4 4-4 4'} />, 14);
export const PlusIcon = () => icon(<path d="M8 3v10M3 8h10" />);
export const XIcon = () => icon(<path d="m4 4 8 8M12 4l-8 8" />);
export const TrashIcon = () => icon(<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.75 6.5v4.5M9.25 6.5v4.5" />);
export const DotsIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0">
    <circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" />
  </svg>
);
export const MoveIcon = () => icon(<path d="M2 8h11M9.5 4.5 13 8l-3.5 3.5M2.5 3v10" />);
export const ShareIcon = () => icon(<path d="M8 10V2.5M5 5.5l3-3 3 3M3.5 8v5.5h9V8" />);
export const ExternalIcon = () => icon(<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" />);
export const CommentIcon = () => icon(<path d="M2.5 3.5h11v7.5H7l-3 2.5V11H2.5V3.5Z" />);
export const ContentsIcon = () => icon(<path d="M2.5 4h11M2.5 8h11M2.5 12h7" />);
export const CheckIcon = () => icon(<path d="m3 8.5 3 3 7-7" />);
export const CopyIcon = () => icon(<path d="M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8z" />);
