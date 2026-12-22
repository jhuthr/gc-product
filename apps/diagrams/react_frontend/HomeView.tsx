import { Link } from 'react-router-dom';
import {
  OwnChrome, SkeletonList, UserMenu, allOf, defineView, entityPath, equal, useAuth, useEntities, useEntityQuery,
} from '@graphcore/react-kernel';

import { DIAGRAM, type DiagramEntity } from './DiagramView';
import { MermaidDiagram } from './MermaidDiagram';

/**
 * The diagrams in title order, as a new list. The list a kernel hook answers is the store's own
 * record of what it last gave: reordered in place, it never matches the next answer, and the
 * view renders without end.
 */
export const byTitle = (diagrams: readonly DiagramEntity[]): DiagramEntity[] =>
  [...diagrams].sort((a, b) => a.title.localeCompare(b.title));

function Home() {
  const { principalEntityId: me } = useAuth();
  const { ids } = useEntityQuery({
    typeIds: [DIAGRAM], where: allOf(equal('parent_id', null), equal('owner', me ?? '')), all: true, suspend: true,
  });
  const diagrams = byTitle(useEntities(ids) as DiagramEntity[]);
  return (
    <div className="diagrams-app flex h-full flex-col overflow-y-auto bg-canvas text-fg">
      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 pb-safe-or-8 pt-safe-or-5 sm:px-6 sm:py-8">
        <OwnChrome>
          {/* On a phone the description runs under the whole row, so the title and the account keep their room. */}
          <header className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 sm:gap-y-0">
            <h1 className="text-xl font-bold tracking-tight">Diagrams</h1>
            <div className="min-w-0 sm:row-span-2"><UserMenu /></div>
            <p className="col-span-2 text-sm text-muted sm:col-span-1">Mermaid diagrams, embeddable in any document by their id. Diagrams drawn in a stack are listed there.</p>
          </header>
        </OwnChrome>
        {diagrams.length === 0 ? (
          <p className="rounded-window border border-dashed border-line bg-surface px-4 py-10 text-center text-sm text-muted">
            No personal diagrams yet. Ask an agent to draw one, or draw them inside a stack.
          </p>
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {diagrams.map((d) => (
              <li key={d.entity_id}>
                <Link to={entityPath(d.entity_id)} className="flex flex-col gap-2 rounded-window border border-line bg-surface p-3 shadow-xs hover:border-accent/50">
                  <div className="pointer-events-none max-h-48 overflow-hidden"><MermaidDiagram source={d.source} /></div>
                  <span className="truncate text-sm font-semibold">{d.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

export const HomeView = defineView('diagrams.home', Home, { label: 'Diagrams', fallback: <div className="p-8"><SkeletonList rows={4} /></div> });
