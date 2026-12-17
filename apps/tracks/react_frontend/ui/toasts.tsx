// Short notices at the foot of the page, and the root every Tracks view renders inside.

import { createContext, useContext, useMemo, useRef, useState } from 'react';

import { FOCUS, errorText } from '../ui';
import { XIcon } from './icons';

interface Toast { id: number; text: string; tone: 'plain' | 'bad'; action?: { label: string; run: () => void } }
interface Toasts { say: (text: string, action?: Toast['action']) => void; fail: (error: unknown) => void }
const ToastContext = createContext<Toasts | null>(null);

/** Says something brief at the bottom of the frame, and reads it to a screen reader. */
export function useToast(): Toasts {
  return useContext(ToastContext) ?? { say: () => undefined, fail: () => undefined };
}

/**
 * An app view's root element: sets the accent, and holds the toasts of everything inside it. A view placed
 * inside another Tracks view shares the outer one's toasts.
 */
export function AppRoot({ children, className = '', ...props }: React.HTMLAttributes<HTMLDivElement>) {
  const outer = useContext(ToastContext);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const api = useMemo<Toasts>(() => {
    const push = (toast: Omit<Toast, 'id'>) => {
      const id = next.current++;
      setToasts((now) => [...now.slice(-2), { ...toast, id }]);
      window.setTimeout(() => setToasts((now) => now.filter((t) => t.id !== id)), toast.tone === 'bad' ? 8000 : 5000);
    };
    return { say: (text, action) => push({ text, action, tone: 'plain' }), fail: (error) => push({ text: errorText(error), tone: 'bad' }) };
  }, []);
  if (outer) return <div {...props} className={`tracks-app ${className}`}>{children}</div>;
  return (
    <ToastContext.Provider value={api}>
      <div {...props} className={`tracks-app relative ${className}`}>
        {children}
        <div aria-live="polite" role="status" className="pointer-events-none absolute inset-x-0 bottom-4 z-40 flex flex-col items-center gap-2 px-4">
          {toasts.map((toast) => (
            <div key={toast.id}
              className={`pointer-events-auto flex max-w-md items-center gap-3 rounded-window border px-3 py-2 text-sm shadow-lg ${toast.tone === 'bad' ? 'border-bad/30 bg-surface text-bad' : 'border-line bg-fg text-on-fg'}`}>
              <span className="min-w-0 flex-1">{toast.text}</span>
              {toast.action && (
                <button type="button" className={`shrink-0 rounded-control px-1.5 font-semibold underline underline-offset-2 ${FOCUS}`}
                  onClick={() => { toast.action!.run(); setToasts((now) => now.filter((t) => t.id !== toast.id)); }}>
                  {toast.action.label}
                </button>
              )}
              <button type="button" aria-label="Dismiss" className={`shrink-0 rounded-control opacity-70 hover:opacity-100 ${FOCUS}`}
                onClick={() => setToasts((now) => now.filter((t) => t.id !== toast.id))}><XIcon /></button>
            </div>
          ))}
        </div>
      </div>
    </ToastContext.Provider>
  );
}
