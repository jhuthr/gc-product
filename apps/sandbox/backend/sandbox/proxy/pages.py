"""The few pages the proxy serves itself, when there is no machine to answer.
Each stands alone: no script or style from anywhere else, light and dark."""
from __future__ import annotations

import html
import json
from typing import Optional

_STYLE = """
:root{color-scheme:light dark;--bg:#f7f7f5;--fg:#1c1d1a;--muted:#5f625b;--line:#dcddd6;--accent:#3f6b4f;--on:#fff}
@media(prefers-color-scheme:dark){:root{--bg:#161714;--fg:#ecede8;--muted:#a2a59c;--line:#33352f;--accent:#8fbf9f;--on:#10120f}}
*{box-sizing:border-box}html,body{height:100%}
body{margin:0;display:grid;place-items:center;background:var(--bg);color:var(--fg);
font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;padding:24px}
main{max-width:420px;text-align:center}
h1{font-size:18px;font-weight:600;margin:0 0 6px}
p{margin:0 0 18px;color:var(--muted)}
a.button{display:inline-block;padding:8px 16px;border-radius:8px;background:var(--accent);color:var(--on);
text-decoration:none;font-weight:600}
a.button:focus-visible{outline:2px solid var(--fg);outline-offset:2px}
small{display:block;margin-top:14px;color:var(--muted)}
"""


# The codes a page's own request is answered with while there is nothing to show yet: the machine's router's
# for a port nothing listens on, and the proxy's for a machine that does not answer (`app._unreachable`).
_WAITING = ('not_listening', 'unreachable')


def _again(seconds: int) -> str:
    """Asks for the same address every few seconds and reloads once the answer is not the proxy's own "not yet"."""
    return (
        '(function(){const w=' + json.dumps(list(_WAITING)) + ';function again(){fetch(location.href,'
        '{cache:"no-store",credentials:"same-origin",redirect:"manual"}).then(function(r){'
        'if(r.status!==502){location.reload();return}'
        'r.json().then(function(b){if(w.indexOf(b&&b.code)<0)location.reload();else later()},'
        'function(){location.reload()})},later)}function later(){setTimeout(again,' + str(seconds * 1000) + ')}later()})();'
    )


def page(title: str, text: str, *, state: str, action: Optional[tuple[str, str]] = None,
         web_origins: tuple[str, ...] = (), refresh: Optional[int] = None, note: str = '') -> str:
    """One of the proxy's own pages. `state` is told to the app page when this is shown in its frame."""
    button = ''
    if action is not None:
        label, href = action
        # The app page it leads to signs the person in. In a frame it opens a tab: the frame's page is the app's.
        button = f'<a class="button" href="{html.escape(href, quote=True)}" rel="noopener">{html.escape(label)}</a>'
    told = json.dumps({'source': 'gc-sandbox', 'state': state})
    origins = json.dumps(list(web_origins))
    return (
        '<!doctype html><html lang="en"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        # Without script, the page reloads itself; with it, it asks quietly and reloads only once there is
        # something else to show. A reload every few seconds would restart a screen reader each time, and a
        # page load counts as a person using the machine, so a tab left waiting would keep it on.
        + (f'<noscript><meta http-equiv="refresh" content="{int(refresh)}"></noscript>' if refresh else '')
        + f'<title>{html.escape(title)}</title><style>{_STYLE}</style></head><body><main>'
        f'<h1>{html.escape(title)}</h1><p>{html.escape(text)}</p>{button}'
        + (f'<small>{html.escape(note)}</small>' if note else '')
        + '</main><script>' + (_again(int(refresh)) if refresh else '') + 'if(window.parent!==window){for(const a of document.querySelectorAll("a.button"))'
        '{a.target="_blank"}for(const o of ' + origins + '){try{window.parent.postMessage('
        + told + ',o)}catch(e){}}}</script></body></html>'
    )
