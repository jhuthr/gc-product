// What the Agents window knows of a sandbox's coding agents: the messages of its socket to the agents daemon
// (docs/SANDBOX_CODING_AGENTS_TDD.md, Appendix A) folded into one state. Nothing here knows React or a socket
// (tests/agents.reducer.test.ts): the window gives `fold` each message as it comes and draws what comes back.
//
// Nothing here knows a harness either. A step is one of the kinds the daemon takes from the Agent Client
// Protocol, and a kind this window has not heard of is shown as a tool call under its own name.

export type Mode = 'auto' | 'ask';
export type SessionState = 'idle' | 'working' | 'needs_input' | 'failed';
export type Via = 'tools' | 'window' | 'terminal';
export type StepStatus = 'running' | 'ok' | 'failed';

export interface CodingAgent {
  name: string; title: string; installed: boolean; signed_in: boolean; secrets: string[];
  /** What it runs on and how it signs in. Null in an image whose daemon does not say. */
  auth: AgentAuth | null;
}

export interface AgentAuth {
  /** Its provider's API key, the owner's plan with it, or nothing yet. */
  using: 'api_key' | 'plan' | null;
  /** The plan as its provider names it: `ChatGPT Plus`. */
  account: string | null;
  /** The provider no longer accepts the plan's login. */
  expired: boolean;
  /** How a person signs it in here: a code to enter at the provider, or one to bring back. Null: its plan is a secret. */
  login: 'device' | 'paste' | null;
  provider: string;
  /** The secret that is its provider's API key. */
  key: string;
  key_allowed: boolean;
  /** A login on its way. Only the owner's window is told its link, code and error. */
  connecting: Connecting | null;
}

export interface Connecting {
  state: 'starting' | 'waiting' | 'code' | 'checking' | 'failed';
  link: string | null; code: string | null; error: string | null;
}

export interface Session {
  session: string;
  agent: string;
  cwd: string;
  title: string;
  state: SessionState;
  mode: Mode;
  turns: number;
  /** Seconds since the epoch. */
  updated_at: number;
}

export interface PlanEntry { content: string; status: 'pending' | 'in_progress' | 'completed' }
export interface Diff { path: string; old: string | null; new: string }

export interface Step {
  step: number;
  kind: string;
  title: string;
  status: StepStatus;
  /** How it went, in a word or two, when that is more than its status: `exit 2`, `interrupted`. */
  note: string | null;
  text: string | null;
  input: string | null;
  output: string | null;
  files: string[];
  diffs: Diff[] | null;
  plan: PlanEntry[] | null;
  cut: boolean;
  /** When it started (seconds since the epoch), for a step seen live. */
  at: number | null;
  /** Seconds it took, once it is done. */
  took: number | null;
}

export interface Turn {
  turn: number;
  via: Via;
  message: string;
  started_at: number;
  ended: string | null;
  error: string | null;
  took: number | null;
  /** The images sent with the message; fetched one at a time (`say.image`). */
  images: { mime: string }[];
  steps: Step[];
}

/** One choice of a setting. */
export interface Choice { value: string; name: string; description: string | null; group: string | null }

/**
 * One of a session's settings, as the coding agent names them (an ACP session config option): its model, its
 * effort, its mode… `category` is ACP's: `model`, `thought_level`, `mode`, `speed`, or null.
 */
export interface Setting {
  id: string; name: string; description: string | null; category: string | null;
  type: 'select' | 'boolean'; value: string | boolean; choices: Choice[];
}

/** A slash command the coding agent runs when it is sent as the message: `/compact`. */
export interface Command { name: string; description: string; hint: string | null }

/** How much of the model's context the session uses, and what it has cost, as the coding agent says. */
export interface Usage { used: number; size: number; cost: { amount: number; currency: string } | null }

/** What a new session of a coding agent would have. Null where the agent did not say. */
export interface AgentDefaults { options: Setting[] | null; commands: Command[] | null; images: boolean }

export interface AskOption { id: string; name: string; kind: string }
export interface Ask { id: string; turn: number; step: number | null; title: string; options: AskOption[] }

/** One session as this window follows it. */
export interface Conversation {
  session: string;
  mode: Mode;
  state: SessionState;
  /** In order, oldest first: the pages of history read so far, and what has happened since. */
  turns: Turn[];
  /** How many earlier turns have not been read. */
  more: number;
  ask: Ask | null;
  /** Read before the connection dropped: the next page of history replaces it whole. */
  stale: boolean;
  /** The coding agent's name for it, or its first message's first line. */
  title: string;
  /** Null until the coding agent has said. */
  options: Setting[] | null;
  commands: Command[] | null;
  usage: Usage | null;
}

/** What the daemon refused, and which of the window's messages it answers. */
export interface Refusal { re: string; message: string; code: string; agent?: string }

/** The machine's workspace and the folders directly in it, where repositories are cloned. */
export interface Workspace { root: string; folders: string[] }

