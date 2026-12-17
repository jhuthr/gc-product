// Keyboard shortcuts on the board, and the sheet that lists them.

import { useEffect, useRef } from 'react';

import { Modal } from '../ui/floating';

/**
 * Runs `handlers` on single-key shortcuts while nothing is being typed into and no dialog is open.
 * Keys are matched as typed ("c", "/", "?", "Escape", "j").
 */
export function useShortcuts(handlers: Record<string, (event: KeyboardEvent) => void>, enabled = true) {
  const latest = useRef(handlers);
  latest.current = handlers;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const typing = !!target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
      if (typing && event.key !== 'Escape') return;
      if (document.querySelector('dialog[open]')) return;
      const handler = latest.current[event.key];
      if (handler) handler(event);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled]);
}

export function ShortcutSheet({ shortcuts, onClose }: { shortcuts: [string, string][]; onClose: () => void }) {
  return (
    <Modal title="Keyboard shortcuts" onClose={onClose} width="max-w-sm">
      <dl className="flex flex-col gap-2">
        {shortcuts.map(([keys, does]) => (
          <div key={keys} className="flex items-center gap-3 text-sm">
            <dt className="flex w-24 shrink-0 gap-1">
              {keys.split(' ').map((key) => (
                <kbd key={key} className="rounded-control border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-fg">{key}</kbd>
              ))}
            </dt>
            <dd className="text-muted">{does}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
