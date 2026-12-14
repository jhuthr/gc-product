// A window's link to its sandbox through the preview proxy: the hand-off, the connection, and coming back
// after a drop. One state machine for every window; nothing here knows React (tests/link.test.ts).
//
// The page hands the viewer over with their own token (`POST <origin>/__gc/session`) and gets a ticket good
// once, for half a minute. A terminal or a browser window carries it in its WebSocket's subprotocols. An
// editor or a preview loads `<origin>/__gc/enter?ticket=`, which sets the host's session cookie and goes on.
//
// Two kinds of hand-off. A person's (they pressed Start in the window, or opened it on a sandbox that should
// be running) starts the sandbox if need be and counts as a use. A window carrying on by itself (its socket
// dropped, its session is about to end) says `renew`: it starts nothing and is not a use of the sandbox, so
// an open tab never keeps a sandbox on or brings it back.

export type LinkPhase =
  | 'opening'       // a person's hand-off and the first connection
  | 'live'
  | 'reconnecting'  // it dropped, or the machine is not answering yet, and it is coming back by itself
  | 'waiting'       // a preview whose port nothing listens on yet; the proxy's page tries again by itself
  | 'stopped'       // the sandbox is stopped: a person starts it
  | 'gone'
  | 'refused'       // this viewer may not open it
  | 'signin'        // the viewer's own session ended
  | 'ended'         // a terminal whose shell exited
  | 'missing'       // the machine has nothing that serves this window: an image older than the window
  | 'blocked';      // the browser keeps no cookie for a framed window

export interface LinkState { phase: LinkPhase; message?: string }