export interface AgentsState {
  /** Null until the daemon has said. */
  agents: CodingAgent[] | null;
  /** Whether this window is the sandbox's owner's: only they may sign its agents in and out. */
  owner: boolean;
  /** Null until the daemon has said, and in an image whose daemon does not say. */
  workspace: Workspace | null;
  sessions: Session[] | null;
  /** The sessions this window has opened, by id. */
  open: Record<string, Conversation>;
  /** The last session a `new` of this socket started, with the `ref` it was asked under. */
  started: { ref: string; session: string } | null;
  error: Refusal | null;
  /** What a new session of each coding agent would have, by its name, once asked (`say.options`). */
  defaults: Record<string, AgentDefaults>;
  /** The images sent with messages that have been fetched, as data URLs, by `imageKey`. */
  images: Record<string, string>;
}

export const EMPTY: AgentsState = {
  agents: null, owner: false, workspace: null, sessions: null, open: {}, started: null, error: null, defaults: {}, images: {},
};

/** Where an image sent with a turn's message is kept once fetched. */
export const imageKey = (session: string, turn: number, index: number): string => `${session}#${turn}#${index}`;

// --- what the daemon says ------------------------------------------------------

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown, otherwise = ''): string => (typeof value === 'string' ? value : otherwise);
const textOrNull = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const number = (value: unknown, otherwise = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : otherwise);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const modeOf = (value: unknown, otherwise: Mode = 'auto'): Mode => (value === 'ask' || value === 'auto' ? value : otherwise);
const STATES: readonly string[] = ['idle', 'working', 'needs_input', 'failed'];
const stateOf = (value: unknown, otherwise: SessionState = 'idle'): SessionState =>
  (STATES.includes(value as string) ? (value as SessionState) : otherwise);

/**
 * The only sign-in pages a window opens. The machine is asked for them, and whoever works in it could have it name
 * another: a page like the provider's that is not the provider's.
 */
const SIGN_IN_HOSTS: readonly string[] = ['auth.openai.com', 'accounts.google.com'];
export function signInLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && SIGN_IN_HOSTS.includes(url.host) && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

const CONNECTING: readonly string[] = ['starting', 'waiting', 'code', 'checking', 'failed'];
function authOf(value: unknown): AgentAuth | null {
  if (!isObject(value) || typeof value.key !== 'string') return null;
  const connecting = isObject(value.connecting) && CONNECTING.includes(value.connecting.state as string) ? value.connecting : null;
  return {
    using: value.using === 'api_key' || value.using === 'plan' ? value.using : null, account: textOrNull(value.account),
    expired: value.expired === true, login: value.login === 'device' || value.login === 'paste' ? value.login : null,
    provider: text(value.provider), key: value.key, key_allowed: value.key_allowed === true,
    connecting: connecting && {
      state: connecting.state as Connecting['state'], link: signInLink(connecting.link), code: textOrNull(connecting.code),
      error: textOrNull(connecting.error),
    },
  };
}

function agentOf(value: unknown): CodingAgent | null {
  if (!isObject(value) || typeof value.name !== 'string') return null;
  return {
    name: value.name, title: text(value.title) || value.name, installed: value.installed === true,
    signed_in: value.signed_in === true, secrets: list(value.secrets).map(String), auth: authOf(value.auth),
  };
}

function sessionOf(value: unknown): Session | null {
  if (!isObject(value) || typeof value.session !== 'string') return null;
  return {
    session: value.session, agent: text(value.agent), cwd: text(value.cwd), title: text(value.title),
    state: stateOf(value.state), mode: modeOf(value.mode), turns: number(value.turns), updated_at: number(value.updated_at),
  };
}

function stepOf(value: unknown): Step | null {
  if (!isObject(value) || typeof value.step !== 'number') return null;
  const status = value.status === 'ok' || value.status === 'failed' ? value.status : 'running';
  return {
    step: value.step, kind: text(value.kind, 'other'), title: text(value.title), status, note: textOrNull(value.note),
    text: textOrNull(value.text), input: textOrNull(value.input), output: textOrNull(value.output),
    files: list(value.files).map(String),
    diffs: Array.isArray(value.diffs)
      ? value.diffs.filter(isObject).map((diff) => ({ path: text(diff.path), old: textOrNull(diff.old), new: text(diff.new) }))
      : null,
    plan: Array.isArray(value.plan)
      ? value.plan.filter(isObject).map((entry) => ({
        content: text(entry.content),
        status: entry.status === 'completed' || entry.status === 'in_progress' ? entry.status : 'pending',
      }))
      : null,
    cut: value.cut === true,
    at: typeof value.at === 'number' ? value.at : null,
    took: typeof value.took === 'number' ? value.took : null,
  };
}

function choiceOf(value: unknown): Choice | null {
  if (!isObject(value) || typeof value.value !== 'string') return null;
  return { value: value.value, name: text(value.name) || value.value, description: textOrNull(value.description), group: textOrNull(value.group) };
}

function settingOf(value: unknown): Setting | null {
  if (!isObject(value) || typeof value.id !== 'string') return null;
  const type = value.type === 'boolean' ? 'boolean' : 'select';
  const current = type === 'boolean' ? value.value === true : value.value;
  if (typeof current !== 'string' && typeof current !== 'boolean') return null;
  return {
    id: value.id, name: text(value.name) || value.id, description: textOrNull(value.description), category: textOrNull(value.category),
    type, value: current, choices: list(value.choices).map(choiceOf).filter((choice): choice is Choice => choice !== null),
  };
}

