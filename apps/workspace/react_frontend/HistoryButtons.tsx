import type { MouseEvent } from 'react';
import { useEntities } from '@graphcore/react-kernel';

import { useCanvas } from './controller';
import { useHistoryTargets, type WindowHistory } from './history';
import { NextIcon, PrevIcon } from './icons';
import { useWindowApp, type WindowEntity } from './shared';

/**
 * Where the pair sits: the focused window's bar, in its app's hue; the
 * workspace's name box on the canvas; the phone's window bar, at tap size.
 */
export type HistoryButtonsPlace = 'window' | 'canvas' | 'phone';

// An enabled button sits on a tile of its own, so the pair reads as controls at a glance; a disabled one is
// a faint chevron with no tile.
const LOOKS: Record<HistoryButtonsPlace, { button: string; icon: number }> = {
  window: {
    button: 'nodrag flex h-6 w-7 items-center justify-center rounded-control text-on-app enabled:bg-on-app/20 enabled:hover:bg-on-app/30 disabled:opacity-35',
    icon: 16,
  },
  canvas: {
    button: 'flex h-7 w-7 items-center justify-center rounded-control text-fg enabled:bg-fg/8 enabled:hover:bg-fg/14 disabled:text-muted disabled:opacity-40',
    icon: 18,
  },
  phone: {
    button: 'flex size-tap shrink-0 items-center justify-center rounded-control text-on-app enabled:[&>svg]:rounded-control enabled:[&>svg]:bg-on-app/20 enabled:hover:[&>svg]:bg-on-app/30 [&>svg]:p-1 disabled:opacity-35',
    icon: 28,
  },
};

/** "Back to STACKS / Roadmap": the app as the window's bar names it, and the window's title, or its path when it has none. */
export function historyLabel(verb: 'Back' | 'Forward', win: WindowEntity | null | undefined, app: { label: string } | null): string {
  if (!win) return verb;
  const name = win.title || win.path;
  return `${verb} to ${app ? `${app.label.toUpperCase()} / ` : ''}${name}`;
}

function HistoryButton({ verb, target, place, onGo }: { verb: 'Back' | 'Forward'; target: string | null; place: HistoryButtonsPlace; onGo: () => void }) {
  // Read as a list, not with `useEntity`: the target's window node does not render for this.
  const [win] = useEntities(target ? [target] : []) as Array<WindowEntity | undefined>;
  const app = useWindowApp(win ?? null);
  const label = historyLabel(verb, target ? win : null, app);
  const { button, icon } = LOOKS[place];
  const go = (event: MouseEvent) => {
    event.stopPropagation();
    onGo();
  };
  return (
    <button type="button" aria-label={label} title={label} disabled={!target} data-testid={`history-${verb.toLowerCase()}`}
      onClick={go} onDoubleClick={(event) => event.stopPropagation()} className={button}>
      {verb === 'Back' ? <PrevIcon size={icon} /> : <NextIcon size={icon} />}
    </button>
  );
}

/**
 * Back and Forward between the windows moved between in this tab, as a
 * browser's buttons move between pages. Each is disabled when there is
 * nowhere to go, and names the window it goes to.
 */
export function HistoryButtons({ history, place, onBack, onForward }: {
  history: WindowHistory;
  place: HistoryButtonsPlace;
  onBack: () => void;
  onForward: () => void;
}) {
  const { back, forward } = useHistoryTargets(history);
  return (
    <span role="group" aria-label="Window history" data-testid={`history-${place}`} className={`flex shrink-0 items-center ${place === 'phone' ? '' : 'gap-0.5'}`}>
      <HistoryButton verb="Back" target={back} place={place} onGo={onBack} />
      <HistoryButton verb="Forward" target={forward} place={place} onGo={onForward} />
    </span>
  );
}

/** The canvas's pair, in the workspace's name box: it moves the camera to the window and leaves the canvas as it is. */
export function CanvasHistoryButtons() {
  const canvas = useCanvas();
  return <HistoryButtons history={canvas.history} place="canvas" onBack={canvas.goBack} onForward={canvas.goForward} />;
}
