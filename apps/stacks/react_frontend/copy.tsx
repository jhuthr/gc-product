import { useEffect, useState } from 'react';

import { CheckIcon, CopyIcon, IconButton } from './shared';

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

/** Copies an entity's id (`gc://<backend>/<local>`) to paste into a conversation, a ticket or a comment. */
export function CopyIdButton({ entityId }: { entityId: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), COPIED_MS);
    return () => window.clearTimeout(timer);
  }, [state]);
  const said = state === 'copied' ? 'Copied' : state === 'failed' ? 'Couldn’t copy' : '';
  return (
    <span className="relative inline-flex">
      <IconButton label="Copy entity id" data-state={state} onClick={() => void copyText(entityId).then((ok) => setState(ok ? 'copied' : 'failed'))}
        className={state === 'copied' ? 'text-good hover:text-good' : ''}>
        {state === 'copied' ? <CheckIcon /> : <CopyIcon />}
      </IconButton>
      <span role="status" aria-live="polite"
        className={`pointer-events-none absolute top-full left-1/2 z-30 mt-1 -translate-x-1/2 whitespace-nowrap rounded-control bg-fg px-1.5 py-0.5 text-xs text-on-fg shadow-sm transition-opacity ${said ? 'opacity-100' : 'opacity-0'}`}>
        {said}
      </span>
    </span>
  );
}