const settingsOf = (value: unknown): Setting[] | null =>
  (Array.isArray(value) ? value.map(settingOf).filter((setting): setting is Setting => setting !== null) : null);

const commandsOf = (value: unknown): Command[] | null =>
  (Array.isArray(value)
    ? value.filter(isObject).filter((command) => typeof command.name === 'string' && command.name)
      .map((command) => ({ name: command.name as string, description: text(command.description), hint: textOrNull(command.hint) }))
    : null);

function usageOf(value: unknown): Usage | null {
  if (!isObject(value) || typeof value.used !== 'number' || typeof value.size !== 'number') return null;
  const cost = isObject(value.cost) && typeof value.cost.amount === 'number'
    ? { amount: value.cost.amount, currency: text(value.cost.currency, 'USD') } : null;
  return { used: value.used, size: value.size, cost };
}

function turnOf(value: unknown): Turn | null {
  if (!isObject(value) || typeof value.turn !== 'number') return null;
  const via = value.via === 'tools' || value.via === 'terminal' ? value.via : 'window';
  return {
    turn: value.turn, via, message: text(value.message), started_at: number(value.started_at),
    ended: textOrNull(value.ended), error: textOrNull(value.error),
    took: typeof value.took === 'number' ? value.took : null,
    images: list(value.images).filter(isObject).map((image) => ({ mime: text(image.mime, 'image/png') })),
    steps: byNumber(list(value.steps).map(stepOf).filter((step): step is Step => step !== null), (step) => step.step),
  };
}

function askOf(value: unknown): Ask | null {
  if (!isObject(value) || typeof value.id !== 'string') return null;
  return {
    id: value.id, turn: number(value.turn), step: typeof value.step === 'number' ? value.step : null, title: text(value.title),
    options: list(value.options).filter(isObject).filter((option) => typeof option.id === 'string')
      .map((option) => ({ id: option.id as string, name: text(option.name) || (option.id as string), kind: text(option.kind) })),
  };
}

const byNumber = <T>(items: T[], of: (item: T) => number): T[] => [...items].sort((a, b) => of(a) - of(b));

/** `items` with `item` in place of the one that has its number, or added where its number puts it. */
function placed<T>(items: T[], item: T, of: (item: T) => number): T[] {
  const at = items.findIndex((each) => of(each) === of(item));
  if (at >= 0) return items.map((each, index) => (index === at ? item : each));
  return byNumber([...items, item], of);
}

// --- folding -------------------------------------------------------------------

/** The state after one message from the daemon. A message this window does not know leaves it as it was. */
export function fold(state: AgentsState, message: unknown): AgentsState {
  if (!isObject(message)) return state;
  switch (message.type) {
    case 'agents':
      return {
        ...state, owner: message.owner === true,
        agents: list(message.agents).map(agentOf).filter((agent): agent is CodingAgent => agent !== null),
      };
    case 'sessions': {
      const sessions = list(message.sessions).map(sessionOf).filter((session): session is Session => session !== null);
      // The list is the daemon's word on each session's state and mode, for the ones open here too.
      const open = { ...state.open };
      for (const session of sessions) {
        const conversation = open[session.session];
        if (conversation && (conversation.state !== session.state || conversation.mode !== session.mode)) {
          open[session.session] = { ...conversation, state: session.state, mode: session.mode };
        }
      }
      return { ...state, sessions, open };
    }
    case 'folders':
      return typeof message.root === 'string' && message.root
        ? { ...state, workspace: { root: message.root, folders: list(message.folders).filter((path): path is string => typeof path === 'string' && !!path) } }
        : state;
    case 'started':
      return typeof message.session === 'string' ? { ...state, started: { ref: text(message.ref), session: message.session } } : state;
    case 'options':
      return typeof message.agent === 'string' && message.agent
        ? {
          ...state,
          defaults: {
            ...state.defaults,
            [message.agent]: { options: settingsOf(message.options), commands: commandsOf(message.commands), images: message.images === true },
          },
        }
        : state;
    case 'image':
      return typeof message.session === 'string' && typeof message.turn === 'number' && typeof message.index === 'number'
        && typeof message.data === 'string'
        ? { ...state, images: { ...state.images, [imageKey(message.session, message.turn, message.index)]: `data:${text(message.mime, 'image/png')};base64,${message.data}` } }
        : state;
    case 'history':
      return typeof message.session === 'string' ? { ...state, open: { ...state.open, [message.session]: history(state.open[message.session], message) } } : state;
    case 'update': {
      const conversation = typeof message.session === 'string' ? state.open[message.session] : undefined;
      if (!conversation || !isObject(message.event)) return state;
      const next = happened(conversation, message.event);
      return next === conversation ? state : { ...state, open: { ...state.open, [conversation.session]: next } };
    }
    case 'error':
      return { ...state, error: { re: text(message.re), message: text(message.message) || 'Something went wrong.', code: text(message.code, 'error'), ...(typeof message.agent === 'string' ? { agent: message.agent } : {}) } };
    default:
      return state;
  }
}

