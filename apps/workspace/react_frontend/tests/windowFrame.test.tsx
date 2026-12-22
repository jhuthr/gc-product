import { act, render } from '@testing-library/react';
import { useSyncExternalStore } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const WINDOW = 'gc://home000001/window000001';
const WORKSPACE = 'gc://home000001/workspace001';

const state = vi.hoisted(() => ({
  subscribe: null as unknown as (listener: () => void) => () => void,
  window: null as any,
  workspace: null as any,
  listeners: new Set<() => void>(),
  channel: null as null | {
    handlers: Map<string, (params: any) => any>;
    requests: Array<{ method: string; params: any }>;
    notifications: Array<{ method: string; params: any }>;
  },
  runs: [] as Array<{ request: any; settle: () => void }>,
}));

const setAgentMirror = (agent_mirror: boolean) => {
  state.workspace = { ...state.workspace, agent_mirror };
  state.listeners.forEach((listener) => listener());
};

const setPath = (path: string) => {
  state.window = { ...state.window, path };
  state.listeners.forEach((listener) => listener());
};

vi.mock('@graphcore/react-kernel', () => ({
  entityIdFromPath: () => null,
  useEntity: (id: string | null) => useSyncExternalStore(state.subscribe, () => (id === WORKSPACE ? state.workspace : state.window)),
}));

state.subscribe = (listener) => {
  state.listeners.add(listener);
  return () => { state.listeners.delete(listener); };
};

vi.mock('../bridge', () => ({
  PROTOCOL: 1,
  HOST_COMMANDS: [],
  SETTINGS_NOTIFICATION: 'gc/notifications/settings',
  FrameChannel: class {
    handlers = new Map<string, (params: any) => any>();
    requests: Array<{ method: string; params: any }> = [];
    notifications: Array<{ method: string; params: any }> = [];
    constructor() {
      state.channel = this;
    }
    handle(method: string, handler: (params: any) => any) {
      this.handlers.set(method, handler);
    }
    request(method: string, params: any) {
      this.requests.push({ method, params });
      return Promise.resolve({});
    }
    notify(method: string, params: any) {
      this.notifications.push({ method, params });
    }
    dispose() {}
  },
}));

// One object each, as the real providers give: a new one per render would reload the frame.
vi.mock('../shared', () => {
  const shell = {
    catalog: { deployments: [{ backend_id: 'home000001', web_url: 'http://gc.test', home: true, available: true }] },
    run: (request: any) => new Promise((resolve) => {
      state.runs.push({ request, settle: () => resolve({}) });
    }),
  };
  return { ASSISTANT_CHAT: { parts: { context: false } }, useShell: () => shell };
});

vi.mock('../tokens', () => {
  const tokens = { forWindow: () => Promise.resolve({ token: 't', expires_at: 0 }) };
  return { expiryOf: () => 0, useTokens: () => tokens };
});

import { WindowFrame } from '../WindowFrame';

/** The framed app moves to `address`, and the window records it once the page settles. */
const frameMovesTo = (address: string) => act(() => {
  state.channel!.handlers.get('gc/notifications/navigated')!({ address });
  vi.advanceTimersByTime(300);
});

const navigationsSent = () => state.channel!.requests.filter((r) => r.method === 'gc/navigate').map((r) => r.params.address);

