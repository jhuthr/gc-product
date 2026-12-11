// The page a link to a sandbox's window passes through when the browser has no session on that window's
// host: `/sandbox/enter?to=<the host's first label>&next=<path>`. The person is signed in here, so this page
// hands them over as themselves, which starts a stopped sandbox, and sends the tab on to where it was going.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { OpenLink, defineView, entityPath, useAuth, useDeploymentEntityId, useEntity } from '@graphcore/react-kernel';

import { nameOf, phaseOf, placeOfLabel, safeNext, windowOrigin, type SandboxEntity } from '../model';
import { Button, Spin, Stage } from '../ui';
import { backoff, handOff } from './link';

/** How many times an answer that may pass (the deployment restarting, a slow start) is asked for again. */
const TRIES = 6;

type Entering =
  | { step: 'going' }
  | { step: 'failed'; title: string; body: string; retry: boolean };

const backendOf = (entityId: string | null): string | null => /^gc:\/\/([^/]+)\//.exec(entityId ?? '')?.[1] ?? null;

function Enter() {
  const [search] = useSearchParams();
  const place = placeOfLabel(search.get('to') ?? '');
  const backend = backendOf(useDeploymentEntityId());
  const sandbox = useEntity(place && backend ? `gc://${backend}/${place.localId}` : null, { suspend: true }) as SandboxEntity | null;

  if (!place) {
    return <Shell><Stage title="This link doesn’t lead to a sandbox">Open the sandbox from the app to get a link that does.</Stage></Shell>;
  }
  if (!backend) {
    // Which deployment this is has not been read yet.
    return <Shell><div className="flex h-full items-center justify-center text-muted"><Spin size={18} /></div></Shell>;
  }
  if (!sandbox || sandbox.deleted || sandbox.forbidden) {
    return (
      <Shell>
        <Stage title="There is no sandbox here that you can open">
          It was deleted, or it isn’t shared with you. Ask whoever sent the link to share the sandbox with you.
        </Stage>
      </Shell>
    );
  }
  const toSandbox = <OpenLink to={entityPath(sandbox.entity_id)} className="text-sm font-medium text-accent underline underline-offset-2">Open the sandbox</OpenLink>;
  if (phaseOf(sandbox) === 'gone') {
    return (
      <Shell>
        <Stage title="This sandbox is gone" action={toSandbox}>
          It stayed stopped longer than its saved state is kept, so that was deleted. Nothing of it can be opened.
        </Stage>
      </Shell>
    );
  }
  const origin = windowOrigin(sandbox, place.kind, place.port);
  if (!origin) {
    return (
      <Shell>
        <Stage title={place.kind === 'preview' ? `Port ${place.port} isn’t a preview port of this sandbox` : 'Windows aren’t set up here'} action={toSandbox}>
          {place.kind === 'preview'
            ? 'Its owner adds the port in the sandbox’s settings.'
            : 'This deployment has no address to serve a sandbox’s windows from.'}
        </Stage>
      </Shell>
    );
  }
  return <Going sandbox={sandbox} origin={origin} next={safeNext(search.get('next'))} />;
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="sandbox-app h-full min-h-64 bg-surface text-fg">{children}</div>;
}

function Going({ sandbox, origin, next }: { sandbox: SandboxEntity; origin: string; next: string }) {
  const { token, login } = useAuth();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const [state, setState] = useState<Entering>({ step: 'going' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    let timer: number | undefined;
    setState({ step: 'going' });
    const go = async (tries: number) => {
      const outcome = await handOff({ fetch: (...args) => fetch(...args), token: () => tokenRef.current || null }, origin, false);
      if (!current) return;
      if (outcome.kind === 'ticket') {
        // The address is the sandbox's own, as the deployment gave it; only the path comes from the link.
        window.location.replace(`${origin}/__gc/enter?ticket=${encodeURIComponent(outcome.ticket)}&next=${encodeURIComponent(next)}`);
      } else if (outcome.kind === 'retry' && tries < TRIES) {
        timer = window.setTimeout(() => void go(tries + 1), backoff(tries));
      } else if (outcome.kind === 'signin') {
        setState({ step: 'failed', title: 'You’re signed out', body: 'Sign in again to open this.', retry: false });
      } else if (outcome.kind === 'retry') {
        setState({ step: 'failed', title: 'The sandbox isn’t answering', body: 'It may still be starting. Try again in a moment.', retry: true });
      } else {
        setState({
          step: 'failed', retry: outcome.kind === 'stopped',
          title: outcome.kind === 'stopped' ? 'The sandbox didn’t start' : 'You can’t open this',
          body: outcome.message || 'Try again in a moment.',
        });
      }
    };
    void go(0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [origin, next, attempt]);

  if (state.step === 'going') {
    const running = phaseOf(sandbox) === 'running';
    return (
      <Shell>
        <div role="status" className="h-full">
          <Stage icon={<Spin size={20} />} title={running ? `Opening ${nameOf(sandbox)}…` : `Starting ${nameOf(sandbox)}…`}>
            {running ? undefined : 'It comes back as it was left: its files and its processes.'}
          </Stage>
        </div>
      </Shell>
    );
  }
  return (
    <Shell>
      <Stage title={state.title}
        action={
          <>
            {state.retry && <Button kind="primary" onClick={() => setAttempt((count) => count + 1)}>Try again</Button>}
            {state.title === 'You’re signed out' && <Button kind="primary" onClick={() => void login()}>Sign in</Button>}
            <OpenLink to={entityPath(sandbox.entity_id)} className="inline-flex h-7.5 items-center rounded-control border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-2">
              Open the sandbox
            </OpenLink>
          </>
        }>
        {state.body}
      </Stage>
    </Shell>
  );
}

export const EnterView = defineView('sandbox.enter', Enter, {
  label: 'Open a sandbox window',
  fallback: <div className="flex h-full min-h-64 items-center justify-center text-muted"><Spin size={18} /></div>,
});
