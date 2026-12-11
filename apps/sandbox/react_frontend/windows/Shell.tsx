// What every window of a sandbox has around its content: a bar naming the sandbox, and one overlay that
// says what is going on whenever the content is not live.
import { useId, useState, type ReactNode } from 'react';
import { OpenLink, entityPath, useAuth, useHost } from '@graphcore/react-kernel';

import { useOpenInNewTab } from '../hooks';
import { PHASE_LABEL, PHASE_TONE, WINDOW_LABEL, nameOf, phaseOf, windowPath, type SandboxEntity, type WindowKind } from '../model';
import { Button, Dot, Spin, Stage } from '../ui';
import { ACTION_LABEL, type Overlay, type OverlayAction } from './overlay';

/**
 * A link to one of a sandbox's addresses that opens in a new tab. A plain click opens it signed in as the viewer
 * (`useOpenInNewTab`); copying it, or opening it with a modifier key, gives the plain address, which passes
 * through the enter page.
 */
export function NewTabLink({ href, label, className, children }: {
  href: string; label: string; className?: string; children: ReactNode;
}) {
  const open = useOpenInNewTab();
  return (
    <a href={href} target="_blank" rel="noreferrer" aria-label={label} title={label} className={className}
      onClick={(event) => {
        if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        open(href);
      }}>
      {children}
    </a>
  );
}

/** In place of a window whose sandbox cannot be shown at all. Null when it can. */
export function unavailable(sandbox: SandboxEntity | null, origin: string | null): ReactNode | null {
  if (!sandbox || sandbox.deleted) {
    return <Stage title="This sandbox was deleted">Its windows went with it.</Stage>;
  }
  if (sandbox.forbidden) {
    return <Stage title="This sandbox isn’t shared with you">Ask its owner to share it with you.</Stage>;
  }
  if (!origin) {
    return (
      <Stage title="Windows aren’t set up here">
        This deployment has no address to serve a sandbox’s windows from. An administrator sets its preview domain.
      </Stage>
    );
  }
  return null;
}

export function WindowShell({ sandbox, kind, embedded = false, detail, strip, bar, tools, overlay, onAction, children }: {
  sandbox: SandboxEntity;
  kind: WindowKind;
  /**
   * Shown on the sandbox's own desktop, whose window names it and offers it on its own: the bar leaves that
   * out, and is not shown at all when it has no controls.
   */
  embedded?: boolean;
  /** A row above the bar: a browser's tabs, a terminal's shells. */
  strip?: ReactNode;
  /** What this window is showing, beside its kind: a shell's title, a page's. */
  detail?: string;
  /** Controls that take the middle of the bar, such as an address. */
  bar?: ReactNode;
  /** Buttons at the end of the bar. */
  tools?: ReactNode;
  overlay: Overlay | null;
  /** The actions only the window itself can take; the shell takes the rest. */
  onAction: (action: OverlayAction) => void;
  children: ReactNode;
}) {
  const { open } = useHost();
  const { login } = useAuth();
  const phase = phaseOf(sandbox);
  const heading = useId();
  const Body = embedded ? 'div' : 'main';
  const Heading = embedded ? 'h2' : 'h1';
  const act = (action: OverlayAction) => {
    if (action === 'sandbox') void open(entityPath(sandbox.entity_id));
    else if (action === 'terminal') void open(windowPath(sandbox.entity_id, 'terminal'));
    else if (action === 'signin') void login();
    else onAction(action);
  };
  return (
    <div className="sandbox-app flex h-full w-full min-w-0 flex-col bg-surface text-fg">
      {/* The strip and the bar head the window together, so they sit in its banner landmark. On the sandbox's
          desktop the window's own title bar names it: the bar is there only for its controls. */}
      {(strip || !embedded || bar || tools) && (
      <header className="flex shrink-0 flex-col">
      {strip}
      {(!embedded || bar || tools) && (
        <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-line px-2">
          {!embedded && (
            <OpenLink to={entityPath(sandbox.entity_id)} title="Open the sandbox"
              className="flex min-w-0 shrink items-center gap-1.5 rounded-control px-1.5 py-1 text-sm font-medium outline-none hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">
              <Dot tone={PHASE_TONE[phase]} working={phase === 'starting' || phase === 'stopping'} />
              <span className="truncate">{nameOf(sandbox)}</span>
              <span className="sr-only">, {PHASE_LABEL[phase]}</span>
            </OpenLink>
          )}
          {!bar && (
            <span className={`min-w-0 flex-1 truncate text-xs text-muted ${embedded ? 'px-1.5' : ''}`}>{detail || WINDOW_LABEL[kind]}</span>
          )}
          {bar && <div className="flex min-w-0 flex-1 items-center gap-1">{bar}</div>}
          {tools}
        </div>
      )}
      </header>
      )}
      {/* Named, as the page in a frame inside it may have a main of its own. On the sandbox's desktop the
          desktop is the main landmark and the window around this its region, so this is neither, and its
          heading is a level down from the sandbox's name. */}
      <Body aria-labelledby={embedded ? undefined : heading} className="relative min-h-0 flex-1">
        <Heading id={heading} className="sr-only">{WINDOW_LABEL[kind]}{detail ? `: ${detail}` : ''}</Heading>
        {children}
        <OverlayView overlay={overlay} onAction={act} />
      </Body>
    </div>
  );
}

