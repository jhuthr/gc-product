// A sandbox's terminal: xterm on shells that outlive the window (apps/sandbox/image/PROTOCOL.md, Terminal
// WebSocket). A sandbox has one terminal, which holds as many shells as a person opens, one shown at a time.
// Opening it again, here or anywhere, shows the same shells with their scrollback.
import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { defineView, useHost, type ViewProps } from '@graphcore/react-kernel';

import { useSandbox, useSocketLink, useTheme, useTitle } from '../hooks';
import { nameOf, nextShell, phaseOf, shellsShown, windowOrigin, type SandboxEntity } from '../model';
import { Spin, TerminalIcon, copyText } from '../ui';
import type { SocketLink } from './link';
import { overlayOf } from './overlay';
import { WindowShell, unavailable } from './Shell';
import { Strip } from './Strip';

const FONT = '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

/**
 * xterm takes literal colors. The surface, text and accent are read from the tokens as the page has them now.
 * The sixteen ANSI colors on a light surface are a terminal's palette, not the app's, so they are set here:
 * xterm's own are made for a dark one.
 */
function terminalTheme(element: HTMLElement, theme: 'light' | 'dark'): ITheme {
  const style = getComputedStyle(element);
  const token = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const dark = theme === 'dark';
  const background = token('--color-surface', dark ? '#171716' : '#FFFFFF');
  const accent = token('--color-accent', dark ? '#A1C675' : '#536C3D');
  const shared: ITheme = {
    background,
    foreground: token('--color-fg', dark ? '#F2F2F0' : '#171717'),
    cursor: accent,
    cursorAccent: background,
    selectionBackground: /^#[0-9a-f]{6}$/i.test(accent) ? `${accent}${dark ? '55' : '38'}` : undefined,
  };
  if (dark) return shared;
  return {
    ...shared,
    black: '#24292f', red: '#cf222e', green: '#116329', yellow: '#7d4e00', blue: '#0969da', magenta: '#8250df',
    cyan: '#1b7c83', white: '#6e7781', brightBlack: '#57606a', brightRed: '#a40e26', brightGreen: '#1a7f37',
    brightYellow: '#633c01', brightBlue: '#218bff', brightMagenta: '#a475f9', brightCyan: '#3192aa', brightWhite: '#8c959f',
  };
}

/** A full-screen program (an editor, a pager, an agent) copies with the OSC 52 code; asking to read is refused. */
function clipboardFromOsc(data: string): boolean {
  const payload = data.slice(data.indexOf(';') + 1);
  if (payload && payload !== '?') {
    try {
      const bytes = Uint8Array.from(atob(payload), (char) => char.charCodeAt(0));
      void copyText(new TextDecoder().decode(bytes));
    } catch {
      // Not base64: nothing to copy.
    }
  }
  return true;
}

function TerminalWindow({ entityId }: ViewProps) {
  const sandbox = useSandbox(entityId);
  const origin = sandbox ? windowOrigin(sandbox, 'terminal') : null;
  const instead = unavailable(sandbox, origin);
  if (instead || !sandbox) return <div className="sandbox-app h-full">{instead}</div>;
  return <TerminalPane key={sandbox.entity_id} sandbox={sandbox} />;
}

/**
 * The terminal, in its own window or in the sandbox's page (`embedded`): a strip of its shells, and the one
 * chosen. It opens on the first shell; the sandbox says which others there are.
 */
export function TerminalPane({ sandbox, embedded = false }: { sandbox: SandboxEntity; embedded?: boolean }) {
  const [shell, setShell] = useState('1');
  const [shells, setShells] = useState<string[]>([]);
  // Whether a person just acted in the window, so the shell shown next takes the keyboard. Kept here, as each
  // shell is a pane of its own: one chosen from the strip replaces the one the person acted in.
  const acted = useRef(false);
  return (
    <ShellPane key={shell} sandbox={sandbox} session={shell} shells={shells} embedded={embedded} acted={acted}
      onShells={setShells} onPick={setShell} />
  );
}

