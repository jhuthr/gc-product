// What each tab of a layout shows, drawn small, for the layout builder's picture of an item.

import { SECTIONS, linkable, tabName, type Section, type WorkItemTypeEntity } from '../model';
import { LABEL } from '../ui';
import { TabIcon, TypeIcon } from '../ui/icons';
import { type Draft } from './layoutDraft';

const Bar = ({ className = 'w-full' }: { className?: string }) => <span aria-hidden className={`block h-2 rounded-full bg-fg/10 ${className}`} />;
const Lines = ({ widths }: { widths: string[] }) => <div className="flex flex-col gap-2">{widths.map((width, index) => <Bar key={index} className={width} />)}</div>;

export function TabPreview({ tab, type, sections, tabs }: { tab: Draft; type: WorkItemTypeEntity; sections: Section[]; tabs: Draft[] }) {
  switch (tab.kind) {
    case 'stages': return <StagesPreview type={type} />;
    case 'overview': return <OverviewPreview type={type} sections={sections} tabs={tabs} />;
    case 'agent': return (
      <div className="flex h-full min-h-[22rem] flex-col gap-4 p-4 md:p-5">
        <div className="flex max-w-[80%] gap-2.5"><span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line font-mono text-[9px] text-muted">At</span><div className="flex flex-1 flex-col gap-2 pt-1.5"><Bar /><Bar className="w-4/5" /><Bar className="w-2/5" /></div></div>
        <div className="ml-auto flex w-3/5 flex-col gap-2 rounded-window bg-accent/10 p-3"><Bar className="bg-accent/25" /><Bar className="w-3/4 bg-accent/25" /></div>
        <div className="flex max-w-[80%] gap-2.5"><span className="flex size-6 shrink-0 items-center justify-center rounded-full border border-line font-mono text-[9px] text-muted">At</span><div className="flex flex-1 flex-col gap-2 pt-1.5"><Bar className="w-11/12" /><Bar className="w-3/5" /></div></div>
        <div className="mt-auto flex h-10 items-center rounded-window border border-line px-3 text-xs text-muted">Message the agent</div>
      </div>
    );
    case 'artifacts': return (
      <div className="flex flex-col gap-3 p-4 md:p-5">
        {[['Plan', 'Document'], ['Build', 'Pull request']].map(([stage, what], index) => (
          <div key={stage} className="flex flex-col gap-2.5 rounded-window border border-line p-3.5">
            <p className="text-xs"><span className="font-semibold text-fg">{what}</span><span className="text-muted"> from {stage} · 2h ago</span></p>
            {index === 0 ? <Lines widths={['w-full', 'w-11/12', 'w-3/4']} /> : <span className="w-fit rounded-control border border-line px-2 py-1 font-mono text-[11px] text-muted">github.com/acme/billing/pull/42</span>}
          </div>
        ))}
      </div>
    );
    case 'sandbox': return (
      <div className="flex flex-col gap-3 p-4 md:p-5">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-control bg-surface-2 text-muted"><TabIcon tab={tab} /></span>
          <span className="text-sm font-semibold">Example sandbox</span><span className="rounded-full bg-surface-2 px-2 text-xs text-muted">running</span>
        </div>
        <div className="flex flex-col gap-1 rounded-control bg-fg p-3 font-mono text-[11px] leading-5 text-on-fg">
          <span>$ npm test</span><span className="opacity-70">42 passed, 0 failed</span><span>$ npm run dev</span><span className="opacity-70">ready on :3000</span>
        </div>
        <Lines widths={['w-2/3', 'w-1/2']} />
      </div>
    );
    case 'linked': {
      const what = linkable(tab.accepts);
      return (
        <div className="flex h-full min-h-[22rem] flex-col">
          <div className="flex h-10 items-center gap-2 border-b border-line-soft px-3 text-sm">
            <span className="shrink-0 text-muted"><TypeIcon type={tab.accepts} /></span><span className="min-w-0 truncate font-medium">The {tabName(tab).toLowerCase()} each item links</span>
            <span className="shrink-0 text-xs text-muted max-sm:hidden">{what.name}</span><span className="flex-1" /><span className="text-xs text-muted">Change</span>
          </div>
          {tab.accepts === 'stacks.Document' ? (
            <div className="flex-1 bg-canvas p-4 md:p-6">
              <div className="mx-auto flex max-w-xl flex-col gap-3 rounded-window border border-line bg-surface p-5">
                <Bar className="h-3 w-1/2 bg-fg/20" /><Lines widths={['w-full', 'w-full', 'w-11/12', 'w-4/5']} /><Bar className="mt-2 h-2.5 w-1/3 bg-fg/15" /><Lines widths={['w-full', 'w-3/4']} />
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col gap-3 p-4 md:p-5">
              <div className="flex items-center gap-2"><span className="flex size-8 items-center justify-center rounded-control bg-surface-2 text-muted"><TypeIcon type={tab.accepts} /></span><Bar className="h-2.5 w-1/3 bg-fg/15" /></div>
              <div className="grid flex-1 grid-cols-3 gap-3">{[0, 1, 2].map((each) => <div key={each} className="rounded-window border border-line-soft bg-surface-2/50" />)}</div>
            </div>
          )}
        </div>
      );
    }
  }
}

