// The app's own controls, on the shared tokens (docs/APP_STYLING.md). Nothing here knows a sandbox.
import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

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
      className={`inline-flex h-7.5 items-center justify-center gap-1.5 whitespace-nowrap rounded-control px-3 text-sm font-medium transition-colors touch:min-h-tap disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS} ${KIND[kind]} ${className}`}>
      {busy && <Spin />}
      {children}
    </button>
  );
}

/** A square button holding one icon; `label` is what it says to a screen reader and on hover. */
export function IconButton({ label, className = '', children, ref, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; ref?: React.Ref<HTMLButtonElement> }) {
  return (
    <button ref={ref} type="button" aria-label={label} title={label} {...props}
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted transition-colors touch:min-h-tap touch:min-w-tap hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-45 ${FOCUS} ${className}`}>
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
  return <input ref={ref} {...props} className={`h-7.5 touch:min-h-tap ${INPUT} ${className}`} />;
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

// --- text ---------------------------------------------------------------------

/**
 * Markdown someone or something else wrote, such as a coding agent's answer: GitHub flavoured, never as HTML
 * (a tag in it is shown as the text it is), links to http, https and mailto only and opening in a new tab. A
 * picture is shown as a link to it: loading one would tell its host that the text was read.
 */
export function Markdown({ children, className = '' }: { children: string; className?: string }) {
  return (
    <div className={`sandbox-prose ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noreferrer noopener" />,
          // A block of code says what language it is in and copies whole.
          pre: ({ node, children: inside }) => {
            const code = textOf(node);
            const language = /language-([\w+#.-]+)/.exec(classOf(node))?.[1] ?? null;
            return (
              <div className="sandbox-code group/code relative">
                <div className="flex h-7 items-center gap-2 border-b border-line pl-3 pr-1">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted">{language ?? 'text'}</span>
                  <CopyButton text={code.replace(/\n$/, '')} label="Copy code" />
                </div>
                <pre>{inside}</pre>
              </div>
            );
          },
          img: ({ node: _node, src, alt }) => (typeof src === 'string' && src
            ? <a href={src} target="_blank" rel="noreferrer noopener">{alt || src}</a>
            : <>{alt}</>),
        }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

interface Hast { type?: string; value?: string; tagName?: string; properties?: { className?: unknown }; children?: Hast[] }

/** All the text under a node of the rendered Markdown: a block of code as it was written. */
const textOf = (node: unknown): string => {
  const hast = node as Hast | undefined;
  if (!hast) return '';
  if (hast.type === 'text') return hast.value ?? '';
  return (hast.children ?? []).map(textOf).join('');
};

/** The class of a code block's `code`, which names its language. */
const classOf = (node: unknown): string => {
  const code = (node as Hast | undefined)?.children?.find((child) => child.tagName === 'code');
  const names = code?.properties?.className;
  return Array.isArray(names) ? names.join(' ') : typeof names === 'string' ? names : '';
};

// --- menus and dialogs ----------------------------------------------------------

export interface MenuItem {
  label: string; icon?: ReactNode; onSelect?: () => void; danger?: boolean; disabled?: boolean;
  /** A choice among several: the one in effect is checked. */
  checked?: boolean;
  /** A line under the label. */
  hint?: string;
  /** The label is a path or an id. */
  mono?: boolean;
  /** Not a choice: the label of the choices under it. */
  heading?: boolean;
  /** Something on or off, shown as a switch: choosing it leaves the menu open. */
  toggle?: boolean;
  /** Said at the end of the row, such as a keyboard shortcut. */
  end?: ReactNode;
}

/**
 * A button that opens a short list of actions beside it. The list is placed against the window, so no
 * scrolling or clipping container cuts it off; near the bottom of the window it opens upward.
 */
export function Menu({ label, icon, trigger, title, items, align = 'end', className = '', onOpen }: {
  label: string; icon?: ReactNode; items: MenuItem[]; align?: 'start' | 'end'; className?: string;
  /** What the button says, for a menu that is a choice (a picker beside a message box); else it is an icon. */
  trigger?: ReactNode;
  title?: string;
  onOpen?: () => void;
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
    const upward = window.innerHeight - box.bottom < 48 + Math.min(items.length, 8) * (items.some((item) => item.hint) ? 46 : 36)
      && box.top > window.innerHeight - box.bottom;
    // Never past the window's edges, nor under the desktop's menu bar above: it scrolls within the room it has.
    setAt({
      position: 'fixed',
      ...(upward ? { bottom: window.innerHeight - box.top + 4, maxHeight: box.top - 48 } : { top: box.bottom + 4, maxHeight: window.innerHeight - box.bottom - 12 }),
      ...(align === 'end' ? { right: window.innerWidth - box.right, maxWidth: box.right - 8 } : { left: box.left, maxWidth: window.innerWidth - box.left - 8 }),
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
    root.current?.querySelector<HTMLElement>('[role^=menuitem][aria-checked=true]:not(:disabled), [role^=menuitem]:not(:disabled)')
      ?.focus({ preventScroll: true });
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
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? [])];
    const now = all.indexOf(document.activeElement as HTMLElement);
    all[(now + (e.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length]?.focus({ preventScroll: true });
  };
  return (
    <div ref={root} className={className} onClick={(e) => e.stopPropagation()}>
      {trigger === undefined ? (
        <IconButton ref={button} label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
          onClick={() => (open ? setAt(null) : (place(), onOpen?.()))} className={open ? 'bg-surface-2 text-fg' : ''}>
          {icon}
        </IconButton>
      ) : (
        <button ref={button} type="button" aria-label={label} title={title} aria-haspopup="menu" aria-expanded={open}
          aria-controls={open ? id : undefined} onClick={() => (open ? setAt(null) : (place(), onOpen?.()))}
          className={`inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-control px-2 text-xs outline-none touch:min-h-tap hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent ${open ? 'bg-surface-2 text-fg' : 'text-muted'}`}>
          {icon && <span className="shrink-0">{icon}</span>}
          <span className="min-w-0 truncate">{trigger}</span>
          <ChevronIcon open />
        </button>
      )}
      {open && (
        <div id={id} role="menu" aria-label={label} onKeyDown={move} style={at}
          className="sandbox-app z-50 max-h-[min(28rem,70vh)] min-w-44 max-w-[min(28rem,calc(100vw-1rem))] overflow-y-auto rounded-window border border-line bg-surface p-1 shadow-lg">
          {items.map((item, index) => (item.heading ? (
            <div key={`${index}:${item.label}`} role="presentation"
              className={`${LABEL} px-2 pb-1 text-muted ${index ? 'mt-1 border-t border-line-soft pt-2.5' : 'pt-1.5'}`}>{item.label}</div>
          ) : (
            <button key={`${index}:${item.label}`} type="button"
              role={item.toggle ? 'menuitemcheckbox' : item.checked === undefined ? 'menuitem' : 'menuitemradio'}
              aria-checked={item.checked} disabled={item.disabled}
              onClick={() => { if (!item.toggle) { setAt(null); button.current?.focus(); } item.onSelect?.(); }}
              className={`flex min-h-8 w-full items-center gap-2 rounded-control px-2 py-1 text-left text-sm outline-none touch:min-h-tap hover:bg-surface-2 focus:bg-surface-2 disabled:opacity-45 ${item.danger ? 'text-bad' : 'text-fg'}`}>
              {item.toggle ? null : item.checked !== undefined
                ? <span className={`shrink-0 ${item.checked ? 'text-accent' : 'invisible'}`}><CheckIcon /></span>
                : <span className={item.danger ? '' : 'text-muted'}>{item.icon}</span>}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className={`truncate ${item.mono ? 'font-mono text-xs' : ''} ${item.checked && !item.toggle ? 'font-medium' : ''}`}>{item.label}</span>
                {item.hint && <span className="text-xs text-muted">{item.hint}</span>}
              </span>
              {item.toggle && (
                <span aria-hidden className={`relative h-4 w-7 shrink-0 rounded-full transition-colors ${item.checked ? 'bg-accent' : 'bg-line'}`}>
                  <span className={`absolute top-0.5 size-3 rounded-full bg-surface shadow-xs transition-[left] ${item.checked ? 'left-3.5' : 'left-0.5'}`} />
                </span>
              )}
              {item.end && <span className="shrink-0 text-xs text-muted">{item.end}</span>}
            </button>
          )))}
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

/** How wide a sheet is once it is a dialog. */
const SHEET_WIDTH = 'md:max-w-lg';

/**
 * A modal dialog: Escape or the X closes it, focus stays inside while it is open, and goes back to what
 * opened it when it closes.
 */
export function Modal({ title, onClose, children, width = 'max-w-lg', sheet = false }: {
  title: string; onClose: () => void; children: ReactNode; width?: string;
  /** On a phone it comes up from the bottom edge, as wide as the page. */
  sheet?: boolean;
}) {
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
      className={`sandbox-app border border-line bg-surface p-0 text-fg shadow-2xl backdrop:bg-black/30 ${sheet
        ? `mx-0 mb-0 mt-auto w-full max-w-none rounded-t-window pb-[env(safe-area-inset-bottom)] md:mx-auto md:mb-auto md:mt-[min(12vh,6rem)] md:w-[calc(100%-2rem)] md:rounded-window md:pb-0 ${SHEET_WIDTH}`
        : `mx-auto mb-auto mt-[max(1rem,min(12vh,6rem),env(safe-area-inset-top))] w-[calc(100%-2rem)] rounded-window ${width}`}`}>
      <div className="flex items-center gap-2 border-b border-line px-4 py-3">
        <h2 id={id} className="min-w-0 flex-1 truncate text-base font-semibold tracking-tight">{title}</h2>
        <IconButton label="Close" onClick={onClose}><XIcon /></IconButton>
      </div>
      <div className="max-h-[75dvh] overflow-y-auto p-4">{children}</div>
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
export const AgentsIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M2.25 3h11.5v7.5H7.5L4.5 13v-2.5H2.25zM5.25 6h5.5M5.25 8h3.5" />, size);
export const PreviewIcon = ({ size = 16 }: { size?: number }) => icon(<path d="M1.5 8s2.4-4.25 6.5-4.25S14.5 8 14.5 8s-2.4 4.25-6.5 4.25S1.5 8 1.5 8Zm6.5 1.9a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8Z" />, size);
export const PlayIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0"><path d="M5 3.2v9.6a.5.5 0 0 0 .77.42l7.3-4.8a.5.5 0 0 0 0-.84l-7.3-4.8A.5.5 0 0 0 5 3.2Z" /></svg>
);
export const StopIcon = () => (
  <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="currentColor" className="shrink-0"><rect x="4" y="4" width="8" height="8" rx="1.5" /></svg>
);
export const PlusIcon = () => icon(<path d="M8 3v10M3 8h10" />);
export const SendIcon = () => icon(<path d="M8 13V3M3.75 7.25 8 3l4.25 4.25" />);
export const PaperclipIcon = () => icon(<path d="m13.25 7.5-5.4 5.4a3.18 3.18 0 0 1-4.5-4.5l5.65-5.65a2.12 2.12 0 0 1 3 3L6.4 11.35a1.06 1.06 0 0 1-1.5-1.5l5.15-5.15" />);
export const FileIcon = () => icon(<path d="M4 1.75h5L12 4.75v9.5H4zM9 1.75v3h3" />);
export const SearchIcon = () => icon(<path d="M7 11.75a4.75 4.75 0 1 0 0-9.5 4.75 4.75 0 0 0 0 9.5ZM13.75 13.75 10.4 10.4" />);
export const GlobeIcon = () => icon(<path d="M8 14.25A6.25 6.25 0 1 0 8 1.75a6.25 6.25 0 0 0 0 12.5ZM1.75 8h12.5M8 1.75c1.6 1.7 2.4 3.8 2.4 6.25S9.6 12.55 8 14.25C6.4 12.55 5.6 10.45 5.6 8S6.4 3.45 8 1.75Z" />);
export const SparkIcon = () => icon(<path d="M8 1.75v3M8 11.25v3M1.75 8h3M11.25 8h3M3.6 3.6l2.1 2.1M10.3 10.3l2.1 2.1M12.4 3.6l-2.1 2.1M5.7 10.3l-2.1 2.1" />);
export const WrenchIcon = () => icon(<path d="M10.25 2a3.25 3.25 0 0 0-3.1 4.25L2.5 10.9a1.4 1.4 0 0 0 2 2l4.65-4.65A3.25 3.25 0 0 0 13.5 5.2l-1.8 1.8-1.75-.45-.45-1.75 1.8-1.8A3.2 3.2 0 0 0 10.25 2Z" />);
export const MoveIcon = () => icon(<path d="M2.5 8h11M10 4.5 13.5 8 10 11.5" />);
export const ShieldIcon = () => icon(<path d="M8 1.75 13 3.5v4c0 3.1-2.1 5.5-5 6.75C5.1 13 3 10.6 3 7.5v-4L8 1.75Z" />);
export const BoltIcon = () => icon(<path d="M9 1.75 3.5 9h4L7 14.25 12.5 7h-4L9 1.75Z" />);
export const BrainIcon = () => icon(<path d="M6 2.5a2 2 0 0 0-2 2 2 2 0 0 0-1.5 3.25A2.25 2.25 0 0 0 4.5 11.5 2 2 0 0 0 8 12.5V3.75A1.75 1.75 0 0 0 6 2.5ZM10 2.5a2 2 0 0 1 2 2 2 2 0 0 1 1.5 3.25 2.25 2.25 0 0 1-2 3.75A2 2 0 0 1 8 12.5" />);
export const ListIcon = () => icon(<path d="M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" />);
export const FolderIcon = () => icon(<path d="M1.75 3.5h4.5l1.5 1.75h6.5v7.25H1.75z" />);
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
