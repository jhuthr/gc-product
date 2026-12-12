// The app's own controls, on the shared tokens (docs/APP_STYLING.md). Nothing here knows a sandbox.
import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';

const FOCUS = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** Group and section labels (docs/APP_STYLING.md, Type). */
export const LABEL = 'font-mono text-[11px] font-semibold uppercase tracking-[0.06em]';

// --- buttons ------------------------------------------------------------------

type Kind = 'primary' | 'secondary' | 'ghost' | 'danger';
const KIND: Record<Kind, string> = {
  primary: 'bg-fg text-on-fg hover:bg-fg/85 shadow-xs',
  secondary: 'border border-line bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
  danger: 'bg-bad text-on-app hover:bg-bad/90',
};

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind; busy?: boolean; ref?: React.Ref<HTMLButtonElement> };

/** `busy` shows the action is under way and keeps a second click from starting it twice. */
export function Button({ kind = 'secondary', busy = false, className = '', children, disabled, ref, ...props }: ButtonProps) {
  return (
    <button ref={ref} type="button" {...props} disabled={disabled || busy} aria-busy={busy || undefined}
      className={`inline-flex h-7.5 items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS} ${KIND[kind]} ${className}`}>
      {busy && <Spin />}
      {children}
    </button>
  );
}

/** A square button holding one icon; `label` is what it says to a screen reader and on hover. */
export function IconButton({ label, className = '', children, ref, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" aria-label={label} title={label} {...props}
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS} ${className}`}>
      {children}
    </button>
  );
}

/** Copies `text`, and says so in place for a moment. */
export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <IconButton label={copied ? 'Copied' : label} onClick={() => void copyText(text).then(setCopied)}>
      {copied ? <CheckIcon /> : <CopyIcon />}
      <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
    </IconButton>
  );
}

/** Puts text on the clipboard; false where the browser will not allow it. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
    }
  }
}

// --- inputs -------------------------------------------------------------------

const INPUT = 'min-w-0 rounded-control border border-line bg-surface px-2.5 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/20 disabled:opacity-60 aria-invalid:border-bad';

export function TextInput({ className = '', ref, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { ref?: React.Ref<HTMLInputElement> }) {
  return <input ref={ref} {...props} className={`h-7.5 ${INPUT} ${className}`} />;
}

/** A box for text of several lines, such as a script. */
export function TextArea({ className = '', ref, ...props }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { ref?: React.Ref<HTMLTextAreaElement> }) {
  return <textarea ref={ref} {...props} className={`py-1.5 leading-relaxed ${INPUT} ${className}`} />;
}

/** A labelled control with what to type under it, or what is wrong with what was typed. */
export function Field({ label, hint, error, children, className = '' }: {
  label: string; hint?: ReactNode; error?: string | null; className?: string;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
}) {
  const id = useId();
  const note = error || hint;
  return (
    <div className={`flex min-w-0 flex-col gap-1.5 ${className}`}>
      <label htmlFor={id} className="text-xs font-medium text-fg">{label}</label>
      {children({ id, 'aria-describedby': note ? `${id}-note` : undefined, 'aria-invalid': error ? true : undefined })}
      {note && (
        <p id={`${id}-note`} role={error ? 'alert' : undefined} className={`text-xs ${error ? 'text-bad' : 'text-muted'}`}>{note}</p>
      )}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (next: boolean) => void; label: string; disabled?: boolean }) {
  return (
    // Off, its words turn muted rather than faint, so they can still be read.
    <label className={`inline-flex items-center gap-2 text-sm ${disabled ? 'cursor-not-allowed text-muted' : 'cursor-pointer text-fg'}`}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={`relative h-4.5 w-8 shrink-0 rounded-full transition-colors disabled:opacity-45 ${FOCUS} ${checked ? 'bg-accent' : 'bg-line'}`}>
        <span className={`absolute top-0.5 size-3.5 rounded-full bg-surface shadow-xs transition-[left] ${checked ? 'left-4' : 'left-0.5'}`} />
      </button>
      {label}
    </label>
  );
}

// --- status -------------------------------------------------------------------

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'none';
// The style guide's pill is its color as text over the same color at 13%. At 12px that is under 4.5:1 for every
// status color, so the text is taken a quarter of the way toward the body text, which keeps its hue in both themes.
const TONE: Record<Tone, string> = {
  good: 'text-[color-mix(in_oklab,var(--color-good)_72%,var(--color-fg))] bg-good/13',
  warn: 'text-[color-mix(in_oklab,var(--color-warn)_72%,var(--color-fg))] bg-warn/13',
  bad: 'text-[color-mix(in_oklab,var(--color-bad)_72%,var(--color-fg))] bg-bad/13',
  info: 'text-[color-mix(in_oklab,var(--color-info)_72%,var(--color-fg))] bg-info/13',
  none: 'text-muted bg-surface-2',
};
const DOT: Record<Tone, string> = { good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', info: 'bg-info', none: 'bg-muted/60' };

/** A status pill: the status color as text over the same color, faint. `working` pulses its dot. */
export function Pill({ tone, working = false, children }: { tone: Tone; working?: boolean; children: ReactNode }) {
  return (
    <span className={`inline-flex h-5.5 shrink-0 items-center gap-1.5 rounded-full px-2 text-xs font-medium ${TONE[tone]}`}>
      <span className={`size-1.5 rounded-full ${DOT[tone]} ${working ? 'animate-pulse' : ''}`} />
      {children}
    </span>
  );
}

export function Dot({ tone, working = false }: { tone: Tone; working?: boolean }) {
  return <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[tone]} ${working ? 'animate-pulse' : ''}`} />;
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="rounded-control bg-bad/10 px-2.5 py-1.5 text-sm text-bad">{children}</p>;
}