/** The stages tab, small: the type's stages left to right, the one in progress picked, its card below. */
function StagesPreview({ type }: { type: WorkItemTypeEntity }) {
  if (!type.stages.length) return <p className="p-5 text-sm text-muted">{type.name} has no stages: the tab shows whether the item is open or done.</p>;
  const steps = [...type.stages.slice(0, 5).map((stage) => stage.name), 'Done'];
  const at = Math.min(1, type.stages.length - 1);
  return (
    <div className="flex flex-col">
      <ol className="flex overflow-hidden border-b border-line-soft px-2 pb-2 pt-3">
        {steps.map((step, index) => (
          <li key={`${step}-${index}`} className={`relative flex min-w-0 flex-1 flex-col items-center gap-1 rounded-control px-1 pb-1.5 pt-0.5 ${index === at ? 'bg-accent/10' : ''}`}>
            <span className="flex w-full items-center">
              <span className={`h-px flex-1 ${index === 0 ? 'opacity-0' : index <= at ? 'bg-fg/35' : 'bg-fg/12'}`} />
              <span className={`mx-1 size-3 shrink-0 rounded-full border-[1.5px] ${index < at ? 'border-transparent bg-fg/55' : index === at ? 'border-warn bg-warn' : 'border-fg/25'}`} />
              <span className={`h-px flex-1 ${index === steps.length - 1 ? 'opacity-0' : index < at ? 'bg-fg/35' : 'bg-fg/12'}`} />
            </span>
            <span className={`max-w-full truncate text-[11px] ${index <= at ? 'font-semibold text-fg' : 'text-muted'}`}>{step}</span>
            {index < at && <span className="flex items-center gap-1 text-[10px] font-medium text-accent"><TabIcon tab={{ kind: 'artifacts' }} />Plan</span>}
            {index === at && <span className="tracks-tint-warn rounded-full px-1.5 text-[10px] font-semibold">Your turn</span>}
          </li>
        ))}
      </ol>
      <div className="p-4 md:p-5">
        <div className="overflow-hidden rounded-window border border-line">
          <div className="tracks-tint-warn px-3 py-1.5"><span className={LABEL}>Your turn</span></div>
          <div className="flex flex-col gap-2 p-3"><span className="text-sm font-semibold">{type.stages[at].name}</span><Bar className="w-2/3" /><Lines widths={['w-full', 'w-5/6']} /><span className="mt-1 h-7 w-32 rounded-control bg-fg/80" /></div>
        </div>
        <p className="mt-3 text-xs text-muted">Picking a finished stage opens what it produced here, under the row.</p>
      </div>
    </div>
  );
}

