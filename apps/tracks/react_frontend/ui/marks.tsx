// Small marks the views draw on items and people: a type's badge, a face, a time, a stage track, progress.

import { type ReactNode } from 'react';
import { OpenLink, entityPath, useEntity } from '@graphcore/react-kernel';

import { ago, exactTime, initials, tintOf, usable, type StageDef, type State, type TypeColor, type TypeLike } from '../model';
import { TypeGlyph } from './icons';

// --- stages ---------------------------------------------------------------

/** A type's stages as short bars: passed, the current one (amber when it waits on the reader), and still to come. */
export function StageTrack({ stages, state }: { stages: StageDef[]; state: Pick<State, 'kind' | 'at' | 'mine'> }) {
  if (!stages.length) return null;
  const done = state.kind === 'done';
  const at = state.at;
  return (
    <span role="img" aria-label={done ? 'All stages done' : at < 0 ? `Not started: ${stages.length} stages` : `Stage ${at + 1} of ${stages.length}: ${stages[at]?.name}`}
      className="inline-flex shrink-0 items-center gap-0.5">
      {stages.map((stage, index) => (
        <span key={stage.id} className={`h-1 w-3 rounded-full ${done || (at >= 0 && index < at) ? 'bg-fg/50'
          : index > at || at < 0 ? 'bg-fg/12' : state.mine ? 'bg-warn' : 'bg-accent'}`} />
      ))}
    </span>
  );
}

export function Progress({ done, total, className = '' }: { done: number; total: number; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${className}`} title={`${done} of ${total} done`}>
      <span aria-hidden className="h-1 w-12 overflow-hidden rounded-full bg-fg/12"><span className="block h-full rounded-full bg-fg/55 transition-[width]" style={{ width: `${total ? (done / total) * 100 : 0}%` }} /></span>
      <span className="font-mono text-[11px] tabular-nums text-muted">{done}/{total}</span>
    </span>
  );
}

// --- badges ----------------------------------------------------------------

/** A tint for an avatar: whole class names, so Tailwind finds them. */
const TINT: Record<TypeColor, string> = {
  none: 'bg-surface-2 text-muted',
  ember: 'tracks-tint-ember',
  saffron: 'tracks-tint-saffron',
  moss: 'tracks-tint-moss',
  lagoon: 'tracks-tint-lagoon',
  harbor: 'tracks-tint-harbor',
  cobalt: 'tracks-tint-cobalt',
};
export const SWATCH: Record<TypeColor, string> = {
  none: 'bg-app-none', ember: 'bg-app-ember', saffron: 'bg-app-saffron', moss: 'bg-app-moss',
  lagoon: 'bg-app-lagoon', harbor: 'bg-app-harbor', cobalt: 'bg-app-cobalt',
};
const TINT_TEXT: Record<TypeColor, string> = {
  none: 'text-muted', ember: 'text-app-ember', saffron: 'text-app-saffron', moss: 'text-app-moss', lagoon: 'text-app-lagoon',
  harbor: 'text-app-harbor', cobalt: 'text-app-cobalt',
};
/** A type's glyph in its hue: the only place a card uses colour that is not about state. */
export const TypeMark = ({ type }: { type: Pick<TypeLike, 'name' | 'icon' | 'color'> }) => (
  <span role="img" aria-label={type.name} title={type.name} className={`inline-flex shrink-0 ${TINT_TEXT[type.color] ?? 'text-muted'}`}><TypeGlyph name={type.icon} /></span>
);

/** A person is a circle, an agent a square: who is who reads from the shape, without a badge. */
export function Face({ id, agent = false, size = 'sm', role }: { id: string | null | undefined; agent?: boolean; size?: 'sm' | 'md'; role?: string }) {
  const entity = useEntity(id ?? undefined);
  const box = size === 'sm' ? 'size-5 text-[9px]' : 'size-6 text-[10px]';
  if (!id) return <span aria-hidden className={`inline-flex shrink-0 ${agent ? 'rounded-[5px]' : 'rounded-full'} border border-dashed border-muted/50 ${box}`} />;
  const name = (usable(entity) && entity.display_name) || (agent ? 'Agent' : 'Someone');
  return (
    <span aria-hidden title={role ? `${role}: ${name}` : name} data-initials={agent ? name.slice(0, 2) : initials(name)}
      className={`tracks-initials inline-flex shrink-0 select-none items-center justify-center font-semibold ${box} ${agent ? 'rounded-[5px] border border-fg/35 font-mono text-fg' : 'rounded-full bg-fg/10 text-fg'}`} />
  );
}

export function Avatar({ id, size = 'md' }: { id: string | null | undefined; size?: 'sm' | 'md' }) {
  const person = useEntity(id ?? undefined);
  const name = (usable(person) && person.display_name) || '?';
  return (
    <span aria-hidden title={name} data-initials={id ? initials(name) : ''}
      className={`tracks-initials inline-flex shrink-0 items-center justify-center rounded-full font-semibold ${size === 'sm' ? 'size-5 text-[10px]' : 'size-7 text-xs'} ${id ? TINT[tintOf(id)] : 'border border-dashed border-line text-muted'}`} />
  );
}

/** How long ago, with the exact moment on hover. */
export function When({ at }: { at: string | null | undefined }) {
  if (!at) return null;
  return <time dateTime={at} title={exactTime(at)} className="whitespace-nowrap">{ago(at)}</time>;
}

/** A link that whoever hosts the view opens: a window in a workspace, the page on its own. */
export function EntityLink({ id, children, className = '', title }: { id: string; children: ReactNode; className?: string; title?: string }) {
  return (
    <OpenLink to={entityPath(id)} title={title}
      className={`rounded-control outline-none hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${className}`}>
      {children}
    </OpenLink>
  );
}
