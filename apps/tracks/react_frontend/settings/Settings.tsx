// A project's settings for the two things its board is made of: its horizons (when work is meant to happen)
// and its work item types, each with the stages an item of it goes through, drawn as a pipeline.

import { useState } from 'react';

import { TracksStrategies } from '../generated/strategies';
import { useAct } from '../hooks/act';
import { useAgents } from '../hooks/board';
import { useMyDefaultAgent } from '../item/Agent';
import { plural, type Board } from '../model';
import { Button, FOCUS, LABEL } from '../ui';
import { Modal, Picker } from '../ui/floating';
import { PlusIcon } from '../ui/icons';
import { Face, TypeMark } from '../ui/marks';
import { Artifacts } from './Artifacts';
import { Horizons } from './Horizons';
import { TypeCatalog } from './TypeCatalog';
import { TypeEditor } from './TypeEditor';

const HORIZONS = '\u0000horizons';
const ARTIFACTS = '\u0000artifacts';
const YOU = '\u0000you';
const CATALOG = '\u0000catalog';

export function Settings({ board, initial, onClose, onLayout }: { board: Board; initial?: string | null; onClose: () => void; onLayout: (slug: string) => void }) {
  const [at, setAt] = useState(initial && board.types.some((type) => type.slug === initial) ? initial : initial === 'horizons' ? HORIZONS : initial === 'artifacts' ? ARTIFACTS : initial === 'catalog' ? CATALOG : board.types[0]?.slug ?? HORIZONS);
  const type = board.types.find((each) => each.slug === at);
  const row = (on: boolean) => `flex h-9 shrink-0 items-center gap-2 rounded-control px-2 text-left text-sm touch:h-tap ${FOCUS} ${on ? 'bg-accent/10 font-semibold shadow-[inset_3px_0_0_var(--color-accent)]' : 'hover:bg-surface-2'}`;

  return (
    <Modal title="Project settings" onClose={onClose} width="max-w-4xl" bodyClassName="flex h-[min(38rem,72dvh)] flex-col md:flex-row"
      footer={<Button kind="primary" onClick={onClose}>Done</Button>}>
      <nav aria-label="Settings" className="flex w-full shrink-0 gap-0.5 overflow-x-auto border-b border-line p-2 md:w-52 md:flex-col md:overflow-y-auto md:border-b-0 md:border-r">
        <button type="button" aria-current={at === HORIZONS} onClick={() => setAt(HORIZONS)} className={row(at === HORIZONS)}>
          <span className="min-w-0 flex-1 truncate">Horizons</span>
          <span className="hidden font-mono text-[11px] text-muted md:inline">{board.project.horizons.length}</span>
        </button>
        <button type="button" aria-current={at === ARTIFACTS} onClick={() => setAt(ARTIFACTS)} className={row(at === ARTIFACTS)}>
          <span className="min-w-0 flex-1 truncate">Artifacts</span>
          <span className="hidden font-mono text-[11px] text-muted md:inline">{(board.project.artifacts ?? []).length}</span>
        </button>
        <button type="button" aria-current={at === YOU} onClick={() => setAt(YOU)} className={row(at === YOU)}>
          <span className="min-w-0 flex-1 truncate">Your agent</span>
        </button>
        <p className={`${LABEL} hidden px-2 pb-1 pt-3 text-muted md:block`}>Types</p>
        {board.types.map((each) => (
          <button key={each.slug} type="button" aria-current={each.slug === at} onClick={() => setAt(each.slug)} className={row(each.slug === at)}>
            <span aria-hidden className="flex"><TypeMark type={each} /></span>
            <span className="min-w-0 flex-1 truncate">{each.name}</span>
            <span className="hidden font-mono text-[11px] text-muted md:inline" title={each.stages.length ? plural(each.stages.length, 'stage') : 'No stages'}>{each.stages.length || '–'}</span>
          </button>
        ))}
        <button type="button" aria-current={at === CATALOG} onClick={() => setAt(CATALOG)} className={`${row(at === CATALOG)} ${at === CATALOG ? '' : 'text-muted hover:text-fg'} md:mt-1`}><PlusIcon />Add type</button>
      </nav>
      {at === HORIZONS ? <Horizons board={board} /> : at === CATALOG ? <TypeCatalog board={board} onAdded={setAt} /> : at === YOU ? <You board={board} /> : at === ARTIFACTS ? <Artifacts board={board} /> : type ? <TypeEditor key={type.entity_id} board={board} type={type} onArtifacts={() => setAt(ARTIFACTS)} onLayout={() => onLayout(type.slug)} onDeleted={() => setAt(board.types.find((each) => each.slug !== type.slug)?.slug ?? HORIZONS)} /> : null}
    </Modal>
  );
}

// --- your agent ------------------------------------------------------------

/** The reader's own default agent, for every project: what Tracks starts on their items when an item names no agent. */
function You({ board }: { board: Board }) {
  const { act, busy } = useAct();
  const agents = useAgents(board);
  const current = useMyDefaultAgent();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <section aria-label="Your default agent" className="flex flex-col gap-2">
        <h3 className={`${LABEL} text-muted`}>Your default agent</h3>
        <Picker label="Your default agent" className="w-64" value={current ?? 'none'} disabled={busy}
          onChange={(agent) => void act(TracksStrategies.setDefaultAgent(null, { agent: agent === 'none' ? null : agent }))}
          options={[{ value: 'none', label: 'None', icon: <Face id={null} agent /> }, ...agents.map((agent) => ({ value: agent.id, label: agent.name, icon: <Face id={agent.id} agent /> }))]} />
        <p className="max-w-prose text-xs text-muted">
          For your items in every project. When you start one of your items, or move it into its start horizon, and its type has a stage for the agent, Tracks starts this agent on it in a conversation kept inside the item (unless the item names another agent). It runs as you. Only you see this setting. Leave it at None to start agents by hand, or to work from Claude Code.
        </p>
      </section>
    </div>
  );
}
