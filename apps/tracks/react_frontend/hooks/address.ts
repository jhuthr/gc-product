import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

const SHOWS = 'shows';
const ID_SEGMENTS = /^([0-9a-hjkmnp-tv-z]{10})\/([0-9a-hjkmnp-tv-z]{12})$/;

/** The entity a page's `shows` parameter names (`?shows=<backend id>/<local id>`), or null. */
export function shownIn(search: URLSearchParams): string | null {
  const match = ID_SEGMENTS.exec(search.get(SHOWS) ?? '');
  return match ? `gc://${match[1]}/${match[2]}` : null;
}

/**
 * Keeps the item open over a page in the page's address, as `?shows=`, so a workspace window names it and
 * the address opens it again. A new address opens what it names; opening another replaces the address.
 * `own` is the entity the page is already the address of (an item's own page), which needs no parameter.
 */
export function useShownInAddress(shown: string | null, show: (id: string) => void, own: string | null = null) {
  const [search, setSearch] = useSearchParams();
  const asked = shownIn(search);
  const wanted = shown && shown !== own ? shown : null;
  const seen = useRef<string | null | undefined>(undefined);
  const choose = useRef(show);
  choose.current = show;
  useEffect(() => {
    const before = seen.current;
    seen.current = asked;
    if (asked && asked !== before && asked !== shown) {
      choose.current(asked);
      return;
    }
    if (asked === wanted) return;
    setSearch((now) => {
      const next = new URLSearchParams(now);
      if (wanted) next.set(SHOWS, wanted.replace(/^gc:\/\//, ''));
      else next.delete(SHOWS);
      return next;
    }, { replace: true });
  }, [asked, shown, wanted, setSearch]);
}
