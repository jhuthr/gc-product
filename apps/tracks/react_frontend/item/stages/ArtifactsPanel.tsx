// What an item's stages handed over: each artifact at full size, newest first.

import { useState, type ReactNode } from 'react';
import { EntityView, Loading, useEntity } from '@graphcore/react-kernel';

import {
  ago, capitalName, isLink, prettyUrl, reviewed, typeOf, usable, type Board, type StageDef, type StageRunEntity,
  type State, type WorkItemEntity,
} from '../../model';
import { useOpenElsewhere } from '../../shell/PageHeader';
import { FOCUS, Markdown } from '../../ui';
import { DocIcon, ExternalIcon, LinkIcon, TypeIcon } from '../../ui/icons';
import { When } from '../../ui/marks';
import { Decide } from './actions';
import { useRuns } from './runs';

/**
 * What a stage produced, as a card by its kind: a written document as a page (a few lines until it is opened
 * out, all of it when `open`), a link as a link, other text as it was written, and something from another app
 * with its name, a preview of its own view on request, and a way to open it in a window of its own.
 */
export function Artifact({ run, name, now, open = false, bare = false }: { run: StageRunEntity; name: (id: string | null) => string; now: number; open?: boolean; bare?: boolean }) {
  const [more, setMore] = useState(open);
  const by = `${capitalName(name(run.submitted_by ?? run.doer))} · ${ago(run.submitted_at, now)}${run.attempt > 1 ? ` · attempt ${run.attempt}` : ''}`;
  const head = (icon: ReactNode, extra?: ReactNode) => (
    <div className="flex min-h-9 items-center gap-2 border-b border-line-soft px-3 py-1.5">
      <span className="shrink-0 text-muted">{icon}</span>
      <span className="min-w-0 truncate text-sm font-medium">{run.hands_over_name || 'Produced'}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-muted">{bare ? '' : `from ${run.stage_name} · ${by}`}</span>
      {extra}
    </div>
  );
  if (!run.content) return null;
  if (run.form === 'entity') return <EntityArtifact run={run} head={head} open={open} />;
  if (run.form === 'document') {
    return (
      <div className="overflow-hidden rounded-window border border-line bg-surface">
        {head(<DocIcon />, !open && <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className={`shrink-0 rounded-control px-1.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg touch:min-h-tap ${FOCUS}`}>{more ? 'Show less' : 'Read all'}</button>)}
        <div className={`px-4 py-3 ${more ? '' : 'max-h-36 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent)]'}`}><Markdown>{run.content}</Markdown></div>
      </div>
    );
  }
  const text = run.content.trim();
  return (
    <div className="overflow-hidden rounded-window border border-line bg-surface">
      {head(<LinkIcon />)}
      {isLink(text) ? (
        <a href={text} target="_blank" rel="noreferrer noopener" className={`flex items-center gap-2 px-3 py-2.5 text-sm hover:bg-surface-2 ${FOCUS}`}>
          <span className="min-w-0 flex-1 truncate font-medium text-accent">{prettyUrl(text)}</span><span className="text-muted"><ExternalIcon /></span>
        </a>
      ) : <p className="whitespace-pre-wrap break-words px-3 py-2.5 text-sm">{text}</p>}
    </div>
  );
}

function EntityArtifact({ run, head, open }: { run: StageRunEntity; head: (icon: ReactNode, extra?: ReactNode) => ReactNode; open: boolean }) {
  const entity = useEntity(run.content);
  // Under review it is open from the start: the reviewer is here to read it.
  const [preview, setPreview] = useState(open);
  const { label, openElsewhere } = useOpenElsewhere();
  const readable = usable(entity);
  const action = `shrink-0 rounded-control px-1.5 text-xs font-medium text-muted hover:bg-surface-2 hover:text-fg touch:min-h-tap ${FOCUS}`;
  return (
    <div className="overflow-hidden rounded-window border border-line bg-surface">
      {head(<TypeIcon type={readable ? entity.entity_type_id : run.entity_type} />, readable && (
        <>
          <button type="button" aria-expanded={preview} onClick={() => setPreview(!preview)} className={action}>{preview ? 'Hide' : 'Preview'}</button>
          <button type="button" onClick={() => openElsewhere(`/e/${run.content.replace('gc://', '')}`)} className={action} title={label}>Open</button>
        </>
      ))}
      <p className="px-3 py-2.5 text-sm"><EntityView entityId={run.content} view="preview" context={[run.parent_id ?? '']} /></p>
      {preview && readable && (
        <div className="h-[28rem] border-t border-line-soft">
          <Loading fallback={<div className="p-4"><div className="tracks-shimmer h-24 rounded-control" /></div>}>
            <EntityView entityId={run.content} context={[run.parent_id ?? '']} slot={`artifact-${run.entity_id}`} className="h-full" />
          </Loading>
        </div>
      )}
    </div>
  );
}

/**
 * The artifacts tab: what the item's stages produced, at full size and newest first: the plan to read, the
 * pull request to open. In a review that is the reader's, the decision sits under what is being reviewed.
 */
export function ArtifactsPanel({ board, item, state, now, name }: { board: Board; item: WorkItemEntity; state: State; now: number; name: (id: string | null) => string }) {
  const type = typeOf(board, item.type);
  const runs = useRuns(item.entity_id);
  const handed = type.stages.filter((stage) => stage.kind === 'work')
    .map((stage) => ({ stage, run: [...runs].reverse().find((run) => run.stage === stage.id && run.submitted_at) ?? null }))
    .filter((each): each is { stage: StageDef; run: StageRunEntity } => !!each.run)
    .sort((a, b) => Date.parse(b.run.submitted_at ?? '') - Date.parse(a.run.submitted_at ?? ''));
  const reviewing = state.kind === 'review' && state.mine ? reviewed(type.stages, state.at) : null;
  const next = type.stages[state.at + 1] ?? null;
  if (!handed.length) {
    const first = type.stages.find((stage) => stage.kind === 'work' && stage.hands_over);
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 p-8 text-center">
        <p className="text-sm font-medium">No artifacts yet</p>
        <p className="max-w-sm text-sm text-muted">{first ? `What ${first.name} produces shows here when it is finished, and what each stage after it produces.` : 'What a stage produces when it is finished shows here.'}</p>
      </div>
    );
  }
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 pb-16 pt-5 md:px-6">
        {handed.map(({ stage, run }) => (
          <section key={stage.id} aria-label={`${stage.name}: ${run.hands_over_name || 'artifact'}`} className="flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <h2 className="text-sm font-semibold tracking-tight">{run.hands_over_name || 'Artifact'}</h2>
              <span className="text-xs text-muted">from {stage.name}{run.attempt > 1 ? `, attempt ${run.attempt}` : ''} · {capitalName(name(run.submitted_by ?? run.doer))} · <When at={run.submitted_at} /></span>
              {reviewing?.id === stage.id && <span className="tracks-tint-warn rounded-full px-2 text-xs font-medium">Yours to review</span>}
            </div>
            {run.content ? <Artifact run={run} name={name} now={now} open /> : <p className="text-sm text-muted">{stage.name} was finished with nothing to hand over.</p>}
            {reviewing?.id === stage.id && <Decide id={item.entity_id} next={next} back={stage} />}
          </section>
        ))}
      </div>
    </div>
  );
}
