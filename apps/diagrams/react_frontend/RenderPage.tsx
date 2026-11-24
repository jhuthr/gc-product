import { useEffect, useState } from 'react';

import { MermaidDiagram } from './MermaidDiagram';
import { readDiagram, targetOf, type Read } from './render';

const API_URL: string = import.meta.env.VITE_API_URL ?? window.location.origin;

/**
 * `/diagrams/render#id=…&token=…`: one diagram, drawn exactly as people see it,
 * for an agent's browser to look at. Public: the read token is the only
 * credential, and it reads only this diagram.
 */
export function RenderPage() {
  const [read, setRead] = useState<Read | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [drawn, setDrawn] = useState<'yes' | 'error' | null>(null);

  useEffect(() => {
    const target = targetOf(window.location.hash);
    if (!target) { setProblem('This page draws a diagram named in its address: #id=<diagram id>&token=<token from look>.'); return; }
    readDiagram(API_URL, target).then(setRead, (error: Error) => setProblem(error.message));
  }, []);

  return (
    <main className="diagrams-app min-h-screen bg-canvas px-8 py-8 font-sans text-fg" data-state={problem ? 'error' : drawn ?? 'loading'}>
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        {problem ? (
          <p role="alert" className="rounded-window border border-line bg-surface p-4 text-sm">{problem}</p>
        ) : read ? (
          <>
            <header className="flex items-baseline gap-3">
              <h1 className="text-lg font-semibold tracking-tight">{read.title}</h1>
              <span className="text-xs text-muted tabular-nums">Version {read.version}</span>
            </header>
            <div className="rounded-window border border-line bg-surface p-6">
              <MermaidDiagram source={read.source} onDrawn={(ok) => setDrawn(ok ? 'yes' : 'error')} />
            </div>
          </>
        ) : (
          <div className="h-64 animate-pulse rounded-window bg-surface-2" aria-label="Reading the diagram" />
        )}
      </div>
    </main>
  );
}
