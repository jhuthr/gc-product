# Workspace — Technical Design, phase 1

## Introduction

Workspace is the app that makes a graphcore deployment into gc, the
product: a person signs in, opens one of their workspaces, and works on an
infinite canvas of windows, each showing an app. This document designs
phase 1 of `WORKSPACE_PRODUCT_SCOPE.md`, which defines the product, its
terms and its tiers. Read that first.

Phase 1 has two parts:

- **1a.** gc with its built-in apps installed in the same deployment:
  workspaces, the canvas, windows, the catalog, the bridge, and
  agents that see the canvas.
- **1b.** The first separate deployment, in gc's identity domain:
  connections, the identity document, delegated tokens, offline access,
  framing by another origin, and forwarding an agent's calls through gc.

Workspace is an app of the gc project, in the `gc-product` repository at
`apps/workspace/`, with the app id `workspace`: entity types, strategies,
a policy, a route, web views and agent views. Most of what it
needs from other deployments is not Workspace code. It is kernel work that
every deployment on the framework then has, listed under Kernel changes
and released in 0.4.0.

Phase 1 does not provide linked-domain or user-authorized connections,
custom connections added by a user, widgets through MCP Apps, shared
workspaces, or third-party apps.

## Definitions

Terms from the product scope (connection, catalog, app, window, bridge,
forwarding) keep their meaning. This document adds:

| Term | Meaning |
| ---- | ------- |
| Workspace | A `workspace.Workspace`: a person's canvas. Owns its windows and records which apps it shows. |
| Window | A `workspace.Window`: one framed page on a canvas: the deployment it is on, the path there, and where it sits. |
| Home connection | The deployment Workspace is installed in. The kernel's catalog marks it `home`. |
| Connection table | The kernel's list of the other deployments this one reaches (`GRAPHCORE_CONNECTIONS`, `ENTITY_REFERENCE_TDD.md`). Each is a built-in connection. In this document "a connection" with no qualifier is one of these, identified by its backend id and shown by its handle. |
| Catalog entry | A route an app has declared as an app: a place worth an icon, with a label. |
| Host | The page that frames a window and answers its bridge messages. In gc, the workspace view. |
| Framed app | A deployment's web frontend running inside a window. |
| Address | A path that names a place and the deployment it is on: `/c/<backend_id>/notes` for a page an app declared, `/e/<backend_id>/<local_id>` for an entity. |
| Delegated token | A token a backend obtains to act for a person at a connection, addressed to that connection alone. |
| Pair | (acting backend, target backend): what the issuer must hold before it issues a delegated token, one way. Written by the realm's operator (`docs/IDENTITY.md`). |
| Offline access | What lets a backend get a delegated token for a person who is away: an offline token per person, held by the backend's own client (`docs/IDENTITY.md`). |

## Requirements

**R1 — Workspaces.** A person has one or more workspaces, creates and
renames them, and switches between them. A new workspace shows the default
apps the deployment configures. Workspaces are personal. For now the web
app shows one: the person's last, renamed in place; creating and switching
stay in the data model and over MCP.

**R2 — Apps.** A workspace shows an icon for each app it includes. The
person adds apps from the catalog, removes and reorders them, and adds
shortcuts to deeper pages.

**R3 — Windows.** Opening an app puts a window on the canvas. The person
moves, resizes, focuses and closes windows and pans and zooms the canvas.
The arrangement is kept, and a second tab or device shows the same one.

**R4 — One sign-in.** A window is signed in when it appears and stays
signed in across a refresh, however many windows of one app are open. A
framed app never shows a login page.

**R5 — Apps drive the workspace.** A framed app opens another window, and
the workspace knows which page each window is on.

**R6 — Agents see the canvas.** An agent opens a workspace and reads its
apps and its windows by address, opens a window's address to read its
content, and opens, moves and closes windows. An agent in gc and an agent
connected over MCP do this the same way.

**R7 — A starting address.** An agent may be configured to begin a
conversation already looking at an address.

**R8 — The catalog.** A deployment publishes its apps, over HTTP and MCP,
without an app writing anything beyond its routes. Its owner chooses which
are published.

**R9 — A separate deployment (1b).** A deployment in gc's identity domain
is connected by configuration, and by a pair the realm's operator
writes. Its apps appear in the catalog, open in windows signed in, and are
reachable by an agent through gc, in a live request or a background run.

**R10 — One window model.** A window on the home connection and a window
on a connection are the same entity, framed and bridged the same way.

**R11 — Agent mirror.** A workspace has one setting, off unless turned on,
that offers the agent mirror in every window: a strip on the window's edge
that opens and closes a pane showing what an agent reads at its page, with
an estimate of its tokens. The page is read only while its pane is open.
The workspace's own page follows the same setting on a desktop, its pane
showing the workspace's agent view (the page sets the kernel's `useAgentMirror` switch from the setting). The person sets it in the workspace's
settings, an agent with `update`. Whether a window's pane is open is that
window's own, and a reload closes it.

## Architecture

### Entity model

| Type id | Access shape | Parent | `can_contain` | Typed fields (column-bound) |
| ------- | ------------ | ------ | ------------- | --------------------------- |
| `workspace.Workspace` | Personal; never shared | none | Window | `name`, `apps`, `shortcuts`, `focused_window_id`, `agent_mirror` |
| `workspace.Window` | Its workspace's | Workspace | none | `backend_id`, `path`, `x`, `y`, `width`, `height`, `z` (`title`, from before window titles were derived, is no longer read or written) |

`apps` is an ordered list of addresses: the catalog entries this workspace
shows, in icon order. An address with no catalog entry is skipped when
rendering and dropped on the next write.

`shortcuts` is an ordered list of `{label, address}`. A shortcut is not a
catalog entry: it is the person's own pointer to a page.