function ShellPane({ sandbox, session, shells, embedded, acted, onShells, onPick }: {
  sandbox: SandboxEntity; session: string; shells: string[]; embedded: boolean; acted: MutableRefObject<boolean>;
  /** What the sandbox says its shells are. */
  onShells: (ids: string[]) => void;
  onPick: (id: string) => void;
}) {
  const mount = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const fitter = useRef<FitAddon | null>(null);
  const linkRef = useRef<SocketLink | null>(null);
  // While the scrollback is replayed, xterm answers the questions old output asked (what are you, where is
  // the cursor). Those answers are not typing, and must not reach the shell.
  const replaying = useRef(false);
  // A person acted in this window, so the terminal takes the keyboard once it is live.
  const wantsFocus = acted;
  const [shown, setShown] = useState(false);
  const [shellTitle, setShellTitle] = useState('');
  const { hosted } = useHost();
  const theme = useTheme();

  const fit = () => {
    try {
      fitter.current?.fit();
    } catch {
      // Not laid out yet; the next resize fits it.
    }
  };

  useLayoutEffect(() => {
    const element = mount.current;
    if (!element) return undefined;
    const xterm = new Terminal({
      cursorBlink: true, fontSize: 12, lineHeight: 1.25, fontFamily: FONT, scrollback: 5000,
      macOptionIsMeta: true,
      // Under a full-screen program's mouse reporting, Option-drag selects text as usual.
      macOptionClickForcesSelection: true,
      theme: terminalTheme(element, document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'),
    });
    const fitAddon = new FitAddon();
    xterm.loadAddon(fitAddon);
    xterm.open(element);
    terminal.current = xterm;
    fitter.current = fitAddon;
    fit();

    const encoder = new TextEncoder();
    const send = (data: string | Uint8Array) => linkRef.current?.send(data);
    const subscriptions = [
      xterm.onData((data) => { if (!replaying.current) send(encoder.encode(data)); }),
      xterm.onBinary((data) => { if (!replaying.current) send(Uint8Array.from(data, (char) => char.charCodeAt(0))); }),
      xterm.onResize(({ cols, rows }) => send(JSON.stringify({ type: 'resize', cols, rows }))),
      xterm.onTitleChange(setShellTitle),
      xterm.parser.registerOscHandler(52, clipboardFromOsc),
    ];
    // Off a Mac, Ctrl+C is both copy and interrupt: it copies when text is selected, and Ctrl+Shift+C always
    // does. Paste is left to the browser, which hands xterm the text.
    xterm.attachCustomKeyEventHandler((event) => {
      // The terminal keeps Tab for the shell, so F6 is the way out with the keyboard alone, as a browser's is
      // out of its page: to the window's shells, from where Tab and Shift+Tab go on.
      if (event.key === 'F6' && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
        if (event.type === 'keydown') {
          event.preventDefault();
          const strip = '[role=tablist][aria-label="Shells"]';
          let around: HTMLElement | null = element;
          while (around && !around.querySelector(strip)) around = around.parentElement;
          around?.querySelector<HTMLElement>(`${strip} [aria-selected=true]`)?.focus();
        }
        return false;
      }
      if (IS_MAC || event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.metaKey) return true;
      const key = event.key.toLowerCase();
      if (key === 'c' && (event.shiftKey || xterm.hasSelection())) {
        void copyText(xterm.getSelection());
        xterm.clearSelection();
        event.preventDefault();
        return false;
      }
      return key !== 'v';
    });

    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fit, 50);
    });
    observer.observe(element);
    // The page's font may arrive after xterm measured a fallback: naming the family again measures anew.
    void document.fonts?.load(`12px ${FONT}`).then(() => {
      if (terminal.current !== xterm) return;
      xterm.options.fontFamily = `${FONT}, monospace`;
      fit();
    }).catch(() => undefined);

    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      subscriptions.forEach((subscription) => subscription.dispose());
      terminal.current = null;
      fitter.current = null;
      xterm.dispose();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { link, state } = useSocketLink(sandbox, 'terminal', session, {
    query: () => `s=${encodeURIComponent(session)}`,
    onSocket: (socket) => {
      let first = true;
      socket.addEventListener('open', () => {
        const xterm = terminal.current;
        if (!xterm) return;
        // The shell replays its scrollback next: it lands on an empty screen, never on top of what was there.
        xterm.reset();
        fit();
        socket.send(JSON.stringify({ type: 'resize', cols: xterm.cols, rows: xterm.rows }));
      });
      socket.addEventListener('message', (event) => {
        if (typeof event.data === 'string') {
          // `{"type":"shells","ids":[...]}`: every shell the sandbox has, said on connecting and on each change.
          try {
            const message = JSON.parse(event.data);
            if (message?.type === 'shells' && Array.isArray(message.ids)) onShells(message.ids.map(String));
          } catch {
            // Not a message this window knows.
          }
          return;
        }
        const xterm = terminal.current;
        if (!xterm) return;
        const bytes = new Uint8Array(event.data as ArrayBuffer);
        if (!first) {
          xterm.write(bytes);
          return;
        }
        first = false;
        replaying.current = true;
        xterm.write(bytes, () => {
          replaying.current = false;
          setShown(true);
        });
      });
    },
  });
  linkRef.current = link;

  useEffect(() => {
    const element = mount.current;
    if (terminal.current && element) terminal.current.options.theme = terminalTheme(element, theme);
  }, [theme]);

  const live = state.phase === 'live';
  useEffect(() => {
    if (!live) return;
    // A window among others, on a canvas or on the sandbox's desktop, leaves the keyboard where it is, unless a
    // person just acted in it: a terminal keeps Tab for itself, so one that took the keyboard as the page opened
    // would keep a person with only a keyboard from the rest of the page.
    if (wantsFocus.current || (!hosted && !embedded)) terminal.current?.focus();
    wantsFocus.current = false;
  }, [live, hosted, embedded]);

  useTitle(embedded ? null : `${shellTitle || 'Terminal'} · ${nameOf(sandbox)}`);

  const listed = shellsShown(shells, session);
  /** Ends this shell, for everyone who has it open, and shows the one beside it, or a new one. */
  const close = () => {
    link?.send(JSON.stringify({ type: 'close' }));
    const at = listed.indexOf(session);
    const rest = listed.filter((id) => id !== session);
    onShells(rest);
    onPick(rest[at] ?? rest[at - 1] ?? nextShell(listed));
  };

  return (
    <WindowShell sandbox={sandbox} kind="terminal" detail={shellTitle} embedded={embedded}
      overlay={overlayOf({ phase: phaseOf(sandbox), link: state, kind: 'terminal', shown })}
      onAction={(action) => {
        if (action !== 'start' && action !== 'new-shell') return;
        wantsFocus.current = true;
        link?.open();
      }}
      strip={
        <Strip label="Shells" active={session} addLabel="New shell"
          items={listed.map((id) => ({ id, label: `Shell ${id}`, icon: <TerminalIcon size={13} /> }))}
          onPick={(id) => { wantsFocus.current = true; if (id !== session) onPick(id); }}
          // Only the shell shown can be ended from here: its own connection says so.
          closable={(item) => item.id === session}
          closeLabel={(item) => `End ${item.label}`} onClose={close}
          onAdd={() => { wantsFocus.current = true; onPick(nextShell(listed)); }} />
      }>
      {/* The padding is on this element and not the one xterm fills: xterm sizes itself to its own box. */}
      <div className="sandbox-terminal h-full w-full pl-3 pt-2" onMouseDown={() => terminal.current?.focus()}>
        <div ref={mount} className="h-full w-full" />
      </div>
    </WindowShell>
  );
}

export const TerminalView = defineView('sandbox.terminal', TerminalWindow, {
  label: 'Terminal',
  fallback: <div className="flex h-full items-center justify-center text-muted"><Spin size={18} /></div>,
});
