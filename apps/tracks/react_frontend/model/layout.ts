// How an open item of a type is laid out: its tabs, in order, and the overview's sections. A type without a
// layout of its own gets the default its stages suggest.

import { type TypeLike } from './board';
import { humanize, slugify } from './format';

/**
 * The tabs an open item can show. Most are built in; a `linked` tab shows what the item links to under its
 * `key` (WorkItem.links), something that lives elsewhere, such as a design doc in a stack.
 */
export type TabKind = 'stages' | 'overview' | 'agent' | 'artifacts' | 'sandbox' | 'linked';
export interface Tab { kind: TabKind; name: string; key?: string; accepts?: string | null }
export type Section = 'description' | 'items' | 'comments';
/** How an open item of a type is laid out: its tabs in order (it opens on the first) and what its overview shows. */
export interface Layout { tabs: Tab[]; sections: Section[] }

export const TAB_KINDS: { kind: TabKind; name: string; hint: string }[] = [
  { kind: 'stages', name: 'Stages', hint: 'Where the item is, left to right, with the move that is yours. Pick a stage to see what it produced.' },
  { kind: 'overview', name: 'Overview', hint: 'The description, the items under it, comments and details.' },
  { kind: 'agent', name: 'Agent', hint: 'The conversation with the item’s agent, kept inside the item.' },
  { kind: 'artifacts', name: 'Artifacts', hint: 'What each stage produced, at full size: the plan, the pull request.' },
  { kind: 'sandbox', name: 'Sandbox', hint: 'A machine for the work, kept inside the item: terminal, editor, preview.' },
  { kind: 'linked', name: 'Linked', hint: 'Something that lives elsewhere, such as a design doc. Each item links its own.' },
];
export const SECTIONS: { id: Section; name: string }[] = [
  { id: 'description', name: 'Description' }, { id: 'items', name: 'Items under it' }, { id: 'comments', name: 'Comments' },
];

/** What a linked tab can link to. The kernel offers no list of types worth linking, so these are named here. */
interface Linkable { value: string | null; name: string; a: string; hint: string }
export const LINKABLE: Linkable[] = [
  { value: 'stacks.Document', name: 'Document', a: 'a document', hint: 'A doc from any stack' },
  { value: 'stacks.Stack', name: 'Stack', a: 'a stack', hint: 'A whole stack of docs' },
  { value: 'diagrams.Diagram', name: 'Diagram', a: 'a diagram', hint: 'An architecture sketch' },
  { value: 'tracks.WorkItem', name: 'Work item', a: 'a work item', hint: 'Another work item' },
  { value: 'tracks.Project', name: 'Project', a: 'a project', hint: 'A project’s board' },
  { value: null, name: 'Anything', a: 'anything', hint: 'Any entity, by its link' },
];
export function linkable(accepts: string | null | undefined): Linkable {
  const known = LINKABLE.find((each) => each.value === (accepts ?? null));
  if (known) return known;
  const name = humanize((accepts ?? '').split('.').pop() ?? 'entity');
  return { value: accepts ?? null, name, a: `a ${name.toLowerCase()}`, hint: '' };
}

/** A tab's identity within a layout: its kind, or for a linked tab the key it shows. */
export const tabId = (tab: Pick<Tab, 'kind' | 'key'>): string => (tab.kind === 'linked' ? `linked:${tab.key}` : tab.kind);
export const tabName = (tab: Tab): string =>
  tab.name?.trim() || (tab.kind === 'linked' ? linkable(tab.accepts).name : TAB_KINDS.find((each) => each.kind === tab.kind)?.name ?? humanize(tab.kind));
/** A key for a new linked tab, from its name, unlike the keys already taken. */
export const keyFrom = (name: string, taken: string[]): string => slugify(name || 'link', taken).slice(0, 32);

/** The layout a type's stages and attachments suggest: its stages, the overview, the agent, the artifacts, and the sandbox. */
export function defaultLayout(type: Pick<TypeLike, 'stages' | 'attaches'>): Layout {
  const agents = type.stages.some((stage) => stage.kind === 'work' && stage.doer === 'agent');
  const kinds: TabKind[] = [...(type.stages.length ? ['stages' as const] : []), 'overview', ...(agents ? ['agent' as const] : []),
    ...(type.stages.some((stage) => stage.hands_over) ? ['artifacts' as const] : []),
    ...((type.attaches ?? []).includes('sandbox') ? ['sandbox' as const] : [])];
  return { tabs: kinds.map((kind) => ({ kind, name: '' })), sections: SECTIONS.map((each) => each.id) };
}

/** The layout of an open item of a type: the one saved on the type, cleaned of anything it does not know, else the default. */
export function layoutOf(type: Pick<TypeLike, 'stages' | 'attaches' | 'layout'>): Layout {
  const saved = type.layout;
  if (!saved?.tabs?.length) return defaultLayout(type);
  const kinds = new Set(TAB_KINDS.map((each) => each.kind));
  const seen = new Set<string>();
  const tabs: Tab[] = [];
  for (const each of saved.tabs) {
    // A layout saved before the artifacts tab had its name.
    const tab = (each.kind as string) === 'handed' ? { ...each, kind: 'artifacts' as const, name: each.name === 'Handed over' ? '' : each.name } : each;
    if (!kinds.has(tab.kind) || (tab.kind === 'linked' && !tab.key) || seen.has(tabId(tab))) continue;
    seen.add(tabId(tab));
    tabs.push(tab.kind === 'linked' ? { kind: 'linked', name: tab.name ?? '', key: tab.key, accepts: tab.accepts ?? null } : { kind: tab.kind, name: tab.name ?? '' });
  }
  if (!seen.has('overview')) tabs.unshift({ kind: 'overview', name: '' });
  const sections = (saved.sections ?? SECTIONS.map((each) => each.id)).filter((id) => SECTIONS.some((each) => each.id === id));
  return { tabs, sections };
}

/** Two layouts that show the same thing. */
export const sameLayout = (a: Layout, b: Layout): boolean => JSON.stringify(a) === JSON.stringify(b);
