"""Comment anchors (STACKS_TDD.md, Comments and anchors). Pure: no I/O.

`react_frontend/anchors.ts` is the same algorithm. Both are held equal by
`tests/anchor_fixtures.json`; change them together. Offsets count code
points, which is what a Python `str` indexes.
"""
from typing import Optional

from graphcore.public.errors import Conflict

CONTEXT = 32
WINDOW = 256
# The longest quote anchors took before quotes could span blocks. Anchors up
# to it resolve exactly as they always have; a longer one, which only a
# selection across many paragraphs makes, resolves by its ends (`_by_ends`),
# since an edit distance over thousands of characters is too slow to run.
LONG = 2000
# The longest quote a thread takes.
MAX_QUOTE = 10_000
# How much of each end of a long quote places it.
ENDS = 200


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


def distance(a: str, b: str) -> int:
    """Levenshtein distance."""
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i]
        for j in range(1, len(b) + 1):
            cur.append(min(prev[j - 1] + (a[i - 1] != b[j - 1]), prev[j] + 1, cur[j - 1] + 1))
        prev = cur
    return prev[-1]


def _between_context(body: str, anchor: dict) -> Optional[tuple[int, int]]:
    """The passage between the anchor's unchanged prefix and suffix, when it is
    within `fuzzy_bound` of the quote: an edit inside the passage keeps all of it."""
    quote, near = anchor['quote'], anchor['start']
    prefix, suffix = anchor.get('prefix', ''), anchor.get('suffix', '')
    if not prefix and not suffix:
        return None
    bound = fuzzy_bound(quote)
    starts = [p + len(prefix) for p in occurrences(body, prefix)] if prefix else [0]
    best = None
    for start in starts:
        if suffix:
            end = body.find(suffix, start)
            if end == -1:
                continue
        else:
            end = len(body)
        if end - start > len(quote) + bound or distance(body[start:end], quote) > bound:
            continue
        if best is None or (abs(start - near), start) < (abs(best[0] - near), best[0]):
            best = (start, end)
    return best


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
    `exact`, `quote` or `fuzzy`, or None when the thread is detached. In order:
    the quote in its context; the edited passage between its unchanged context;
    the quote nearest its old offset; the closest fuzzy match near it."""
    quote, near = anchor['quote'], anchor['start']
    prefix, suffix = anchor.get('prefix', ''), anchor.get('suffix', '')
    found = occurrences(body, prefix + quote + suffix)
    if found:
        at = _nearest([f + len(prefix) for f in found], near)
        return {'start': at, 'end': at + len(quote), 'match': 'exact'}
    if len(quote) > LONG:
        return _by_ends(anchor, body)
    between = _between_context(body, anchor)
    if between is not None:
        return {'start': between[0], 'end': between[1], 'match': 'fuzzy'}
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


def _by_ends(anchor: dict, body: str) -> Optional[dict]:
    """A quote longer than `LONG` that is not in its context: the quote
    nearest its old offset, else the passage from where its first `ENDS`
    characters resolve to where its last `ENDS` resolve, each as an anchor of
    its own, when that passage is within `fuzzy_bound` of the quote's length.
    An edit anywhere between the ends keeps the whole passage."""
    quote, near = anchor['quote'], anchor['start']
    prefix, suffix = anchor.get('prefix', ''), anchor.get('suffix', '')
    found = occurrences(body, quote)
    if found:
        at = _nearest(found, near)
        return {'start': at, 'end': at + len(quote), 'match': 'quote'}
    head = resolve({'quote': quote[:ENDS], 'prefix': prefix, 'suffix': quote[ENDS:ENDS + CONTEXT], 'start': near}, body)
    tail = resolve({
        'quote': quote[-ENDS:], 'prefix': quote[-ENDS - CONTEXT:-ENDS], 'suffix': suffix,
        'start': near + len(quote) - ENDS,
    }, body)
    if head is None or tail is None or tail['end'] <= head['start']:
        return None
    if abs((tail['end'] - head['start']) - len(quote)) > fuzzy_bound(quote):
        return None
    return {'start': head['start'], 'end': tail['end'], 'match': 'fuzzy'}