/** A page of history: the latest turns of a session just opened, or the turns before the ones already read. */
function history(was: Conversation | undefined, message: Json): Conversation {
  const turns = byNumber(list(message.turns).map(turnOf).filter((turn): turn is Turn => turn !== null), (turn) => turn.turn);
  const more = number(message.more);
  const settings = isObject(message.settings) ? message.settings : {};
  const base = {
    session: message.session as string, mode: modeOf(message.mode, was?.mode), state: stateOf(message.state, was?.state),
    ask: askOf(message.ask), stale: false,
    title: typeof message.title === 'string' ? message.title : was?.title ?? '',
    // A page of earlier turns says the settings as they are now; what came as events since is as new.
    options: settingsOf(settings.options) ?? was?.options ?? null,
    commands: commandsOf(settings.commands) ?? was?.commands ?? null,
    usage: usageOf(settings.usage) ?? was?.usage ?? null,
  };
  if (!was || was.stale || !was.turns.length) return { ...base, turns, more };
  if (!turns.length) return { ...base, turns: was.turns, more: was.more };
  // An earlier page goes before what is here, and says how many are before it. Anything else is the same
  // turns said again: the daemon's are the newer.
  const earlier = turns[turns.length - 1].turn < was.turns[0].turn;
  const merged = turns.reduce((all, turn) => placed(all, turn, (each) => each.turn), was.turns);
  return { ...base, turns: merged, more: earlier || turns[0].turn <= was.turns[0].turn ? more : was.more };
}

const withTurn = (conversation: Conversation, turn: number, change: (turn: Turn) => Turn): Conversation => {
  const at = conversation.turns.findIndex((each) => each.turn === turn);
  if (at < 0) return conversation;
  const next = change(conversation.turns[at]);
  return next === conversation.turns[at] ? conversation : { ...conversation, turns: conversation.turns.map((each, index) => (index === at ? next : each)) };
};

/** One event of a session this window follows. */
function happened(conversation: Conversation, event: Json): Conversation {
  switch (event.kind) {
    case 'turn': {
      const turn = turnOf(event.turn);
      if (!turn) return conversation;
      return { ...conversation, state: turn.ended ? conversation.state : 'working', turns: placed(conversation.turns, turn, (each) => each.turn) };
    }
    case 'step': {
      const step = stepOf(event.step);
      if (!step) return conversation;
      return withTurn(conversation, number(event.turn, -1), (turn) => ({ ...turn, steps: placed(turn.steps, step, (each) => each.step) }));
    }
    case 'text': {
      const more = text(event.append);
      if (!more) return conversation;
      return withTurn(conversation, number(event.turn, -1), (turn) => {
        const at = turn.steps.findIndex((each) => each.step === event.step);
        if (at < 0) return turn;
        return { ...turn, steps: turn.steps.map((each, index) => (index === at ? { ...each, text: (each.text ?? '') + more } : each)) };
      });
    }
    case 'ask': {
      const ask = askOf(event.ask);
      return ask ? { ...conversation, ask, state: 'needs_input' } : conversation;
    }
    case 'asked':
      if (!conversation.ask || conversation.ask.id !== event.id) return conversation;
      return { ...conversation, ask: null, state: conversation.state === 'needs_input' ? 'working' : conversation.state };
    case 'mode':
      return { ...conversation, mode: modeOf(event.mode, conversation.mode) };
    case 'options': {
      const options = settingsOf(event.options);
      return options ? { ...conversation, options } : conversation;
    }
    case 'commands': {
      const commands = commandsOf(event.commands);
      return commands ? { ...conversation, commands } : conversation;
    }
    case 'usage': {
      const usage = usageOf(event.usage);
      return usage ? { ...conversation, usage } : conversation;
    }
    case 'title':
      return typeof event.title === 'string' && event.title ? { ...conversation, title: event.title } : conversation;
    case 'end': {
      const ended = text(event.ended, 'end_turn');
      const next = withTurn(conversation, number(event.turn, -1), (turn) => ({
        ...turn, ended, error: textOrNull(event.error), took: typeof event.took === 'number' ? event.took : turn.took,
      }));
      // An approval of a turn that is over is asked of nobody.
      return { ...next, ask: next.ask && next.ask.turn === event.turn ? null : next.ask, state: ended === 'error' ? 'failed' : 'idle' };
    }
    default:
      return conversation;
  }
}

// --- what the window does to the state itself ----------------------------------

/** The connection dropped and came back: what was read of each session is replaced by what it says now. */
export const reconnected = (state: AgentsState): AgentsState => ({
  ...state, started: null,
  open: Object.fromEntries(Object.entries(state.open).map(([id, conversation]) => [id, { ...conversation, stale: true }])),
});

/** The refusal was read, or what it was about was tried again. */
export const dismissed = (state: AgentsState): AgentsState => (state.error ? { ...state, error: null } : state);

/** The window stopped following a session. */
export function closed(state: AgentsState, session: string): AgentsState {
  if (!(session in state.open)) return state;
  const { [session]: _gone, ...open } = state.open;
  return { ...state, open };
}

