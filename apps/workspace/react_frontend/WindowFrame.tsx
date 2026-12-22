import { memo, useEffect, useRef, useState } from 'react';
import { useEntity } from '@graphcore/react-kernel';

import { addressOn, webUrlOf } from './addresses';
import { FrameChannel, HOST_COMMANDS, PROTOCOL, SETTINGS_NOTIFICATION, type HostSettings } from './bridge';
import { HOST_KEYS } from './keyboard';
import { WorkspaceStrategies } from './generated/strategies';
import { ASSISTANT_CHAT, useShell, type WindowEntity, type WorkspaceEntity } from './shared';
import { useWindowTitle } from './titles';
import { expiryOf, useTokens, type Token } from './tokens';

/** What every window's app is told: the window's title bar is its chrome. */
const settingsOf = (agentMirror: boolean): HostSettings => ({ agent_mirror: agentMirror, chat: ASSISTANT_CHAT, chrome: 'none' });

/** How long a window's page must settle before the window records it. */
const NAVIGATED_DEBOUNCE_MS = 300;

interface Frame {
  backendId: string;
  home: boolean;
  src: string;
  /** A connection's token, fetched before the frame loads: the handshake waits half a second at most. */
  token: Token | null;
}

/**
 * A window's frame and its end of the bridge. The frame loads once per
 * deployment; after that the window's page changes by `gc/navigate`, so the
 * framed app keeps its state.
 */
export const WindowFrame = memo(function WindowFrame({ windowId, workspaceId, open, onLeader }: {
  windowId: string;
  workspaceId: string | null;
  /** Opens a window for the framed app and answers its id; the canvas places it. Without one, the workspace's own placement applies. */
  open?: (address: string) => Promise<string>;
  /** ⌃Space pressed inside the framed app. Without one, the app keeps the key. */
  onLeader?: () => void;
}) {
  const win = useEntity(windowId) as WindowEntity | null;
  const workspace = useEntity(workspaceId) as WorkspaceEntity | null;
  const agentMirror = workspace?.agent_mirror === true;
  const { catalog, run } = useShell();
  const tokens = useTokens();
  const backendId = win?.backend_id || null;
  const path = win?.path ?? null;
  const name = useWindowTitle(win);

  const [frame, setFrame] = useState<Frame | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const stored = useRef(path);
  stored.current = path;
  const reported = useRef<string | null>(null);
  // The window's own recordings not yet answered; the server's replies to the earlier ones are stale.
  const recording = useRef(0);
  const channel = useRef<FrameChannel | null>(null);
  const framedCommands = useRef<string[]>([]);
  const settings = useRef<HostSettings>(settingsOf(agentMirror));
  settings.current = settingsOf(agentMirror);

  useEffect(() => {
    if (!catalog || !backendId) return undefined;
    const deployment = catalog.deployments.find((d) => d.backend_id === backendId);
    if (!deployment) {
      setProblem('This window is on a deployment the workspace does not know.');
      return undefined;
    }
    if (!deployment.available) {
      setProblem(`${deployment.handle ?? 'This connection'} is not available: ${deployment.cause ?? 'unknown'}.`);
      return undefined;
    }
    const src = webUrlOf(backendId, stored.current ?? '/', catalog.deployments);
    if (!src) {
      setProblem(`${deployment.handle ?? 'This connection'} lists no web app.`);
      return undefined;
    }
    let live = true;
    setProblem(null);
    setFrame(null);
    reported.current = null;
    const show = (token: Token | null) => live && setFrame({ backendId, home: deployment.home, src, token });
    if (deployment.home) show(null);
    else tokens.forWindow(backendId, false).then(show, (error) => live && setProblem(error.message));
    return () => { live = false; };
  }, [catalog, backendId, tokens]);

  useEffect(() => {
    const element = iframe.current;
    if (!frame || !element) return undefined;
    const bridge = new FrameChannel(element, new URL(frame.src).origin);
    channel.current = bridge;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tokenFor = async (renewing: boolean) => {
      const held = frame.token;
      if (!renewing && held && held.expires_at - Date.now() / 1000 > 5) return held;
      return tokens.forWindow(frame.backendId, frame.home, renewing);
    };

    bridge.handle('gc/initialize', async (params) => {
      framedCommands.current = Array.isArray(params?.commands) ? params.commands : [];
      const { token, expires_at } = await tokenFor(false);
      return {
        protocol: PROTOCOL, commands: HOST_COMMANDS, keys: onLeader ? HOST_KEYS : [], token, expires_at: expires_at || expiryOf(token),
        settings: settings.current,
      };
    });
    bridge.handle('gc/notifications/key', (params) => {
      if (params?.code === HOST_KEYS[0].code && params?.ctrl === true) onLeader?.();
    });
    bridge.handle('gc/token', () => tokenFor(true));
    bridge.handle('gc/open', async (params) => {
      if (typeof params?.address !== 'string' || !params.address.startsWith('/')) throw new Error('gc/open needs an address');
      if (!workspaceId) throw new Error('This window is not in a workspace');
      const address = addressOn(frame.backendId, params.address);
      if (open) return { window_id: await open(address) };
      const opened = await run<{ window_id: string }>(WorkspaceStrategies.openWindow(workspaceId, { address }));
      return { window_id: opened.window_id };
    });
    bridge.handle('gc/notifications/navigated', (params) => {
      if (typeof params?.address !== 'string' || !params.address.startsWith('/')) return;
      const now: string = params.address;
      reported.current = now;
      if (timer === undefined) recording.current += 1;
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        // The page's own `title` is not recorded: it is read before the page has named itself, and an app
        // that never sets one reports the shell's placeholder. The window is named after what it shows.
        if (now === stored.current) {
          recording.current -= 1;
          return;
        }
        // A page the workspace does not frame (its own home, say) stays unrecorded.
        run(WorkspaceStrategies.navigateWindow(windowId, { address: addressOn(frame.backendId, now) }))
          .catch(() => undefined)
          .finally(() => { recording.current -= 1; });
      }, NAVIGATED_DEBOUNCE_MS);
    });

    return () => {
      if (timer !== undefined) recording.current -= 1;
      clearTimeout(timer);
      bridge.dispose();
      if (channel.current === bridge) channel.current = null;
    };
  }, [frame, tokens, run, windowId, workspaceId, open, onLeader]);

  useEffect(() => {
    if (!framedCommands.current.includes(SETTINGS_NOTIFICATION)) return;
    channel.current?.notify(SETTINGS_NOTIFICATION, settings.current);
  }, [agentMirror]);

  const previous = useRef(path);
  useEffect(() => {
    const before = previous.current;
    previous.current = path;
    if (!path || path === before || path === reported.current || !frame || backendId !== frame.backendId) return;
    if (recording.current > 0 || !framedCommands.current.includes('gc/navigate')) return;
    channel.current?.request('gc/navigate', { address: path }).catch(() => undefined);
  }, [path, backendId, frame]);

  if (!win) return null;
  if (problem) return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-muted">{problem}</div>;
  if (!frame) return <div className="flex h-full items-center justify-center text-sm text-muted">Opening…</div>;
  return (
    <iframe
      key={`${frame.backendId}:${frame.src}`}
      ref={iframe}
      src={frame.src}
      title={name}
      // An app in a window may put one of its parts on the whole screen (Tracks presents a tab).
      allow="fullscreen"
      className="h-full w-full border-0 bg-surface"
    />
  );
});
