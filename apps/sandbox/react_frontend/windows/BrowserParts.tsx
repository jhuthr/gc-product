// What a browser window shows over its page (BrowserView): the page's own dialogs, its request for a file,
// the menu a right-click opens, a word about a download, that the page is loading, and that an agent is using
// it. The page is a picture of a browser somewhere else, so what a browser would draw over it is drawn here.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import { AlertIcon, Button, CheckIcon, Dot, IconButton, Spin, TextInput, XIcon } from '../ui';

// --- a dialog of the page's ---------------------------------------------------

export interface PageDialogState {
  id: number;
  /** `alert`, `confirm`, `prompt` or `beforeunload`. */
  kind: string;
  message: string;
  /** What a prompt's field starts with. */
  value: string;
}

/** Where a page is from, as a dialog names it. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * Something asked over the page, which waits for its answer: nothing else of the page can be used, and the
 * keyboard stays here, until one is given. Escape gives the answer that changes nothing.
 */
function Asked({ title, text, onEscape, children }: { title: string; text: string; onEscape: () => void; children: ReactNode }) {
  const heading = useId();
  const body = useId();
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    root.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
  }, []);

  const keys = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onEscape();
    } else if (event.key === 'Tab') {
      const stops = [...(root.current?.querySelectorAll<HTMLElement>('input:not([hidden]), button') ?? [])];
      const at = stops.indexOf(document.activeElement as HTMLElement);
      event.preventDefault();
      stops[(at + (event.shiftKey ? stops.length - 1 : 1)) % stops.length]?.focus();
    }
  };

  return (
    <div className="absolute inset-0 z-20 flex items-start justify-center overflow-y-auto bg-surface/60 p-4 pt-10">
      <div ref={root} role="alertdialog" aria-modal="true" aria-labelledby={heading} aria-describedby={body} onKeyDown={keys}
        className="flex w-full max-w-sm flex-col gap-3 rounded-window border border-line bg-surface p-4 text-fg shadow-lg">
        <h2 id={heading} className="truncate text-sm font-semibold">{title}</h2>
        <p id={body} className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-sm">{text}</p>
        {children}
      </div>
    </div>
  );
}

/** The page stopped to say or ask something: `alert`, `confirm`, `prompt`, or whether to leave it. */
export function PageDialog({ dialog, host, onAnswer }: {
  dialog: PageDialogState; host: string; onAnswer: (accept: boolean, text?: string) => void;
}) {
  const [text, setText] = useState(dialog.value);
  const leaving = dialog.kind === 'beforeunload';
  const asks = dialog.kind !== 'alert';
  const prompt = dialog.kind === 'prompt';

  return (
    // An alert has one answer, whichever way it is closed.
    <Asked title={leaving ? 'Leave this page?' : host ? `${host} says` : 'This page says'}
      text={leaving ? 'Changes you made may not be saved.' : dialog.message} onEscape={() => onAnswer(!asks)}>
      {/* A form, so that Enter in a prompt's field answers it. */}
      <form className="contents" onSubmit={(event) => { event.preventDefault(); onAnswer(true, prompt ? text : undefined); }}>
        {prompt && (
          <TextInput aria-label="Your answer" data-autofocus value={text} autoComplete="off" spellCheck={false}
            onChange={(event) => setText(event.target.value)} />
        )}
        <div className="flex justify-end gap-2">
          {asks && <Button onClick={() => onAnswer(false)}>{leaving ? 'Stay' : 'Cancel'}</Button>}
          <Button kind="primary" type="submit" data-autofocus={prompt ? undefined : true}>{leaving ? 'Leave' : 'OK'}</Button>
        </div>
      </form>
    </Asked>
  );
}

// --- a file for the page -----------------------------------------------------------

export interface PageFileState {
  id: number;
  /** Whether the page's field takes more than one file. */
  multiple: boolean;
  /** The field's `accept`: the kinds of file it asks for. */
  accept: string;
}

/**
 * The page's file field was clicked. The browser in the sandbox has no dialog to open and none of this
 * person's files: the file comes from this computer, whose own file dialog opens at once where the browser
 * allows it (the click on the page was a moment ago), and from the button here otherwise. No files is an
 * answer too: the page keeps what it had.
 */
