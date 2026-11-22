import { memo, useEffect, useRef, useState } from 'react';
import { useEntity } from '@graphcore/react-kernel';

import { addressOn, placeOf, webUrlOf } from './addresses';
import { FrameChannel, HOST_COMMANDS, PROTOCOL } from './bridge';
import { WorkspaceStrategies } from './generated/strategies';
import { useShell, type WindowEntity } from './shared';
import { expiryOf, useTokens, type Token } from './tokens';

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
export const WindowFrame = memo(function WindowFrame({ windowId, workspaceId }: { windowId: string; workspaceId: string | null }) {
  const win = useEntity(windowId) as WindowEntity | null;
  const { catalog, run } = useShell();
  const tokens = useTokens();
  const address = win?.address ?? null;
  const place = address ? placeOf(address) : null;
  const backendId = place?.backendId ?? null;

  const [frame, setFrame] = useState<Frame | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const iframe = useRef<HTMLIFrameElement>(null);
  const stored = useRef(address);
  stored.current = address;
  const reported = useRef<string | null>(null);
  const channel = useRef<FrameChannel | null>(null);
  const framedCommands = useRef<string[]>([]);

  useEffect(() => {
    if (!catalog || !backendId) return undefined;
    const target = placeOf(stored.current ?? '');
    const deployment = catalog.deployments.find((d) => d.backend_id === backendId);
    if (!target || !deployment) {
      setProblem('This window is on a deployment the workspace does not know.');
      return undefined;
    }
    if (!deployment.available) {
      setProblem(`${deployment.handle ?? 'This connection'} is not available: ${deployment.cause ?? 'unknown'}.`);
      return undefined;
    }
    const src = webUrlOf(target, catalog.deployments);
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
      return { protocol: PROTOCOL, commands: HOST_COMMANDS, token, expires_at: expires_at || expiryOf(token) };
    });
    bridge.handle('gc/token', () => tokenFor(true));
    bridge.handle('gc/open-window', async (params) => {
      if (typeof params?.address !== 'string' || !params.address.startsWith('/')) throw new Error('gc/open-window needs an address');
      if (!workspaceId) throw new Error('This window is not in a workspace');
      const opened = await run<{ window_id: string }>(
        WorkspaceStrategies.openWindow(workspaceId, { address: addressOn(frame.backendId, params.address) }),
      );
      return { window_id: opened.window_id };
    });
    bridge.handle('gc/notifications/navigated', (params) => {
      if (typeof params?.address !== 'string' || !params.address.startsWith('/')) return;
      const now = addressOn(frame.backendId, params.address);
      const title = typeof params.title === 'string' && params.title ? params.title : undefined;
      reported.current = now;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (now === stored.current) return;
        // A page the workspace does not frame (its own home, say) stays unrecorded.
        run(WorkspaceStrategies.navigateWindow(windowId, { address: now, title })).catch(() => undefined);
      }, NAVIGATED_DEBOUNCE_MS);
    });

    return () => {
      clearTimeout(timer);
      bridge.dispose();
      if (channel.current === bridge) channel.current = null;
    };
  }, [frame, tokens, run, windowId, workspaceId]);

  const previous = useRef(address);
  useEffect(() => {
    const before = previous.current;
    previous.current = address;
    if (!address || address === before || address === reported.current || !frame) return;
    const target = placeOf(address);
    if (!target || target.backendId !== frame.backendId) return;
    if (!framedCommands.current.includes('gc/navigate')) return;
    channel.current?.request('gc/navigate', { address: target.path }).catch(() => undefined);
  }, [address, frame]);

  if (!win) return null;
  if (problem) return <div className="flex h-full items-center justify-center p-6 text-center text-sm text-gray-500">{problem}</div>;
  if (!frame) return <div className="flex h-full items-center justify-center text-sm text-gray-400">Opening…</div>;
  return (
    <iframe
      key={`${frame.backendId}:${frame.src}`}
      ref={iframe}
      src={frame.src}
      title={win.title || win.address}
      className="h-full w-full border-0 bg-white"
    />
  );
});
