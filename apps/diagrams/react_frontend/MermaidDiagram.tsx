import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { themeVariables, tokensAt } from './theme';

type Mermaid = typeof import('mermaid').default;
let loading: Promise<Mermaid> | null = null;
/** Mermaid is large: it loads the first time a diagram is drawn, never with an app that shows none. */
const loadMermaid = () => (loading ??= import('mermaid').then((m) => m.default));

let drawn = 0;
const MIN_SCALE = 0.6;

const isDark = () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';

/** Whether the page is dark: `data-theme` on <html> (docs/APP_STYLING.md, Light and dark). */
function useDark(): boolean {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDark()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/**
 * Draws Mermaid source with the shared tokens, in light and dark. The one
 * renderer: a diagram's page, every embed and the public render page all use it.
 * `securityLevel: 'strict'` keeps scripts, HTML labels and click handlers in
 * source from running.
 */
export function MermaidDiagram({ source, className = '', onDrawn }: { source: string; className?: string; onDrawn?: (ok: boolean) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const dark = useDark();

  // A diagram keeps its natural size where it fits. Wider than its place, it shrinks to fit, but no
  // further than MIN_SCALE so its text stays readable; past that it scrolls sideways.
  useLayoutEffect(() => {
    const drawnSvg = ref.current?.querySelector('svg');
    const frame = drawnSvg?.parentElement;
    const box = drawnSvg?.viewBox?.baseVal;
    if (!drawnSvg || !frame || !box?.width) return undefined;
    drawnSvg.style.maxWidth = 'none';
    drawnSvg.removeAttribute('height');
    const fit = () => {
      const room = frame.clientWidth;
      const width = box.width <= room ? box.width : Math.max(room, box.width * MIN_SCALE);
      drawnSvg.style.width = `${width}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [svg]);

  useEffect(() => {
    let live = true;
    void (async () => {
      const mermaid = await loadMermaid();
      if (!live || !ref.current) return;
      const font = getComputedStyle(ref.current).fontFamily || 'ui-sans-serif, system-ui, sans-serif';
      mermaid.initialize({
        startOnLoad: false, securityLevel: 'strict', theme: 'base',
        themeVariables: themeVariables(tokensAt(ref.current), font),
        flowchart: { curve: 'basis', padding: 12 },
      });
      try {
        const { svg: drawnSvg } = await mermaid.render(`gc-mermaid-${(drawn += 1)}`, source);
        if (!live) return;
        setSvg(drawnSvg);
        setProblem(null);
        onDrawn?.(true);
      } catch (error) {
        if (!live) return;
        setProblem(String((error as Error)?.message ?? error));
        onDrawn?.(false);
      }
    })();
    return () => { live = false; };
  }, [source, dark, onDrawn]);

  return (
    <div ref={ref} className={`gc-mermaid min-w-0 max-w-full ${className}`} data-drawn={svg ? 'yes' : problem ? 'error' : 'no'}>
      {problem ? (
        <pre role="alert" className="whitespace-pre-wrap rounded-control bg-bad/10 p-3 text-xs text-bad">{problem}</pre>
      ) : svg ? (
        <div className="min-w-0 max-w-full overflow-x-auto [&_svg]:mx-auto [&_svg]:h-auto" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="h-40 animate-pulse rounded-control bg-surface-2" aria-label="Drawing the diagram" />
      )}
    </div>
  );
}
