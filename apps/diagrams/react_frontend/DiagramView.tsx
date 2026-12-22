import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AccessPanel, SkeletonCard, UserMenu, defineView, entityPath, useEntity, usePlacementContext, useStrategy,
  useWebSocketConsumer, type Entity,
} from '@graphcore/react-kernel';

import { DiagramsStrategies } from './generated/strategies';
import { MermaidDiagram } from './MermaidDiagram';

export const DIAGRAM = 'diagrams.Diagram';
export interface DiagramEntity extends Entity { title: string; source: string; version: number }

/**
 * A diagram. Placed inside another entity (embedded in a document, or a stack's
 * reading pane), it is a figure: the drawing and its title. On its own address
 * it is a page with the title, sharing and the source.
 */
function Diagram({ entityId }: { entityId?: string | null }) {
  const diagram = useEntity(entityId, { suspend: true }) as DiagramEntity | null;
  const embedded = usePlacementContext().length > 0;
  if (!diagram || diagram.deleted || diagram.forbidden) {
    return <p className="rounded-control border border-dashed border-line px-3 py-2 text-sm text-muted">This diagram was deleted, or it isn’t shared with you.</p>;
  }
  return embedded ? <Figure diagram={diagram} /> : <DiagramPage diagram={diagram} />;
}

function Figure({ diagram }: { diagram: DiagramEntity }) {
  return (
    <figure className="diagrams-figure group/figure my-1 flex min-w-0 max-w-full flex-col gap-2 rounded-window border border-line bg-surface p-4">
      <MermaidDiagram source={diagram.source} />
      <figcaption className="flex items-center justify-center gap-2 text-xs text-muted">
        <span>{diagram.title}</span>
        <Link to={entityPath(diagram.entity_id)} className="opacity-0 transition-opacity hover:text-fg hover:underline group-hover/figure:opacity-100 focus:opacity-100">
          Open diagram
        </Link>
      </figcaption>
    </figure>
  );
}

function DiagramPage({ diagram }: { diagram: DiagramEntity }) {
  const navigate = useNavigate();
  const [title, setTitle] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const { run, error } = useStrategy();
  const { sendStrategyRequest } = useWebSocketConsumer();
  const save = async () => {
    const next = title?.trim();
    setTitle(null);
    if (next && next !== diagram.title) await run(DiagramsStrategies.updateDiagram(diagram.entity_id, { title: next }));
  };
  return (
    <div className="diagrams-app flex h-full flex-col overflow-y-auto bg-canvas text-fg">
      <div className="flex items-center gap-1 px-2 pt-safe-or-2 sm:gap-2 sm:px-6 sm:pt-4">
        <IconButton label="Back" onClick={() => navigate(diagram.parent_id ? entityPath(diagram.parent_id) : '/diagrams')}>
          <path d="M10 3 5 8l5 5" />
        </IconButton>
        {title === null ? (
          <button type="button" onClick={() => setTitle(diagram.title)} title="Rename"
            className="min-w-0 truncate rounded-control px-1 text-lg font-semibold tracking-tight hover:bg-surface-2 sm:text-xl">{diagram.title}</button>
        ) : (
          <input autoFocus aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={save}
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); if (e.key === 'Escape') setTitle(null); }}
            className="min-w-0 flex-1 rounded-control border border-accent bg-surface px-2 py-0.5 text-xl font-semibold focus:outline-none sm:flex-none" />
        )}
        <IconButton label="Share this diagram" onClick={() => setSharing(!sharing)}>
          <path d="M8 10V2.5M5 5.5l3-3 3 3M3.5 8v5.5h9V8" />
        </IconButton>
        <span className="flex-1" />
        <span className="hidden text-xs text-muted tabular-nums sm:inline">Version {diagram.version}</span>
        {/* The account is on the diagrams' list; on a phone the title keeps the room. */}
        <span className="hidden sm:contents"><UserMenu /></span>
      </div>
      {error && <p role="alert" className="mx-3 mt-2 sm:mx-6 rounded-control bg-bad/10 px-3 py-1.5 text-sm text-bad">{error.message}</p>}
      {sharing && (
        <div className="mx-3 mt-3 rounded-window border border-line bg-surface p-3 sm:mx-6">
          <AccessPanel entityId={diagram.entity_id} sendStrategyRequest={sendStrategyRequest} />
        </div>
      )}
      <main className="flex flex-col gap-4 px-3 pb-safe-or-5 pt-4 sm:px-6 sm:py-5">
        <div className="rounded-window border border-line bg-surface p-3 shadow-xs sm:p-6">
          <MermaidDiagram source={diagram.source} />
        </div>
        <details className="rounded-window border border-line bg-surface">
          <summary className="cursor-pointer px-4 py-2.5 text-sm font-medium touch:py-3.5">Source</summary>
          <pre className="overflow-x-auto border-t border-line px-4 py-3 font-mono text-xs leading-5">{diagram.source}</pre>
        </details>
        <p className="text-xs text-muted">
          Show it in a document by putting its id on a line of its own: <CopyId id={diagram.entity_id} />
        </p>
      </main>
    </div>
  );
}

function CopyId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button type="button" title="Copy" className="break-all rounded-control bg-surface-2 px-1.5 py-0.5 text-left font-mono text-[11px] text-fg hover:bg-accent/10 touch:py-2"
      onClick={() => {
        void navigator.clipboard?.writeText(id).then(() => {
          setCopied(true);
          timer.current = setTimeout(() => setCopied(false), 1500);
        });
      }}>
      {copied ? 'Copied' : id}
    </button>
  );
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-control text-muted touch:size-tap hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{children}</svg>
    </button>
  );
}

export const DiagramView = defineView('diagrams.diagram', Diagram, {
  for: { default: [DIAGRAM] },
  label: 'Diagram',
  fallback: <SkeletonCard lines={6} />,
});
