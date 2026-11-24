"""Comment anchors (STACKS_TDD.md, Comments and anchors). Pure: no I/O.

`react_frontend/anchors.ts` is the same algorithm. Both are held equal by
`tests/anchor_fixtures.json`; change them together. Offsets count code
points, which is what a Python `str` indexes.
"""
from typing import Optional

from graphcore.public.errors import Conflict

CONTEXT = 32
WINDOW = 256


def occurrences(text: str, part: str) -> list[int]:
    """Every offset where `part` starts in `text`, overlapping ones included."""
    found, at = [], text.find(part)
    while at != -1:
        found.append(at)
        at = text.find(part, at + 1)
    return found


def _nearest(offsets: list[int], target: int) -> int:
    return min(offsets, key=lambda at: (abs(at - target), at))


def make_anchor(body: str, quote: str, version: int, start: Optional[int] = None) -> dict:
    """The anchor of a new thread on `quote` in `body`. `start` picks among
    several occurrences, the nearest one winning; with none given, the quote
    must occur exactly once."""
    found = occurrences(body, quote)
    if not found:
        raise Conflict("The quoted text is not in the document; quote it exactly as the body has it", occurrences=0)
    if start is None and len(found) > 1:
        raise Conflict(
            f"The quoted text occurs {len(found)} times; quote more of it, or pass `start`",
            occurrences=len(found),
        )
    at = _nearest(found, start) if start is not None else found[0]
    end = at + len(quote)
    return {
        'quote': quote,
        'prefix': body[max(0, at - CONTEXT):at],
        'suffix': body[end:end + CONTEXT],
        'start': at,
        'version': version,
    }


def fuzzy_bound(quote: str) -> int:
    return max(1, (2 * len(quote)) // 5)


def _word(ch: str) -> bool:
    return ch.isalnum() or ch == '_'


def _whole_words(body: str, start: int, end: int) -> tuple[int, int]:
    """Widen a fuzzy match that stops inside a word to that word's edges."""
    while 0 < start < len(body) and _word(body[start - 1]) and _word(body[start]):
        start -= 1
    while 0 < end < len(body) and _word(body[end - 1]) and _word(body[end]):
        end += 1
    return start, end


def _fuzzy(text: str, quote: str, offset: int, near: int) -> Optional[tuple[int, int, int]]:
    """The substring of `text` closest to `quote` by edit distance, within
    `fuzzy_bound`, as (distance, start, end) shifted by `offset`."""
    m, n, bound = len(quote), len(text), fuzzy_bound(quote)
    prev = [(0, j) for j in range(n + 1)]
    for i in range(1, m + 1):
        cur = [(i, 0)]
        for j in range(1, n + 1):
            best = (prev[j - 1][0] + (quote[i - 1] != text[j - 1]), prev[j - 1][1])
            if prev[j][0] + 1 < best[0]:
                best = (prev[j][0] + 1, prev[j][1])
            if cur[j - 1][0] + 1 < best[0]:
                best = (cur[j - 1][0] + 1, cur[j - 1][1])
            cur.append(best)
        prev = cur
    candidates = [(cost, offset + begin, offset + j) for j, (cost, begin) in enumerate(prev) if cost <= bound and j > begin]
    if not candidates:
        return None
    return min(candidates, key=lambda c: (c[0], abs(c[1] - near), c[1], c[2]))


def resolve(anchor: dict, body: str) -> Optional[dict]:
    """Where `anchor` sits in `body`: `{start, end, match}` with `match` one of
    `exact`, `quote` or `fuzzy`, or None when the thread is detached."""
    quote, near = anchor['quote'], anchor['start']
    prefix, suffix = anchor.get('prefix', ''), anchor.get('suffix', '')
    found = occurrences(body, prefix + quote + suffix)
    if found:
        at = _nearest([f + len(prefix) for f in found], near)
        return {'start': at, 'end': at + len(quote), 'match': 'exact'}
    found = occurrences(body, quote)
    if found:
        at = _nearest(found, near)
        return {'start': at, 'end': at + len(quote), 'match': 'quote'}
    width = max(WINDOW, 2 * len(quote))
    center = min(near, len(body))
    lo, hi = max(0, center - width), min(len(body), center + len(quote) + width)
    best = _fuzzy(body[lo:hi], quote, lo, near)
    if best is None:
        return None
    start, end = _whole_words(body, best[1], best[2])
    return {'start': start, 'end': end, 'match': 'fuzzy'}
