// Dev and test only: how many times each card has been drawn, so a render-count test (or a person in the console:
// `window.__tracksCardRenders`) can say how many cards an update drew. In a production build `import.meta.env.DEV`
// is false and the calls are removed. A render is counted when React calls the component, so Strict Mode's second
// call counts too.

export interface CardRenders { face: Map<string, number>; shell: Map<string, number> }
export const cardRenders: CardRenders = { face: new Map(), shell: new Map() };

/** Notes that the card of this item was drawn: `face` is the card itself, `shell` is its sortable wrapper. */
export function noteRender(part: keyof CardRenders, id: string): void {
  if (!import.meta.env.DEV) return;
  cardRenders[part].set(id, (cardRenders[part].get(id) ?? 0) + 1);
}

export function resetRenders(): void {
  cardRenders.face.clear();
  cardRenders.shell.clear();
}

/** The cards drawn since the last reset, and how many draws that was. */
export function rendered(part: keyof CardRenders = 'face'): { cards: number; draws: number } {
  return { cards: cardRenders[part].size, draws: [...cardRenders[part].values()].reduce((sum, n) => sum + n, 0) };
}

if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __tracksCardRenders: CardRenders }).__tracksCardRenders = cardRenders;
