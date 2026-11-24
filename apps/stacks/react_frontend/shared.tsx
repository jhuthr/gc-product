import type { ReactNode } from 'react';
import { OpenLink, StrategyError, UserMenu, useStrategy, type Entity } from '@graphcore/react-kernel';

export const STACK = 'stacks.Stack';
export const FOLDER = 'stacks.Folder';
export const DOCUMENT = 'stacks.Document';
export const COMMENT = 'stacks.Comment';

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

/** Runs a strategy request built by hand, for the kernel's own strategies. */
export const kernel = {
  move: (entityId: string, parentId: string) =>
    ({ strategy_name: 'ReparentChild', target_entity_id: entityId, param_config: { parent_id: parentId } }),
  remove: (entityId: string) => ({ strategy_name: 'DeleteEntity', target_entity_id: entityId, param_config: {} }),
};

export { useStrategy };

type Kind = 'primary' | 'secondary' | 'ghost';
const KIND: Record<Kind, string> = {
  primary: 'bg-fg text-on-fg hover:opacity-90',
  secondary: 'border border-line bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
};

export function Button({ kind = 'secondary', className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { kind?: Kind }) {
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex h-7.5 items-center gap-1.5 whitespace-nowrap rounded-control px-3 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-fg ${KIND[kind]} ${className}`}
    />
  );
}

export function TextInput({ className = '', ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      className={`h-7.5 min-w-0 rounded-control border border-line bg-surface px-2.5 text-sm text-fg placeholder:text-muted focus:border-fg focus:outline-none ${className}`}
    />
  );
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return <p role="alert" className="rounded-control bg-bad/13 px-2.5 py-1.5 text-sm text-bad">{children}</p>;
}

/** The app's own header: where you are in Stacks, this page's actions, and the user menu. */
export function AppHeader({ trail = [], actions }: { trail?: { label: string; to?: string }[]; actions?: ReactNode }) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-surface px-4">
      <nav aria-label="Where you are" className="flex min-w-0 items-center gap-1.5 text-sm">
        <OpenLink to="/stacks" className="font-semibold tracking-tight text-fg hover:underline">Stacks</OpenLink>
        {trail.map((step, i) => (
          <span key={i} className="flex min-w-0 items-center gap-1.5">
            <span aria-hidden className="text-muted">/</span>
            {step.to ? (
              <OpenLink to={step.to} className="truncate text-muted hover:text-fg hover:underline">{step.label}</OpenLink>
            ) : (
              <span className="truncate text-fg">{step.label}</span>
            )}
          </span>
        ))}
      </nav>
      <span className="flex-1" />
      {actions}
      <UserMenu />
    </header>
  );
}

export function StackIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden className="shrink-0 text-muted">
      <path d="M2 5.5 8 2.5l6 3-6 3-6-3Zm0 2.75 6 3 6-3M2 11l6 3 6-3" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}

export function FolderIcon({ open = false }: { open?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden className="shrink-0 text-muted">
      {open
        ? <path d="M1.5 4.5v8h11l2-5.5H4.5l-2 5.5M1.5 4.5V3h4l1.5 1.5H12.5V7" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
        : <path d="M1.5 3.5h4.5l1.5 1.5h7v8h-13v-9.5Z" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />}
    </svg>
  );
}

export function DocIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden className="shrink-0 text-muted">
      <path d="M3.5 1.5h6l3 3v10h-9v-13Zm6 0v3h3M5.5 8h5M5.5 10.5h5" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  );
}
