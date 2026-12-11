// A delegation's own page: a task handed to a coding agent in the sandbox, and the conversation with it a turn at
// a time. Each turn is a run of the sandbox, whose output is on the run's own page.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  OpenLink, SkeletonCard, UserMenu, defineView, entityPath, useEntities, useEntity, useEntityQuery, type ViewProps,
} from '@graphcore/react-kernel';

import {
  DELEGATION, DELEGATION_LABEL, DELEGATION_TONE, delegationName, delegationState, delegationsNewestFirst, harnessName, isOpen,
  latestReply, startedAt, type DelegationEntity, type Turn,
} from './delegation';
import { DeleteDialog } from './dialogs';
import { SandboxStrategies } from './generated/strategies';
import { errorText, useNow, useStrategy, useTitle } from './hooks';
import { ago, firstLine, nameOf, type SandboxEntity } from './model';
import { BackIcon, Button, DotsIcon, LABEL, Menu, Pill, Problem, Spin, Stage, StopIcon, TextArea, TrashIcon } from './ui';

/** How long one wait for the agent's reply holds the backend, in seconds, before it is asked again. */
const WAIT = 25;

function DelegationPage({ entityId }: ViewProps) {
  const delegation = useEntity(entityId, { suspend: true }) as DelegationEntity | null;
  const sandbox = useEntity(delegation?.parent_id ?? null, { suspend: true }) as SandboxEntity | null;
  if (!delegation || delegation.deleted) {
    return <div className="sandbox-app h-full"><Stage title="This delegation was deleted">Its sandbox may still be there.</Stage></div>;
  }
  if (delegation.forbidden) {
    return <div className="sandbox-app h-full"><Stage title="This delegation isn’t shared with you">A delegation is open to the people who can use its sandbox’s terminal.</Stage></div>;
  }
  return <Page delegation={delegation} sandbox={sandbox && !sandbox.forbidden && !sandbox.deleted ? sandbox : null} />;
}

/**
 * While a turn is going and the page is open, waits on the backend for the agent's reply, again and again. The
 * delegation itself comes over the socket; the wait only makes the backend notice the turn's end promptly.
 */
function useWaitForReply(entityId: string, working: boolean) {
  const { run } = useStrategy();
  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!working) return undefined;
    let current = true;
    void (async () => {
      while (current) {
        const found = await runRef.current<{ state?: string }>(SandboxStrategies.waitForReply(entityId, { timeout: WAIT }));
        if (!current || !found || found.state !== 'working') return;
      }
    })();
    return () => { current = false; };
  }, [entityId, working]);
}

function Page({ delegation, sandbox }: { delegation: DelegationEntity; sandbox: SandboxEntity | null }) {
  const now = useNow(15_000);
  const navigate = useNavigate();
  const [deleting, setDeleting] = useState(false);
  const state = delegationState(delegation);
  const working = state === 'working';
  const agent = harnessName(delegation.harness);
  const back = sandbox ? entityPath(sandbox.entity_id) : '/sandbox';
  const turns = delegation.turns ?? [];
  useWaitForReply(delegation.entity_id, working);
  useTitle(`${delegationName(delegation)} · ${sandbox ? nameOf(sandbox) : 'Delegation'}`);

  return (
    <div className="sandbox-app flex h-full flex-col overflow-y-auto bg-surface text-fg">
      <main className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6 sm:px-6">
        <div className="flex items-center gap-2">
          <OpenLink to={back} className="inline-flex min-w-0 items-center gap-1 rounded-control py-1 pr-2 text-sm text-muted outline-none hover:text-fg focus-visible:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <BackIcon /><span className="truncate">{sandbox ? nameOf(sandbox) : 'All sandboxes'}</span>
          </OpenLink>
          <span className="flex-1" />
          <UserMenu />
        </div>

        <header className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            <h1 className="min-w-0 flex-1 break-words text-lg font-bold leading-snug tracking-tight">{delegationName(delegation)}</h1>
            <Menu label="More" icon={<DotsIcon />} items={[
              { label: 'Delete this delegation', icon: <TrashIcon />, danger: true, onSelect: () => setDeleting(true) },
            ]} />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span role="status"><Pill tone={DELEGATION_TONE[state]} working={working}>{DELEGATION_LABEL[state]}</Pill></span>
            <span>{agent}</span>
            {delegation.cwd && <span className="font-mono text-xs">in {delegation.cwd}</span>}
            {startedAt(delegation) && <span>Started {ago(startedAt(delegation), now)}</span>}
          </div>
        </header>

        <section aria-label="Conversation" className="flex flex-col gap-3">
          {turns.length === 0 && <p className="text-sm text-muted">{agent} has not been given its task yet.</p>}
          <ol className="flex flex-col gap-3">
            {turns.map((turn, index) => (
              <TurnItem key={turn.run || index} turn={turn} agent={agent} working={working && index === turns.length - 1 && isOpen(turn)} />
            ))}
          </ol>
        </section>

        {working ? <StopTurn delegation={delegation} /> : <ReplyBox delegation={delegation} failed={state === 'failed'} agent={agent} />}
      </main>
      {deleting && (
        <DeleteDialog entityId={delegation.entity_id} title="Delete this delegation?" onClose={() => setDeleting(false)} onDeleted={() => navigate(back)}>
          This deletes the conversation. The runs of its turns stay with the sandbox. It can’t be undone.
        </DeleteDialog>
      )}
    </div>
  );
}

