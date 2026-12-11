// A run's own page: its command, how it ended, and its output, followed while it runs. The output is in the
// sandbox's machine, so it is read from there each time (`ReadLog`) and is not kept by the page.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { OpenLink, SkeletonCard, UserMenu, defineView, entityPath, useEntity, type ViewProps } from '@graphcore/react-kernel';

import { DeleteDialog } from './dialogs';
import { SandboxStrategies } from './generated/strategies';
import { errorText, useNow, useRunWatch, useStrategy, useTitle } from './hooks';
import {
  PHASE_LABEL, RUN_TONE, ago, firstLine, isScript, nameOf, phaseOf, plainLog, runLabel, runState, runTook, type RunEntity,
  type SandboxEntity,
} from './model';
import { BackIcon, Button, CopyButton, DotsIcon, LABEL, Menu, Pill, Problem, Spin, Stage, TrashIcon } from './ui';

/** How often a running command's output is read again while its page is in sight. */
const EVERY = 3_000;
const LINES = 2000;

interface Log { log: string; cut: boolean; ended: boolean; exit_code: number | null }

function RunPage({ entityId }: ViewProps) {
  const run = useEntity(entityId, { suspend: true }) as RunEntity | null;
  const sandboxId = run?.sandbox_id ?? run?.parent_id ?? null;
  const sandbox = useEntity(sandboxId, { suspend: true }) as SandboxEntity | null;
  if (!run || run.deleted) {
    return <div className="sandbox-app h-full"><Stage title="This run was deleted">Its sandbox may still be there.</Stage></div>;
  }
  if (run.forbidden) {
    return <div className="sandbox-app h-full"><Stage title="This run isn’t shared with you">A run’s output is open to the people who can use its sandbox’s terminal.</Stage></div>;
  }
  return <Page run={run} sandbox={sandbox && !sandbox.forbidden && !sandbox.deleted ? sandbox : null} />;
}

/** The run's output as its machine has it now, read again while the run goes on and the page is in sight. */
function useLog(run: RunEntity, readable: boolean) {
  const { run: call, error } = useStrategy();
  const callRef = useRef(call);
  callRef.current = call;
  const [log, setLog] = useState<Log | null>(null);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const running = !run.ended_at;

  useEffect(() => {
    if (!readable) return undefined;
    let current = true;
    let timer: number | undefined;
    const read = async () => {
      if (document.visibilityState === 'hidden') return;
      setReading(true);
      try {
        const found = await callRef.current<Log>(SandboxStrategies.readLog(run.entity_id, { lines: LINES }));
        if (!current) return;
        if (found) {
          setLog(found);
          setFailed(false);
        } else {
          setFailed(true);
        }
      } finally {
        if (current) {
          setReading(false);
          if (running) timer = window.setTimeout(() => void read(), EVERY);
        }
      }
    };
    const seen = () => {
      if (document.visibilityState === 'visible' && running) {
        window.clearTimeout(timer);
        void read();
      }
    };
    void read();
    document.addEventListener('visibilitychange', seen);
    return () => {
      current = false;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', seen);
    };
    // Read once more when the run ends, for the last of its output.
  }, [run.entity_id, running, readable, attempt]);

  return { log, problem: failed ? errorText(error) : null, reading, again: () => setAttempt((count) => count + 1) };
}

