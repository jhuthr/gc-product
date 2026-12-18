import { useCallback, useEffect, useState } from 'react';

import { CheckIcon, CopyIcon, DIAGRAM, DOCUMENT, FOLDER, IconButton, STACK, type MenuItem } from './shared';

/** How long a copy button shows its check mark. */
export const COPIED_MS = 1500;

/**
 * Puts text on the clipboard; false where the browser will not allow it. Where `navigator.clipboard` is
 * missing or refuses (a page served over plain http off localhost), a hidden textarea and `execCommand` do it.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
    const focused = document.activeElement as HTMLElement | null;
    document.body.appendChild(area);
    area.select();
    try {
      return document.execCommand('copy');
    } catch {
      return false;
    } finally {
      area.remove();
      focused?.focus?.();
    }
  }
}

export type CopyState = 'idle' | 'copied' | 'failed';

/** Copies text on demand and says how it went for `COPIED_MS`. */
export function useCopy(): { state: CopyState; copy: (text: string) => void } {
  const [state, setState] = useState<CopyState>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [state]);
  // Called straight from the click, so the clipboard sees the user's gesture.
  const copy = useCallback((text: string) => { void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed')); }, []);
  return { state, copy };
}

/**
 * The small bubble that says Copied or Couldn't copy. It stays mounted, empty while idle, so screen readers
 * announce the change. Place it in a `relative` box; it hangs below the box's centre unless `className` moves it.
 */
export function CopyStatus({ state, className = 'top-full left-1/2 mt-1 -translate-x-1/2' }: { state: CopyState; className?: string }) {
  const said = state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : '';
  return (
    <span role="status" aria-live="polite" data-state={state}
      className={`pointer-events-none absolute z-30 whitespace-nowrap rounded-control bg-fg px-1.5 py-0.5 text-xs text-on-fg shadow-sm transition-opacity ${className} ${said ? 'opacity-100' : 'opacity-0'}`}>
      {said}
    </span>
  );
}

const KIND_NAMES: Record<string, string> = { [STACK]: 'stack', [FOLDER]: 'folder', [DOCUMENT]: 'document', [DIAGRAM]: 'diagram' };

/** What a copy action says, named for what it copies: Copy stack id, Copy document id, and so on. */
export const copyIdLabel = (typeId: string | null | undefined): string =>
  `Copy ${KIND_NAMES[typeId ?? ''] ?? 'entity'} id`;

/** A menu's Copy … id item. The menu closes on a click, so the feedback is a `CopyStatus` outside it. */
export const copyIdItem = (copy: (text: string) => void, entityId: string, typeId: string | null | undefined): MenuItem =>
  ({ label: copyIdLabel(typeId), icon: <CopyIcon />, onSelect: () => copy(entityId) });

/** Copies an entity's id (`gc://<backend>/<local>`) to paste into a conversation, a ticket or a comment. */
export function CopyIdButton({ entityId, typeId }: { entityId: string; typeId?: string | null }) {
  const { state, copy } = useCopy();
  const label = copyIdLabel(typeId);
  return (
    <span className="relative inline-flex">
      <IconButton label={label} data-state={state} onClick={() => copy(entityId)}
        className={state === 'copied' ? 'text-good hover:text-good' : ''}>
        {state === 'copied' ? <CheckIcon /> : <CopyIcon />}
      </IconButton>
      <CopyStatus state={state} />
    </span>
  );
}
