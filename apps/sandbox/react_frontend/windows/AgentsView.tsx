// A sandbox's Agents window: every conversation with a coding agent in the machine, by folder, and one of them
// live (docs/SANDBOX_CODING_AGENTS_TDD.md, The Agents window). It is one WebSocket to the agents daemon, linked as
// the terminal's is; what the daemon says is folded in windows/agents.ts, and this file only draws it and sends
// what a person does. It draws the daemon's step kinds and the settings the coding agent names, and nothing of any
// one coding agent's own.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { defineView, type ViewProps } from '@graphcore/react-kernel';

import { useSandbox, useSocketLink, useTitle } from '../hooks';
import { nameOf, phaseOf, windowOrigin, type SandboxEntity } from '../model';
import {
  BrainIcon, Button, CheckIcon, ChevronIcon, CopyButton, Dot, FileIcon, FolderIcon, GlobeIcon, IconButton, KeyIcon, LABEL, ListIcon, Markdown,
  Menu, Modal, MoveIcon, Notice, PaperclipIcon, PencilIcon, Pill, PlusIcon, SearchIcon, SendIcon, ShieldIcon, SparkIcon, Spin, Stage,
  StopIcon, TerminalIcon, TextInput, TrashIcon, WrenchIcon, XIcon, type MenuItem,
} from '../ui';
import {
  EMPTY, STATE_LABEL, STATE_TONE, VIA_LABEL, agentTitle, ago, askedStep, changeCount, closed, commandMatches, contextShare,
  currentPlan, defaultAgent, diffLines, dismissed, elapsed, endLine, fold, folderChoices, folders, hunks, imageKey, inputText, installed, isToggle,
  itemsOf, money, otherSettings, reconnected, replyText, runLine, say, secretLine, sessionTitle, settingFor, shortPath, signInName, stepTitle,
  stillOffered, toggled, tokens, unfenced, valueName, withChosen, working,
  type AgentDefaults, type AgentsState, type Ask, type CodingAgent, type Command, type Conversation, type Diff, type Image,
  type Mode, type Refusal, type Session, type Setting, type Step, type Turn, type Usage, type Workspace,
} from './agents';
import { overlayOf, type Overlay } from './overlay';
import { WindowShell, unavailable } from './Shell';
import { AddSecret, SignInPanel, SignInSettings, type SignInActions } from './SignIn';

const FALLBACK = <div className="flex h-full items-center justify-center text-muted"><Spin size={18} /></div>;
const FOCUS = 'outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
/** Where a session starts unless a person names another folder. */
const WORKSPACE = '/workspace';
/** Small mono text for what is an id, a path or a time (docs/APP_STYLING.md, Type). */
const MONO = 'font-mono text-[11px]';
/** The column a conversation and its message box share. */
const COLUMN = 'mx-auto w-full max-w-3xl';

/** For a coding agent that names no modes of its own: whether it asks. */
const MODES: { mode: Mode; label: string; hint: string }[] = [
  { mode: 'auto', label: 'Runs on its own', hint: 'The coding agent does its work without asking. The sandbox is the boundary.' },
  { mode: 'ask', label: 'Asks first', hint: 'The coding agent asks here before it does each kind of thing.' },
];

/** The window's messages about signing in: what is refused of them is said in the settings too, when they are open. */
const SIGNING = ['connect', 'connect_code', 'connect_cancel', 'disconnect'];

const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const IMAGES_MAX = 4;
const IMAGE_BYTES = 5 * 1024 * 1024;

/** What a person last chose for each coding agent's new sessions: its model, effort, mode… kept in this browser. */
const PREFERENCES = 'gc.sandbox.agents.settings';
type Chosen = Record<string, string | boolean>;

const readPreferences = (): Record<string, Chosen> => {
  try {
    const value = JSON.parse(window.localStorage.getItem(PREFERENCES) ?? '{}');
    return value && typeof value === 'object' ? value : {};
  } catch {
    return {};
  }
};

const newRef = (): string => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** An image waiting to go with a message. */
interface Attached extends Image { id: string; url: string; name: string }
/** A message being written: kept per session, so switching away and back finds it. */
interface Draft { text: string; images: Attached[] }
const BLANK: Draft = { text: '', images: [] };

/**
 * A message being written is kept in this browser too, per sandbox and session (`new` for a new session's box), so a
 * reload, or the sandbox stopping, does not lose it. Its text only: images are too big to keep there.
 */
const DRAFTS = 'gc.sandbox.agents.draft';
const draftKey = (sandboxId: string, session: string | null): string => `${DRAFTS}:${sandboxId}:${session ?? 'new'}`;
const readDraft = (key: string): Draft => {
  try {
    return { text: window.localStorage.getItem(key) ?? '', images: [] };
  } catch {
    return BLANK;
  }
};
const keepDraft = (key: string, draft: Draft) => {
  try {
    if (draft.text) window.localStorage.setItem(key, draft.text);
    else window.localStorage.removeItem(key);
  } catch { /* a browser that keeps nothing still has it until the window closes */ }
};

/** Typing tells the machine it is in use at most this often, as the editor's activity script does (image/gcd/activity.js). */
const ACTIVITY_EVERY = 30_000;

/** The time now in seconds, read again every `every` milliseconds while `on`. */
function useNow(every: number, on = true): number {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!on) return undefined;
    setNow(Date.now() / 1000);
    const timer = window.setInterval(() => setNow(Date.now() / 1000), every);
    return () => window.clearInterval(timer);
  }, [every, on]);
  return now;
}

function AgentsWindow({ entityId }: ViewProps) {
  const sandbox = useSandbox(entityId);
  const origin = sandbox ? windowOrigin(sandbox, 'agents') : null;
  const instead = unavailable(sandbox, origin);
  if (instead || !sandbox) return <div className="sandbox-app h-full">{instead}</div>;
  return <AgentsPane key={sandbox.entity_id} sandbox={sandbox} />;
}