/** Something a person should know, with what they can do about it. */
export function Notice({ tone = 'warn', children, action }: { tone?: 'warn' | 'bad' | 'info'; children: ReactNode; action?: ReactNode }) {
  const color = { warn: 'border-warn/30 bg-warn/8 text-fg', bad: 'border-bad/30 bg-bad/8 text-fg', info: 'border-line bg-surface-2 text-fg' }[tone];
  const mark = { warn: 'text-warn', bad: 'text-bad', info: 'text-muted' }[tone];
  // Muted text is a little short of 4.5:1 on a tinted notice; there it is taken a fifth of the way to the body text.
  return (
    <div className={`flex items-start gap-2.5 rounded-window border px-3.5 py-2.5 text-sm ${color} [&_.text-muted]:text-[color-mix(in_oklab,var(--color-muted)_80%,var(--color-fg))]`}>
      <span className={`mt-0.5 ${mark}`}><AlertIcon /></span>
      <div className="min-w-0 flex-1">{children}</div>
      {action}
    </div>
  );
}

/** A place with nothing in it yet says what belongs there and how to add it. */
export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 rounded-window border border-dashed border-line bg-surface px-6 py-10 text-center">
      <p className="text-sm font-semibold">{title}</p>
      {children && <p className="max-w-md text-sm text-muted">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** The whole of a view, when the view has only one thing to say. */
export function Stage({ title, children, action, icon }: { title: string; children?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex h-full w-full items-center justify-center bg-surface p-6 text-fg">
      <div className="flex max-w-sm flex-col items-center gap-2 text-center">
        {icon && <span className="mb-1 text-muted">{icon}</span>}
        <h2 className="text-base font-semibold tracking-tight">{title}</h2>
        {children && <p className="text-sm text-muted">{children}</p>}
        {action && <div className="mt-3 flex flex-wrap justify-center gap-2">{action}</div>}
      </div>
    </div>
  );
}

export function Spin({ size = 14 }: { size?: number }) {
  return (
    <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden className="shrink-0 animate-spin">
      <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.25" />
      <path d="M14 8a6 6 0 0 0-6-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}

// --- menus and dialogs ----------------------------------------------------------

export interface MenuItem { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean }

/**
 * A button that opens a short list of actions beside it. The list is placed against the window, so no
 * scrolling or clipping container cuts it off; near the bottom of the window it opens upward.
 */
export function Menu({ label, icon, items, align = 'end', className = '' }: {
  label: string; icon: ReactNode; items: MenuItem[]; align?: 'start' | 'end'; className?: string;
}) {
  const [at, setAt] = useState<React.CSSProperties | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();
  const open = at !== null;
  // Where the button was when the menu was placed by it.
  const placedAt = useRef<{ top: number; left: number } | null>(null);
  const place = () => {
    const box = button.current!.getBoundingClientRect();
    placedAt.current = { top: box.top, left: box.left };
    const upward = window.innerHeight - box.bottom < 48 + items.length * 36;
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
    // Only a scroll that moves the button closes the menu, as the menu would no longer be beside it: another
    // window's terminal scrolling as output comes in, or the scroll that brought the button into view ending
    // after the click, leaves it where it was.
    const scrolled = () => {
      const box = button.current?.getBoundingClientRect();
      const was = placedAt.current;
      if (!box || !was || Math.abs(box.top - was.top) > 1 || Math.abs(box.left - was.left) > 1) close();
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', scrolled, true);
    root.current?.querySelector<HTMLElement>('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', scrolled, true);
    };
  }, [open]);
  const move = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])];
    const now = all.indexOf(document.activeElement as HTMLElement);
    all[(now + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus({ preventScroll: true });
  };
  return (
    <div ref={root} className={className} onClick={(e) => e.stopPropagation()}>
      <IconButton ref={button} label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
        onClick={() => (open ? setAt(null) : place())} className={open ? 'bg-surface-2 text-fg' : ''}>
        {icon}
      </IconButton>
      {open && (
        <div id={id} role="menu" aria-label={label} onKeyDown={move} style={at}
          className="sandbox-app z-50 min-w-44 rounded-window border border-line bg-surface p-1 shadow-lg">
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" disabled={item.disabled}
              onClick={() => { setAt(null); button.current?.focus(); item.onSelect(); }}
              className={`flex h-8 w-full items-center gap-2 rounded-control px-2 text-left text-sm outline-none hover:bg-surface-2 focus:bg-surface-2 disabled:opacity-45 ${item.danger ? 'text-bad' : 'text-fg'}`}>
              <span className={item.danger ? '' : 'text-muted'}>{item.icon}</span>{item.label}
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

/**
 * A modal dialog: Escape or the X closes it, focus stays inside while it is open, and goes back to what
 * opened it when it closes.
 */
export function Modal({ title, onClose, children, width = 'max-w-lg' }: { title: string; onClose: () => void; children: ReactNode; width?: string }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  const backdrop = useBackdropDismiss(onClose);
  // What had the focus before the dialog was drawn. Read once, while rendering: by the time an effect runs a
  // second time (React's development checks do), the focus is already inside the dialog.
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    if (!dialog.open) dialog.showModal?.();
    // Opening puts the focus on the first control, which is Close: the field a person came to fill takes it. A
    // dialog that reads something first draws that field later, so it takes the focus when it comes, unless the
    // person has moved it since.
    const placed = document.activeElement;
    const take = () => {
      const field = dialog.querySelector<HTMLElement>('[data-autofocus]');
      if (field && document.activeElement === placed) field.focus();
      return field !== null || document.activeElement !== placed;
    };
    const watch = take() ? null : new MutationObserver(() => { if (take()) watch?.disconnect(); });
    watch?.observe(dialog, { childList: true, subtree: true });
    return () => {
      watch?.disconnect();
      opener?.focus?.();
    };
  }, [opener]);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); onClose(); }}
      {...backdrop}
      className={`sandbox-app mx-auto mb-auto mt-[min(12vh,6rem)] w-[calc(100%-2rem)] ${width} rounded-window border border-line bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/30`}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <h2 id={id} className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{title}</h2>
        <IconButton label="Close" onClick={onClose}><XIcon /></IconButton>
      </div>
      <div className="max-h-[75vh] overflow-y-auto p-4">{children}</div>
    </dialog>
  );
}

