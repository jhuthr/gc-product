"""Agent views of the workspace app (WORKSPACE_TDD.md, Agent views and tools)."""
from graphcore.agent_frontend import agent_view, join_address, strategy_tool
from graphcore.agent_frontend.base.views import deployment_tools, deployments_section, routes_section

WORKSPACE = 'workspace.Workspace'
WINDOW = 'workspace.Window'


async def _my_workspaces(ctx) -> list:
    mine = await ctx.query(WORKSPACE, where={'owner': ctx.principal.principal_entity_id})
    mine = sorted(mine, key=lambda w: (w.name.lower(), w.entity_id))
    return ['## My workspaces', *([ctx.place(w.entity_id) for w in mine] or ["None yet. Create one with `create_workspace`."])]


async def _with_create(ctx, entity=None) -> list:
    return [strategy_tool('CreateWorkspace', takes_target=False, name='create_workspace')]


async def front_tools(ctx, entity=None) -> list:
    return [*await _with_create(ctx), *[t for t in await deployment_tools(ctx) if t.strategy != 'CreateWorkspace']]


@agent_view('home', tools=front_tools)
async def front(ctx) -> list:
    """The deployment's front page: the person's workspaces, then everything else here."""
    return [*await _my_workspaces(ctx), *routes_section(ctx), *await deployments_section(ctx)]


@agent_view('workspace.home', tools=_with_create)
async def home(ctx) -> list:
    return await _my_workspaces(ctx)


def _label(entry: dict) -> str:
    handle = entry.get('handle')
    return entry['label'] + (f" · {handle}" if handle and not entry.get('home') else '')


async def shown_apps(ctx, workspace) -> list[dict]:
    """The catalog entries a workspace shows, in its order; an address with no
    entry is left out. None shows every entry of the home connection."""
    catalog = await ctx.catalog()
    home = next(d['backend_id'] for d in catalog['deployments'] if d.get('home'))
    entries = {e['address']: {**e, 'home': e['backend_id'] == home} for e in catalog['entries']}
    if workspace.apps is None:
        return [e for e in entries.values() if e['home']]
    return [entries[a] for a in workspace.apps if a in entries]


def shows(window) -> str:
    """The address an agent opens to see what `window` shows."""
    return join_address(window.backend_id, window.path)


async def workspace_tools(ctx, workspace) -> list:
    return [
        strategy_tool('OpenWindow', name='open_window', bind=workspace.entity_id),
        strategy_tool('UpdateWorkspace', name='update', bind=workspace.entity_id),
    ]


@agent_view('workspace.workspace', default_for=[WORKSPACE], tools=workspace_tools)
async def workspace(ctx, w) -> list:
    windows = sorted(await ctx.children(w, WINDOW), key=lambda win: -win.z)
    apps = await shown_apps(ctx, w)
    parts = [
        f"Workspace: {w.name}",
        f"Agent mirror: {'on' if w.agent_mirror else 'off'} (each window offers what an agent reads there; `update` agent_mirror)",
        "## Apps", *([f"- {_label(e)} · {e['address']}" for e in apps] or ["None."]),
    ]
    if w.shortcuts:
        parts += ["## Shortcuts", *[f"- {s['label']} · {s['address']}" for s in w.shortcuts]]
    parts.append("## Windows")
    if not windows:
        parts.append("None open. Open one with `open_window`.")
    for window in windows:
        focused = " · focused" if window.entity_id == w.focused_window_id else ''
        parts.append(f"- {window.title or 'Untitled'} · {shows(window)} · window {window.entity_id}{focused}")
    focused = next((win for win in windows if win.entity_id == w.focused_window_id), None)
    if focused is not None:
        parts += ["## In the focused window", ctx.place(shows(focused), full=True)]
    return parts


async def window_tools(ctx, window) -> list:
    return [
        strategy_tool('NavigateWindow', name='navigate', bind=window.entity_id),
        strategy_tool('MoveWindow', name='move', bind=window.entity_id),
        strategy_tool('FocusWindow', name='focus', bind=window.entity_id),
        strategy_tool('DeleteEntity', name='close', bind=window.entity_id),
    ]


@agent_view('workspace.window', default_for=[WINDOW], tools=window_tools)
async def window(ctx, win) -> list:
    return [
        f"Window: {win.title or 'Untitled'}",
        f"Shows: {shows(win)}",
        f"At ({win.x:g}, {win.y:g}), {win.width:g} × {win.height:g}, layer {win.z}",
        f"On workspace: {win.parent_id}",
        "## What it shows", ctx.place(shows(win), full=True),
    ]