export interface LinkIO {
  fetch: typeof fetch;
  /** The viewer's token now. */
  token: () => string | null;
  /** Tells the listener whenever the token may have changed; returns how to stop. */
  onToken: (listener: () => void) => () => void;
  /** Whether the sandbox should be running, as its entity says now. */
  wanted: () => boolean;
  setTimeout: (run: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
}

export const browserIO = (io: Pick<LinkIO, 'token' | 'onToken' | 'wanted'>): LinkIO => ({
  ...io,
  fetch: (...args) => fetch(...args),
  setTimeout: (run, ms) => window.setTimeout(run, ms),
  clearTimeout: (handle) => window.clearTimeout(handle as number),
  now: () => Date.now(),
});

// --- the hand-off ------------------------------------------------------------

export type HandOff =
  | { kind: 'ticket'; ticket: string; sessionSeconds: number }
  | { kind: 'signin' }
  | { kind: 'stopped'; message: string }
  | { kind: 'refused'; message: string }
  | { kind: 'retry' };

/** What the proxy's answer to a hand-off means for the window. */
export function readHandOff(status: number, body: unknown): HandOff {
  const given = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const message = typeof given.error === 'string' ? given.error : '';
  if (status === 200 && typeof given.ticket === 'string') {
    return { kind: 'ticket', ticket: given.ticket, sessionSeconds: Number(given.session_seconds) || 3600 };
  }
  if (status === 401) return { kind: 'signin' };
  // Stopped (a window carrying on never starts it), gone, or stopped again while it was starting.
  if (status === 409) return { kind: 'stopped', message };
  if (status === 400 || status === 403 || status === 404) {
    return { kind: 'refused', message: message || 'You can’t open this window.' };
  }
  return { kind: 'retry' };
}

export async function handOff(io: Pick<LinkIO, 'fetch' | 'token'>, origin: string, renew: boolean): Promise<HandOff> {
  const token = io.token();
  if (!token) return { kind: 'signin' };
  try {
    const response = await io.fetch(`${origin}/__gc/session`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(renew ? { renew: true } : {}),
      // The proxy is another site: it gets the token it is handed and nothing else of this page's.
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    return readHandOff(response.status, await response.json().catch(() => null));
  } catch {
    return { kind: 'retry' };
  }
}

/**
 * Open one of a sandbox's addresses in a new tab as the person signed in here. The app's sign-in is each tab's
 * own, so the plain link would stop the new tab at "Sign in"; the tab is handed a ticket instead. It is opened at
 * once, in the click, so it is not taken for a pop-up, and follows the plain link (the enter page, which starts
 * the sandbox or says why not) when the hand-off does not give a ticket.
 */
export async function openInNewTab(
  io: Pick<LinkIO, 'fetch' | 'token'>, address: string,
  open: (url: string) => Window | null = (url) => window.open(url, '_blank'),
): Promise<void> {
  const tab = open('about:blank');
  if (!tab) return;
  // It is opened without `noopener` only so it can be sent on; it gets no hold on this page.
  tab.opener = null;
  const { origin, pathname, search, hash } = new URL(address);
  const outcome = await handOff(io, origin, false);
  tab.location.replace(outcome.kind === 'ticket'
    ? `${origin}/__gc/enter?ticket=${encodeURIComponent(outcome.ticket)}&next=${encodeURIComponent(`${pathname}${search}${hash}`)}`
    : address);
}

/** How long before the next try: half a second, doubling, ten seconds at most. */
export const backoff = (attempt: number): number => Math.min(10_000, 500 * 2 ** Math.min(attempt, 10));

/** How long a refused token is waited on to be renewed before the person is asked to sign in. */
export const TOKEN_WAIT = 15_000;

// --- what every window shares ------------------------------------------------

export abstract class Link {
  protected state: LinkState = { phase: 'opening' };
  protected attempt = 0;
  protected disposed = false;
  /** Bumped by every new hand-off, so an answer that comes back late is dropped. */
  protected generation = 0;
  private timer: unknown = null;
  private stopTokenWait: (() => void) | null = null;
  private waitedForToken = false;
  private readonly listeners = new Set<() => void>();

  constructor(protected readonly origin: string, protected readonly io: LinkIO) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getState = (): LinkState => this.state;

  /** A person opens the window, or presses Start or Try again: this starts a stopped sandbox. */
  open(): void {
    if (this.disposed) return;
    this.attempt = 0;
    this.waitedForToken = false;
    this.set({ phase: 'opening' });
    this.connect(false);
  }

  /**
   * The window appears on the page. It connects where the sandbox should be running. A stopped sandbox
   * waits for a person: a page that only loads again, with windows on it, starts nothing.
   */
  attach(): void {
    if (this.io.wanted()) this.open();
    else this.halt();
  }

  /**
   * The sandbox's entity says something else is wanted of it. Stopped under an open window, the window
   * stops trying; started again by anyone, a window that found it stopped comes back.
   */
  wantedChanged(): void {
    const phase = this.state.phase;
    if (this.io.wanted()) {
      if (phase === 'stopped') this.comeBack(true);
    } else if (phase === 'live' || phase === 'reconnecting' || phase === 'waiting' || phase === 'missing') {
      this.halt();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.cancel();
    this.listeners.clear();
  }

  protected abstract entered(ticket: string, sessionSeconds: number): void;

  protected set(state: LinkState): void {
    if (this.disposed) return;
    if (state.phase === this.state.phase && state.message === this.state.message) return;
    this.state = state;
    this.notify();
  }

  protected notify(): void {
    this.listeners.forEach((listener) => listener());
  }

  protected cancel(): void {
    if (this.timer !== null) this.io.clearTimeout(this.timer);
    this.timer = null;
    this.stopTokenWait?.();
    this.stopTokenWait = null;
  }

  protected later(run: () => void, ms: number): void {
    if (this.timer !== null) this.io.clearTimeout(this.timer);
    this.timer = this.io.setTimeout(() => { this.timer = null; if (!this.disposed) run(); }, ms);
  }

  protected connect(renew: boolean): void {
    this.cancel();
    const generation = ++this.generation;
    void handOff(this.io, this.origin, renew).then((outcome) => {
      if (this.disposed || generation !== this.generation) return;
      if (outcome.kind === 'ticket') {
        this.waitedForToken = false;
        this.entered(outcome.ticket, outcome.sessionSeconds);
      } else if (outcome.kind === 'signin') {
        this.waitForToken(renew);
      } else if (outcome.kind === 'stopped') {
        this.set({ phase: 'stopped', message: outcome.message || undefined });
      } else if (outcome.kind === 'refused') {
        this.set({ phase: 'refused', message: outcome.message });
      } else {
        this.later(() => this.connect(renew), backoff(this.attempt++));
      }
    });
  }

  /** Come back by itself: at once, or after the wait its tries so far have earned. Never starts the sandbox. */
  protected comeBack(now: boolean): void {
    if (this.disposed) return;
    if (this.state.phase !== 'opening') this.set({ phase: 'reconnecting' });
    if (now) this.connect(true);
    else this.later(() => this.connect(true), backoff(this.attempt++));
  }

  /** The proxy found no machine and a saved one. Starting, if someone wants it running; else stopped. */
  protected absent(): void {
    if (this.io.wanted()) this.comeBack(false);
    else this.halt();
  }

  /** Stopped: nothing more is tried until a person starts it, here or anywhere. */
  protected halt(): void {
    this.generation += 1;
    this.cancel();
    this.set({ phase: 'stopped' });
  }

  /** The proxy refused the token: it is renewed for the page about now. Wait for that once, then ask the person. */
  private waitForToken(renew: boolean): void {
    if (this.waitedForToken) {
      this.set({ phase: 'signin' });
      return;
    }
    this.waitedForToken = true;
    const refused = this.io.token();
    this.later(() => { this.stopTokenWait?.(); this.stopTokenWait = null; this.set({ phase: 'signin' }); }, TOKEN_WAIT);
    this.stopTokenWait = this.io.onToken(() => {
      const token = this.io.token();
      if (token && token !== refused) this.connect(renew);
    });
  }
}

// --- a terminal or a browser window: one WebSocket ---------------------------

export const CLOSE = { ticket: 4401, missing: 4404, stopped: 4409, gone: 4410, unreachable: 4502, behind: 1013, done: 1000 } as const;

/**
 * How many handshakes in a row the machine refuses before the window says nothing in it serves the window. The
 * proxy accepts a socket to say the sandbox is stopped, gone or not answering, so a handshake that is refused
 * outright is the machine's own router turning it away: its image has no such daemon, or the daemon is not up yet.
 */
export const MISSING_AFTER = 2;

export interface SocketOptions {
  kind: 'terminal' | 'browser' | 'agents';
  /** The socket's query string, read at each connect: `s=1`, and for a browser the page and density. */
  query: () => string;
  /** Called with each new socket before it opens, for the view to listen on. */
  onSocket: (socket: WebSocket) => void;
  WebSocket?: typeof WebSocket;
}

const KNOWN_CLOSES: ReadonlySet<number> = new Set(Object.values(CLOSE));

/** A socket open at least this long was a working one: the next drop starts the waits over. */
export const STEADY = 5_000;

export class SocketLink extends Link {
  private socket: WebSocket | null = null;
  private refusedTickets = 0;
  private refusedHandshakes = 0;
  private openedAt = 0;

  constructor(origin: string, io: LinkIO, private readonly options: SocketOptions) {
    super(origin, io);
  }

  /** Whether a message can be sent now. */
  get connected(): boolean {
    return this.socket !== null && this.socket.readyState === 1;
  }

  send(data: string | ArrayBufferLike | ArrayBufferView): void {
    if (this.connected) this.socket!.send(data as never);
  }

  override open(): void {
    this.drop();
    super.open();
  }

  override dispose(): void {
    super.dispose();
    this.drop();
  }

  protected entered(ticket: string): void {
    const Socket = this.options.WebSocket ?? WebSocket;
    const query = this.options.query();
    const socket = new Socket(`${this.origin.replace(/^http/, 'ws')}/${query ? `?${query}` : ''}`, ['gc', `gc.ticket.${ticket}`]);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.options.onSocket(socket);
    socket.addEventListener('open', () => {
      if (this.socket !== socket) return;
      this.openedAt = this.io.now();
      this.refusedTickets = 0;
      this.refusedHandshakes = 0;
      this.set({ phase: 'live' });
    });
    socket.addEventListener('close', (event) => {
      if (this.socket !== socket) return;
      this.socket = null;
      const opened = this.openedAt > 0;
      const steady = opened && this.io.now() - this.openedAt >= STEADY;
      this.openedAt = 0;
      if (steady) this.attempt = 0;
      this.closed((event as CloseEvent).code, steady, opened);
    });
  }

  protected override halt(): void {
    this.drop();
    super.halt();
  }

  private closed(code: number, steady: boolean, opened: boolean): void {
    if (code === CLOSE.gone) this.set({ phase: 'gone' });
    else if (code === CLOSE.stopped) this.absent();
    // The proxy said so itself, or the machine keeps refusing the handshake (a browser gives that no code).
    else if (code === CLOSE.missing) this.missing();
    else if (this.options.kind === 'agents' && !opened && !KNOWN_CLOSES.has(code) && ++this.refusedHandshakes >= MISSING_AFTER) this.missing();
    else if (code === CLOSE.done && this.options.kind === 'terminal') this.set({ phase: 'ended' });
    // A ticket used or timed out before the socket opened: ask for another at once, then slower.
    else if (code === CLOSE.ticket) this.comeBack(this.refusedTickets++ < 2);
    // Too far behind to catch up, or the browser's page was closed: the next connection starts fresh,
    // at once when this one had worked for a while.
    else if (code === CLOSE.behind || code === CLOSE.done) this.comeBack(steady);
    else this.comeBack(false);
  }

  /**
   * Nothing in the machine serves this window. It says so and goes on asking, slowly and without starting
   * anything: a daemon that was only late to come up after a start is found on the next try.
   */
  private missing(): void {
    if (this.disposed) return;
    this.set({ phase: 'missing' });
    this.later(() => this.connect(true), backoff(Math.max(this.attempt++, 3)));
  }

  private drop(): void {
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState <= 1) socket.close(1000);
  }
}

// --- an editor or a preview: a frame with a session cookie -------------------

export interface FrameState extends LinkState {
  /** What the frame shows. A new `serial` is a new page load. */
  src: string | null;
  serial: number;
  /** A hidden frame that only renews the session cookie. */
  renewSrc: string | null;
}

/** A page the proxy serves itself tells the page that frames it what it is. */
export type ProxyPage = 'expired' | 'stopped' | 'gone' | 'unreachable' | 'not_listening';
export const PROXY_PAGES: readonly ProxyPage[] = ['expired', 'stopped', 'gone', 'unreachable', 'not_listening'];

/** A session renewed after this much of its life, well before the proxy would turn the frame away. */
export const RENEW_AT = 0.75;
/** A frame turned away within this long of going in never had its cookie kept. */
export const BLOCKED_WITHIN = 5_000;
/** A page load is the sandbox's own page unless the proxy's page says otherwise within this long. */
export const SETTLE = 300;

export class FrameLink extends Link {
  private frame: FrameState = { phase: 'opening', src: null, serial: 0, renewSrc: null };
  private path: string;
  private renewing = false;
  private enteredAt = 0;
  private toldAt = -Infinity;
  private turnedAway = 0;
  private renewTimer: unknown = null;
  private settleTimer: unknown = null;

  constructor(origin: string, io: LinkIO, path = '/') {
    super(origin, io);
    this.path = path;
  }

  getFrame = (): FrameState => this.frame;

  /** Show another path of the same host, or the same one again. */
  go(path: string): void {
    this.path = path;
    this.show(`${this.origin}${path}`);
  }

  /** The frame finished loading a page. */
  loaded(): void {
    // The proxy's own pages say what they are as they load; anything else is the sandbox's.
    if (this.io.now() - this.toldAt < 1_000) return;
    this.clearSettle();
    this.settleTimer = this.io.setTimeout(() => {
      this.settleTimer = null;
      const phase = this.state.phase;
      if (phase === 'opening' || phase === 'reconnecting' || phase === 'waiting') {
        this.attempt = 0;
        this.turnedAway = 0;
        this.set({ phase: 'live' });
      }
    }, SETTLE);
  }

  /** A page of the proxy's own, shown in the frame, said what it is. */
  told(page: ProxyPage): void {
    if (this.disposed) return;
    this.toldAt = this.io.now();
    this.clearSettle();
    if (page === 'gone') this.set({ phase: 'gone' });
    else if (page === 'stopped') this.absent();
    else if (page === 'not_listening') this.set({ phase: 'waiting' });
    else if (page === 'unreachable') { if (this.state.phase !== 'opening') this.set({ phase: 'reconnecting' }); }
    else if (this.io.now() - this.enteredAt < BLOCKED_WITHIN && ++this.turnedAway >= 2) this.set({ phase: 'blocked' });
    else this.comeBack(true);
  }

  override open(): void {
    this.turnedAway = 0;
    this.renewing = false;
    super.open();
  }

  override dispose(): void {
    super.dispose();
    this.clearSettle();
    if (this.renewTimer !== null) this.io.clearTimeout(this.renewTimer);
  }

  protected override set(state: LinkState): void {
    if (this.disposed) return;
    if (state.phase === this.frame.phase && state.message === this.frame.message) return;
    this.state = state;
    this.frame = { ...this.frame, phase: state.phase, message: state.message };
    this.notify();
  }

  protected entered(ticket: string, sessionSeconds: number): void {
    const enter = (next: string) =>
      `${this.origin}/__gc/enter?ticket=${encodeURIComponent(ticket)}&next=${encodeURIComponent(next)}`;
    // A renewal only refreshes the cookie, in a frame nobody sees; the page being used is left alone.
    const renewal = this.renewing && this.state.phase === 'live';
    this.renewing = false;
    if (renewal) {
      this.frame = { ...this.frame, renewSrc: enter('/__gc/ok') };
      this.notify();
    } else {
      this.enteredAt = this.io.now();
      this.show(enter(this.path));
    }
    if (this.renewTimer !== null) this.io.clearTimeout(this.renewTimer);
    this.renewTimer = this.io.setTimeout(() => { this.renewTimer = null; this.renew(); }, sessionSeconds * 1000 * RENEW_AT);
  }

  private show(src: string): void {
    this.frame = { ...this.frame, src, serial: this.frame.serial + 1 };
    this.notify();
  }

  /** Keep a live frame's session going. A window that is not live has nothing to keep. */
  private renew(): void {
    if (this.disposed || this.state.phase !== 'live') return;
    this.renewing = true;
    this.connect(true);
  }

  private clearSettle(): void {
    if (this.settleTimer !== null) this.io.clearTimeout(this.settleTimer);
    this.settleTimer = null;
  }
}

/** What a message from the frame says, when it is one of the proxy's own pages on the window's own origin. */
export function proxyPageOf(event: Pick<MessageEvent, 'origin' | 'data'>, origin: string): ProxyPage | null {
  if (event.origin !== origin) return null;
  const data = event.data as { source?: unknown; state?: unknown } | null;
  if (!data || typeof data !== 'object' || data.source !== 'gc-sandbox') return null;
  return PROXY_PAGES.includes(data.state as ProxyPage) ? (data.state as ProxyPage) : null;
}
