// Whether a running sandbox's windows can be shown yet: its machine's terminal, browser and editor answering.
// A machine the provider says is running may still be booting, or restoring its processes. The sandbox's
// page asks the preview proxy (`POST <origin>/__gc/ready`) until they answer, a little less often each time,
// and for a bounded while. Asking starts nothing and is no use of the sandbox. Nothing here knows React
// (tests/readiness.test.ts).
import type { LinkIO } from './link';

/** The daemons the page waits for, in the order it lists them. */
export const DAEMONS = ['terminal', 'browser', 'editor'] as const;
export type Daemon = (typeof DAEMONS)[number];

export type ReadyPhase =
  | 'checking'  // asking, and waiting between asks
  | 'ready'     // its windows can be shown
  | 'stalled';  // it did not answer within READY_WITHIN: a person tries again

export interface ReadyState { phase: ReadyPhase; daemons: Partial<Record<Daemon, boolean>> }

/** How long a running sandbox is waited on before the page says it is not answering. */
export const READY_WITHIN = 90_000;

/** How long before the next ask: a quarter second, doubling, three seconds at most. */
export const readyBackoff = (attempt: number): number => Math.min(3_000, 250 * 2 ** Math.min(attempt, 6));

export type ReadyAnswer =
  | { kind: 'ready'; daemons: ReadyState['daemons'] }
  | { kind: 'not-yet'; daemons: ReadyState['daemons'] }
  /** This viewer cannot be told: the windows say why themselves. */
  | { kind: 'refused' };

/** What the proxy's answer means. Anything it did not plainly say is asked again. */
export function readAnswer(status: number, body: unknown): ReadyAnswer {
  if (status === 403 || status === 404) return { kind: 'refused' };
  const given = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const said = (given.daemons && typeof given.daemons === 'object' ? given.daemons : {}) as Record<string, unknown>;
  const daemons: ReadyState['daemons'] = {};
  for (const each of DAEMONS) if (typeof said[each] === 'boolean') daemons[each] = said[each] as boolean;
  return status === 200 && given.state === 'ready' ? { kind: 'ready', daemons } : { kind: 'not-yet', daemons };
}

export type ReadyIO = Pick<LinkIO, 'fetch' | 'token' | 'setTimeout' | 'clearTimeout' | 'now'>;

async function ask(io: ReadyIO, origin: string): Promise<ReadyAnswer> {
  const token = io.token();
  if (!token) return { kind: 'not-yet', daemons: {} };
  try {
    const response = await io.fetch(`${origin}/__gc/ready`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
    });
    return readAnswer(response.status, await response.json().catch(() => null));
  } catch {
    return { kind: 'not-yet', daemons: {} };
  }
}

/** One wait for a sandbox's windows: `start()` asks until they answer, it stalls, or it is disposed. */
export class ReadyCheck {
  private state: ReadyState = { phase: 'checking', daemons: {} };
  private attempt = 0;
  private since = 0;
  private timer: unknown = null;
  private generation = 0;
  private disposed = false;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly origin: string, private readonly io: ReadyIO) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getState = (): ReadyState => this.state;

  /** Ask now, and keep asking; again from the start when it stalled. */
  start(): void {
    if (this.disposed) return;
    this.cancel();
    this.attempt = 0;
    this.since = this.io.now();
    this.set({ phase: 'checking', daemons: this.state.daemons });
    this.ask();
  }

  dispose(): void {
    this.disposed = true;
    this.generation += 1;
    this.cancel();
    this.listeners.clear();
  }

  private ask(): void {
    const generation = ++this.generation;
    void ask(this.io, this.origin).then((answer) => {
      if (this.disposed || generation !== this.generation) return;
      if (answer.kind === 'refused') {
        this.set({ phase: 'ready', daemons: {} });
      } else if (answer.kind === 'ready') {
        this.set({ phase: 'ready', daemons: answer.daemons });
      } else if (this.io.now() - this.since >= READY_WITHIN) {
        this.set({ phase: 'stalled', daemons: answer.daemons });
      } else {
        this.set({ phase: 'checking', daemons: answer.daemons });
        this.timer = this.io.setTimeout(() => { this.timer = null; if (!this.disposed) this.ask(); }, readyBackoff(this.attempt++));
      }
    });
  }

  private cancel(): void {
    if (this.timer !== null) this.io.clearTimeout(this.timer);
    this.timer = null;
  }

  private set(state: ReadyState): void {
    if (this.disposed) return;
    const same = state.phase === this.state.phase
      && DAEMONS.every((each) => state.daemons[each] === this.state.daemons[each]);
    if (same) return;
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }
}