export function PageFileAsk({ ask, host, onFiles }: { ask: PageFileState; host: string; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const answer = useRef(onFiles);
  answer.current = onFiles;
  const what = ask.multiple ? 'files' : 'a file';

  useEffect(() => {
    const field = input.current;
    if (!field) return undefined;
    // Closing this computer's dialog without a file is the answer a browser's own dialog gives.
    const cancelled = () => answer.current([]);
    field.addEventListener('cancel', cancelled);
    const activation = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
    if (activation?.isActive) field.click();
    return () => field.removeEventListener('cancel', cancelled);
  }, []);

  return (
    <Asked title={host ? `${host} asks for ${what}` : `This page asks for ${what}`}
      text={`Choose ${what} from this computer to give to the page.`} onEscape={() => onFiles([])}>
      <input ref={input} type="file" hidden tabIndex={-1} multiple={ask.multiple} accept={ask.accept || undefined}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          if (files.length) onFiles(files);
        }} />
      <div className="flex justify-end gap-2">
        <Button onClick={() => onFiles([])}>Cancel</Button>
        <Button kind="primary" data-autofocus onClick={() => input.current?.click()}>{ask.multiple ? 'Choose files…' : 'Choose a file…'}</Button>
      </div>
    </Asked>
  );
}

// --- the menu of a right-click --------------------------------------------------

export interface PageMenuItem {
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  /** The first of a group: a line is drawn above it. */
  separated?: boolean;
}

/**
 * The menu a browser opens where a page has none of its own. `at` is where the pointer was, in the place the
 * menu is drawn in (the nearest positioned ancestor), which it stays inside.
 */
export function PageMenu({ at, items, onClose }: { at: { x: number; y: number }; items: PageMenuItem[]; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const menu = root.current;
    const within = menu?.offsetParent as HTMLElement | null;
    if (!menu) return;
    const room = { width: within?.clientWidth ?? window.innerWidth, height: within?.clientHeight ?? window.innerHeight };
    setPlace({
      left: Math.max(4, Math.min(at.x, room.width - menu.offsetWidth - 4)),
      top: Math.max(4, Math.min(at.y, room.height - menu.offsetHeight - 4)),
    });
  }, [at.x, at.y, items.length]);

  useEffect(() => {
    const done = () => close.current();
    const away = (event: Event) => { if (!root.current?.contains(event.target as Node)) done(); };
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('resize', done);
    window.addEventListener('blur', done);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('resize', done);
      window.removeEventListener('blur', done);
    };
  }, []);

  // The menu takes the keyboard, as a browser's own does, once it is where it will be: until then it is
  // hidden, and nothing hidden can be focused.
  const placed = place !== null;
  useEffect(() => {
    if (placed) root.current?.focus({ preventScroll: true });
  }, [placed]);

  const keys = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)') ?? [])];
    if (!all.length) return;
    const now = all.indexOf(document.activeElement as HTMLElement);
    const next = event.key === 'ArrowDown' ? now + 1 : now < 0 ? all.length - 1 : now + all.length - 1;
    all[next % all.length]?.focus({ preventScroll: true });
  };

  return (
    <div ref={root} role="menu" aria-label="Page" tabIndex={-1} onKeyDown={keys} onContextMenu={(event) => event.preventDefault()}
      style={{ left: place?.left ?? at.x, top: place?.top ?? at.y, visibility: place ? 'visible' : 'hidden' }}
      className="absolute z-30 min-w-44 rounded-window border border-line bg-surface p-1 shadow-lg outline-none">
      {items.map((item) => (
        <div key={item.label} role="none">
          {item.separated && <div role="separator" className="my-1 border-t border-line-soft" />}
          <button type="button" role="menuitem" disabled={item.disabled} onClick={() => { onClose(); item.onSelect(); }}
            className="flex h-8 w-full items-center rounded-control px-2 text-left text-sm text-fg outline-none hover:bg-surface-2 focus:bg-surface-2 disabled:opacity-45">
            {item.label}
          </button>
        </div>
      ))}
    </div>
  );
}

// --- a word about something that happened ------------------------------------------