`agent_mirror` (default false) is R11's setting. The host passes it to
every window as a host setting (The bridge).

A window's `backend_id` is the deployment it is on and its `path` the
page there, the path that deployment's web app shows in its address bar
(Addresses). A window never stores a full URL.

`x`, `y`, `width` and `height` are canvas coordinates. `z` orders
overlapping windows; focusing a window sets its `z` above its siblings'.

Pan and zoom are not on the workspace. They differ per client and per
screen, so they are view state of the workspace view (`VIEW_ENTITY_TDD.md`),
kept in the browser (`keep: 'device'`) because every pan and zoom changes
them. So is the assistant panel's width; whether the panel is open is saved
view state.
Which workspace a person last had open is view state of `workspace.home`.

A window is not a kernel `View`. A view's `address` and `renders` are
write-once and its state is opaque to other clients; a window's path
changes as the person navigates, and agents must read it.

### Containment and placement

```
none
└── Workspace
    └── Window
```

- A workspace is top-level and owned by the person who created it.
- A window declares `contained_by=[Workspace]`. It is deleted with its
  workspace and cannot be moved out of one.
- Nothing a window shows is contained in it. Closing a window deletes the
  window and nothing else.

### Policy

```python
def configure(policy):
    policy.define(Workspace, shareable=False, can_contain=[Window],
                  other_strategies=False,
                  strategies={UpdateWorkspace: Write(), OpenWindow: Create(),
                              DeleteEntity: Delete()})
    policy.define(Window, contained_by=[Workspace], can_contain=[],
                  other_strategies=False,
                  strategies={MoveWindow: Write(), NavigateWindow: Write(),
                              FocusWindow: Write(), DeleteEntity: Delete()})
    policy.extend(Deployment,
                  strategies={CreateWorkspace: Create()})
```

`shareable=False` keeps workspaces personal. Sharing one later is more
than a policy change: each person's client resolves a window's address to
that person's own page view, so two people at one window would see
different view state (Open items).

### Strategies

| Strategy | Target | Does |
| -------- | ------ | ---- |
| `CreateWorkspace(name)` | Deployment | Creates a workspace with `apps` set from `WORKSPACE_DEFAULT_APPS`, or every catalog entry of the home connection when that is unset. |
| `UpdateWorkspace(name?, apps?, shortcuts?)` | Workspace | Validates each app against the catalog and each shortcut's address. |
| `OpenWindow(address, x?, y?, width?, height?)` | Workspace | Validates the address, creates a window and focuses it. With no position, places it beside the focused window. |
| `MoveWindow(x?, y?, width?, height?)` | Window | Sets geometry. |
| `NavigateWindow(address)` | Window | Sets the window's deployment and path. Run by the host when the framed app reports a page, and by an agent to send the window somewhere. |
| `FocusWindow()` | Window | Raises `z` and sets the workspace's `focused_window_id`. |
| `DeleteEntity` | Window, Workspace | Closes a window; deletes a workspace and its windows. |

An address on the home connection is valid when the route table resolves
it and the caller can read the entity it names, if any. An address on a
connection is valid when its backend id is in the connection table; the
connection decides the rest when the window loads. `OpenWindow` and
`NavigateWindow` check both with the kernel's `resolve`
(`graphcore.public.routes`), the check agents' `open` makes, and refuse an
address that would frame a workspace (Invariants). A query and a fragment are
kept as part of the path.

Opening the same address twice makes two windows. The scope asks for
several windows of one app.

### The catalog

An app declares a catalog entry explicitly, on the route that is its entry
point:

```python
def configure(routes):
    routes.add('/agents', 'agents.home',
               catalog=Catalog(label='Agents', icon='/static/agents/icon.svg'))
    routes.add('/agents/models', 'agents.models')
```

- `catalog` is an optional third argument to `routes.add`. A route that
  passes it is a catalog entry; a route that does not is reachable and
  unlisted. Nothing is inferred from a route's other properties.
- `Catalog` takes a required `label` and an optional `icon`. It is refused
  on a route with an `{entity}` parameter, which names no single place.
- An entry is `{address, route, backend_id, handle, app_id, label, icon}`,
  identified by its address. `app_id` is the installed app that declared
  the route, which the same-app rule uses.
- The kernel serves it from one source, the way it serves the route
  table: `GraphAPI.catalog()`, `GET /graphcore/api/catalog/` and
  `useCatalog()` for the web client, and the agent frontend's home view,
  whose route list shows each entry's label. It is not a strategy. The catalog is a fact about the deployment,
  like its routes, and Workspace adds nothing to it.

`icon` is a URL path to an image, or null. A null icon renders as the
label's first letter.

The catalog is `{deployments, entries}`. `deployments` lists the home
connection first, then each connection: `{backend_id, handle, web_url,
home, available}`, with a `cause` when it is not available. When a
deployment has connections, the kernel's catalog also lists each one's
entries, since the connection table and the mounts are the kernel's. It
fetches a connection's catalog with a delegated token, caches it for a
minute, and returns each entry with its mounted address and the
connection's backend id and handle. A connection that does not answer, or
that the person cannot be delegated for, leaves out its entries and fails
nothing else. Workspace applies the same-app rule to what it reads: a
connection's entry whose `app_id` is installed on the home connection is
left out of a new workspace's apps and offered in settings. An icon on a
connection carries the handle's initial, and its label with the handle
("Agents · Stacks") on hover.

### Addresses

A place in a workspace is a deployment's backend id and a path there: a
route an app declared (`/notes`) or an entity's page
(`/e/<backend_id>/<local_id>`). A window stores the two as `backend_id`
and `path`. gc's own pages carry gc's own backend id, so there is no
special case for the home connection. The backend id survives a
deployment being renamed or moved; its handle is shown beside the place
wherever a person reads it.