function OverviewPreview({ type, sections, tabs }: { type: WorkItemTypeEntity; sections: Section[]; tabs: Draft[] }) {
  const linked = tabs.filter((each) => each.kind === 'linked');
  const ownTab = tabs.some((each) => each.kind === 'stages');
  const stageList = type.stages.length ? (
        <ol className="flex flex-col gap-2">
          {type.stages.slice(0, 5).map((stage, index) => (
            <li key={stage.id} className="flex items-center gap-2.5 text-xs">
              <span className={`size-3 shrink-0 rounded-full border-[1.5px] ${index < 1 ? 'border-transparent bg-fg/55' : index === 1 ? 'border-accent' : 'border-fg/25'}`} />
              <span className={index === 1 ? 'font-semibold text-fg' : 'text-muted'}>{stage.name}</span>
              {stage.kind === 'review' && <span className="rounded-full border border-line px-1.5 text-[10px] text-muted">Review</span>}
            </li>
          ))}
        </ol>
  ) : <p className="text-xs text-muted">This type has no stages.</p>;
  const block = (section: Section) => {
    const name = SECTIONS.find((each) => each.id === section)!.name;
    const body = {
      description: <Lines widths={['w-full', 'w-11/12', 'w-2/3']} />,
      items: <div className="flex flex-col gap-2">{['w-2/3', 'w-1/2'].map((width) => <div key={width} className="flex items-center gap-2"><span className="size-3 rounded-[3px] border border-fg/25" /><Bar className={width} /></div>)}</div>,
      comments: <div className="flex gap-2.5"><span className="size-6 shrink-0 rounded-full bg-surface-2" /><div className="flex flex-1 flex-col gap-2 rounded-window border border-line-soft p-2.5"><Bar className="w-3/4" /><Bar className="w-1/3" /></div></div>,
    }[section];
    return <div key={section} className="flex flex-col gap-2.5"><p className={`${LABEL} text-muted`}>{name}</p>{body}</div>;
  };
  const stagesFirst = (
    <div className="flex flex-col gap-2.5">
      <p className={`${LABEL} text-muted`}>Stages · first, without a tab of their own</p>
      {type.stages.length ? (
        <>
          <div className="overflow-hidden rounded-window border border-line">
            <div className="tracks-tint-warn px-3 py-1.5"><span className={LABEL}>Your turn</span></div>
            <div className="flex flex-col gap-2 p-3"><span className="text-sm font-semibold">{type.stages[Math.min(1, type.stages.length - 1)].name}</span><Bar className="w-2/3" /><span className="mt-1 h-7 w-32 rounded-control bg-fg/80" /></div>
          </div>
          {stageList}
        </>
      ) : stageList}
    </div>
  );
  return (
    <div className="grid gap-6 p-4 md:p-5 @lg:grid-cols-[minmax(0,1fr)_11rem]">
      <div className="flex min-w-0 flex-col gap-6">
        {!ownTab && stagesFirst}
        {sections.map(block)}
      </div>
      <div className="flex flex-col gap-2.5 @lg:order-none">
        {['Horizon', 'Owner', 'Agent', 'Labels'].map((field) => (
          <div key={field} className="grid grid-cols-[4rem_1fr] items-center gap-2"><span className="text-[11px] text-muted">{field}</span><span className="h-6 rounded-control border border-line-soft" /></div>
        ))}
        {linked.length > 0 && (
          <div className="mt-2 flex flex-col gap-1.5">
            <p className={`${LABEL} text-muted`}>Linked</p>
            {linked.map((each) => <span key={each.uid} className="flex items-center gap-1.5 text-xs text-muted"><TypeIcon type={each.accepts} />{tabName(each)}</span>)}
          </div>
        )}
      </div>
    </div>
  );
}