describe('a window following its framed app', () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    state.window = { entity_id: WINDOW, backend_id: 'home000001', path: '/a', title: 'A' };
    state.workspace = { entity_id: WORKSPACE };
    state.runs = [];
    render(<WindowFrame windowId={WINDOW} workspaceId={WORKSPACE} />);
    await act(async () => {
      await state.channel!.handlers.get('gc/initialize')!({ commands: ['gc/navigate'] });
    });
  });

  afterEach(() => vi.useRealTimers());

  it('does not send the app back to a page it has left when the server records that page late', async () => {
    frameMovesTo('/b');
    frameMovesTo('/c');
    expect(state.runs.map((r) => r.request.param_config.address)).toEqual(['/c/home000001/b', '/c/home000001/c']);

    act(() => setPath('/b'));
    await act(async () => state.runs[0].settle());
    act(() => setPath('/c'));
    await act(async () => state.runs[1].settle());

    expect(navigationsSent()).toEqual([]);
  });

  it('takes the app to a page someone else recorded', async () => {
    frameMovesTo('/b');
    act(() => setPath('/b'));
    await act(async () => state.runs[0].settle());

    act(() => setPath('/d'));

    expect(navigationsSent()).toEqual(['/d']);
  });

  it('records the page a window moves to, never the title the page reports (WAY-198)', () => {
    act(() => {
      state.channel!.handlers.get('gc/notifications/navigated')!({ address: '/a', title: 'GraphCore dev shell' });
      vi.advanceTimersByTime(300);
    });
    expect(state.runs).toEqual([]);

    act(() => {
      state.channel!.handlers.get('gc/notifications/navigated')!({ address: '/b', title: 'GraphCore dev shell' });
      vi.advanceTimersByTime(300);
    });
    expect(state.runs.map((r) => r.request.param_config)).toEqual([{ address: '/c/home000001/b' }]);
  });
});

describe('a window passing on the workspace’s settings', () => {
  const CHAT = { parts: { context: false } };
  const mount = async (commands: string[] | undefined, workspace: any = { entity_id: WORKSPACE }) => {
    state.window = { entity_id: WINDOW, backend_id: 'home000001', path: '/a', title: 'A' };
    state.workspace = workspace;
    state.runs = [];
    render(<WindowFrame windowId={WINDOW} workspaceId={WORKSPACE} />);
    await act(async () => {});
    let answer: any;
    await act(async () => {
      answer = await state.channel!.handlers.get('gc/initialize')!(commands === undefined ? {} : { commands });
    });
    return answer;
  };
  const workspaceNotifications = () =>
    state.channel!.notifications.filter((n) => n.method === 'gc/notifications/settings').map((n) => n.params);

  it('answers the handshake with the mirror off for a workspace stored before the setting existed', async () => {
    const answer = await mount(['gc/navigate', 'gc/notifications/settings']);
    expect(answer).toMatchObject({ protocol: 1, token: 't', settings: { agent_mirror: false, chat: CHAT } });
  });

  it('tells the app the window’s title bar is its chrome, so the app leaves its own out', async () => {
    const answer = await mount(['gc/navigate', 'gc/notifications/settings']);
    expect(answer.settings).toEqual({ agent_mirror: false, chat: CHAT, chrome: 'none' });
    expect(answer.settings.home).toBeUndefined();
  });

  it('answers the handshake with the mirror on when the workspace has it on', async () => {
    const answer = await mount(['gc/notifications/settings'], { entity_id: WORKSPACE, agent_mirror: true });
    expect(answer.settings).toEqual({ agent_mirror: true, chat: CHAT, chrome: 'none' });
  });

  it('tells an app that listed the notification each time the setting changes', async () => {
    await mount(['gc/navigate', 'gc/notifications/settings'], { entity_id: WORKSPACE, agent_mirror: false });

    act(() => setAgentMirror(true));
    act(() => setAgentMirror(false));

    expect(workspaceNotifications()).toEqual([{ agent_mirror: true, chat: CHAT, chrome: 'none' }, { agent_mirror: false, chat: CHAT, chrome: 'none' }]);
  });

  it('sends an app that does not read the settings nothing, and still hosts it', async () => {
    const answer = await mount(['gc/navigate']);
    expect(answer).toMatchObject({ protocol: 1, token: 't' });

    act(() => setAgentMirror(true));

    expect(workspaceNotifications()).toEqual([]);
  });

  it('hosts an app that lists no commands at all', async () => {
    const answer = await mount(undefined);
    expect(answer.token).toBe('t');
    act(() => setAgentMirror(true));
    expect(workspaceNotifications()).toEqual([]);
  });
});
