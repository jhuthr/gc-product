// A layout while the builder edits it: its tabs as drafts, and what each kind of tab is.

import { TAB_KINDS, type Tab, type TabKind } from '../model';

/** A tab while it is being built, with an identity that survives renaming it or changing its key. */
export type Draft = Tab & { uid: string };
let uids = 0;
export const drafted = (tab: Tab): Draft => ({ ...tab, uid: `t${(uids += 1)}` });
export const plain = ({ uid: _uid, ...tab }: Draft): Tab => (tab.kind === 'linked' ? { kind: 'linked', name: tab.name, key: tab.key, accepts: tab.accepts ?? null } : { kind: tab.kind, name: tab.name });
export const KEY = /^[a-z][a-z0-9_]{0,31}$/;
export const BUILT_IN: TabKind[] = ['stages', 'agent', 'artifacts', 'sandbox'];
export const kindOf = (kind: TabKind) => TAB_KINDS.find((each) => each.kind === kind)!;