/** The Agents window, in a window of its own or on the sandbox's desktop (`embedded`). */
export function AgentsPane({ sandbox, embedded = false }: { sandbox: SandboxEntity; embedded?: boolean }) {
  const [data, setData] = useState<AgentsState>(EMPTY);
  const [chosen, setChosen] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  /** The `ref` of a new session asked for and not yet answered. */
  const [starting, setStarting] = useState<string | null>(null);
  /** On a narrow window the list and the conversation take turns. */
  const [listed, setListed] = useState(false);
  const [preferences, setPreferences] = useState<Record<string, Chosen>>(readPreferences);
  /** The sign-in settings, open; at one agent's, when they were opened from its panel. */
  /** The sign-in settings, when they are open, and the agent whose API key they were opened for. */
  const [signIn, setSignIn] = useState<{ at: string | null } | null>(null);
  /** The secret being added, over the settings when they are open. */
  const [adding, setAdding] = useState<string | null>(null);
  const [newDraft, setNewDraft] = useState<Draft>(() => readDraft(draftKey(sandbox.entity_id, null)));
  const drafts = useRef<Record<string, Draft>>({});
  useEffect(() => { keepDraft(draftKey(sandbox.entity_id, null), newDraft); }, [newDraft]);
  /** When typing last told the machine. */
  const lastActivity = useRef(-Infinity);
  /** The coding agents whose new-session settings have been asked for on this connection. */
  const asked = useRef(new Set<string>());
  const socketRef = useRef<WebSocket | null>(null);
  const chosenRef = useRef(chosen);
  const composingRef = useRef(composing);
  const startingRef = useRef(starting);
  chosenRef.current = chosen;
  composingRef.current = composing;
  startingRef.current = starting;

  const send = (message: object): boolean => {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== 1) return false;
    socket.send(JSON.stringify(message));
    return true;
  };

  /**
   * A person typed in a message box: the machine is told it is in use, as a keystroke in its terminal tells it. Only
   * from a window in sight, at most every 30 s, and never without input: a window left open keeps nothing on.
   */
  const typed = () => {
    if (document.visibilityState !== 'visible') return;
    const now = Date.now();
    // now < last: the clock was set back; do not go silent until it catches up.
    if (now >= lastActivity.current && now - lastActivity.current < ACTIVITY_EVERY) return;
    if (send(say.activity())) lastActivity.current = now;
  };

  /** Follows a session, and lets go of the one followed before. */
  const choose = (session: string) => {
    const was = chosenRef.current;
    if (was && was !== session) {
      send(say.close(was));
      setData((state) => closed(state, was));
    }
    chosenRef.current = session;
    setChosen(session);
    setComposing(false);
    setListed(false);
    if (was !== session) send(say.open(session));
    setData(dismissed);
  };

  const { link, state: linkState } = useSocketLink(sandbox, 'agents', '', {
    query: () => '',
    onSocket: (socket) => {
      socketRef.current = socket;
      socket.addEventListener('open', () => {
        if (socketRef.current !== socket) return;
        // A new connection follows nothing yet: what was read is marked old, and the session shown is opened again.
        setData(reconnected);
        setStarting(null);
        asked.current = new Set();
        if (chosenRef.current) socket.send(JSON.stringify(say.open(chosenRef.current)));
      });
      socket.addEventListener('message', (event) => {
        if (socketRef.current !== socket || typeof event.data !== 'string') return;
        let message: { type?: unknown; ref?: unknown; session?: unknown; re?: unknown; sessions?: unknown };
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (!message || typeof message !== 'object') return;
        setData((state) => fold(state, message));
        if (message.type === 'started' && typeof message.session === 'string' && message.ref === startingRef.current) {
          setStarting(null);
          setNewDraft(BLANK);
          choose(message.session);
        } else if (message.type === 'error' && message.re === 'new') {
          setStarting(null);
        } else if (message.type === 'sessions' && !chosenRef.current && !composingRef.current && !startingRef.current) {
          // With nothing chosen the window shows the newest session: the work going on now.
          const newest = folders(fold(EMPTY, message).sessions ?? [])[0]?.sessions[0];
          if (newest) choose(newest.session);
        }
      });
    },
  });

  const live = linkState.phase === 'live';
  const session = data.sessions?.find((each) => each.session === chosen) ?? null;
  const conversation = chosen ? data.open[chosen] ?? null : null;
  const offered = installed(data.agents);
  const title = conversation?.title || sessionTitle(session);
  useTitle(embedded ? null : `${session ? title : 'Agents'} · ${nameOf(sandbox)}`);

  const said = data.agents !== null && data.sessions !== null;
  const overlay: Overlay | null = overlayOf({ phase: phaseOf(sandbox), link: linkState, kind: 'agents', shown: said })
    ?? (said ? null : { look: 'cover', busy: true, title: 'Connecting' });

  /** What a new session of the agent would have, asked once a connection. */
  const askDefaults = (agent: string) => {
    if (asked.current.has(agent)) return;
    if (send(say.options(agent))) asked.current.add(agent);
  };
  const choosePreference = (agent: string, id: string, value: string | boolean) => {
    setPreferences((all) => {
      const next = { ...all, [agent]: { ...all[agent], [id]: value } };
      try {
        window.localStorage.setItem(PREFERENCES, JSON.stringify(next));
      } catch { /* a browser that keeps nothing still starts the session with it */ }
      return next;
    });
  };

  const compose = () => { setComposing(true); setListed(false); setData(dismissed); };
  const start = (agent: string, cwd: string, draft: Draft, options: Chosen, mode: Mode) => {
    const ref = newRef();
    setData(dismissed);
    const images = draft.images.map(({ mime, data: bytes }) => ({ mime, data: bytes }));
    if (send(say.new(ref, { agent, cwd, message: draft.text.trim(), mode, options, images }))) setStarting(ref);
  };

  const signInActions: SignInActions = {
    connect: (agent) => { setData(dismissed); send(say.connect(agent)); },
    code: (agent, code) => { setData(dismissed); send(say.connectCode(agent, code)); },
    cancel: (agent) => { setData(dismissed); send(say.connectCancel(agent)); },
    disconnect: (agent) => { setData(dismissed); send(say.disconnect(agent)); },
  };
  /** Only the owner has settings to change, and only where the machine says how its agents sign in. */
  const openSignIn = data.owner && offered.some((agent) => agent.auth) ? () => { setData(dismissed); setSignIn({ at: null }); } : null;
  const signInPanel = (agent: CodingAgent | null | undefined) => (agent?.installed && agent.auth
    ? <SignInPanel key={agent.name} agent={agent} owner={data.owner} disabled={!live} actions={signInActions}
        onKey={(name) => { setData(dismissed); setSignIn({ at: name }); }} onSecret={setAdding} />
    : null);

  let main: ReactNode;
  let composerShown = false;
  if (said && !offered.length && !chosen) {
    main = (
      <Stage title="No coding agent is installed">
        This sandbox’s image has none the Agents window can work with. One you install yourself still runs from the terminal.
      </Stage>
    );
  } else if (composing || !chosen) {
    // With no session to show, the window is ready for the next one: the message box is the way in.
    main = (
      <NewSession agents={offered} workspace={data.workspace} sessions={data.sessions} defaults={data.defaults}
        preferences={preferences} draft={newDraft} busy={starting !== null} disabled={!live}
        error={data.error?.re === 'new' ? data.error : null} onDraft={setNewDraft} onStart={start}
        signInPanel={signInPanel} onSignIn={openSignIn}
        onFolders={() => send(say.folders())} onAgent={askDefaults} onChoose={choosePreference}
        onTyping={() => { if (!composingRef.current) setComposing(true); }} onInput={typed} />
    );
    composerShown = true;
  } else {
    const agent = session?.agent ?? chosen.split(':')[0];
    main = (
      <ConversationPane key={chosen} session={session} sessionId={chosen} conversation={conversation} agents={data.agents} live={live}
        defaults={data.defaults[agent] ?? null} images={data.images} drafts={drafts.current}
        draftKey={draftKey(sandbox.entity_id, chosen)} onInput={typed}
        error={data.error && data.error.re !== 'new' ? data.error : null}
        signIn={signInPanel(data.agents?.find((each) => each.name === agent))}
        onKey={openSignIn && (() => { setData(dismissed); setSignIn({ at: agent }); })}
        onDismiss={() => setData(dismissed)}
        onSend={(text, images) => { setData(dismissed); return send(say.send(chosen, text, images)); }}
        onStop={() => send(say.stop(chosen))}
        onSet={(id, value) => { setData(dismissed); send(say.set(chosen, id, value)); }}
        onMode={(mode) => send(say.mode(chosen, mode))}
        onAnswer={(ask, option) => send(say.answer(chosen, ask.id, option))}
        onEarlier={(before) => send(say.open(chosen, before))}
        onImage={(turn, index) => send(say.image(chosen, turn, index))}
        onAgent={askDefaults} />
    );
  }
  return (
    <WindowShell sandbox={sandbox} kind="agents" embedded={embedded} detail={session ? title : undefined}
      overlay={overlay} onAction={(action) => { if (action === 'start') link?.open(); }}>
      <div className="@container flex h-full w-full min-w-0">
        <aside className={`${listed ? 'flex' : 'hidden'} w-full shrink-0 flex-col border-line bg-surface @2xl:flex @2xl:w-64 @2xl:border-r`}>
          <div className="flex shrink-0 flex-col gap-2 p-2">
            <Button className="w-full justify-start!" disabled={!offered.length} onClick={compose}
              title={offered.length ? 'Start a new session' : 'No coding agent is installed in this sandbox'}>
              <PlusIcon />New session
            </Button>
          </div>
          <Sidebar sessions={data.sessions ?? []} agents={data.agents} open={data.open} chosen={composerShown ? null : chosen} onChoose={choose} />
          {openSignIn && (
            <div className="mt-auto shrink-0 border-t border-line-soft p-2">
              <Button kind="ghost" className="w-full justify-start!" onClick={openSignIn}><KeyIcon />Sign-in settings</Button>
            </div>
          )}
        </aside>
        <section aria-label={composerShown ? 'New session' : 'Conversation'}
          className={`${listed ? 'hidden' : 'flex'} min-w-0 flex-1 flex-col bg-surface @2xl:flex`}>
          <div className="flex h-9 shrink-0 items-center border-b border-line px-2 @2xl:hidden">
            <Button kind="ghost" className="h-6.5! px-2! text-xs!" onClick={() => setListed(true)}>
              <ChevronIcon />Sessions{data.sessions?.length ? ` (${data.sessions.length})` : ''}
            </Button>
          </div>
          {/* With no session shown and no form open, a refusal still has somewhere to be said. */}
          {(composerShown || !chosen) && data.error && data.error.re !== 'new' && (
            <div className="m-3 mb-0"><Alert onDismiss={() => setData(dismissed)}>{data.error.message}</Alert></div>
          )}
          <div className="min-h-0 flex-1">{main}</div>
        </section>
      </div>
      {adding && data.owner && <AddSecret name={adding} sandbox={sandbox} onClose={() => setAdding(null)} />}
      {signIn && !adding && data.owner && (
        <SignInSettings sandbox={sandbox} agents={offered} at={signIn.at} disabled={!live} actions={signInActions} onSecret={setAdding}
          error={data.error && SIGNING.includes(data.error.re) ? data.error : null} onClose={() => { setSignIn(null); setData(dismissed); }} />
      )}
    </WindowShell>
  );
}