Agents, strategies, the catalog and a workspace's `apps` and `shortcuts`
write a place as one address, the agent frontend's (`AGENT_FRONTEND_TDD.md`,
Mounts):

| Place | Address |
| ----- | ------- |
| An entity's page on the deployment that holds it | The entity id, `gc://<backend_id>/<local_id>` |
| Any other page | `/c/<backend_id><path>`, for example `/c/7k2m9q4x1c/notes` |

The kernel's `split_address` and `join_address` (`graphcore.agent_frontend`)
convert between the two; workspace code has no address parser of its own.
A strategy accepts any address `split_address` does, including `/e/…` and
an entity id after a mount, and an address with no deployment (a bare
route) means the home connection. The web client joins a window's place
the same way, with the kernel's `entityIdFromPath`, when it compares it
with a shortcut.

Inside a frame, an app uses its own paths, as it does when it runs alone:
`/notes`, not `/c/…/notes`. The frame loads the deployment's `web_url`
from the catalog's `deployments` (its own origin for the home connection)
followed by the window's `path`. A path the framed app reports or
requests is on that frame's deployment.

### Windows and the canvas

The workspace view draws the canvas with React Flow (`@xyflow/react`), as
`graphcore_v1` did: each window is a node, with pan, zoom, drag from
anywhere on it, and resize. How it feels to use follows `graphcore_v1`'s
workspace.

The canvas is in one of three modes:

| Mode | What has the input | How you get there |
| ---- | ------------------ | ----------------- |
| Canvas | The mouse moves the canvas and its windows. | Where it starts; Esc from navigate; "Done", the green button or a double-click on the title bar of a focused window. |
| Navigate | The keyboard moves between windows: arrows to the nearest window that way, `+` / `−` to zoom, Enter to focus. | ⌃Space from the canvas or from a focused window. |
| Focus | One window fills the view at full size and its app takes every key and click. | Double-click a window, its green button, or Enter / ⌃Space in navigate. |

- **Only the focused window's app takes input.** Every other window's
  content is `inert` under a transparent layer, so a window drags from
  anywhere on it, a scroll over it zooms the canvas, and no app swallows
  either. Focus hides the other windows and the dock but keeps every
  frame loaded.
- **Several windows are selected at once.** A click selects a window; a
  click with ⌘ (Ctrl elsewhere) adds one or takes it out; Shift and a drag
  draw a box that takes every window it touches. Dragging one selected
  window moves them all, each written when the drag ends. Backspace or
  Delete closes the selected windows, without asking: what they showed is
  untouched. The key is the canvas's only outside focus and outside a
  field. Outside focus the canvas keeps the keyboard: a window's frame
  that takes it, as an app does when its page loads, has it taken back,
  or Shift, ⌘ and Delete would go to that app unheard.
- **Focus is drawn, not stored.** The focused window is given the view's
  size with CSS while it is focused; its stored place and size do not
  change, and no node changes in React Flow's store. Leaving focus by the
  mouse returns the camera to where it was; leaving by ⌃Space zooms out
  around the window for the arrow keys.
- **Zoom has no practical limit.** The wheel and a pinch zoom at the
  pointer; dragging the background pans. A control shows the zoom, steps
  it, returns to 100% and brings every window into view. The dot grid
  changes spacing with the zoom so it is never a mesh or empty.
- **Windows snap.** A dragged window's edges and centre line up with its
  neighbours', or sit one gap (24) from them, when within 8 screen pixels,
  with a guide line showing what it lined up with; otherwise it lands on
  the 24 grid. Resizing works from every edge and corner and lands the
  moved edges on the grid. ⌥ turns both off.
- **An address has one window.** Opening an address a window already
  shows, from the dock, a shortcut or an app, focuses that window, the
  highest when several show it, and makes no second one. Addresses are
  compared in one spelling (`canonicalAddress`), and a second ask for an
  address still being opened joins the first. The `OpenWindow` strategy
  itself still opens a window every time, which is how an agent opens a
  second one.
- **A new window opens where there is room.** One opened from the dock
  goes in the middle of the view, else the nearest free place; one an app
  opens goes beside the window that asked (right, below, left, above, then
  further along). An outline marks the place until the window arrives, and
  the canvas pans just far enough to show it. A window opened from the
  focused window takes focus.
- **The geometry is pure.** Snapping, placement, neighbour-finding and
  the pan to reveal are functions of rectangles in `layout.ts`, tested
  without a canvas.
- **⌃Space works inside a window too.** The key goes to the frame's
  document, which the host cannot read when it is on another origin, so the
  host claims it at the handshake and the framed app forwards it
  (`gc/notifications/key`, The bridge). A connection on a kernel older
  than that keeps the key; the title bar's "Done" is the way out there.

- **A window is an iframe.** Its `src` is its deployment's `web_url` and its path. The
  title bar shows the window's app, its title (Window titles) and, for a connection, its handle.
- **Writes happen when a gesture ends.** Drag stop and resize end run
  `MoveWindow`; nothing is written during the gesture. The local position
  is used until the stored one arrives.
- **Other tabs follow.** The view subscribes to the workspace and its
  children, so a move, an open or a close in one tab reaches the others
  through the kernel's entity broadcast.
- **One window never re-renders the canvas or its siblings.** This is a
  requirement on how the nodes are built, not an optimization for later:
  - A node's data is its window's id and nothing else. The node component
    is memoized and subscribes to its own window entity, so a change to
    one window re-renders that node only. The workspace view passes no
    per-window props that change.
  - The node type map and every callback given to React Flow are created
    once, outside render.
  - A drag or resize in progress lives in React Flow's own store. The
    workspace view holds no state that changes during a gesture.
  - Pan and zoom move the canvas with one transform. No node reads the
    viewport.
  - What a framed app renders is a separate document. Its updates cannot
    reach the canvas's React tree at all; only a bridge message can, and a
    bridge message is handled by its own window's node.
  - Off-screen nodes stay mounted. React Flow's option to render only
    visible nodes would unload their frames; the live window cap does that
    job deliberately.
  - The canvas's mode, snap guides and opening outlines live in a store
    outside React. A window reads one fact from it: whether it is the
    focused one.
  A test counts renders: moving, navigating, updating or focusing one
  window among several renders that window's node and no other.