// --- what the window sends -----------------------------------------------------

/** An image to send with a message: its type, and its bytes in base64. */
export interface Image { mime: string; data: string }

export const say = {
  open: (session: string, before?: number) => (before === undefined ? { type: 'open', session } : { type: 'open', session, before }),
  close: (session: string) => ({ type: 'close', session }),
  /** `options` are the settings it starts with; `mode` says whether it asks, for an agent that names no modes. */
  new: (ref: string, { agent, cwd, message, mode = 'auto', options = {}, images = [] }: {
    agent: string; cwd: string; message: string; mode?: Mode; options?: Record<string, string | boolean>; images?: Image[];
  }) => ({
    type: 'new', ref, agent, cwd, message, mode, ...(Object.keys(options).length ? { options } : {}), ...(images.length ? { images } : {}),
  }),
  send: (session: string, message: string, images: Image[] = []) => ({ type: 'send', session, message, ...(images.length ? { images } : {}) }),
  set: (session: string, option: string, value: string | boolean) => ({ type: 'set', session, option, value }),
  options: (agent: string) => ({ type: 'options', agent }),
  image: (session: string, turn: number, index: number) => ({ type: 'image', session, turn, index }),
  stop: (session: string) => ({ type: 'stop', session }),
  answer: (session: string, id: string, option: string) => ({ type: 'answer', session, id, option }),
  mode: (session: string, mode: Mode) => ({ type: 'mode', session, mode }),
  folders: () => ({ type: 'folders' }),
  /** A person is typing a message not sent yet: use of the sandbox, as a keystroke in its terminal is. */
  activity: () => ({ type: 'activity' }),
  /** The owner signs an agent in, brings back the code its provider gave them, gives the login up, or signs it out. */
  connect: (agent: string) => ({ type: 'connect', agent }),
  connectCode: (agent: string, code: string) => ({ type: 'connect_code', agent, code }),
  connectCancel: (agent: string) => ({ type: 'connect_cancel', agent }),
  disconnect: (agent: string) => ({ type: 'disconnect', agent }),
};

// --- what the window says about it ---------------------------------------------

export interface Folder { cwd: string; sessions: Session[] }

/**
 * The sessions by folder. In a folder the newest is first; the folders are in the order of their newest session,
 * so the work going on now is at the top.
 */
export function folders(sessions: Session[]): Folder[] {
  const newest = [...sessions].sort((a, b) => b.updated_at - a.updated_at || a.session.localeCompare(b.session));
  const found = new Map<string, Session[]>();
  for (const session of newest) found.set(session.cwd, [...(found.get(session.cwd) ?? []), session]);
  return [...found].map(([cwd, inside]) => ({ cwd, sessions: inside }));
}

export const STATE_LABEL: Record<SessionState, string> = {
  idle: 'Idle', working: 'Working', needs_input: 'Needs you', failed: 'Failed',
};
export const STATE_TONE: Record<SessionState, 'good' | 'warn' | 'bad' | 'info' | 'none'> = {
  idle: 'none', working: 'info', needs_input: 'warn', failed: 'bad',
};

/** A session's name: its first message's first line. */
export const sessionTitle = (session: Pick<Session, 'title'> | null | undefined): string => session?.title.trim() || 'Untitled session';

/** A coding agent's name as a person knows it; its own name where the daemon no longer lists it. */
export const agentTitle = (agents: CodingAgent[] | null, name: string): string =>
  agents?.find((agent) => agent.name === name)?.title || name || 'Coding agent';

/** The coding agents a session can be started with: the ones this image has. */
export const installed = (agents: CodingAgent[] | null): CodingAgent[] => (agents ?? []).filter((agent) => agent.installed);

/**
 * The coding agent a new session starts with: Claude Code, unless it cannot sign in and another can. Null when the
 * image has none.
 */
export function defaultAgent(agents: CodingAgent[]): CodingAgent | null {
  const claude = agents.find((agent) => agent.name === 'claude');
  if (claude?.signed_in) return claude;
  return agents.find((agent) => agent.signed_in) ?? claude ?? agents[0] ?? null;
}

/**
 * The folders a new session is offered, each once: the workspace, the folders in it, then the other folders sessions
 * have worked in, the most recent first.
 */
export function folderChoices(workspace: Workspace | null, sessions: Session[] | null, root = '/workspace'): string[] {
  const top = workspace?.root || root;
  const recent = folders(sessions ?? []).map((folder) => folder.cwd).filter(Boolean);
  return [...new Set([top, ...(workspace?.folders ?? []), ...recent])];
}

/** What an agent runs on, in a word or two beside its name: `ChatGPT Plus`, `API key`, `Not connected`. */
export function signInName(agent: Pick<CodingAgent, 'signed_in' | 'auth'>): string {
  const { auth } = agent;
  if (!auth) return agent.signed_in ? '' : 'Not signed in';
  if (auth.using === 'api_key') return 'API key';
  if (auth.expired) return 'Sign-in expired';
  if (auth.using === 'plan') return auth.account || auth.provider;
  return auth.login ? 'Not connected' : 'Not signed in';
}

