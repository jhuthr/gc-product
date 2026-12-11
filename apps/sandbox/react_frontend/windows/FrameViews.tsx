// The two windows that are pages of the sandbox itself, shown in a frame: its editor (openvscode-server on
// /workspace) and a preview of a port an app in it listens on. The frame's host is the preview proxy's; the
// window signs the viewer in there and keeps the session going (windows/link.ts).
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { defineView, entityPath, useHost, type ViewProps } from '@graphcore/react-kernel';

import { useFrameLink, useFramePointerGuard, useOpenInNewTab, useSandbox, useTitle } from '../hooks';
import { nameOf, phaseOf, typedPath, windowOrigin, windowPath, type SandboxEntity } from '../model';
import { Button, CopyButton, ExternalIcon, IconButton, ReloadIcon, Spin, Stage } from '../ui';
import type { FrameLink, FrameState } from './link';
import { overlayOf } from './overlay';
import { Address, NewTabLink, WindowShell, unavailable } from './Shell';

const FALLBACK = <div className="flex h-full items-center justify-center text-muted"><Spin size={18} /></div>;
const TOOL = 'inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';

/** The frame itself, and beside it the one nobody sees that keeps its session going. */
function Frame({ title, link, frame, frameRef, page = false }: {
  title: string; link: FrameLink | null; frame: FrameState; frameRef: RefObject<HTMLIFrameElement | null>;
  /** A web page of the sandbox's own app: it gets the white page a browser gives one that sets no background. */
  page?: boolean;
}) {
  const guard = useFramePointerGuard();
  return (
    <>
      {frame.src && (
        <iframe key={frame.serial} ref={frameRef} title={title} src={frame.src} onLoad={() => link?.loaded()}
          allow="clipboard-read; clipboard-write; fullscreen" referrerPolicy="no-referrer"
          className={`h-full w-full border-0 ${page ? 'bg-white' : 'bg-surface'}`}
          style={{ pointerEvents: guard, colorScheme: page ? 'light' : undefined }} />
      )}
      {frame.renewSrc && (
        <iframe key={frame.renewSrc} title="" src={frame.renewSrc} referrerPolicy="no-referrer" hidden aria-hidden tabIndex={-1} />
      )}
    </>
  );
}

/** Whether the frame has shown the sandbox's own page, so a drop dims that and does not blank it. */
function useShown(frame: FrameState): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (frame.phase === 'live') setShown(true);
  }, [frame.phase]);
  return shown;
}

// --- editor ------------------------------------------------------------------

const WORKSPACE = '/?folder=/workspace';

function EditorWindow({ entityId }: ViewProps) {
  const sandbox = useSandbox(entityId);
  const origin = sandbox ? windowOrigin(sandbox, 'editor') : null;
  const instead = unavailable(sandbox, origin);
  if (instead || !sandbox || !origin) return <div className="sandbox-app h-full">{instead}</div>;
  return <EditorPane key={sandbox.entity_id} sandbox={sandbox} origin={origin} />;
}

/** The editor, in its own window or in the sandbox's page (`embedded`, which offers its own window instead of a tab). */
export function EditorPane({ sandbox, origin, embedded = false }: { sandbox: SandboxEntity; origin: string; embedded?: boolean }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { link, frame } = useFrameLink(sandbox, origin, WORKSPACE, frameRef);
  const inNewTab = useOpenInNewTab();
  const shown = useShown(frame);
  useTitle(embedded ? null : `Editor · ${nameOf(sandbox)}`);
  return (
    <WindowShell sandbox={sandbox} kind="editor" embedded={embedded}
      overlay={overlayOf({ phase: phaseOf(sandbox), link: frame, kind: 'editor', shown })}
      onAction={(action) => {
        if (action === 'start') link?.open();
        if (action === 'new-tab') inNewTab(`${origin}${WORKSPACE}`);
      }}
      tools={
        <>
          <IconButton label="Reload the editor" disabled={frame.phase !== 'live'} onClick={() => link?.go(WORKSPACE)}><ReloadIcon /></IconButton>
          {!embedded && (
            <NewTabLink href={`${origin}${WORKSPACE}`} label="Open the editor in a new tab" className={TOOL}>
              <ExternalIcon />
            </NewTabLink>
          )}
        </>
      }>
      <Frame title={`Editor of ${nameOf(sandbox)}`} link={link} frame={frame} frameRef={frameRef} />
    </WindowShell>
  );
}