- **Live windows are capped.** Each live window is a full app load. The
  windows of one deployment share its connection (below), so the cap
  bounds memory and reload time, not connections. At most `WORKSPACE_MAX_LIVE_WINDOWS` frames
  are loaded; the rest show a card with the window's title and address and
  load when focused, replacing the least recently focused live one.
  Measured on a production build: about 9 MB a window, and a reload with
  32 live takes about 4 seconds, with 64 about 12.
- **One connection per deployment.** The kernel's frontend shares one
  socket and one record of loaded entities among every page of a
  deployment in the browser, through a shared worker on that deployment's
  origin (`graphcore docs kernel/shared-socket-tdd`). The workspace page
  and gc's own windows hold one socket to gc's backend; a connection's
  windows hold one to theirs. Nothing in the workspace takes part.

### Window titles

A window is called what it shows, worked out when it is drawn; nothing
stores it. The title bar, the phone's window bar and switcher, Back and
Forward, and the workspace's agent view (`title · address` per window)
name it the same way, first of:

1. **Its app's label at the app's home:** a window at a catalog entry's
   address is called by the entry's label ("Stacks").
2. **The name of the entity it shows,** read live (the entity's
   `display_name`), so a rename shows at once. The entity is the one the
   address names with `?shows=<backend id>/<local id>` (Stacks names the
   document open in a stack this way, Tracks the item open over a
   project), else its own page's (`/e/<backend id>/<local id>`), else the
   one an app's route names (`/sandbox/{entity}/terminal`). The host reads
   entities on the home deployment only; an entity the reader cannot read
   names nothing.
3. **Its path,** truncated to fit.

The browser tab is the workspace's name and "· Waylink", whichever window
is in front. The page's own `document.title`, which the framed app sends
with `gc/notifications/navigated`, is not used.

### The bridge

The bridge is JSON-RPC 2.0 over `postMessage`, the envelope MCP Apps uses,
with gc's own methods under `gc/`. gc owns both ends: the host is the
workspace view, and the framed app's side is in the kernel's web frontend,
so every app on the framework speaks it without app code.

| Method | Direction | Kind | Meaning |
| ------ | --------- | ---- | ------- |
| `gc/initialize` | framed app → host | request | `{protocol, commands}`. The result is `{protocol, commands, keys, token, expires_at, settings}`; `keys` are the key presses the host takes, each `{code, ctrl, meta, alt, shift}`; `settings` the host settings, `{agent_mirror, chat, chrome, home}`. |
| `gc/token` | framed app → host | request | A current token: `{token, expires_at}`. |
| `gc/open` | framed app → host | request | `{address}`, a route of the framed app or an entity address. The host runs `OpenWindow`; the result is `{window_id}`. |
| `gc/notifications/navigated` | framed app → host | notification | `{address, title, app}`: the page the window is now on. The host records `address` only; `title` is not a window's title (Window titles). |
| `gc/notifications/key` | framed app → host | notification | One of the host's `keys` was pressed in the app, as listed. The app does not see it. gc takes ⌃Space only. |
| `gc/navigate` | host → framed app | request | `{address}`: go to this page. |
| `gc/notifications/settings` | host → framed app | notification | The host settings again after one changed. A field left out stays as it was; `null` clears it. |

- **Handshake.** A framed app (`window.parent !== window`) sends
  `gc/initialize` before it renders anything. `protocol` is an integer,
  `commands` the methods each side supports. A method the other side did
  not list is not sent. An unknown method is answered with JSON-RPC's
  method-not-found error.
- **Who may be a host.** The framed app sends `gc/initialize` only to the
  origins its deployment allows: its own, and those in
  `GRAPHCORE_FRAME_ORIGINS`. `postMessage` delivers to a named origin
  only, so a page on any other origin receives nothing. With no answer
  within half a second the app is not hosted and runs standalone.
- **Who may be a framed app.** The host answers a message only when its
  source is a frame the host created and its origin is the one that frame's
  address resolves to.
- **Sign-in.** A hosted app takes its token from the handshake and does
  not run its own sign-in or renewal. It asks `gc/token` a minute before
  `expires_at` and when a request is refused as expired. This keeps one
  renewer per session: two windows renewing one refresh token would race.
  A hosted app does not obtain offline access either; its host deployment
  does, for itself.
- **The token.** A window gets a token for its own deployment and no
  other. For the home connection that is the token gc's page holds, which
  the host renews as it always does. For a connection the host asks gc's
  backend, `POST /graphcore/api/connections/<backend_id>/token/`
  (`entityApi.getConnectionToken`), which answers a delegated token and
  when it expires. A connection that cannot be delegated to answers 403
  with the cause, and one that does not answer, 502; the window shows the
  reason in place of the frame. The token gc's page holds never reaches a
  connection's window.
- **Current page.** The kernel's router sends `navigated` on every
  location change. The host debounces it and runs `NavigateWindow`.