/** Which secret gives a coding agent its sign-in, in an image whose daemon does not say how it signs in: `Store a CLAUDE_CODE_OAUTH_TOKEN or ANTHROPIC_API_KEY secret to use it.` */
export function secretLine(agent: Pick<CodingAgent, 'secrets'>): string {
  const names = agent.secrets;
  if (!names.length) return 'It has no sign-in in this sandbox.';
  const named = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
  return `Store ${/^[AEIOU]/.test(named) ? 'an' : 'a'} ${named} secret to use it.`;
}

/** Who sent a turn's message, when it was not typed in a window. */
export const VIA_LABEL: Record<Via, string | null> = {
  window: null, tools: 'from an agent’s tools', terminal: 'from the terminal',
};

/** Whether a turn is in progress: the message box waits for it, and Stop ends it. */
export function working(conversation: Pick<Conversation, 'state' | 'turns'> | null | undefined): boolean {
  if (!conversation) return false;
  if (conversation.state === 'working' || conversation.state === 'needs_input') return true;
  const last = conversation.turns[conversation.turns.length - 1];
  return !!last && last.ended === null;
}

/** How a turn that did not simply end came out, in a line; null for one that ended as turns do, or is going. */
export function endLine(turn: Pick<Turn, 'ended' | 'error'>): { tone: 'bad' | 'none'; text: string } | null {
  switch (turn.ended) {
    case null:
    case 'end_turn':
      return null;
    case 'cancelled':
      return { tone: 'none', text: 'Stopped' };
    case 'refusal':
      return { tone: 'none', text: 'The coding agent declined to go on' };
    case 'max_tokens':
      return { tone: 'none', text: 'It stopped at the limit of what it can say in one turn' };
    case 'error':
      return { tone: 'bad', text: turn.error || 'The turn ended with an error' };
    default:
      return { tone: 'none', text: turn.error || `Ended: ${turn.ended}` };
  }
}

/** What a step of each kind is called on its row. A kind not listed is shown under its own name. */
export const KIND_LABEL: Record<string, string> = {
  read: 'Read', edit: 'Edit', execute: 'Run', search: 'Search', fetch: 'Fetch', think: 'Think', delete: 'Delete', move: 'Move',
  other: 'Tool', thought: 'Thought', plan: 'Plan', said: 'Said',
};
export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? kind;

// --- an edit, as the lines it changed -------------------------------------------

export interface DiffLine { sign: ' ' | '+' | '-'; text: string }

/** Past this many pairs of lines an edit is shown as all of the old then all of the new. */
const DIFF_BUDGET = 400_000;
/** How many unchanged lines are kept around a change. */
const CONTEXT = 3;

const linesOf = (value: string | null): string[] => {
  if (!value) return [];
  const lines = value.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
};