function Alert({ children, onDismiss }: { children: ReactNode; onDismiss?: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-2 rounded-control bg-bad/10 px-2.5 py-1.5 text-sm text-bad">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{children}</span>
      {onDismiss && (
        <button type="button" aria-label="Dismiss" title="Dismiss" onClick={onDismiss} className={`shrink-0 rounded-control ${FOCUS}`}><XIcon /></button>
      )}
    </div>
  );
}

// --- the sessions ----------------------------------------------------------------

const baseName = (path: string): string => path.replace(/\/+$/, '').split('/').pop() || path || 'No folder';

function Sidebar({ sessions, agents, open, chosen, onChoose }: {
  sessions: Session[]; agents: CodingAgent[] | null; open: Record<string, Conversation>; chosen: string | null;
  onChoose: (session: string) => void;
}) {
  const now = useNow(30_000);
  if (!sessions.length) return <p className="px-3.5 py-2 text-sm text-muted">No sessions yet.</p>;
  return (
    <nav aria-label="Sessions" className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-2">
      {folders(sessions).map((folder) => (
        <section key={folder.cwd} aria-label={folder.cwd || 'No folder'} className="flex flex-col gap-px">
          <h4 title={folder.cwd} className="flex items-center gap-1.5 truncate px-2 py-1 text-xs font-medium text-muted">
            <FolderIcon /><span className="truncate">{baseName(folder.cwd)}</span>
          </h4>
          <ul className="flex flex-col gap-px">
            {folder.sessions.map((each) => {
              const selected = each.session === chosen;
              const name = open[each.session]?.title || sessionTitle(each);
              return (
                <li key={each.session}>
                  <button type="button" aria-current={selected ? 'true' : undefined} onClick={() => onChoose(each.session)}
                    title={`${name} · ${agentTitle(agents, each.agent)}`}
                    className={`flex h-8.5 w-full min-w-0 items-center gap-2 rounded-control px-2 text-left ${FOCUS} ${selected ? 'bg-accent/10 shadow-[inset_3px_0_0_var(--color-accent)]' : 'hover:bg-surface-2'}`}>
                    <span className="flex w-3 shrink-0 justify-center">
                      {each.state === 'working' ? <span className="text-info"><Spin size={12} /></span>
                        : each.state === 'idle' ? null : <Dot tone={STATE_TONE[each.state]} />}
                    </span>
                    <span className={`min-w-0 flex-1 truncate text-sm ${selected ? 'font-medium' : ''}`}>{name}</span>
                    <span className={each.state === 'idle' || each.state === 'working' ? 'sr-only' : 'shrink-0 text-xs font-medium text-[color-mix(in_oklab,var(--color-warn)_72%,var(--color-fg))]'}>
                      {STATE_LABEL[each.state]}
                    </span>
                    <span className="sr-only">{agentTitle(agents, each.agent)}</span>
                    <span className={`${MONO} shrink-0 tabular-nums text-muted`}>{ago(each.updated_at, now)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </nav>
  );
}

// --- a new session ---------------------------------------------------------------

function NewSession({ agents, workspace, sessions, defaults, preferences, draft, busy, disabled, error, onDraft, onStart, onFolders,
  onAgent, onChoose, onTyping, onInput, signInPanel, onSignIn }: {
  agents: CodingAgent[]; workspace: Workspace | null; sessions: Session[] | null; defaults: Record<string, AgentDefaults>;
  preferences: Record<string, Chosen>; draft: Draft; busy: boolean; disabled: boolean; error: Refusal | null;
  onDraft: (draft: Draft) => void; onStart: (agent: string, cwd: string, draft: Draft, options: Chosen, mode: Mode) => void;
  onFolders: () => void; onAgent: (agent: string) => void; onChoose: (agent: string, id: string, value: string | boolean) => void;
  onTyping: () => void; onInput: () => void;
  /** What stands between a person and a session of this agent, when it is not signed in. */
  signInPanel: (agent: CodingAgent) => ReactNode;
  /** Opens the sign-in settings; null for someone who has none to change. */
  onSignIn: (() => void) | null;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  /** The folder chosen; the workspace until one is. */
  const [chosenFolder, setChosenFolder] = useState<string | null>(null);
  /** A folder being typed, in place of the folder's button. */
  const [typing, setTyping] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('auto');
  const box = useRef<HTMLTextAreaElement>(null);
  const agent = agents.find((each) => each.name === picked) ?? defaultAgent(agents);
  const root = workspace?.root || WORKSPACE;
  const cwd = chosenFolder ?? root;
  const known = agent ? defaults[agent.name] ?? null : null;
  const mine = agent ? preferences[agent.name] ?? {} : {};
  const settings = withChosen(known?.options ?? null, mine);
  const modeSetting = settingFor(settings, 'mode');
  const ready = !!agent?.signed_in && (!!draft.text.trim() || draft.images.length > 0) && !disabled && !busy;

  useEffect(() => { if (agent && !disabled) onAgent(agent.name); }, [agent?.name, disabled]);
  // A message the daemon refused is still there to try again, with the focus back in it.
  useEffect(() => { if (error) box.current?.focus(); }, [error]);

  const submit = () => {
    if (ready && agent) onStart(agent.name, cwd, draft, stillOffered(known?.options ?? null, mine), mode);
  };
  const keepFolder = () => {
    const typed = typing?.trim();
    if (typed) setChosenFolder(typed.startsWith('/') ? typed.replace(/(.)\/+$/, '$1') : `${root}/${typed}`);
    setTyping(null);
    box.current?.focus();
  };
  const name = agent?.title ?? 'the coding agent';

  return (
    <div className="relative flex h-full overflow-y-auto">
      <div className="m-auto flex w-full max-w-2xl flex-col gap-4 px-4 py-8">
        <h3 className="text-center text-xl font-semibold tracking-tight">What should {name} work on?</h3>
        <Composer id="new-session-message" boxRef={box} autoFocus draft={draft} busy={busy} disabled={disabled}
          canSend={ready} sendLabel="Start session" takesImages={known?.images ?? false} commands={known?.commands ?? null}
          placeholder={`Ask ${agent?.title ?? 'the coding agent'} to do something in ${cwd}…`}
          onDraft={(next) => { onDraft(next); if (next.text || next.images.length) onTyping(); }} onSubmit={submit} onInput={onInput}
          controls={(
            <>
              <Menu label={`Coding agent: ${agent?.title ?? 'none'}`} title="Coding agent" align="start" trigger={agent?.title ?? 'Coding agent'}
                items={[
                  ...agents.map((each) => ({
                    label: each.title, checked: each.name === agent?.name, hint: signInName(each) || undefined,
                    onSelect: () => setPicked(each.name),
                  })),
                  ...(onSignIn ? [{ label: 'Sign-in settings', icon: <KeyIcon />, onSelect: onSignIn }] : []),
                ]} />
              {typing !== null ? (
                <TextInput aria-label="Folder" autoFocus value={typing} spellCheck={false} autoComplete="off" autoCapitalize="off"
                  placeholder={`${root}/…`} onChange={(event) => setTyping(event.target.value)} onBlur={keepFolder}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') { event.preventDefault(); keepFolder(); }
                    if (event.key === 'Escape') { event.preventDefault(); setTyping(null); box.current?.focus(); }
                  }}
                  className="h-7! w-56 max-w-full font-mono text-xs!" />
              ) : (
                <Menu label={`Folder: ${cwd}`} title="Folder" align="start" icon={<FolderIcon />} onOpen={onFolders}
                  trigger={<span className="font-mono">{cwd === root ? baseName(cwd) : shortPath(cwd, root)}</span>}
                  items={[
                    ...folderChoices(workspace, sessions, root).map((path) => ({
                      label: path, mono: true, checked: path === cwd, onSelect: () => setChosenFolder(path),
                    })),
                    { label: 'Another folder…', onSelect: () => setTyping(cwd === root ? `${root}/` : cwd) },
                  ]} />
              )}
              <ModelPicker options={settings} onSet={(id, value) => agent && onChoose(agent.name, id, value)} />
              {modeSetting
                ? <ModePicker setting={modeSetting} onSet={(id, value) => agent && onChoose(agent.name, id, value)} />
                : <LegacyModePicker mode={mode} onChange={setMode} />}
            </>
          )} />
        {agent?.auth ? signInPanel(agent) : agent && !agent.signed_in && (
          <Notice tone="warn">{agent.title} isn’t signed in in this sandbox. {secretLine(agent)}</Notice>
        )}
        {error && <Alert>{error.message}</Alert>}
      </div>
    </div>
  );
}

// --- the settings by the message box -------------------------------------------------

/** The model's name on its button: `Opus 5.5`, or what the default stands for. */
function modelName(model: Setting | null): string {
  if (!model) return 'Model';
  const choice = model.choices.find((each) => each.value === model.value);
  if (!choice) return String(model.value);
  if (choice.value === 'default' && choice.description && choice.description.length <= 24) return choice.description;
  return choice.name.replace(/\s*\(recommended\)$/i, '');
}

/** A choice's description without its name said again: Claude Code's read `Sonnet 5.5 · Efficient for…`. */
const hintOf = (choice: { name: string; description: string | null }): string | undefined => {
  const said = choice.description?.trim();
  if (!said) return undefined;
  const name = choice.name.replace(/\s*\(.*\)$/, '');
  const rest = said.startsWith(name) ? said.slice(name.length).replace(/^\s*[·:\-–—]\s*/, '') : said;
  return rest || undefined;
};

/** The model, its effort, and the agent's other switches (fast mode…), in one menu. */
function ModelPicker({ options, onSet, disabled = false }: {
  options: Setting[] | null; onSet: (id: string, value: string | boolean) => void; disabled?: boolean;
}) {
  const model = settingFor(options, 'model');
  const effort = settingFor(options, 'thought_level');
  const others = otherSettings(options);
  if (!model && !effort && !others.length) return null;
  const items: MenuItem[] = [];
  const choices = (setting: Setting) => {
    items.push({ label: setting.name, heading: true });
    for (const choice of setting.choices) {
      items.push({
        label: choice.name, hint: hintOf(choice), checked: choice.value === setting.value,
        disabled, onSelect: () => { if (choice.value !== setting.value) onSet(setting.id, choice.value); },
      });
    }
  };
  if (model) choices(model);
  if (effort) choices(effort);
  const toggles = others.filter(isToggle);
  if (toggles.length) {
    items.push({ label: 'Options', heading: true });
    for (const setting of toggles) {
      items.push({
        label: setting.name, hint: setting.description ?? undefined, toggle: true, checked: toggled(setting), disabled,
        onSelect: () => onSet(setting.id, setting.type === 'boolean' ? !toggled(setting) : toggled(setting) ? 'off' : 'on'),
      });
    }
  }
  for (const setting of others.filter((each) => !isToggle(each))) choices(setting);
  const level = effort && effort.value !== 'default' ? valueName(effort) : null;
  const fast = others.find((setting) => setting.category === 'speed' && toggled(setting));
  const said = [modelName(model), level, fast ? 'Fast' : null].filter(Boolean).join(' · ');
  return <Menu label={`Model: ${said}`} title="Model and effort" align="start" icon={<SparkIcon />} trigger={said} items={items} />;
}

/** The coding agent's own modes: Manual, Accept edits, Plan, Bypass permissions… */
function ModePicker({ setting, onSet, disabled = false }: {
  setting: Setting; onSet: (id: string, value: string) => void; disabled?: boolean;
}) {
  const name = valueName(setting);
  return (
    <Menu label={`Mode: ${name}`} title="Mode" align="start" icon={<ShieldIcon />} trigger={name}
      items={setting.choices.map((choice) => ({
        label: choice.name, hint: hintOf(choice), checked: choice.value === setting.value, disabled,
        onSelect: () => { if (choice.value !== setting.value) onSet(setting.id, choice.value); },
      }))} />
  );
}

function LegacyModePicker({ mode, onChange, disabled = false }: { mode: Mode; onChange: (mode: Mode) => void; disabled?: boolean }) {
  const now = MODES.find((each) => each.mode === mode)!;
  return (
    <Menu label={`Mode: ${now.label}`} title="Mode" align="start" icon={<ShieldIcon />} trigger={now.label}
      items={MODES.map((each) => ({
        label: each.label, hint: each.hint, checked: each.mode === mode, disabled,
        onSelect: () => { if (each.mode !== mode) onChange(each.mode); },
      }))} />
  );
}

/** How full the model's context is, as a ring and a share; the tokens and cost on hover. */
function ContextMeter({ usage }: { usage: Usage | null }) {
  const share = contextShare(usage);
  if (share === null || !usage) return null;
  const percent = Math.round(share * 100);
  const cost = money(usage.cost);
  const said = `${tokens(usage.used)} of ${tokens(usage.size)} tokens of context used${cost ? ` · ${cost} so far` : ''}`;
  const tone = share >= 0.9 ? 'text-warn' : 'text-muted';
  const ring = 2 * Math.PI * 6;
  return (
    <span role="img" aria-label={said} title={said} className={`inline-flex h-7 shrink-0 items-center gap-1 px-1.5 ${MONO} tabular-nums ${tone}`}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden className="-rotate-90">
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" opacity="0.25" />
        <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeDasharray={`${share * ring} ${ring}`} strokeLinecap="round" />
      </svg>
      {percent}%
    </span>
  );
}

// --- the message box ---------------------------------------------------------------

/** Enter on its own: Shift+Enter is a new line, and Enter while a word is being composed is the composer's. */
const entered = (event: React.KeyboardEvent): boolean =>
  event.key === 'Enter' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing;

const readImage = (file: File): Promise<Attached> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => {
    const url = String(reader.result);
    resolve({ id: newRef(), mime: file.type, data: url.slice(url.indexOf(',') + 1), url, name: file.name || 'Pasted image' });
  };
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

/**
 * The message box, for a new session and for the next message of one: what is typed, the images going with it, the
 * slash commands that fit what is typed, and the settings beside it (`controls`).
 */
function Composer({ id, draft, onDraft, onSubmit, onStop, onInput, placeholder, controls, end, commands, takesImages, canSend,
  busy = false, working: going = false, disabled = false, autoFocus = false, sendLabel = 'Send', boxRef }: {
  id: string; draft: Draft; onDraft: (draft: Draft) => void; onSubmit: () => void; onStop?: () => void;
  /** A key pressed, or something pasted, in the box: a person typing. */
  onInput?: () => void; placeholder: string;
  controls?: ReactNode; end?: ReactNode; commands: Command[] | null; takesImages: boolean; canSend: boolean; busy?: boolean;
  working?: boolean; disabled?: boolean; autoFocus?: boolean; sendLabel?: string; boxRef?: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const own = useRef<HTMLTextAreaElement>(null);
  const box = boxRef ?? own;
  const files = useRef<HTMLInputElement>(null);
  const [highlight, setHighlight] = useState(0);
  /** The message the command list was closed on: it stays closed until the message changes. */
  const [hidden, setHidden] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const listId = useId();
  const matches = hidden === draft.text ? null : commandMatches(commands, draft.text);
  const showing = !!matches?.length;
  const wrapper = useRef<HTMLDivElement>(null);
  /** Where the command list goes: above the box, or below it where there is more room there; and how tall it may be. */
  const [room, setRoom] = useState<{ below: boolean; height: number }>({ below: false, height: 288 });
  useLayoutEffect(() => {
    const element = wrapper.current;
    if (!showing || !element) return;
    let frame: HTMLElement | null = element.parentElement;
    while (frame && !/(auto|scroll|hidden)/.test(getComputedStyle(frame).overflowY)) frame = frame.parentElement;
    const bounds = (frame ?? document.documentElement).getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const above = box.top - Math.max(bounds.top, 0) - 8;
    const under = Math.min(bounds.bottom, window.innerHeight) - box.bottom - 8;
    const below = above < 160 && under > above;
    setRoom({ below, height: Math.max(Math.min(below ? under : above, 288), 96) });
  }, [showing]);

  // The focus goes in once, when the box can first be typed in.
  const focused = useRef(false);
  useEffect(() => {
    if (!autoFocus || disabled || focused.current) return;
    focused.current = true;
    box.current?.focus();
  }, [disabled]);
  useEffect(() => { setHighlight(0); }, [draft.text]);
  // The box grows with what is typed, up to a dozen lines.
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 288)}px`;
  }, [draft.text]);

  const attach = async (list: File[]) => {
    const images = list.filter((file) => IMAGE_TYPES.includes(file.type));
    if (!images.length) return;
    if (!takesImages) { setProblem('This coding agent doesn’t take images.'); return; }
    if (draft.images.length + images.length > IMAGES_MAX) { setProblem(`A message takes ${IMAGES_MAX} images at most.`); return; }
    if (images.some((file) => file.size > IMAGE_BYTES)) { setProblem('An image can be 5 MB at most.'); return; }
    setProblem(null);
    const read = await Promise.all(images.map(readImage));
    onDraft({ ...draft, images: [...draft.images, ...read] });
  };
  const choose = (command: Command) => {
    onDraft({ ...draft, text: `/${command.name} ` });
    box.current?.focus();
  };

  return (
    <div ref={wrapper} className="relative">
      {showing && (
        <div id={listId} role="listbox" aria-label="Slash commands" style={{ maxHeight: room.height }}
          className={`absolute inset-x-0 z-20 ${room.below ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} overflow-y-auto overflow-x-hidden rounded-window border border-line bg-surface p-1 shadow-lg`}>
          {matches!.map((command, index) => (
            <button key={command.name} type="button" role="option" aria-selected={index === highlight} tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()} onMouseEnter={() => setHighlight(index)} onClick={() => choose(command)}
              className={`flex w-full min-w-0 items-baseline gap-3 rounded-control px-2.5 py-1.5 text-left ${index === highlight ? 'bg-surface-2' : ''}`}>
              <span className="shrink-0 font-mono text-xs font-medium text-fg">/{command.name}</span>
              {command.hint && <span className="min-w-0 max-w-[35%] shrink truncate font-mono text-xs text-muted">{command.hint}</span>}
              <span className="min-w-0 flex-1 truncate text-xs text-muted" title={command.description}>{command.description}</span>
            </button>
          ))}
        </div>
      )}
      <div
        onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          void attach([...event.dataTransfer.files]);
        }}
        className="rounded-window border border-line bg-surface shadow-sm transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/15">
        {draft.images.length > 0 && (
          <ul aria-label="Images to send" className="flex flex-wrap gap-2 px-3 pt-3">
            {draft.images.map((image) => (
              <li key={image.id} className="group/image relative">
                <img src={image.url} alt={image.name} className="size-14 rounded-control border border-line object-cover" />
                <button type="button" aria-label={`Remove ${image.name}`} title="Remove"
                  onClick={() => onDraft({ ...draft, images: draft.images.filter((each) => each.id !== image.id) })}
                  className={`absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full border border-line bg-surface text-muted shadow-xs hover:text-fg ${FOCUS}`}>
                  <XIcon />
                </button>
              </li>
            ))}
          </ul>
        )}
        <label htmlFor={id} className="sr-only">Message</label>
        <textarea id={id} ref={box} rows={2} value={draft.text} disabled={disabled} placeholder={placeholder}
          role={showing ? 'combobox' : undefined} aria-expanded={showing ? true : undefined}
          aria-controls={showing ? listId : undefined} aria-autocomplete={commands?.length ? 'list' : undefined}
          onChange={(event) => onDraft({ ...draft, text: event.target.value })}
          onPaste={(event) => {
            onInput?.();
            const pasted = [...event.clipboardData.files];
            if (pasted.some((file) => IMAGE_TYPES.includes(file.type))) { event.preventDefault(); void attach(pasted); }
          }}
          onKeyDown={(event) => {
            onInput?.();
            if (showing) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault();
                setHighlight((at) => (at + (event.key === 'ArrowDown' ? 1 : matches!.length - 1)) % matches!.length);
                return;
              }
              if ((event.key === 'Tab' || entered(event)) && matches![highlight]) {
                event.preventDefault();
                choose(matches![highlight]);
                return;
              }
              if (event.key === 'Escape') { event.preventDefault(); setHidden(draft.text); return; }
            }
            if (entered(event)) {
              event.preventDefault();
              if (canSend && !going) onSubmit();
            }
          }}
          className="block max-h-72 min-h-14 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm leading-relaxed text-fg outline-none placeholder:text-muted disabled:cursor-not-allowed" />
        <div className="flex items-end gap-1 px-1.5 pb-1.5">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-0.5">
            {takesImages && (
              <>
                <IconButton label="Add images" disabled={disabled} onClick={() => files.current?.click()}><PaperclipIcon /></IconButton>
                <input ref={files} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden tabIndex={-1}
                  onChange={(event) => { void attach([...(event.target.files ?? [])]); event.target.value = ''; }} />
              </>
            )}
            {controls}
          </div>
          {end}
          {going && onStop ? (
            <Button onClick={onStop} disabled={disabled} aria-label="Stop" title="Stop the coding agent" className="size-7.5 justify-center p-0!">
              <StopIcon />
            </Button>
          ) : (
            <Button kind="primary" type="button" busy={busy} disabled={!canSend} aria-label={sendLabel} title={`${sendLabel} (Enter)`}
              onClick={onSubmit} className="size-7.5 justify-center p-0!">
              {!busy && <SendIcon />}
            </Button>
          )}
        </div>
      </div>
      {problem && <p role="alert" className="mt-1.5 px-1 text-xs text-bad">{problem}</p>}
    </div>
  );
}

// --- one conversation ------------------------------------------------------------

function ConversationPane({ session, sessionId, conversation, agents, live, defaults, images, drafts, draftKey: key, error, signIn, onKey, onDismiss,
  onSend, onStop, onSet, onMode, onAnswer, onEarlier, onImage, onAgent, onInput }: {
  session: Session | null; sessionId: string; conversation: Conversation | null; agents: CodingAgent[] | null; live: boolean;
  defaults: AgentDefaults | null; images: Record<string, string>; drafts: Record<string, Draft>; draftKey: string;
  error: Refusal | null; onInput: () => void;
  /** What the agent needs before its next turn, when it is not signed in. */
  signIn: ReactNode;
  /** Opens the settings at its API key; null for someone who may not choose it. */
  onKey: (() => void) | null;
  onDismiss: () => void; onSend: (text: string, images: Image[]) => boolean; onStop: () => void;
  onSet: (id: string, value: string | boolean) => void; onMode: (mode: Mode) => void; onAnswer: (ask: Ask, option: string) => void;
  onEarlier: (before: number) => void; onImage: (turn: number, index: number) => void; onAgent: (agent: string) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => drafts[sessionId] ?? readDraft(key));
  /** What was sent and not yet seen as a turn: kept so a refusal gives it back. */
  const [sent, setSent] = useState<Draft | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const busy = working(conversation);
  const turns = conversation?.turns ?? [];
  const last = turns[turns.length - 1];
  const state = conversation?.state ?? session?.state ?? 'idle';
  const agent = session?.agent ?? sessionId.split(':')[0];
  const name = agentTitle(agents, agent);
  const auth = agents?.find((each) => each.name === agent)?.auth ?? null;
  const limited = last?.ended === 'error' && auth?.using === 'plan' && !auth.expired && !auth.connecting;
  const cwd = session?.cwd ?? '';
  const options = conversation?.options ?? null;
  const modeSetting = settingFor(options, 'mode');
  const commands = conversation?.commands ?? defaults?.commands ?? null;
  const plan = currentPlan(conversation);
  const ask = conversation?.ask ?? null;

  // The draft outlives switching to another session and back, and a reload: it goes once it is sent.
  useEffect(() => { drafts[sessionId] = draft; keepDraft(key, draft); }, [draft]);
  // Whether it takes images is known from what a new session of the agent would have.
  useEffect(() => { if (live) onAgent(agent); }, [agent, live]);
  // The turn the message started has come, or the daemon refused it: the box is the person's again.
  useEffect(() => { setSent(null); }, [last?.turn, busy]);
  useEffect(() => {
    if (!error) return;
    setSent((was) => {
      if (was !== null && error.re === 'send') setDraft((now) => (now.text || now.images.length ? now : was));
      return null;
    });
  }, [error]);

  // New text keeps the end in sight while a person is reading the end, and leaves them where they are otherwise.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd.current) element.scrollTop = element.scrollHeight;
  });

  const ready = (!!draft.text.trim() || draft.images.length > 0) && !busy && sent === null && live && !!conversation;
  const submit = () => {
    if (!ready) return;
    if (!onSend(draft.text.trim(), draft.images.map(({ mime, data }) => ({ mime, data })))) return;
    setSent(draft);
    setDraft(BLANK);
    atEnd.current = true;
  };

  return (
    <div className="flex h-full min-w-0 flex-col">
      <header className="flex min-h-11 shrink-0 items-center gap-3 border-b border-line px-4 py-1.5">
        <div className="flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-sm font-semibold tracking-tight">{conversation?.title || sessionTitle(session)}</h3>
          <span className={`${MONO} truncate text-muted`} title={cwd}>{name}{cwd ? ` · ${cwd}` : ''}</span>
        </div>
        <span role="status" className={state === 'idle' ? 'sr-only' : ''}>
          <Pill tone={STATE_TONE[state]} working={state === 'working'}>{STATE_LABEL[state]}</Pill>
        </span>
      </header>

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget;
          atEnd.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48;
        }}>
        {!conversation ? (
          error?.re === 'open'
            ? <Stage title="This session can’t be read">{error.message}</Stage>
            : <div role="status" className="flex h-full items-center justify-center gap-2 text-sm text-muted"><Spin />Reading the session…</div>
        ) : (
          <div className={`${COLUMN} flex flex-col gap-6 px-4 py-6`}>
            {conversation.more > 0 && turns.length > 0 && (
              <div className="flex justify-center">
                <Button kind="ghost" disabled={!live} onClick={() => { atEnd.current = false; onEarlier(turns[0].turn); }}>
                  Show earlier turns ({conversation.more})
                </Button>
              </div>
            )}
            {!turns.length && <p className="text-center text-sm text-muted">Nothing has been said in this session yet.</p>}
            {turns.map((turn) => (
              <TurnView key={turn.turn} turn={turn} sessionId={sessionId} cwd={cwd} images={images} waiting={!!ask && ask.turn === turn.turn}
                onImage={onImage} onPreview={setPreview} />
            ))}
          </div>
        )}
      </div>

      {/* What is docked above the box scrolls within most of the pane, so the box itself is always there. */}
      <div className={`${COLUMN} flex max-h-[85%] min-h-0 shrink-0 flex-col gap-2 px-4 pb-4`}>
        {(ask || plan) && (
          <div className="flex min-h-0 shrink flex-col">
            {ask && <AskCard ask={ask} step={askedStep(conversation, ask)} cwd={cwd} disabled={!live} onAnswer={onAnswer} />}
            {plan && !ask && <PlanDock step={plan} />}
          </div>
        )}
        {/* A session that cannot be read at all says so in its place; anything else refused is said here. */}
        {error && (error.re !== 'open' || conversation) && <Alert onDismiss={onDismiss}>{error.message}</Alert>}
        {signIn ?? null}
        {/* A plan at its limit fails its turns while still signed in: the key is offered, never used by itself. */}
        {limited && onKey && (
          <div><Button kind="ghost" onClick={onKey}>Use an API key instead</Button></div>
        )}
        <div className="shrink-0">
          <Composer id={`message-${sessionId}`} draft={draft} onDraft={setDraft} onSubmit={submit} onStop={onStop} onInput={onInput}
            working={busy} busy={sent !== null} disabled={!live || !conversation} canSend={ready}
            placeholder={busy ? `${name} is working… you can write the next message` : `Message ${name}, or / for commands`}
            commands={commands} takesImages={defaults?.images ?? false}
            controls={(
              <>
                <ModelPicker options={options} onSet={onSet} disabled={!live} />
                {modeSetting
                  ? <ModePicker setting={modeSetting} onSet={onSet} disabled={!live} />
                  : <LegacyModePicker mode={conversation?.mode ?? session?.mode ?? 'auto'} onChange={onMode} disabled={!live || !conversation} />}
              </>
            )}
            end={<ContextMeter usage={conversation?.usage ?? null} />} />
        </div>
      </div>
      {preview && (
        <Modal title="Image" width="max-w-4xl" onClose={() => setPreview(null)}>
          <img src={preview} alt="Sent with the message" className="mx-auto max-h-[70vh] max-w-full rounded-control" />
        </Modal>
      )}
    </div>
  );
}

function TurnView({ turn, sessionId, cwd, images, waiting, onImage, onPreview }: {
  turn: Turn; sessionId: string; cwd: string; images: Record<string, string>; waiting: boolean;
  onImage: (turn: number, index: number) => void; onPreview: (url: string) => void;
}) {
  const via = VIA_LABEL[turn.via];
  const end = endLine(turn);
  const going = turn.ended === null;
  const items = itemsOf(turn.steps);
  const reply = replyText(turn);
  const lastStep = turn.steps[turn.steps.length - 1];
  return (
    <article aria-label={`Turn ${turn.turn}`} className="group/turn flex min-w-0 flex-col gap-3">
      <div className="flex flex-col items-end gap-1.5">
        {turn.images.length > 0 && (
          <div className="flex flex-wrap justify-end gap-1.5">
            {turn.images.map((image, index) => (
              <Thumb key={index} url={images[imageKey(sessionId, turn.turn, index)]} onWanted={() => onImage(turn.turn, index)}
                onOpen={onPreview} />
            ))}
          </div>
        )}
        {turn.message && (
          <div className="max-w-[85%] whitespace-pre-wrap rounded-window bg-surface-2 px-3.5 py-2 text-sm leading-relaxed [overflow-wrap:anywhere]">
            {turn.message.startsWith('/')
              ? <><span className="font-mono text-[13px] font-medium">{turn.message.split(/\s/, 1)[0]}</span>{turn.message.slice(turn.message.split(/\s/, 1)[0].length)}</>
              : turn.message}
          </div>
        )}
        {via && <span className="text-xs text-muted">{via}</span>}
      </div>
      {items.map((item, index) => {
        const key = item.kind === 'tools' ? `run-${item.steps[0].step}` : `${item.kind}-${item.step.step}`;
        switch (item.kind) {
          case 'said':
            return item.step.text ? <Markdown key={key}>{item.step.text}</Markdown> : null;
          case 'thought':
            return <ThoughtRow key={key} step={item.step} going={going && item.step === lastStep} />;
          case 'plan':
            return <PlanRow key={key} step={item.step} />;
          case 'edit':
            return <EditRow key={key} step={item.step} cwd={cwd} />;
          default:
            return <ToolRun key={key} steps={item.steps} cwd={cwd} last={going && index === items.length - 1} />;
        }
      })}
      {going && (waiting
        ? <p role="status" className="flex items-center gap-2 text-sm text-[color-mix(in_oklab,var(--color-warn)_72%,var(--color-fg))]"><Dot tone="warn" />Waiting for your approval</p>
        : <Working since={turn.started_at} />)}
      {end && (end.tone === 'bad'
        ? <p className="rounded-control bg-bad/10 px-2.5 py-1.5 text-sm text-bad [overflow-wrap:anywhere]">{end.text}</p>
        : <p className="text-sm text-muted">{end.text}{turn.took !== null ? ` after ${elapsed(turn.took)}` : ''}</p>)}
      {!going && !end && reply && (
        <div className="-mt-1 flex items-center gap-1 text-muted opacity-0 transition-opacity focus-within:opacity-100 group-hover/turn:opacity-100">
          <CopyButton text={reply} label="Copy reply" />
          {turn.took !== null && turn.took >= 1 && <span className={`${MONO} tabular-nums`}>Worked for {elapsed(turn.took)}</span>}
        </div>
      )}
    </article>
  );
}

/** The coding agent is at work: how long it has been. */
function Working({ since }: { since: number }) {
  const now = useNow(1000);
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted">
      <span className="text-accent"><Spin /></span>Working{since > 0 ? <span className={`${MONO} tabular-nums`}>· {elapsed(Math.max(now - since, 0))}</span> : '…'}
    </p>
  );
}

/** An image sent with a message, fetched when it is first shown. */
function Thumb({ url, onWanted, onOpen }: { url: string | undefined; onWanted: () => void; onOpen: (url: string) => void }) {
  useEffect(() => { if (!url) onWanted(); }, []);
  if (!url) return <span aria-label="Image" role="img" className="size-16 animate-pulse rounded-control border border-line bg-surface-2" />;
  return (
    <button type="button" onClick={() => onOpen(url)} aria-label="Open image" className={`rounded-control ${FOCUS}`}>
      <img src={url} alt="Sent with the message" className="size-16 rounded-control border border-line object-cover" />
    </button>
  );
}

/** An approval the coding agent waits on: what it wants to do, and the answers it offers. */
function AskCard({ ask, step, cwd, disabled, onAnswer }: {
  ask: Ask; step: Step | null; cwd: string; disabled: boolean; onAnswer: (ask: Ask, option: string) => void;
}) {
  const title = useId();
  const first = ask.options.find((option) => option.kind === 'allow_once') ?? ask.options[0];
  const diff = step?.diffs?.[0] ?? null;
  const text = inputText(step?.input);
  return (
    <section aria-labelledby={title} className="flex min-h-0 flex-col gap-2.5 rounded-window border border-warn/30 bg-warn/8 p-3.5 shadow-sm">
      <h4 id={title} className={`${LABEL} shrink-0 text-[color-mix(in_oklab,var(--color-warn)_72%,var(--color-fg))]`}>Approval needed</h4>
      <p className="shrink-0 text-sm font-medium [overflow-wrap:anywhere]">{askLine(ask, step, cwd)}</p>
      {step?.input && !diff && (text
        ? <div className="relative min-h-12 max-h-56 shrink overflow-y-auto rounded-control border border-line bg-surface px-3 py-2"><Markdown>{text}</Markdown></div>
        : (
          <pre className="sandbox-log min-h-8 max-h-32 shrink overflow-auto rounded-control border border-line bg-surface px-2.5 py-1.5">
            {step.kind === 'execute' ? `$ ${step.input}` : step.input}
          </pre>
        ))}
      {diff && <div className="flex min-h-12 shrink flex-col overflow-hidden"><DiffView diff={diff} compact /></div>}
      <div className="flex shrink-0 flex-wrap gap-2">
        {ask.options.map((option) => (
          <Button key={option.id} kind={option === first ? 'primary' : 'secondary'} disabled={disabled} onClick={() => onAnswer(ask, option.id)}
            title={option.name} className="h-auto! min-h-7.5 max-w-full whitespace-normal! py-1! text-left [overflow-wrap:anywhere]">
            {option.name}
          </Button>
        ))}
      </div>
    </section>
  );
}

/** What the coding agent asks to do, in a line: the command itself is shown under it, so it is not said twice. */
function askLine(ask: Ask, step: Step | null, cwd: string): string {
  if (!ask.title) return 'The coding agent asks to go on.';
  const title = stepTitle({ ...(step ?? emptyStep), title: ask.title }, cwd);
  if (step?.input && !step.diffs?.length && title.trim() === step.input.trim()) {
    return step.kind === 'execute' ? 'Run this command?' : 'Go on with this?';
  }
  return title;
}

const emptyStep: Step = {
  step: 0, kind: 'other', title: '', status: 'running', note: null, text: null, input: null, output: null, files: [], diffs: null, plan: null,
  cut: false, at: null, took: null,
};

// --- the steps of a turn ------------------------------------------------------------

const KIND_ICON: Record<string, (props: { size?: number }) => ReactNode> = {
  read: FileIcon, edit: PencilIcon, execute: TerminalIcon, search: SearchIcon, fetch: GlobeIcon, think: SparkIcon, delete: TrashIcon,
  move: MoveIcon, other: WrenchIcon,
};
const iconOf = (kind: string): ReactNode => (KIND_ICON[kind] ?? WrenchIcon)({});

/** A row that opens to what is under it. */
function Disclosure({ head, children, defaultOpen = false, label }: {
  head: ReactNode; children: ReactNode; defaultOpen?: boolean; label?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const body = useId();
  return (
    <div className="min-w-0">
      <button type="button" aria-expanded={open} aria-controls={open ? body : undefined} aria-label={label} onClick={() => setOpen(!open)}
        className={`group/row -mx-1.5 flex min-h-7.5 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-control px-1.5 text-left text-sm text-muted hover:bg-surface-2 hover:text-fg ${FOCUS}`}>
        {head}
        <span className={`shrink-0 transition-opacity ${open ? '' : 'opacity-0 group-hover/row:opacity-100'}`}><ChevronIcon open={open} /></span>
      </button>
      {open && <div id={body} className="mt-1 mb-1 flex min-w-0 flex-col gap-2.5">{children}</div>}
    </div>
  );
}

function Status({ step }: { step: Step }) {
  return (
    <>
      {step.note && step.status === 'failed' && <span className={`${MONO} shrink-0 text-bad`}>{step.note}</span>}
      {step.took !== null && step.status !== 'running' && <span className={`${MONO} shrink-0 tabular-nums text-muted`}>{elapsed(step.took)}</span>}
      {step.status === 'running' && <span className="flex shrink-0 items-center"><Spin size={12} /><span className="sr-only">Running</span></span>}
      {step.status === 'failed' && !step.note && <Pill tone="bad">Failed</Pill>}
      {step.status === 'ok' && <span className="sr-only">Done</span>}
    </>
  );
}

/** What a tool call did, in a line: `Ran npm test`, `Read src/app.ts`. */
function ToolLine({ step, cwd }: { step: Step; cwd: string }) {
  const title = stepTitle(step, cwd);
  return step.kind === 'execute'
    ? <span className="min-w-0 flex-1 truncate"><span>{step.status === 'running' ? 'Running ' : 'Ran '}</span><code className="font-mono text-xs text-fg">{title}</code></span>
    : <span className="min-w-0 flex-1 truncate">{title}</span>;
}

function ToolRow({ step, cwd }: { step: Step; cwd: string }) {
  return (
    <Disclosure head={(
      <>
        <span className={step.status === 'failed' ? 'text-bad' : ''}>{iconOf(step.kind)}</span>
        <ToolLine step={step} cwd={cwd} />
        <Status step={step} />
      </>
    )}>
      <StepBody step={step} />
    </Disclosure>
  );
}

/** Tool calls one after another: one line, opened to each. The one going on is said while it goes. */
function ToolRun({ steps, cwd, last }: { steps: Step[]; cwd: string; last: boolean }) {
  if (steps.length === 1) return <ToolRow step={steps[0]} cwd={cwd} />;
  const running = [...steps].reverse().find((step) => step.status === 'running');
  const failed = steps.filter((step) => step.status === 'failed').length;
  return (
    <Disclosure head={(
      <>
        <ListIcon />
        <span className="min-w-0 flex-1 truncate">
          {runLine(steps)}
          {running && last && <span className="text-muted"> · {stepTitle(running, cwd)}</span>}
        </span>
        {failed > 0 && <span className={`${MONO} shrink-0 text-bad`}>{failed} failed</span>}
        {running && <span className="flex shrink-0 items-center"><Spin size={12} /><span className="sr-only">Running</span></span>}
      </>
    )}>
      <div className="ml-2 flex flex-col border-l border-line pl-3">
        {steps.map((step) => <ToolRow key={step.step} step={step} cwd={cwd} />)}
      </div>
    </Disclosure>
  );
}

/** An edit: which file, how many lines, and the change itself when opened. */
function EditRow({ step, cwd }: { step: Step; cwd: string }) {
  const diffs = step.diffs ?? [];
  const counts = diffs.map((diff) => changeCount(diffLines(diff.old, diff.new)));
  const added = counts.reduce((sum, count) => sum + count.added, 0);
  const removed = counts.reduce((sum, count) => sum + count.removed, 0);
  const path = diffs[0]?.path ?? (step.files[0] ? shortPath(step.files[0], cwd) : stepTitle(step, cwd));
  const verb = step.kind === 'delete' ? 'Deleted' : step.kind === 'move' ? 'Moved' : diffs.some((diff) => diff.old === null) ? 'Created' : 'Edited';
  return (
    <Disclosure head={(
      <>
        <span className={step.status === 'failed' ? 'text-bad' : ''}>{iconOf(step.kind)}</span>
        <span className="min-w-0 flex-1 truncate">
          {step.status === 'running' ? 'Editing' : verb} <code className="font-mono text-xs text-fg">{path}</code>
          {diffs.length > 1 && <span> and {diffs.length - 1} more</span>}
        </span>
        {diffs.length > 0 && (
          <span className={`${MONO} shrink-0 tabular-nums`}>
            <span className="text-good">+{added}</span> <span className="text-bad">−{removed}</span>
          </span>
        )}
        <Status step={{ ...step, took: null }} />
      </>
    )}>
      <StepBody step={step} />
    </Disclosure>
  );
}

function ThoughtRow({ step, going }: { step: Step; going: boolean }) {
  const label = step.took !== null ? `Thought for ${elapsed(step.took)}` : going ? 'Thinking…' : 'Thought';
  return (
    <Disclosure head={<><BrainIcon /><span className="min-w-0 flex-1 truncate">{label}</span>{going && step.took === null && <Spin size={12} />}</>}>
      <p className="whitespace-pre-wrap border-l-2 border-line pl-3 text-sm leading-relaxed text-muted [overflow-wrap:anywhere]">{step.text}</p>
    </Disclosure>
  );
}

const planDone = (step: Step): string => {
  const entries = step.plan ?? [];
  return `${entries.filter((entry) => entry.status === 'completed').length} of ${entries.length} done`;
};

function PlanList({ step }: { step: Step }) {
  return (
    <ol className="flex flex-col gap-1">
      {(step.plan ?? []).map((entry, index) => (
        <li key={index} className="flex items-start gap-2 text-sm">
          <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center text-muted">
            {entry.status === 'completed' ? <span className="text-good"><CheckIcon /></span> : entry.status === 'in_progress' ? <span className="text-accent"><Spin size={12} /></span>
              : <span aria-hidden className="size-2.5 rounded-full border border-muted" />}
          </span>
          <span className={entry.status === 'completed' ? 'text-muted line-through' : entry.status === 'in_progress' ? 'font-medium' : ''}>
            {entry.content}
          </span>
          <span className="sr-only">
            {entry.status === 'completed' ? '(done)' : entry.status === 'in_progress' ? '(in progress)' : '(to do)'}
          </span>
        </li>
      ))}
    </ol>
  );
}

function PlanRow({ step }: { step: Step }) {
  if (!step.plan?.length) return step.text ? <Markdown>{step.text}</Markdown> : null;
  return (
    <section aria-label="Plan">
      <Disclosure head={<><ListIcon /><span className="min-w-0 flex-1 truncate">Plan · {planDone(step)}</span></>}>
        <div className="rounded-window border border-line p-3"><PlanList step={step} /></div>
      </Disclosure>
    </section>
  );
}

/** The plan the coding agent is working to, above the message box while it works. */
function PlanDock({ step }: { step: Step }) {
  const [open, setOpen] = useState(true);
  return (
    <section aria-label="Current plan" className="rounded-window border border-line bg-surface shadow-sm">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        className={`flex h-8 w-full items-center gap-2 rounded-window px-3 text-left text-xs text-muted hover:text-fg ${FOCUS}`}>
        <ListIcon /><span className="flex-1 font-medium">Plan · {planDone(step)}</span><ChevronIcon open={open} />
      </button>
      {open && <div className="max-h-48 overflow-y-auto border-t border-line-soft px-3 py-2"><PlanList step={step} /></div>}
    </section>
  );
}

function StepBody({ step }: { step: Step }) {
  const diffs = step.diffs ?? [];
  const nothing = !step.text && !step.input && !step.output && !diffs.length && !step.files.length;
  return (
    <>
      {step.text && <p className="whitespace-pre-wrap text-sm text-muted [overflow-wrap:anywhere]">{step.text}</p>}
      {step.input && (inputText(step.input)
        ? <div className="rounded-control border border-line px-3 py-2"><Markdown>{inputText(step.input)!}</Markdown></div>
        : <Block label={step.kind === 'execute' ? 'Command' : 'Input'}>{step.kind === 'execute' ? `$ ${step.input}` : step.input}</Block>)}
      {diffs.map((diff, index) => <DiffView key={`${diff.path}:${index}`} diff={diff} />)}
      {step.output && <Block label="Output">{unfenced(step.output)}</Block>}
      {!diffs.length && step.files.length > 0 && (
        <p className={`${MONO} text-muted [overflow-wrap:anywhere]`}>{step.files.join(' · ')}</p>
      )}
      {step.cut && <p className="text-xs text-muted">Only the start of this is shown: the rest was too long to send.</p>}
      {nothing && <p className="text-xs text-muted">{step.status === 'running' ? 'Nothing to show yet.' : 'It gave nothing more to show.'}</p>}
    </>
  );
}

function Block({ label, children }: { label: string; children: string }) {
  return (
    <div className="group/block relative min-w-0 rounded-control border border-line bg-surface-2">
      <div className="flex h-7 items-center gap-2 border-b border-line pl-2.5 pr-1">
        <span className={`${LABEL} flex-1 text-muted`}>{label}</span>
        <CopyButton text={children} label={`Copy ${label.toLowerCase()}`} />
      </div>
      <pre className="sandbox-log max-h-80 overflow-auto px-2.5 py-1.5">{children}</pre>
    </div>
  );
}

const SIGN_TONE = { ' ': '', '+': 'bg-good/13', '-': 'bg-bad/13' } as const;

/** An edit to one file: the lines it took out and put in, with a few around them. */
function DiffView({ diff, compact = false }: { diff: Diff; compact?: boolean }) {
  const lines = diffLines(diff.old, diff.new);
  const { added, removed } = changeCount(lines);
  const parts = hunks(lines);
  return (
    <div className="min-w-0 overflow-hidden rounded-control border border-line bg-surface-2">
      <div className={`${MONO} flex h-7 flex-wrap items-center gap-x-2 border-b border-line px-2.5`}>
        <span className="min-w-0 flex-1 truncate font-semibold">{diff.path}</span>
        <span className="tabular-nums">
          {diff.old === null && <span className="text-muted">new file · </span>}
          <span className="text-good">+{added}</span> <span className="text-bad">−{removed}</span>
        </span>
      </div>
      <div role="group" aria-label={`Changes to ${diff.path}`} className={`sandbox-log overflow-auto py-1 ${compact ? 'max-h-48' : 'max-h-96'}`}>
        {!parts.length && <p className="px-2.5 font-sans text-muted">No lines changed.</p>}
        {parts.map((part, at) => (
          <div key={at}>
            {part.skipped > 0 && <p className="px-2.5 text-muted">⋯ {part.skipped} {part.skipped === 1 ? 'line' : 'lines'}</p>}
            {part.lines.map((line, index) => (
              <div key={index} data-sign={line.sign} className={`flex gap-2 px-2.5 ${SIGN_TONE[line.sign]}`}>
                <span aria-hidden className="w-2 shrink-0 select-none text-muted">{line.sign}</span>
                <span className="sr-only">{line.sign === '+' ? 'added: ' : line.sign === '-' ? 'removed: ' : ''}</span>
                <span className="min-w-0 flex-1">{line.text || ' '}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export const AgentsView = defineView('sandbox.coding_agents', AgentsWindow, { label: 'Agents', fallback: FALLBACK });
