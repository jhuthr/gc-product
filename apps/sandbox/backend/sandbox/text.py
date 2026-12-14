"""Text that came from a machine, shown to an agent as data: in a code block or a code span it cannot end
by itself, so nothing in it reads as the page's or the result's own words."""
from __future__ import annotations

import re

_TICKS = re.compile(r'`+')


def _longest_run(text: str) -> int:
    return max((len(run) for run in _TICKS.findall(text)), default=0)


def fenced(text: str, language: str = '') -> str:
    """Text as a code block, with a fence longer than any run of backticks the text holds."""
    fence = '`' * max(3, _longest_run(text) + 1)
    return f"{fence}{language}\n{text.rstrip()}\n{fence}"


def one_line(text: str, limit: int = 200) -> str:
    """Text on one line, cut to fit."""
    line = ' '.join(str(text or '').split())
    return line if len(line) <= limit else line[:limit].rstrip() + '…'


def span(text: str, limit: int = 200) -> str:
    """One line of text as a code span, delimited by more backticks than any run inside."""
    line = one_line(text, limit)
    ticks = '`' * (_longest_run(line) + 1)
    pad = ' ' if line.startswith('`') or line.endswith('`') else ''
    return f"{ticks}{pad}{line}{pad}{ticks}"