/** Every line of an edit: unchanged, added or removed. A file that was not there before is all added. */
export function diffLines(before: string | null, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const left = a.slice(head, a.length - tail);
  const right = b.slice(head, b.length - tail);
  const same = (line: string): DiffLine => ({ sign: ' ', text: line });
  const middle: DiffLine[] = [];
  if (left.length * right.length > DIFF_BUDGET) {
    middle.push(...left.map((line): DiffLine => ({ sign: '-', text: line })), ...right.map((line): DiffLine => ({ sign: '+', text: line })));
  } else {
    // The longest run of lines both sides keep, from the end back, so the walk forward reads it off.
    const width = right.length + 1;
    const keep = new Uint32Array((left.length + 1) * width);
    for (let i = left.length - 1; i >= 0; i -= 1) {
      for (let j = right.length - 1; j >= 0; j -= 1) {
        keep[i * width + j] = left[i] === right[j]
          ? keep[(i + 1) * width + j + 1] + 1
          : Math.max(keep[(i + 1) * width + j], keep[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) { middle.push(same(left[i])); i += 1; j += 1; }
      else if (keep[(i + 1) * width + j] >= keep[i * width + j + 1]) { middle.push({ sign: '-', text: left[i] }); i += 1; }
      else { middle.push({ sign: '+', text: right[j] }); j += 1; }
    }
    while (i < left.length) { middle.push({ sign: '-', text: left[i] }); i += 1; }
    while (j < right.length) { middle.push({ sign: '+', text: right[j] }); j += 1; }
  }
  return [...a.slice(0, head).map(same), ...middle, ...a.slice(a.length - tail).map(same)];
}

/** An edit's changes, each with a few unchanged lines around it. `skipped` is how many lines are left out before it. */
export function hunks(lines: DiffLine[]): { skipped: number; lines: DiffLine[] }[] {
  const shown = new Array<boolean>(lines.length).fill(false);
  lines.forEach((line, index) => {
    if (line.sign === ' ') return;
    for (let at = Math.max(0, index - CONTEXT); at <= Math.min(lines.length - 1, index + CONTEXT); at += 1) shown[at] = true;
  });
  const found: { skipped: number; lines: DiffLine[] }[] = [];
  let skipped = 0;
  let current: DiffLine[] | null = null;
  lines.forEach((line, index) => {
    if (!shown[index]) { skipped += 1; current = null; return; }
    if (!current) { current = []; found.push({ skipped, lines: current }); skipped = 0; }
    current.push(line);
  });
  return found;
}

/** How many lines an edit added and removed. */
export const changeCount = (lines: DiffLine[]): { added: number; removed: number } => ({
  added: lines.filter((line) => line.sign === '+').length, removed: lines.filter((line) => line.sign === '-').length,
});

// --- a session's settings, as the message box shows them --------------------------

/** The setting of an ACP category (`model`, `thought_level`, `mode`), or the one with that id. */
export const settingFor = (options: Setting[] | null | undefined, category: string): Setting | null =>
  options?.find((setting) => setting.category === category) ?? options?.find((setting) => setting.id === category) ?? null;

/** The settings that are neither the model, its effort nor the mode: shown as switches under the model. */
export const otherSettings = (options: Setting[] | null | undefined): Setting[] =>
  (options ?? []).filter((setting) => !['model', 'thought_level', 'mode'].includes(setting.category ?? '')
    && !['model', 'effort', 'mode'].includes(setting.id));

/** The name a setting's value goes by: `Opus 5.5` for `opus`. */
export function valueName(setting: Setting | null | undefined, value: string | boolean | undefined = setting?.value): string {
  if (!setting) return '';
  if (typeof value === 'boolean') return value ? 'On' : 'Off';
  const choice = setting.choices.find((each) => each.value === value);
  return choice?.name ?? String(value ?? '');
}

/** A choice of `on` and `off`, as Claude Code's fast mode is: shown as a switch. */
export const isToggle = (setting: Setting): boolean =>
  setting.type === 'boolean'
  || (setting.choices.length === 2 && setting.choices.every((choice) => choice.value === 'on' || choice.value === 'off'));

export const toggled = (setting: Setting): boolean => setting.value === true || setting.value === 'on';

/** `settings` with what a person chose put in place: what a new session would start with. */
export function withChosen(settings: Setting[] | null, chosen: Record<string, string | boolean>): Setting[] | null {
  if (!settings) return null;
  return settings.map((setting) => {
    const value = chosen[setting.id];
    if (value === undefined) return setting;
    if (setting.type === 'select' && !setting.choices.some((choice) => choice.value === value)) return setting;
    return { ...setting, value };
  });
}

/** Of what a person chose, what the coding agent still offers. */
export const stillOffered = (settings: Setting[] | null, chosen: Record<string, string | boolean>): Record<string, string | boolean> =>
  Object.fromEntries(Object.entries(chosen).filter(([id, value]) => {
    const setting = settings?.find((each) => each.id === id);
    return !!setting && (setting.type === 'boolean' ? typeof value === 'boolean' : setting.choices.some((choice) => choice.value === value));
  }));

/**
 * The slash commands that fit what is typed: while the message is a `/` and a word, those whose name starts with it,
 * then those with it elsewhere in the name, then (from three letters on) in the description. Null when the message is
 * not a command being typed.
 */
export function commandMatches(commands: Command[] | null | undefined, draft: string): Command[] | null {
  const typed = /^\/(\S*)$/.exec(draft);
  if (!typed || !commands?.length) return null;
  const word = typed[1].toLowerCase();
  const starts = commands.filter((command) => command.name.toLowerCase().startsWith(word));
  const inside = commands.filter((command) => !starts.includes(command) && command.name.toLowerCase().includes(word));
  const described = word.length < 3 ? [] : commands.filter((command) => !starts.includes(command) && !inside.includes(command)
    && command.description.toLowerCase().includes(word));
  return [...starts, ...inside, ...described].slice(0, 50);
}

/** How full the model's context is, from 0 to 1; null when the agent has not said. */
export const contextShare = (usage: Usage | null | undefined): number | null =>
  (usage && usage.size > 0 ? Math.min(Math.max(usage.used / usage.size, 0), 1) : null);

/** A count of tokens as a person reads it: `950`, `76k`, `1.2M`. */
export function tokens(count: number): string {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}

export function money(cost: { amount: number; currency: string } | null | undefined): string | null {
  if (!cost) return null;
  try {
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: cost.currency, maximumFractionDigits: 2 }).format(cost.amount);
  } catch {
    return `${cost.amount.toFixed(2)} ${cost.currency}`;
  }
}

// --- a turn, as the window lays it out ----------------------------------------------

/** What a turn shows, in order: what the agent said, a thought, a run of tool calls, an edit, a plan. */
export type Item =
  | { kind: 'said'; step: Step }
  | { kind: 'thought'; step: Step }
  | { kind: 'plan'; step: Step }
  | { kind: 'edit'; step: Step }
  | { kind: 'tools'; steps: Step[] };

const CHANGES = ['edit', 'delete', 'move'];

/**
 * A turn's steps as the window lays them out. Tool calls one after another are one run, read as a line (`Read 3
 * files, ran 2 commands`) and opened to see each; an edit stands on its own, as what changed is what a person
 * looks for.
 */
