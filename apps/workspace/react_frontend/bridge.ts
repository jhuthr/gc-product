/**
 * The host side of the bridge: JSON-RPC 2.0 over `postMessage` with one frame
 * this page created, heard only from that frame at the origin its address resolves to.
 */

export const PROTOCOL = 1;
export const HOST_COMMANDS = ['gc/token', 'gc/open', 'gc/notifications/navigated', 'gc/notifications/key'];
/** Sent to a framed app that lists it, with the whole of `HostSettings`, whenever one changes. */
export const SETTINGS_NOTIFICATION = 'gc/notifications/settings';

/** The workspace's settings every window follows; `settings` in the answer to `gc/initialize`. */
export interface HostSettings {
  agent_mirror: boolean;
  chat: { parts: { context: boolean } };
  /** `none`: the window's title bar is the page's chrome, so the framed app leaves out its own. */
  chrome: 'none' | 'own';
  /** Where the app's own Home leads under `chrome: 'own'`; a path on the app's deployment. */
  home?: { address: string; label?: string } | null;
}

const METHOD_NOT_FOUND = -32601;
const INTERNAL_ERROR = -32603;
/** The kernel's `SESSION_ENDED`: `gc/token` refused because the person's session is over. */
export const SESSION_ENDED = -32001;

/** An error a handler throws to answer with this code instead of an internal error. */
export class BridgeError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

interface RpcMessage {
  jsonrpc: '2.0';
  id?: number | string;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

type Handler = (params: any) => unknown | Promise<unknown>;

export class FrameChannel {
  private nextId = 1;
  private readonly pending = new Map<number | string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private readonly handlers = new Map<string, Handler>();
  private readonly listener = (event: MessageEvent) => void this.receive(event);

  constructor(private readonly frame: HTMLIFrameElement, readonly origin: string) {
    window.addEventListener('message', this.listener);
  }

  handle(method: string, handler: Handler): void {
    this.handlers.set(method, handler);
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs = 10_000): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value as T); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      this.post({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.post({ jsonrpc: '2.0', method, params });
  }

  dispose(): void {
    window.removeEventListener('message', this.listener);
    this.pending.forEach(({ reject }) => reject(new Error('The window closed')));
    this.pending.clear();
  }

  private post(message: RpcMessage): void {
    this.frame.contentWindow?.postMessage(message, this.origin);
  }

  private async receive(event: MessageEvent): Promise<void> {
    const data = event.data as RpcMessage;
    if (event.source !== this.frame.contentWindow || event.origin !== this.origin) return;
    if (typeof data !== 'object' || data === null || data.jsonrpc !== '2.0') return;
    if (data.method === undefined) {
      const waiting = data.id === undefined ? undefined : this.pending.get(data.id);
      if (!waiting) return;
      this.pending.delete(data.id as number | string);
      if (data.error) waiting.reject(new Error(data.error.message));
      else waiting.resolve(data.result);
      return;
    }
    const handler = this.handlers.get(data.method);
    if (data.id === undefined) {
      try {
        await handler?.(data.params);
      } catch {
        // A notification has no one to answer.
      }
      return;
    }
    if (!handler) {
      this.post({ jsonrpc: '2.0', id: data.id, error: { code: METHOD_NOT_FOUND, message: `Method not found: ${data.method}` } });
      return;
    }
    try {
      this.post({ jsonrpc: '2.0', id: data.id, result: (await handler(data.params)) ?? {} });
    } catch (error) {
      const code = error instanceof BridgeError ? error.code : INTERNAL_ERROR;
      this.post({ jsonrpc: '2.0', id: data.id, error: { code, message: error instanceof Error ? error.message : String(error) } });
    }
  }
}
