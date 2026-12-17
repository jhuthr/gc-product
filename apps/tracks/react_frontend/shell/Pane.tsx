// A pane of an open item: one tab at a time, with what any tab can do from its row: open the entity the tab
// shows in a window of its own (wherever the host puts one: a workspace window, else a browser tab), and
// present the pane on the whole screen, as a slide deck is presented. A tab says which entity it shows with
// useShownEntity; the pane offers the window only while there is one.

import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { entityPath } from '@graphcore/react-kernel';

import { IconButton } from '../ui';
import { ExternalIcon, LeaveIcon, PresentIcon } from '../ui/icons';
import { useToast } from '../ui/toasts';
import { useOpenElsewhere } from './PageHeader';

const Shown = createContext<(id: string | null) => void>(() => undefined);

/** Says which entity the tab in this pane shows, for as long as it shows it. */
export function useShownEntity(id: string | null | undefined) {
  const set = useContext(Shown);
  useEffect(() => {
    set(id ?? null);
    return () => set(null);
  }, [id, set]);
}

/**
 * A pane: its row of tabs (drawn by `strip`, which is given the pane's own actions to put at its end) and the
 * tab itself. On the whole screen the pane is all there is, with `heading` saying which item it is.
 */
export function Pane({ strip, heading, children, className = '', style, label }: {
  strip: (actions: ReactNode, full: boolean) => ReactNode; heading: ReactNode; children: ReactNode; className?: string; style?: CSSProperties; label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const toast = useToast();
  const [entity, setEntity] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const { label: elsewhere, openElsewhere } = useOpenElsewhere();
  // Not every browser can put an element on the whole screen (a phone's Safari cannot); there the button is left out.
  const canPresent = typeof document !== 'undefined' && document.fullscreenEnabled;
  useEffect(() => {
    const changed = () => setFull(!!box.current && document.fullscreenElement === box.current);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);
  const present = () => {
    if (full) { void document.exitFullscreen(); return; }
    box.current?.requestFullscreen({ navigationUI: 'hide' }).catch(() => toast.say('This window cannot go full screen. Open it in a window of its own and try there.'));
  };
  const actions = (
    <span className="flex shrink-0 items-center">
      {entity && <IconButton label={elsewhere} onClick={() => openElsewhere(entityPath(entity))}><ExternalIcon /></IconButton>}
      {canPresent && <IconButton label={full ? 'Leave full screen (Esc)' : 'Present on the whole screen'} onClick={present}>{full ? <LeaveIcon /> : <PresentIcon />}</IconButton>}
    </span>
  );
  return (
    <div ref={box} aria-label={label} style={style} className={`flex min-h-0 min-w-0 flex-col bg-surface ${full ? 'tracks-presenting' : ''} ${className}`}>
      {full && <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line-soft px-4 text-sm">{heading}</div>}
      {strip(actions, full)}
      <Shown.Provider value={setEntity}>{children}</Shown.Provider>
    </div>
  );
}