export const EditorView = defineView('sandbox.editor', EditorWindow, { label: 'Editor', fallback: FALLBACK });

// --- preview -----------------------------------------------------------------

function PreviewWindow({ entityId }: ViewProps) {
  const sandbox = useSandbox(entityId);
  const [search] = useSearchParams();
  const { open } = useHost();
  const missing = unavailable(sandbox, 'any');
  if (missing || !sandbox) return <div className="sandbox-app h-full">{missing}</div>;

  const ports = sandbox.ports ?? [];
  const asked = search.get('port');
  const port = asked === null ? ports[0] ?? null : ports.find((declared) => String(declared) === asked) ?? null;
  const toSandbox = <Button onClick={() => void open(entityPath(sandbox.entity_id))}>Open the sandbox</Button>;
  if (port === null) {
    return (
      <div className="sandbox-app h-full">
        {asked === null ? (
          <Stage title="This sandbox has no preview ports" action={toSandbox}>
            A preview shows an app that listens on a port in the sandbox. Add the port in the sandbox’s settings.
          </Stage>
        ) : (
          <Stage title={`Port ${asked} isn’t a preview port of this sandbox`} action={toSandbox}>
            {ports.length ? `Its preview ports are ${ports.join(', ')}. ` : ''}Add this one in the sandbox’s settings to open it.
          </Stage>
        )}
      </div>
    );
  }
  const origin = windowOrigin(sandbox, 'preview', port);
  const instead = unavailable(sandbox, origin);
  if (instead || !origin) return <div className="sandbox-app h-full">{instead}</div>;
  return <PreviewPane key={`${sandbox.entity_id}:${port}`} sandbox={sandbox} port={port} origin={origin} />;
}

function PreviewPane({ sandbox, port, origin }: { sandbox: SandboxEntity; port: number; origin: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const navigate = useNavigate();
  // The last place a person sent the frame. Where the app's own links have taken it since is the app's to know.
  const [path, setPath] = useState('/');
  const { link, frame } = useFrameLink(sandbox, origin, '/', frameRef);
  const inNewTab = useOpenInNewTab();
  const shown = useShown(frame);
  const ports = sandbox.ports ?? [];
  const usable = frame.phase === 'live' || frame.phase === 'waiting';
  useTitle(`Port ${port} · ${nameOf(sandbox)}`);

  const go = (next: string) => {
    setPath(next);
    link?.go(next);
  };

  return (
    <WindowShell sandbox={sandbox} kind="preview"
      overlay={overlayOf({ phase: phaseOf(sandbox), link: frame, kind: 'preview', port, shown })}
      onAction={(action) => {
        if (action === 'start') link?.open();
        if (action === 'new-tab') inNewTab(`${origin}${path}`);
      }}
      bar={
        <>
          <IconButton label="Reload" disabled={!usable} onClick={() => go(path)}><ReloadIcon /></IconButton>
          {ports.length > 1 ? (
            <select aria-label="Port" value={port}
              onChange={(event) => navigate(windowPath(sandbox.entity_id, 'preview', { port: Number(event.target.value) }))}
              className="h-6.5 shrink-0 rounded-control border border-line bg-surface px-1.5 font-mono text-xs text-fg focus:border-accent focus:outline-none">
              {ports.map((declared) => <option key={declared} value={declared}>:{declared}</option>)}
            </select>
          ) : null}
          <Address label="Path" shown={path} disabled={!usable} prefix={ports.length > 1 ? undefined : `:${port}`}
            onGo={(text) => go(typedPath(text))} />
        </>
      }
      tools={
        <>
          <CopyButton text={`${origin}${path}`} label="Copy the link" />
          <NewTabLink href={`${origin}${path}`} label="Open in a new tab" className={TOOL}>
            <ExternalIcon />
          </NewTabLink>
        </>
      }>
      <Frame page title={`Port ${port} of ${nameOf(sandbox)}`} link={link} frame={frame} frameRef={frameRef} />
    </WindowShell>
  );
}

export const PreviewView = defineView('sandbox.preview', PreviewWindow, { label: 'Preview', fallback: FALLBACK });
