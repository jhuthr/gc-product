import { act, cleanup, render } from '@testing-library/react';
import { useState } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { shownIn, useShownInAddress } from '../hooks/address';

const ITEM_A = 'gc://z9xs2xn2a7/aaaaaaaaaaaa';
const ITEM_B = 'gc://z9xs2xn2a7/bbbbbbbbbbbb';

let location = '';
let open: (id: string | null) => void = () => undefined;
let go: (to: string) => void = () => undefined;
let shown: string | null = null;

function Board({ own = null }: { own?: string | null }) {
  const [selected, setSelected] = useState<string | null>(own);
  useShownInAddress(selected, setSelected, own);
  const at = useLocation();
  const navigate = useNavigate();
  location = `${at.pathname}${at.search}`;
  open = setSelected;
  go = (to) => navigate(to);
  shown = selected;
  return null;
}

const show = (at: string, own: string | null = null) => render(
  <MemoryRouter initialEntries={[at]}><Routes><Route path="*" element={<Board own={own} />} /></Routes></MemoryRouter>,
);

describe('the open item in the address (WAY-198)', () => {
  afterEach(cleanup);

  it('names the item opened over a project, and drops it when it closes', () => {
    show('/e/z9xs2xn2a7/project00000');
    act(() => open(ITEM_A));
    expect(location).toBe('/e/z9xs2xn2a7/project00000?shows=z9xs2xn2a7%2Faaaaaaaaaaaa');
    act(() => open(null));
    expect(location).toBe('/e/z9xs2xn2a7/project00000');
  });

  it('opens the item an address names, and follows a new address', () => {
    show('/e/z9xs2xn2a7/project00000?shows=z9xs2xn2a7/aaaaaaaaaaaa');
    expect(shown).toBe(ITEM_A);
    act(() => go('/e/z9xs2xn2a7/project00000?shows=z9xs2xn2a7/bbbbbbbbbbbb'));
    expect(shown).toBe(ITEM_B);
  });

  it("adds nothing to an item's own page, and names another item opened there", () => {
    show('/e/z9xs2xn2a7/aaaaaaaaaaaa', ITEM_A);
    expect(location).toBe('/e/z9xs2xn2a7/aaaaaaaaaaaa');
    act(() => open(ITEM_B));
    expect(location).toBe('/e/z9xs2xn2a7/aaaaaaaaaaaa?shows=z9xs2xn2a7%2Fbbbbbbbbbbbb');
  });

  it('takes no entity from a malformed parameter', () => {
    expect(shownIn(new URLSearchParams('shows=gc://x'))).toBeNull();
    expect(shownIn(new URLSearchParams('shows=z9xs2xn2a7%2Faaaaaaaaaaaa'))).toBe(ITEM_A);
  });
});