function OverlayView({ overlay, onAction }: { overlay: Overlay | null; onAction: (action: OverlayAction) => void }) {
  if (!overlay) return null;
  if (overlay.look === 'veil') {
    return (
      <div role="status" className="absolute inset-0 z-10 flex items-start justify-center bg-surface/60 pt-6">
        <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-sm font-medium shadow-lg">
          <Spin />{overlay.title}…
        </span>
      </div>
    );
  }
  return (
    <div role={overlay.busy ? 'status' : undefined} className="absolute inset-0 z-10 overflow-y-auto bg-surface">
      <Stage title={overlay.busy ? `${overlay.title}…` : overlay.title} icon={overlay.busy ? <Spin size={20} /> : undefined}
        action={overlay.action && (
          <Button kind={overlay.action === 'start' ? 'primary' : 'secondary'} onClick={() => onAction(overlay.action!)}>
            {ACTION_LABEL[overlay.action]}
          </Button>
        )}>
        {overlay.body}
      </Stage>
    </div>
  );
}

/** An address bar: it shows where the window is until a person types in it, and goes there on Enter. */
export function Address({ shown, disabled, label, placeholder, onGo, prefix, inputRef }: {
  shown: string; disabled?: boolean; label: string; placeholder?: string; onGo: (text: string) => void; prefix?: string;
  /** The field itself, for a window that sends the keyboard to it. */
  inputRef?: React.Ref<HTMLInputElement>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <form className="flex h-6.5 min-w-0 flex-1 items-center rounded-control border border-line bg-surface-2 focus-within:border-accent focus-within:bg-surface"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft !== null) onGo(draft);
        setDraft(null);
        (event.currentTarget.elements[0] as HTMLElement | undefined)?.blur();
      }}>
      {prefix && <span className="shrink-0 pl-2 font-mono text-xs text-muted">{prefix}</span>}
      <input ref={inputRef} aria-label={label} disabled={disabled} spellCheck={false} autoComplete="off" autoCapitalize="off"
        value={draft ?? shown} placeholder={placeholder}
        onChange={(event) => setDraft(event.target.value)} onFocus={(event) => event.target.select()}
        onBlur={() => setDraft(null)} onKeyDown={(event) => { if (event.key === 'Escape') { setDraft(null); event.currentTarget.blur(); } }}
        className={`h-full min-w-0 flex-1 bg-transparent font-mono text-xs text-fg outline-none placeholder:font-sans placeholder:text-muted disabled:opacity-60 ${prefix ? 'pl-0.5 pr-2' : 'px-2'}`} />
    </form>
  );
}
