"""Where a sandbox's windows and preview links are served: one host each on
the preview proxy's own domain, the same across stops and starts."""
from __future__ import annotations

from typing import Iterable

from sandbox import conf, keys


def origin(label: str) -> str:
    return f'{conf.preview_scheme()}://{label}.{conf.preview_domain()}'


def window_urls(sandbox_id: str) -> dict[str, str]:
    if not conf.preview_domain():
        return {}
    return {window: origin(keys.host_label(sandbox_id, window)) for window in keys.WINDOWS}


def mcp_url(sandbox_id: str) -> str:
    """Where an agent outside the sandbox reaches its browser: Playwright MCP, over Streamable HTTP."""
    if not conf.preview_domain():
        return ''
    return f'{origin(keys.host_label(sandbox_id, keys.MCP))}/mcp'


def preview_urls(sandbox_id: str, ports: Iterable[int]) -> dict[str, str]:
    if not conf.preview_domain():
        return {}
    return {str(port): f'{origin(keys.host_label(sandbox_id, port=port))}/' for port in ports}
