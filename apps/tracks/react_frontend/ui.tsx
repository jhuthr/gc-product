// Tracks' controls, on the shared tokens (docs/APP_STYLING.md): no raw colours, both themes.

import { useLayoutEffect, useRef, type ReactNode } from 'react';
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

/** An on/off switch with its label. */
export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (on: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={disabled} onClick={() => onChange(!on)}
      className={`relative h-4.5 w-8 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-fg' : 'bg-muted/40'} ${FOCUS}`}>
      <span className={`absolute top-0.5 size-3.5 rounded-full bg-surface shadow-xs transition-[left] ${on ? 'left-4' : 'left-0.5'}`} />
    </button>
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

// --- tabs ------------------------------------------------------------------

interface Tab<V extends string = string> { value: V; label: string; count?: number }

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