export function itemsOf(steps: Step[]): Item[] {
  const items: Item[] = [];
  for (const step of steps) {
    if (step.kind === 'said' || step.kind === 'thought' || step.kind === 'plan') {
      items.push({ kind: step.kind, step });
    } else if (CHANGES.includes(step.kind)) {
      items.push({ kind: 'edit', step });
    } else {
      const last = items[items.length - 1];
      if (last?.kind === 'tools') last.steps.push(step);
      else items.push({ kind: 'tools', steps: [step] });
    }
  }
  return items;
}

const COUNTED: Record<string, [string, string, string]> = {
  read: ['Read', 'file', 'files'],
  search: ['Searched', 'time', 'times'],
  execute: ['Ran', 'command', 'commands'],
  fetch: ['Fetched', 'page', 'pages'],
  think: ['Thought', 'time', 'times'],
};

/** A run of tool calls in a line: `Read 3 files, ran 2 commands`. */
export function runLine(steps: Step[]): string {
  const counts = new Map<string, number>();
  for (const step of steps) counts.set(step.kind in COUNTED ? step.kind : 'other', (counts.get(step.kind in COUNTED ? step.kind : 'other') ?? 0) + 1);
  const parts = [...counts].map(([kind, count]) => {
    const [verb, one, many] = COUNTED[kind] ?? ['Used', 'tool', 'tools'];
    return `${verb} ${count} ${count === 1 ? one : many}`;
  });
  const line = parts.join(', ');
  return line.charAt(0) + line.slice(1).replace(/\b(Read|Searched|Ran|Fetched|Thought|Used)\b/g, (word) => word.toLowerCase());
}

/** A path as a person in the session's folder reads it. */
export function shortPath(path: string, cwd: string): string {
  if (cwd && path.startsWith(`${cwd.replace(/\/+$/, '')}/`)) return path.slice(cwd.replace(/\/+$/, '').length + 1);
  return path;
}

/** A tool call's title as its row shows it: paths in the session's folder made short, a command out of its backticks. */
export function stepTitle(step: Step, cwd: string): string {
  let title = step.title || kindLabel(step.kind);
  const quoted = /^`([^`]*)`$/.exec(title);
  if (quoted) title = quoted[1];
  if (cwd) title = title.split(`${cwd.replace(/\/+$/, '')}/`).join('');
  return title;
}

/** How long something took: `0.4s`, `8s`, `1m 12s`, `2h 5m`. */
export function elapsed(seconds: number): string {
  if (seconds < 10) return `${Math.max(seconds, 0).toFixed(seconds < 1 ? 1 : 0).replace(/\.0$/, '')}s`;
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole}s`;
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${whole % 60}s`.replace(/ 0s$/, '');
  return `${Math.floor(whole / 3600)}h ${Math.floor((whole % 3600) / 60)}m`.replace(/ 0m$/, '');
}

/** When something happened, from now: `now`, `5m`, `3h`, `2d`, or the date. */
export function ago(seconds: number, now: number): string {
  if (!seconds) return '';
  const gone = Math.max(now - seconds, 0);
  if (gone < 60) return 'now';
  if (gone < 3600) return `${Math.floor(gone / 60)}m`;
  if (gone < 86400) return `${Math.floor(gone / 3600)}h`;
  if (gone < 7 * 86400) return `${Math.floor(gone / 86400)}d`;
  return new Date(seconds * 1000).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

/** The plan the session is working to: the last turn's latest, while it is going. */
export function currentPlan(conversation: Pick<Conversation, 'turns'> | null | undefined): Step | null {
  const last = conversation?.turns[conversation.turns.length - 1];
  if (!last || last.ended !== null) return null;
  return [...last.steps].reverse().find((step) => step.kind === 'plan' && step.plan?.length) ?? null;
}

/** The step an approval is about, where the window has it. */
export function askedStep(conversation: Pick<Conversation, 'turns'> | null | undefined, ask: Ask | null | undefined): Step | null {
  if (!conversation || !ask || ask.step === null) return null;
  return conversation.turns.find((turn) => turn.turn === ask.turn)?.steps.find((step) => step.step === ask.step) ?? null;
}

/** The text of what the agent said in a turn, for copying. */
export const replyText = (turn: Pick<Turn, 'steps'>): string =>
  turn.steps.filter((step) => step.kind === 'said' && step.text).map((step) => step.text).join('\n\n');

/**
 * A tool call's input that is JSON holding one piece of text (a plan to approve, a message), as that text: it reads
 * as Markdown, not as an escaped string. Null for any other input.
 */
export function inputText(input: string | null | undefined): string | null {
  if (!input || !input.trimStart().startsWith('{')) return null;
  let value: unknown;
  try {
    value = JSON.parse(input);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const texts = Object.values(value).filter((each): each is string => typeof each === 'string' && each.includes('\n'));
  return texts.length === 1 && Object.keys(value).length <= 2 ? texts[0] : null;
}

/** Output that is one fenced code block, as what is inside the fence: an adapter's ```console … ``` is not part of it. */
export function unfenced(text: string): string {
  const match = /^\s*(`{3,}|~{3,})[^\n`]*\n([\s\S]*?)\n?\1\s*$/.exec(text);
  return match && !match[2].includes(match[1]) ? match[2] : text;
}
