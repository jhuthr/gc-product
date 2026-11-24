"""The syntax check every save of a diagram's source runs (DIAGRAMS_TDD.md, Syntax check).

Mermaid's own parser, in Node, through `apps/diagrams/checker/check.mjs`.
Parsing lays nothing out, so no browser is involved.
"""
import asyncio
import json
import shutil
from pathlib import Path

from django.conf import settings

from graphcore.public.errors import InvalidRequest

TIMEOUT_SECONDS = 20


def checker_dir() -> Path:
    configured = getattr(settings, 'DIAGRAMS_CHECKER_DIR', None)
    return Path(configured) if configured else Path(__file__).resolve().parents[2] / 'checker'


def problems() -> list[str]:
    """Why the check cannot run here, if it cannot: Node missing, or its packages not installed."""
    found = []
    if shutil.which('node') is None:
        found.append("Node is not installed; diagrams cannot be saved without the syntax check")
    folder = checker_dir()
    if not (folder / 'node_modules' / 'mermaid').is_dir() or not (folder / 'node_modules' / 'jsdom').is_dir():
        found.append(f"The syntax checker's packages are not installed: run `npm ci --prefix {folder}`")
    return found


async def check(source: str) -> str:
    """The diagram type of `source`, or `InvalidRequest` with Mermaid's message and line."""
    process = await asyncio.create_subprocess_exec(
        'node', str(checker_dir() / 'check.mjs'),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    try:
        out, err = await asyncio.wait_for(process.communicate(source.encode()), TIMEOUT_SECONDS)
    except TimeoutError:
        process.kill()
        raise RuntimeError("The diagram syntax check did not answer")
    try:
        result = json.loads(out)
    except json.JSONDecodeError:
        raise RuntimeError(f"The diagram syntax check failed: {err.decode()[-500:]}")
    if not result['ok']:
        raise InvalidRequest(f"The diagram does not parse: {result['error']}", parser=result['error'])
    return result['type']