/** A message and what the agent made of it. */
function TurnItem({ turn, agent, working }: { turn: Turn; agent: string; working: boolean }) {
  return (
    <li className="flex flex-col gap-2">
      <Said who="Message" tone="message">{turn.message}</Said>
      <Said who={agent} tone="reply"
        action={turn.run && (
          <OpenLink to={entityPath(turn.run)} className="rounded-control text-xs text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            See its output
          </OpenLink>
        )}>
        {turn.reply
          ? turn.reply
          : turn.error
            ? <Problem>{turn.error}</Problem>
            : working
              ? <span className="inline-flex items-center gap-2 text-muted"><Spin />Working…</span>
              : <span className="text-muted">It ended with no reply.</span>}
      </Said>
    </li>
  );
}

function Said({ who, tone, action, children }: { who: string; tone: 'message' | 'reply'; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={`flex flex-col gap-1.5 rounded-window border border-line p-3.5 ${tone === 'message' ? 'bg-surface-2' : 'bg-surface shadow-xs'}`}>
      <div className="flex items-center gap-2">
        <h3 className={`${LABEL} flex-1 text-muted`}>{who}</h3>
        {action}
      </div>
      <div className="whitespace-pre-wrap break-words text-sm leading-relaxed">{children}</div>
    </div>
  );
}

function StopTurn({ delegation }: { delegation: DelegationEntity }) {
  const { run, busy, error } = useStrategy();
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <p className="min-w-0 flex-1 text-sm text-muted">{harnessName(delegation.harness)} is working. You can reply when it answers.</p>
        <Button busy={busy} onClick={() => void run(SandboxStrategies.stopTurn(delegation.entity_id))}><StopIcon />Stop</Button>
      </div>
      <Problem>{error && errorText(error)}</Problem>
    </div>
  );
}

function ReplyBox({ delegation, failed, agent }: { delegation: DelegationEntity; failed: boolean; agent: string }) {
  const { run, busy, error, clearError } = useStrategy();
  const [message, setMessage] = useState('');
  const send = async (event: React.FormEvent) => {
    event.preventDefault();
    const text = message.trim();
    if (!text || busy) return;
    if (await run(SandboxStrategies.reply(delegation.entity_id, { message: text }))) setMessage('');
  };
  return (
    <form onSubmit={send} className="flex flex-col gap-2">
      <label htmlFor="delegation-reply" className="text-xs font-medium text-fg">Reply</label>
      <TextArea id="delegation-reply" rows={4} value={message} placeholder={`Write to ${agent}`}
        onChange={(event) => { setMessage(event.target.value); if (error) clearError(); }}
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void send(event); }} />
      {failed && <p className="text-xs text-muted">The last turn ended with no reply. A reply tries again in the same conversation.</p>}
      <Problem>{error && errorText(error)}</Problem>
      <div className="flex justify-end">
        <Button type="submit" kind="primary" busy={busy} disabled={!message.trim()}>Send</Button>
      </div>
    </form>
  );
}

/** A sandbox's delegations, newest first, each opening its own page. */
export function Delegations({ sandboxId }: { sandboxId: string }) {
  const delegations = delegationsNewestFirst(
    useEntities(useEntityQuery({ typeIds: [DELEGATION], parentId: sandboxId, all: true, suspend: true }).ids) as DelegationEntity[],
  );
  return (
    <section className="flex flex-col gap-3 rounded-window border border-line bg-surface p-4 shadow-xs">
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className={`${LABEL} text-muted`}>Delegations</h3>
        <p className="text-xs text-muted">Tasks an agent handed to a coding agent in this sandbox, and the conversation with it.</p>
      </div>
      {delegations.length === 0 ? (
        <p className="text-sm text-muted">No delegations yet. An agent hands a task to Claude Code here with <code className="font-mono text-xs">delegate</code>.</p>
      ) : (
        <ul className="-mx-1 flex flex-col">
          {delegations.map((each) => {
            const state = delegationState(each);
            const reply = latestReply(each);
            return (
              <li key={each.entity_id}>
                <OpenLink to={entityPath(each.entity_id)}
                  className="flex min-h-8.5 items-center gap-2.5 rounded-control px-1 py-1 outline-none hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
                  <Pill tone={DELEGATION_TONE[state]} working={state === 'working'}>{DELEGATION_LABEL[state]}</Pill>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm">{firstLine(each.prompt) || delegationName(each)}</span>
                    {reply && <span className="truncate text-xs text-muted">{reply}</span>}
                  </span>
                </OpenLink>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export const DelegationView = defineView('sandbox.delegation', DelegationPage, {
  label: 'Delegation',
  defaultFor: ['sandbox.Delegation'],
  fallback: <div className="mx-auto flex max-w-3xl flex-col gap-4 p-8"><SkeletonCard lines={1} /><SkeletonCard lines={6} /></div>,
});