// --- icons ----------------------------------------------------------------------

const icon = (path: ReactNode, size = 16) => (
  <svg viewBox="0 0 16 16" width={size} height={size} aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" className="shrink-0">
    {path}
  </svg>
);

export const SandboxIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M8 1.75 13.5 4.6v6.8L8 14.25 2.5 11.4V4.6L8 1.75Zm0 5.7 5.5-2.85M8 7.45 2.5 4.6M8 7.45v6.8" />, size);
export const TerminalIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M1.75 3h12.5v10H1.75zM4.5 6.25 6.75 8 4.5 9.75M8.25 10h3" />, size);
export const BrowserIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M1.75 3h12.5v10H1.75zM1.75 6h12.5M4 4.5h.01M6 4.5h.01" />, size);
export const EditorIcon = ({ size = 16 }: { size?: number }) => icon(<path d="m5.5 5-3 3 3 3M10.5 5l3 3-3 3M9 3.5l-2 9" />, size);
export const PreviewIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M1.5 8s2.4-4.25 6.5-4.25S14.5 8 14.5 8s-2.4 4.25-6.5 4.25S1.5 8 1.5 8Zm6.5 1.9a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z" />, size);
export const PlayIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0"><path d="M5 3.2v9.6a.5.5 0 0 0 .77.42l7.3-4.8a.5.5 0 0 0 0-.84l-7.3-4.8A.5.5 0 0 0 5 3.2Z" /></svg>
);
export const StopIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0"><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg>
);
export const PlusIcon = () => icon(<path d="M8 3v10M3 8h10" />);
export const XIcon = () => icon(<path d="m4 4 8 8M12 4l-8 8" />);
export const CheckIcon = () => icon(<path d="m3 8.5 3 3 7-7" />);
export const CopyIcon = () => icon(<path d="M5.5 5.5v-3h8v8h-3M2.5 5.5h8v8h-8z" />);
export const TrashIcon = () => icon(<path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.75 6.5v4.5M9.25 6.5v4.5" />);
export const ShareIcon = () => icon(<path d="M8 10V2.5M5 5.5l3-3 3 3M3.5 8v5.5h9V8" />);
export const ExternalIcon = () => icon(<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M12 9.5v4H2.5V4h4" />);
export const BackIcon = () => icon(<path d="M10 3 5 8l5 5" />);
export const ForwardIcon = () => icon(<path d="m6 3 5 5-5 5" />);
export const ReloadIcon = () => icon(<path d="M13 8a5 5 0 1 1-1.6-3.65M13 2.5v2.25h-2.25" />);
export const EnvironmentIcon = () => icon(<path d="M3 2.5h7.5L13 5v8.5H3zM10.5 2.5V5H13M5.5 8.25 7 9.5 5.5 10.75M8.25 11h2.25" />);
export const PencilIcon = () => icon(<path d="m10.5 2.75 2.75 2.75-7.5 7.5-3.25.5.5-3.25 7.5-7.5ZM9 4.25 11.75 7" />);
export const KeyIcon = () => icon(<path d="M9.75 9.5a3.25 3.25 0 1 0-3-2L2.5 11.75V13.5h1.75v-1.25H5.5V11l1.25-.25.9-.9c.6.4 1.3.65 2.1.65ZM10.75 5.75h.01" />);
export const GearIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M8 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm5-2c0-.4 0-.7-.1-1l1.3-1-1.3-2.2-1.5.6a5 5 0 0 0-1.7-1L9.4 1.75H6.6L6.3 3.4a5 5 0 0 0-1.7 1l-1.5-.6L1.8 6l1.3 1a5 5 0 0 0 0 2l-1.3 1 1.3 2.2 1.5-.6c.5.4 1.1.8 1.7 1l.3 1.65h2.8l.3-1.65c.6-.2 1.2-.6 1.7-1l1.5.6 1.3-2.2-1.3-1c.1-.3.1-.6.1-1Z" />, size);
export const AlertIcon = () => icon(<path d="M8 2.25 14.25 13H1.75L8 2.25ZM8 6.5v3M8 11.25h.01" />);
export const ChevronIcon = ({ open = false }: { open?: boolean }) => icon(<path d={open ? 'm4 6 4 4 4-4' : 'm6 4 4 4-4 4'} />, 14);
export const DotsIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0">
    <circle cx="3.5" cy="8" r="1.3" /><circle cx="8" cy="8" r="1.3" /><circle cx="12.5" cy="8" r="1.3" />
  </svg>
);