/** `busy` is something still going on: it stays until what comes of it is said. */
export interface PageNoteState { tone: 'good' | 'bad' | 'busy'; text: string }

/**
 * Something the page did that leaves no mark on it: a file it downloaded, a file it was given. `raised` is
 * above what else stands at the foot of the page.
 */
export function PageNote({ note, raised = false, onClose, children }: {
  note: PageNoteState; raised?: boolean; onClose: () => void; children?: ReactNode;
}) {
  return (
    <div role="status"
      className={`absolute left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-window border border-line bg-surface py-1 pl-3 pr-1 text-sm text-fg shadow-lg ${raised ? 'bottom-16' : 'bottom-3'}`}>
      {note.tone === 'busy'
        ? <span className="text-muted"><Spin /></span>
        : <span className={note.tone === 'bad' ? 'text-bad' : 'text-good'}>{note.tone === 'bad' ? <AlertIcon /> : <CheckIcon />}</span>}
      <span className="min-w-0 break-words">{note.text}</span>
      {children}
      <IconButton label="Dismiss" onClick={onClose}><XIcon /></IconButton>
    </div>
  );
}

/** The page is loading: a bar that crosses the top of it until it has. */
export function LoadingBar() {
  return (
    <div role="progressbar" aria-label="The page is loading" className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden">
      <div className="sandbox-loading h-full w-1/3 bg-accent" />
    </div>
  );
}

// --- an agent in the page -----------------------------------------------------------

/**
 * Who the page answers to, as the sandbox says: `driving` is an agent, and what is done here is not passed
 * on; `held` is the person here, who took it from the agent; `none` is the person, as in any window.
 */
export type AgentState = 'none' | 'driving' | 'held';

export const agentStateOf = (value: unknown): AgentState => (value === 'driving' || value === 'held' ? value : 'none');

/**
 * An agent is using the page, or the person here has taken it from one. It stands over the foot of the
 * page, which keeps its size: the agent's page must not change shape because somebody is watching.
 * `nudged` is a click on the page that went nowhere: this is where to click instead.
 */
export function AgentBar({ state, nudged = false, onTake, onHandBack }: {
  state: Exclude<AgentState, 'none'>; nudged?: boolean; onTake: () => void; onHandBack: () => void;
}) {
  const held = state === 'held';
  return (
    <div role="status" data-agent-bar=""
      className={`absolute bottom-3 left-1/2 z-20 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-3 rounded-window border bg-surface py-1.5 pl-3 pr-1.5 text-sm text-fg shadow-lg ${nudged ? 'border-accent outline-2 outline-offset-1 outline-accent' : 'border-line'}`}>
      <span className="flex min-w-0 items-center gap-2">
        <Dot tone={held ? 'none' : 'info'} working={!held} />
        <span className="min-w-0 break-words">
          {held ? 'You have control. The agent waits until you hand it back.' : 'An agent is using this browser.'}
        </span>
      </span>
      <Button kind="primary" className="shrink-0" onClick={held ? onHandBack : onTake}>{held ? 'Hand back' : 'Take control'}</Button>
    </div>
  );
}

/**
 * The agent's pointer over the page, and the ring a click of its leaves. It is moved by hand (BrowserView),
 * many times a second, by `data-shown`, `data-pressed` and its transform: its tip is its top left corner.
 */
export function AgentPointer({ ref }: { ref: React.Ref<HTMLDivElement> }) {
  return (
    <div ref={ref} aria-hidden="true" data-agent-pointer=""
      className="sandbox-agent-pointer pointer-events-none absolute left-0 top-0 z-10 opacity-0 transition-[transform,opacity] duration-150 ease-out data-shown:opacity-100 motion-reduce:transition-none">
      <span className="sandbox-agent-click absolute -left-3 -top-3 size-6 rounded-full border-2 border-info opacity-0" />
      <svg width="18" height="18" viewBox="0 0 16 16" className="relative block drop-shadow-sm">
        <path d="M1.5 1.2 13.2 7.4 8.1 8.5 5.9 13.6Z" fill="var(--color-info)" stroke="var(--color-surface)" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
    </div>
  );
}
