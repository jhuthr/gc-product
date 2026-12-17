// Words, names, links and times as the views show them.

import { TYPE_COLORS, type TypeColor } from './entities';

/** A slug as words, for one that no longer resolves: `in_review` reads "In review". */
export function humanize(slug: string): string {
  const words = slug.replace(/_/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Unknown';
}

/** A slug made from a name, as the backend's schema takes it. */
export function slugify(name: string, taken: string[] = []): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28);
  if (!/^[a-z]/.test(base)) base = `t_${base}`.replace(/_+$/, '');
  let slug = base;
  for (let n = 2; taken.includes(slug); n++) slug = `${base}_${n}`;
  return slug;
}
export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** A name as said in a sentence: never blank, even before the person or agent has loaded. */
export const orSomeone = (name: string): string => name.trim() || 'someone';
/** A name to start a sentence with. */
export const capitalName = (name: string): string => capital(orSomeone(name));

// --- links -----------------------------------------------------------------

/** Whether a line of text is a web address, and so worth showing as a link. Nothing requires it to be one. */
export const isLink = (text: string): boolean => /^https?:\/\/\S+$/.test(text.trim());

/** A URL as a person reads it: host and path, without the scheme or a trailing slash. */
export function prettyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return (parsed.host + parsed.pathname).replace(/\/$/, '');
  } catch {
    return url;
  }
}

// --- time and people -------------------------------------------------------

const DAY = 86_400_000;
const time = (iso: string | null | undefined): number => (iso ? Date.parse(iso) || 0 : 0);
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const pad = (n: number) => String(n).padStart(2, '0');

/** How long ago, in the fewest words: "just now", "5m ago", "3h ago", "2d ago", then the date. */
export function ago(iso: string | null | undefined, now: number = Date.now()): string {
  const then = time(iso);
  if (!then) return '';
  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 45) return 'just now';
  if (seconds < 3600) return `${Math.max(1, Math.round(seconds / 60))}m ago`;
  if (seconds < DAY / 1000) return `${Math.round(seconds / 3600)}h ago`;
  if (seconds < 7 * DAY / 1000) return `${Math.round(seconds / (DAY / 1000))}d ago`;
  const date = new Date(then);
  const sameYear = date.getFullYear() === new Date(now).getFullYear();
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** A coming moment in the fewest words: "today 22:00", "tomorrow 09:00", "Mon 09:00", "3 Mar 09:00". */
export function momentText(iso: string, now: number = Date.now()): string {
  const at = new Date(iso);
  const days = Math.round((startOfDay(at.getTime()) - startOfDay(now)) / DAY);
  const day = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days > 1 && days < 7
    ? at.toLocaleDateString(undefined, { weekday: 'short' }) : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return `${day} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

/** The full moment, for a tooltip. */
export const exactTime = (iso: string | null | undefined): string => (time(iso) ? new Date(time(iso)).toLocaleString() : '');

/** Up to two initials of a name, for an avatar. */
export function initials(name: string): string {
  const parts = name.replace(/@.*$/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** A stable one of six tints for a person, so the same person has the same avatar everywhere. */
export function tintOf(id: string): TypeColor {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TYPE_COLORS[1 + (hash % (TYPE_COLORS.length - 1))];
}

export const plural = (count: number, one: string, many: string = `${one}s`): string => `${count} ${count === 1 ? one : many}`;

/** An entity's address as pasted: `gc://backend/id`, or a page address ending in `/e/backend/id`. */
export function idFromLink(text: string): string | null {
  const given = text.trim();
  if (/^gc:\/\/[0-9A-Za-z]+\/[0-9A-Za-z]+$/.test(given)) return given;
  const page = given.match(/\/e\/([0-9A-Za-z]+)\/([0-9A-Za-z]+)\/?(?:[?#].*)?$/);
  return page ? `gc://${page[1]}/${page[2]}` : null;
}

export const uniqueName = (base: string, taken: string[]): string => {
  let name = base;
  for (let n = 2; taken.some((each) => each.toLowerCase() === name.toLowerCase()); n++) name = `${base} ${n}`;
  return name;
};