function Page({ run, sandbox }: { run: RunEntity; sandbox: SandboxEntity | null }) {
  const now = useNow(1_000);
  const navigate = useNavigate();
  const starter = useStrategy();
  const [deleting, setDeleting] = useState(false);
  const [follow, setFollow] = useState(true);
  const scroller = useRef<HTMLPreElement>(null);
  const phase = sandbox ? phaseOf(sandbox) : null;
  const readable = phase === 'running';
  const state = runState(run, readable);
  const { log, problem, reading, again } = useLog(run, readable);
  useRunWatch(run.ended_at ? [] : [run], readable);
  const text = log ? plainLog(log.log) : '';
  const back = sandbox ? entityPath(sandbox.entity_id) : '/sandbox';
  // The setup run of a sandbox made from an environment is that environment's script, of several lines.
  const isSetup = !!sandbox && sandbox.setup_run === run.entity_id;
  const script = isScript(run.command);
  useTitle(`${isSetup ? 'Setup' : firstLine(run.command)} · ${sandbox ? nameOf(sandbox) : 'Run'}`);

  // Following keeps the newest output in sight; scrolling up lets go, and the bottom takes hold again.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && follow) element.scrollTop = element.scrollHeight;
  }, [text, follow]);

  const took = runTook(run, now);

  return (
    <div className="sandbox-app flex h-full flex-col bg-surface text-fg">
      <main className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col gap-4 px-4 py-6 sm:px-6">
        <div className="flex items-center gap-2">
          <OpenLink to={back} className="inline-flex min-w-0 items-center gap-1 rounded-control py-1 pr-2 text-sm text-muted outline-none hover:text-fg focus-visible:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
            <BackIcon /><span className="truncate">{sandbox ? nameOf(sandbox) : 'All sandboxes'}</span>
          </OpenLink>
          <span className="flex-1" />
          <UserMenu />
        </div>

        <header className="flex flex-col gap-2">
          <div className="flex items-start gap-2">
            {isSetup
              ? <h1 className="min-w-0 flex-1 text-base font-semibold leading-snug tracking-tight">Setup</h1>
              : <h1 className="min-w-0 flex-1 break-words font-mono text-base font-semibold leading-snug">{firstLine(run.command)}</h1>}
            <Menu label="More" icon={<DotsIcon />} items={[
              { label: run.ended_at ? 'Delete this run' : 'Stop and delete this run', icon: <TrashIcon />, danger: true, onSelect: () => setDeleting(true) },
            ]} />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <span role="status"><Pill tone={RUN_TONE[state]} working={state === 'running'}>{runLabel(run, readable)}</Pill></span>
            {took && state !== 'paused' && <span className="tabular-nums">{state === 'running' ? `Running for ${took}` : `Took ${took}`}</span>}
            <span>Started {ago(run.started_at, now)}</span>
            {run.cwd && <span className="font-mono text-xs">in {run.cwd}</span>}
            {isSetup
              ? <span>Its environment’s setup script{state === 'running' ? ': the sandbox stays on until it ends' : ''}</span>
              : run.hold && <span>Agent run{state === 'running' ? ': the sandbox stays on until it ends' : ''}</span>}
          </div>
          {isSetup ? (
            // A setup run is its environment's script, of however many lines: it is always shown, open.
            <div className="flex flex-col gap-2 text-sm">
              <h2 className="text-muted">The script it ran</h2>
              <pre className="max-h-56 overflow-auto rounded-control border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed">{run.command.trim()}</pre>
            </div>
          ) : script && (
            <details className="text-sm">
              <summary className="cursor-pointer rounded-control text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">The script it ran</summary>
              <pre className="mt-2 max-h-56 overflow-auto rounded-control border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed">{run.command.trim()}</pre>
            </details>
          )}
          {state === 'lost' && <p className="text-sm text-muted">It was still going when its sandbox’s machine went away, so how it ended isn’t known.</p>}
          {state === 'paused' && sandbox && phase !== 'gone' && <p className="text-sm text-muted">It is saved with the sandbox, and carries on when the sandbox starts.</p>}
        </header>

        <section aria-label="Output" className="flex min-h-64 flex-1 flex-col overflow-hidden rounded-window border border-line bg-surface shadow-xs">
          <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3">
            <h2 className={`${LABEL} text-muted`}>Output</h2>
            {reading && state === 'running' && <span className="text-muted"><Spin size={12} /></span>}
            {log?.cut && <span className="text-xs text-muted">The end of it. The whole of it is in the sandbox.</span>}
            <span className="flex-1" />
            {state === 'running' && readable && !follow && <Button kind="ghost" onClick={() => setFollow(true)}>Jump to latest</Button>}
            {text && <CopyButton text={text} label="Copy the output" />}
          </div>
          {!sandbox ? (
            <Note>This run’s sandbox was deleted, and its output with it.</Note>
          ) : phase === 'gone' ? (
            <Note>The sandbox’s machine is gone, and this run’s output with it.</Note>
          ) : !readable ? (
            <Note action={phase === 'stopped' || phase === 'stopping'
              ? <Button kind="primary" busy={starter.busy} onClick={() => void starter.run(SandboxStrategies.start(sandbox.entity_id))}>Start the sandbox</Button>
              : undefined}>
              {phase === 'starting'
                ? 'The sandbox is starting. The output shows as soon as it is up.'
                : `The sandbox is ${PHASE_LABEL[phase ?? 'stopped'].toLowerCase()}, and this run’s output is in its machine. Start the sandbox to read it.`}
              {starter.error && <span className="mt-2 block"><Problem>{errorText(starter.error)}</Problem></span>}
            </Note>
          ) : !log && problem ? (
            <Note action={<Button onClick={again}>Try again</Button>}>{problem}</Note>
          ) : !log ? (
            <Note><span className="inline-flex items-center gap-2"><Spin />Reading the output…</span></Note>
          ) : !text ? (
            <Note>{state === 'running' ? 'Nothing printed yet.' : 'It printed nothing.'}</Note>
          ) : (
            <pre ref={scroller} tabIndex={0} aria-label="The run’s output"
              onScroll={(event) => {
                const element = event.currentTarget;
                setFollow(element.scrollHeight - element.scrollTop - element.clientHeight < 24);
              }}
              className="sandbox-log min-h-0 flex-1 overflow-auto px-3 py-2.5 text-fg outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30">
              {text}
            </pre>
          )}
        </section>
      </main>
      {deleting && (
        <DeleteDialog entityId={run.entity_id} title={run.ended_at ? 'Delete this run?' : 'Stop and delete this run?'} onClose={() => setDeleting(false)} onDeleted={() => navigate(back)}>
          {run.ended_at
            ? 'This deletes the record of the run, and its output can no longer be read here. It can’t be undone.'
            : 'The command is still going: deleting the run stops it, within a minute. It can’t be undone.'}
        </DeleteDialog>
      )}
    </div>
  );
}

function Note({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center text-sm text-muted">
      <div className="max-w-md">{children}</div>
      {action}
    </div>
  );
}

export const RunView = defineView('sandbox.run', RunPage, {
  label: 'Run',
  defaultFor: ['sandbox.Run'],
  fallback: <div className="mx-auto flex max-w-5xl flex-col gap-4 p-8"><SkeletonCard lines={1} /><SkeletonCard lines={6} /></div>,
});