- **Host settings.** Settings of the whole workspace that every window
  follows: `agent_mirror`, `chat` (how Kai's chat looks), and the
  presentation fields `chrome` and `home` (The app's own shell, below).
  They ride the handshake's result and, when one changes,
  `gc/notifications/settings`, sent only to an app that listed it.
  Adding them kept `protocol` at 1: a kernel older than them ignores the
  field and is never sent the notification. A setting the host
  sends overrides the app's own configuration; one it leaves out is the
  app's to decide.
- **Sending a window somewhere.** When a window's stored `path` differs
  from the last page its frame reported, someone else changed it (an
  agent, another tab), and the host sends `gc/navigate`.

App code raises intents and never asks whether it is framed (kernel
0.5, `graphcore docs distro/frontend`, Opening, selecting and pinning):

```tsx
const { open } = useHost();
<OpenLink to={entityPath(id)}>{name}</OpenLink>
```

`open` goes to the nearest `Host` in the app's own page that handles it,
then to gc across the frame (`gc/open`), then to the app's own fallback;
alone, the page navigates. So an app written for gc behaves sensibly alone.

### The app's own shell

A page knows whether it is hosted from the kernel (`useHostContext()`,
`graphcore docs distro/frontend`, Hosted or on its own), never from the
workspace: no app imports, names or links to the workspace app, and
`apps/workspace/react_frontend/tests/independence.test.ts` fails when one
does. The kernel owns the contract; the workspace is one host of it.

- **In a window.** Every window's settings carry `chrome: 'none'`, sent
  with the handshake and again with `agent_mirror`. A window's title bar
  already names the app and gc's settings panel holds the user and
  sign-out, so the page leaves out what would repeat them: the app's badge,
  its big heading and description, and its account menu (`<OwnChrome>`). It
  keeps what moves around the app: up-links, tabs, filters, actions,
  breadcrumbs and sidebars. An up-link opens through the host
  (`OpenLink`, `useHost().open`), so in a window it focuses or opens the
  window for that page. gc sends no `home`: a window needs no way home.
- **`chrome` is presentation.** It never decides what someone may see or do.
- **On its own.** An app page in a tab of its own gets the kernel's shell:
  a 40px bar (44px targets on phones) with Home and an Apps menu over the
  catalog. Home goes to `/`, which is the person's workspace, so gc labels
  it Workspace (`homeLabel` in `react_frontend/src/App.tsx`), and opening a
  workspace's canvas records it as `last` in the view state of `/`, so Home
  lands on the workspace last open. The workspace's own views opt out of
  the shell (`defineView(..., { shell: false })`): they draw the whole page.
- **Titles.** The kernel gives a page shown on its own a title (its
  catalog label, an entity page the entity's name) and re-sends `navigated`
  when `document.title` changes, for hosts that show it. The workspace does
  not: a window's title is derived (Window titles).

### Routes and addresses

| Address | View name | Subject |
| ------- | --------- | ------- |
| `/workspaces` | `workspace.home` | — |
| `/e/<backend>/<workspace>` | `workspace.workspace` (default for `Workspace`) | the workspace |
| `/e/<backend>/<window>` | `workspace.window` (default for `Window`) | the window |

```python
def configure(routes):
    routes.add('/workspaces', 'workspace.home')
```

`/workspaces` declares no `catalog`: the workspace is the shell, not an
app inside it.

The front page needs no new setting. The kernel's route table already maps
`/` to the view name `home`, and each client renders whatever it has
registered under that name, falling back to its default. Workspace
registers `home` in both clients: the web renderer is `workspace.home`'s,
and the agent view lists the person's workspaces followed by the kernel's
route list. Installing Workspace is therefore what makes `/` the
workspace.

### Web views

| View | Default for | Renders | View state |
| ---- | ----------- | ------- | ---------- |
| `workspace.home` | — | The last workspace the person had open, placed as `<EntityView entityId={…} />`. With no workspace, creates "My workspace" and opens it. Hosted, a notice instead: a workspace is not shown inside a window | last workspace |
| `workspace.workspace` | `Workspace` | The canvas and its windows; the workspace's name, renamed in place; a dock of the workspace's apps and shortcuts; a gear opening settings (apps from the catalog, shortcuts, connections, the account and sign-out); the workspace agent, Kai, as a side panel placed `<EntityView entityKey="workspace.assistant" context={[workspaceId]} />`, resized from its edge and closed from the tab on it, by dragging it nearly shut, or with ⌘\ | panel open; in the browser: pan, zoom, panel width |
| `workspace.window` | `Window` | The window alone, full size: the same frame and bridge without a canvas | — |

The views write only through the generated strategy builders and list
through `useEntityQuery` and the workspace's children.

### Agent views and tools

| Agent view | Default for | Render | Tools |
| ---------- | ----------- | ------ | ----- |
| `workspace.home` | — | My workspaces as places | `create_workspace(name)` |
| `workspace.workspace` | `Workspace` | Name; whether the agent mirror is on; its apps as `label · address`; its windows, each as `title · address` and a place; the focused window placed in full, so what it shows is rendered inline | `open_window(address)`, `update(name?, apps?, shortcuts?, agent_mirror?)` |
| `workspace.window` | `Window` | Title, address, geometry; the place it shows, as a full placement of its address | `navigate(address)`, `move(…)`, `focus()`, and the type's `delete` |

A window is shown to the agent as one address, joined from its
`backend_id` and `path`, which the agent can open. The
workspace view renders one window's content, the focused one, as a full
placement: what the person is looking at arrives with the workspace in one
call. Every other window is a compact placement, a line the agent follows
with one more `open`.

Rendering every window in full is not done. A workspace is often an
agent's standing context, re-read whenever it changes, and a dozen pages
inline would cost every turn and pass the render size limit. If the
focused window cannot be rendered in full (too large, or its connection
does not answer), it falls back to the compact line with the reason.

To work in a window, an agent opens the window's address. That address
is the app's own place, so what comes back is the app's agent view of it,
written by the app, with the tools the app lists there; the agent then
uses `call` at the same address. For a window on a connection both calls
are forwarded. Workspace renders and knows nothing of what an app shows. A
full placement carries a place's content and not its tools, so acting in
the focused window still takes that one `open`.

`open_window` shows the person a page; `open` reads one. An agent reads as
many places as it needs with `open` and nothing appears on the canvas.
When it does open a window, the tool's result is the window's id and
address. To read what the window shows, the agent opens that address, as
it would any other place.

An agent that starts at a workspace sees every window. One that starts
elsewhere sees them when it opens the workspace.

### Agents

Workspace depends on the agents app and adds two things to it.

- **`Agent.start_address`.** A typed, nullable field, validated to resolve
  when written. On a conversation's first turn the runtime opens it as the
  sender and adds the rendered place as a context message, the way it
  adds context entities. The agent is not limited to that address.
- **The workspace agent.** Workspace's manifest declares an agent named
  Kai (one syllable, for speaking to it) under the key
  `workspace.assistant` with a viewer grant to everyone. The
  workspace view places it with the workspace as context, so it begins
  each conversation looking at the workspace's agent view and needs no
  `start_address`.

An agent connected over MCP needs nothing new in 1a: gc's one endpoint
covers the workspace app and every built-in app.

An agent's turn is a strategy the executor runs, with no live token. It
reaches a connection on the person's offline access (Offline access,
below).

### Connections and the identity document (1b)

The connection table is built as `ENTITY_REFERENCE_TDD.md` specifies:
`GRAPHCORE_CONNECTIONS` maps a backend id to an identity document URL. An
entry says where a connection is and allows nothing there. The identity
document, served at `/graphcore/.well-known/graphcore/`, states what a
host needs beside its API `endpoint`:

```json
{
  "backend_id": "7k2m9q4x1c",
  "deployment_entity_id": "gc://7k2m9q4x1c/000000000000",
  "handle": "stacks",
  "endpoint": "https://stacks.example.com/graphcore/",
  "web_url": "https://stacks.example.com",
  "mcp_url": "https://stacks.example.com/mcp",
  "issuer": "https://id.example.com/realms/gc",
  "audience": "stacks-backend",
  "scopes": ["stacks-audience"]
}
```

`audience` is the deployment's backend client, which a token for it must
name. `scopes` is what such a token is asked for with.

A connection's sign-in method is not stored: it follows from comparing its
`issuer` with this deployment's own. In phase 1 a connection whose issuer
differs is listed as unavailable (`other-domain`).

### Delegated tokens (1b)

One kernel port answers "a token for this principal at this connection":

```python
class Delegation(ABC):
    @abstractmethod
    async def token_for(self, principal: Principal, backend_id: str) -> DelegatedToken:
        """A token `principal` may be acted for with at the connection, or raise
        `Undelegated` with the cause."""
```

- The same-domain adapter exchanges the principal's token at the issuer
  (RFC 8693) as this deployment's backend client, asking for the
  connection's `audience` and `scopes`. The result is for the same
  subject, names the acting backend in `azp`, and is accepted by that
  connection alone. The person's own token is never sent to a connection.
- **A token per deployment.** Each deployment in gc's domain takes an
  audience of its own (`GRAPHCORE_RESOURCE_SCOPES=<project>-audience`), so
  a sign-in for gc is refused by a connection and the reverse.
- **Pairs.** The issuer exchanges only when it holds the pair (this
  backend, that connection), one way. Nothing gc sets creates it: the
  realm's operator writes it, with `graphcore identity allow` locally and
  in the realm's definition in production. A pair protects only a
  connection with its own audience.
- Results are cached per person and connection until shortly before they
  expire.
- A principal with no live token is delegated for on its offline access
  (below).
- `Undelegated` carries the cause: `undelegated` (no subject token),
  `refused` (the issuer said no, as without the pair), `other-domain`,
  `unconfigured` (no backend client), or `unavailable`.
- The remote gateway, catalog fetching, forwarding and the connection
  token address all call this port, through `GraphAPI.delegated_token`.

### Offline access (1b)

A strategy the executor runs has no token: it must be able to retry, run
in a worker or start from a schedule. An agent's turn is one. To let such
a run reach a connection, gc's backend client holds offline access for
each person, as `docs/IDENTITY.md` designs. Nothing in Workspace does any
of it.

- gc's web app obtains it by one silent redirect through the issuer after
  sign-in, when gc has connections and holds none for the person. There is
  no form. A hosted app does not do this.
- The offline token is stored encrypted in a kernel table, one row per
  person, and is refreshed into the subject of the same exchange a live
  request makes. It adds no reach: the pair still decides.
- A person who has only used gc from the CLI or an outside agent has
  none. Their live requests reach connections; their background runs end
  as `undelegated`, naming the web app to open once.
- It ends at the issuer, by the realm's operator or by its lifetimes (30
  days idle, 60 at most). There is no switch in gc.

### Framing by another origin (1b)

A deployment allows other origins to frame it with one setting,
`GRAPHCORE_FRAME_ORIGINS`, empty by default.

- The backend returns it from `GET /graphcore/api/auth/client/`, so the framed app
  knows which origins may be its host.
- Whatever serves the web frontend sends
  `Content-Security-Policy: frame-ancestors 'self' <origins>` and no
  `X-Frame-Options`. The distro ships no frontend server, so this is a
  requirement on the deployment, stated in the production guide. Locally
  the Vite dev server sends no framing header. In our
  deployments it is Caddy in `graphcore-deploy`, which sends
  `X-Frame-Options: SAMEORIGIN` today.
- The issuer's login page stays unframeable. A hosted app never shows it.

### Forwarding (1b)

gc's agent frontend mounts each connection at `/c/<backend_id>`, the same
prefix a window's address carries. Its own backend id is mounted too and
resolves locally, so an agent opens a home window's address as it is.

- `open` and `call` at a mounted address are sent to the connection's MCP
  endpoint with a delegated token, and the result is returned. So is a
  call on an entity the connection owns.
- The connection writes addresses in what it returns. gc sends its mount
  prefix with the call, as the `X-GraphCore-Mount` header, and the
  connection's frontend writes route addresses under it. Every address
  the agent frontend writes (page headers, placements, call results,
  errors) goes through one formatter. Entity addresses are left alone:
  their backend segment already routes them.
- `find` takes an optional `at`, a mount prefix, and searches that
  connection.
- The connection applies its own permissions to the delegated subject. gc
  computes none.
- gc's home view lists each connection under `## Deployments`, with its
  catalog entries or the reason it is unavailable.

The agent always sees gc's three tools (`open`, `find`, `call`), whatever
is behind a mount. An
app's own tools never need to match between deployments: they travel as
the `tool` and `params` of `call`, which gc passes on without reading.
Only the three tools themselves must be understood on both sides, and gc
absorbs the difference:

- gc asks each connection which tools it offers (MCP's tool listing) and
  caches the answer for five minutes.
- gc relays only what the connection offers. A parameter it does not
  declare is left out; a tool it lacks is refused with an error naming the
  connection and the tool.
- A change to the three tools is additive and optional, as on the bridge.
  A test relays between the current frontend and the previous release's.

A later tier gives a third-party MCP server, which has none of the three,
its own adapter behind the same mount: `open` renders the server's tool
list as a place, `call` runs the named tool, and `find` is refused.

An agent in gc may also hold connections directly. `Agent.connections` is
a list of connection backend ids; the runtime opens one MCP client per
entry, with a delegated token, and offers each one's tools under the
connection's handle (`stacks__open`). An empty list is the default: gc
alone, with connections reached by forwarding.

### Kernel changes

The design relies on these additions to the kernel. They were built
first, before the app, and are in the framework's 0.4.0.

- **Catalog.** The `catalog` argument on `routes.add`; `GraphAPI.catalog()`;
  `GET /graphcore/api/catalog/`; `useCatalog()`; labels in the agent home
  view; connections' entries.
- **The framed side of the bridge.** The handshake before first render,
  taking the token from the host in place of sign-in and renewal, the
  `navigated` notification from the router, `gc/navigate`, and `useHost`.
- **No user menu in a hosted app** (`UserMenu` renders nothing when framed).
- **The connection table**, and the identity document's added fields.
- **The `Delegation` port** and its same-domain adapter, with a token per
  connection, an audience per deployment, and pairs at the issuer.
- **The connection token address**, for a host's page.
- **Offline access**, for runs with no live token.
- **`GRAPHCORE_FRAME_ORIGINS`**: the setting, its list in
  `GET /graphcore/api/auth/client/`, and the `frame-ancestors`
  requirement.
- **Mounts in the agent frontend**: forwarding, the address prefix, `at`
  on `find`.

Not built yet, both in the framework: `Agent.start_address` and
`Agent.connections` in the agents app, and catalog entries on the
`agents` and `audio` apps' routes.

### Settings

| Setting | Meaning | Default |
| ------- | ------- | ------- |
| `WORKSPACE_DEFAULT_APPS` | Addresses of the catalog entries a new workspace shows. A bare route means the home connection | every entry of the home connection |
| `WORKSPACE_MAX_LIVE_WINDOWS` | Frames loaded at once in one workspace view | 32 |
| `GRAPHCORE_FRAME_ORIGINS` | Origins that may frame this deployment and host its bridge | none |
| `GRAPHCORE_CONNECTIONS` | Backend id to identity document URL. Allows nothing at them | none |
| `GRAPHCORE_RESOURCE_SCOPES` | The scope that carries this deployment's own audience, `<project>-audience` | unset: the domain's audience is shared |

### Invariants

1. A window stores a backend id and a path, never a URL and never a token.
2. No token is written to an entity, a strategy's parameters or result, or
   a broadcast. A token reaches a window over the bridge and nothing else.
   The one stored token is the kernel's offline access, encrypted in its
   own table.
3. A hosted app runs no sign-in and no renewal of its own.
4. A framed app sends bridge messages only to origins its deployment
   allows. A host answers only frames it created, from the origin it
   expects.
5. A workspace is never shown inside a window: `OpenWindow` and
   `NavigateWindow` refuse `/`, `/workspaces` and any workspace's or
   window's own address, with any query, and `workspace.home` renders a
   notice when hosted.
6. A window on the home connection and a window on a connection run the
   same code. Only how the frame's `src` is formed and where its token
   comes from differ.
7. gc decides no permission for an entity a connection owns.
8. Workspace code never reads another app's entities. It frames addresses
   and reads the catalog.
9. A token is for one deployment. The token gc's page holds is never given
   to a connection's window or sent to a connection.
10. gc grants itself no reach. Its settings say where a connection is; the
    pair that lets it act there is the realm operator's.

### Worked examples

**Opening an app.** Alice clicks Notes in her workspace's dock. The view
runs `OpenWindow(address='/notes')`. The workspace gains a window, focused,
beside the last one. The view draws a frame at `<origin>/notes`. The
framed app sends `gc/initialize`; the host answers with Alice's token.
The app renders the notes list.

**Following a link, then refreshing.** Alice opens a note in that window.
The framed app's router sends `navigated` with `/e/…/n7`; the host runs
`NavigateWindow`. Alice refreshes gc. The view loads the workspace, draws
the window at `/e/…/n7`, and the handshake signs it in again. She is on
the same note and sees no login page.

**An app opens a window.** In the note, Alice clicks a linked contact. The
notes app's link calls `open('/e/…/c3')`. The host runs `OpenWindow`, and a
second window appears beside the first.

**An agent on the canvas.** Alice asks the workspace agent to summarize
what she has open. Its conversation started with the workspace as context,
so it has read two windows and their addresses. It calls `open` on each,
answers, and at her request calls `open_window('/notes/new')`. The window
appears on her canvas through the entity broadcast.

**An outside agent.** Alice connects an AI client to gc's MCP endpoint and
asks what she was working on. The agent opens `/`, which is the workspace
home, opens her workspace, and reads the same window list.

**A connection (1b).** gc's connection table names Stacks, in gc's
identity domain, and the realm holds the pair that lets gc's backend act
at Stacks. The catalog includes Stacks' entries, fetched with a delegated
token, and "Guests · Stacks" is offered in workspace settings. Alice adds
it and opens it. The frame loads `https://stacks.example.com/guests`;
Stacks allows gc's origin to frame it. The host asks gc's backend for a
token for Stacks and hands it over in the handshake. Stacks accepts it,
and would refuse the token Alice's gc page holds. An agent reads the same
page at `/c/7k2m9q4x1c/guests`, the address the window stores, forwarded
by gc.

**While Alice is away (1b).** Alice asks the workspace agent to tidy the
guest list and closes the tab. The turn runs in the executor with no
token. gc's backend refreshes Alice's offline access into a subject
token, exchanges it for one addressed to Stacks, and the agent's forwarded
calls go through as Alice. Without the pair they would be refused, with
or without her.

### Trade-offs

- **Every window is a whole app, even two windows of the same app.** Each
  frame runs its own copy of the framed deployment's frontend, with its
  own store. The connection and the entities already loaded are shared
  with the deployment's other pages, and the download through the
  browser's cache. Accepted for isolation and one window model; bounded by
  the live window cap.
- **Built-in apps are framed although they could be placed directly.**
  Placing them with `EntityView` would be lighter and share state.
  Accepted so that a window behaves the same wherever its app lives.
- **A connection's window costs an exchange.** The host asks gc's backend
  for a token per connection, in place of handing over the one it holds.
  Accepted so that a token is for one deployment; the backend caches the
  result until shortly before it expires.
- **Offline access is always on.** gc's backend holds a long-lived token
  for everyone who has opened gc's web app, with no per-person switch.
  Accepted because it adds no reach beyond the pairs and we operate the
  realm; bounded by the issuer's lifetimes and ended there.
- **On the home connection the frame and the host share an origin.** A
  built-in app's page can reach the workspace page's script and storage.
  Accepted because built-in apps are our own code in our own deployment.
- **The handshake delays first paint when framed.** A framed app waits up
  to half a second for a host before running standalone. Accepted because
  a hosted app must not start its own sign-in.
- **Window positions are not transactional across tabs.** Two tabs moving
  one window resolve to the last write. Accepted for a personal canvas.
- **A workspace's apps are a list of ids, not a copy of the catalog.** A
  renamed or removed app changes or disappears in every workspace at once,
  and a newly installed app does not appear until added.

### Open items

- **Offline access for people who never open the web app.** Someone who
  uses gc only from an outside agent has none, so a background run of
  theirs cannot reach a connection. Their live requests can.
- **A switch for offline access.** A person cannot turn it off for good,
  and the issuer's consent page is not shown when a realm requires
  consent.
- **Icons.** Where an app's icon file is served from, and whether a fixed
  icon set would be simpler than image URLs.
- **Forwarding `find` across every connection.** Whether a `find` with no
  `at` searches connections too, and how results are merged and limited.
- **Tool names for direct connections.** Whether `<handle>__open` suits
  every model provider's naming rules.
- **Shared views for a shared workspace.** Out of scope. A shared
  workspace would need its windows to resolve to views the workspace
  holds, not each person's own.
- **Suspended windows.** Whether a suspended window keeps a snapshot image
  in place of a card.
- **Connections in another identity domain.** Listed as unavailable
  (`other-domain`) in phase 1. Tier 2 adds an adapter behind the
  `Delegation` port. The frame already gets its token from the host's
  backend, so the bridge does not change.

### Build order

Each slice ends with its tests green and is usable before the next begins.
The kernel changes came first, for both parts of the phase, and are built
(the framework's 0.4.0). With no connections configured they change
nothing for an existing deployment.

Kernel, built:

1. **Catalog.** `catalog` on routes, `GraphAPI.catalog()`, the endpoint,
   labels in the agent home view.
2. **The framed side.** The handshake, token from the host, `navigated`,
   `gc/navigate`, `useHost`, no sign-out when hosted, in the kernel's web
   frontend, with a test host page.
3. **Connections.** `GRAPHCORE_CONNECTIONS` and the identity document
   with its added fields.
4. **Delegation.** The port and the same-domain adapter, a token per
   connection, pairs, offline access; connections' entries in the
   catalog.
5. **Framing.** `GRAPHCORE_FRAME_ORIGINS`, its list in
   `GET /graphcore/api/auth/client/`, the header.
6. **Forwarding.** Mounts in the agent frontend, the address prefix, `at`
   on `find`.

Phase 1a, not started:

7. **The gc project.** The `gc-product` repository and its project, with the
   built-in apps installed and an empty Workspace app.
8. **Definitions.** The two types, their models and policy; the
   strategies; default apps; the agent views, with `home`. Usable through
   the CLI and MCP: create a workspace, open and move windows.
9. **The canvas.** `workspace.workspace` and `workspace.home`: windows as
   frames with the host side of the bridge, the dock, settings, the live
   window cap. The `home` renderer, which makes Workspace the front page.
10. **Agents.** `Agent.start_address`; the workspace agent in the
    manifest and its panel in the workspace view.

Phase 1b, not started:

11. **Connections in a workspace.** Connections listed with whether they
    answered; their catalog entries with the same-app rule and handle
    labels; their windows, each on its own token.
12. **Direct connections.** `Agent.connections`.
13. **The first connection.** A mock app deployed in gc's identity domain
    with its own audience, connected and paired, end to end. Our existing deployments have their own
    realms and connect later as linked domains.

`WORKSPACE_IMPL_PLAN.md` gives the order of work per repository.
