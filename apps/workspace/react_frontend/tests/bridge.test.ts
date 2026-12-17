import { afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeError, FrameChannel, SESSION_ENDED } from '../bridge';

const ORIGIN = 'https://app.test';

function frame() {
  const iframe = document.createElement('iframe');
  document.body.appendChild(iframe);
  const posted: Array<{ message: any; origin: string }> = [];
  const contentWindow = { postMessage: (message: any, origin: string) => posted.push({ message, origin }) };
  Object.defineProperty(iframe, 'contentWindow', { value: contentWindow });
  return { iframe, contentWindow, posted };
}

function deliver(data: unknown, origin: string, source: unknown) {
  const event = new Event('message');
  Object.assign(event, { data, origin, source });
  window.dispatchEvent(event);
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the host side of the bridge', () => {
  let channel: FrameChannel | null = null;
  afterEach(() => channel?.dispose());

  it('answers its own frame at the frame’s origin', async () => {
    const { iframe, contentWindow, posted } = frame();
    channel = new FrameChannel(iframe, ORIGIN);
    channel.handle('gc/token', () => ({ token: 't', expires_at: 1 }));

    deliver({ jsonrpc: '2.0', id: 7, method: 'gc/token' }, ORIGIN, contentWindow);
    await flush();

    expect(posted).toEqual([{ message: { jsonrpc: '2.0', id: 7, result: { token: 't', expires_at: 1 } }, origin: ORIGIN }]);
  });

  it('ignores another origin, and a window it did not create', async () => {
    const { iframe, contentWindow, posted } = frame();
    channel = new FrameChannel(iframe, ORIGIN);
    const handler = vi.fn(() => ({}));
    channel.handle('gc/open', handler);

    deliver({ jsonrpc: '2.0', id: 1, method: 'gc/open', params: { address: '/x' } }, 'https://evil.test', contentWindow);
    deliver({ jsonrpc: '2.0', id: 2, method: 'gc/open', params: { address: '/x' } }, ORIGIN, window);
    await flush();

    expect(handler).not.toHaveBeenCalled();
    expect(posted).toEqual([]);
  });

  it('answers an unknown method with method-not-found, and a failure with its message', async () => {
    const { iframe, contentWindow, posted } = frame();
    channel = new FrameChannel(iframe, ORIGIN);
    channel.handle('gc/open', () => { throw new Error('This window is not in a workspace'); });

    deliver({ jsonrpc: '2.0', id: 1, method: 'gc/unknown' }, ORIGIN, contentWindow);
    deliver({ jsonrpc: '2.0', id: 2, method: 'gc/open', params: {} }, ORIGIN, contentWindow);
    await flush();

    expect(posted.map((p) => p.message.error)).toEqual([
      { code: -32601, message: 'Method not found: gc/unknown' },
      { code: -32603, message: 'This window is not in a workspace' },
    ]);
  });

  it('sends a request and takes the frame’s answer', async () => {
    const { iframe, contentWindow, posted } = frame();
    channel = new FrameChannel(iframe, ORIGIN);

    const answer = channel.request('gc/navigate', { address: '/notes' });
    const { id } = posted[0].message;
    deliver({ jsonrpc: '2.0', id, result: {} }, ORIGIN, contentWindow);

    await expect(answer).resolves.toEqual({});
    expect(posted[0]).toEqual({ message: { jsonrpc: '2.0', id, method: 'gc/navigate', params: { address: '/notes' } }, origin: ORIGIN });
  });

  it('sends a notification to its frame at the frame’s origin, with no id', () => {
    const { iframe, posted } = frame();
    channel = new FrameChannel(iframe, ORIGIN);

    channel.notify('gc/notifications/settings', { agent_mirror: true });

    expect(posted).toEqual([{ message: { jsonrpc: '2.0', method: 'gc/notifications/settings', params: { agent_mirror: true } }, origin: ORIGIN }]);
  });

  it('answers a failure that carries a code with that code', async () => {
    const { iframe, contentWindow, posted } = frame();
    channel = new FrameChannel(iframe, ORIGIN);
    channel.handle('gc/token', () => { throw new BridgeError(SESSION_ENDED, 'Your session ended.'); });

    deliver({ jsonrpc: '2.0', id: 3, method: 'gc/token' }, ORIGIN, contentWindow);
    await flush();

    expect(posted).toEqual([{ message: { jsonrpc: '2.0', id: 3, error: { code: -32001, message: 'Your session ended.' } }, origin: ORIGIN }]);
  });
});
