/**
 * Mermaid's colors from the shared tokens (docs/APP_STYLING.md), read where
 * the diagram is drawn: an embedded diagram takes the accent of the app
 * showing it. Tokens are hex colors, so mixing them is plain arithmetic.
 */

const TOKENS = ['surface', 'surface-2', 'line', 'fg', 'muted', 'accent', 'on-accent', 'canvas'] as const;
type Token = (typeof TOKENS)[number];

export function tokensAt(element: Element): Record<Token, string> {
  const style = getComputedStyle(element);
  return Object.fromEntries(TOKENS.map((t) => [t, style.getPropertyValue(`--color-${t}`).trim()])) as Record<Token, string>;
}

const rgb = (hex: string): [number, number, number] | null => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

/** `amount` of `top` over `base`, as hex; `base` when either isn't a hex color. */
export function mix(top: string, base: string, amount: number): string {
  const a = rgb(top), b = rgb(base);
  if (!a || !b) return base;
  return '#' + a.map((v, i) => Math.round(v * amount + b[i] * (1 - amount)).toString(16).padStart(2, '0')).join('');
}

/** Mermaid `base` theme variables from the tokens. */
export function themeVariables(t: Record<Token, string>, font: string) {
  const node = mix(t.accent, t.surface, 0.1);
  return {
    fontFamily: font,
    fontSize: '14px',
    background: t.surface,
    mainBkg: node,
    primaryColor: node,
    primaryTextColor: t.fg,
    primaryBorderColor: mix(t.accent, t.surface, 0.7),
    secondaryColor: t['surface-2'],
    secondaryTextColor: t.fg,
    secondaryBorderColor: t.line,
    tertiaryColor: t.surface,
    tertiaryTextColor: t.fg,
    tertiaryBorderColor: t.line,
    lineColor: t.muted,
    textColor: t.fg,
    nodeTextColor: t.fg,
    edgeLabelBackground: t.surface,
    clusterBkg: t['surface-2'],
    clusterBorder: t.line,
    titleColor: t.fg,
    noteBkgColor: t['surface-2'],
    noteTextColor: t.fg,
    noteBorderColor: t.line,
    actorBkg: node,
    actorBorder: mix(t.accent, t.surface, 0.7),
    actorTextColor: t.fg,
    actorLineColor: t.muted,
    signalColor: t.fg,
    signalTextColor: t.fg,
    labelBoxBkgColor: t['surface-2'],
    labelBoxBorderColor: t.line,
    labelTextColor: t.fg,
    sequenceNumberColor: t['on-accent'],
    activationBkgColor: t['surface-2'],
    activationBorderColor: t.line,
  };
}
