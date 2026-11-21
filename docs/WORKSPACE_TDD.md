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
- **1b.** The first separate deployment, in gc's identity domain: peers,
  the identity document, delegated tokens, framing by another origin, and
  forwarding an agent's calls through gc.

Workspace is an app of the gc project, in the `gc-product` repository at
`apps/workspace/`, with the app id `workspace`: entity types, strategies,
a policy, a route, web views and agent views. Most of what it
needs from other deployments is not Workspace code. It is kernel work that
every deployment on the framework then has, listed under Kernel changes.

Phase 1 does not provide linked-domain or user-authorized connections,
custom connections added by a user, widgets through MCP Apps, shared
workspaces, or third-party apps.

## Definitions

Terms from the product scope (connection, catalog, app, window, bridge,
forwarding) keep their meaning. This document adds:

| Term | Meaning |
| ---- | ------- |
| Workspace | A `workspace.Workspace`: a person's canvas. Owns its windows and records which apps it shows. |
| Window | A `workspace.Window`: one framed page on a canvas: its address and where it sits. |
| Home connection | The deployment Workspace is installed in. |
| Peer | A deployment named in this deployment's peer table (`ENTITY_REFERENCE_TDD.md`). A built-in connection other than the home connection is a peer. A peer is identified by its backend id and shown by its handle. |
| Catalog entry | A route an app has declared as an app: a place worth an icon, with a label. |
| Host | The page that frames a window and answers its bridge messages. In gc, the workspace view. |
| Framed app | A deployment's web frontend running inside a window. |
| Address | A path that names a place and the deployment it is on: `/c/<backend_id>/notes` for a page an app declared, `/e/<backend_id>/<local_id>` for an entity. |
| Delegated token | A token a backend obtains to act for a person at a peer. |

## Requirements

**R1 — Workspaces.** A person has one or more workspaces, creates and
renames them, and switches between them. A new workspace shows the default
apps the deployment configures. Workspaces are personal.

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
is connected by configuration. Its apps appear in the catalog, open in
windows signed in, and are reachable by an agent through gc.

**R10 — One window model.** A window on the home connection and a window
on a peer are the same entity, framed and bridged the same way.

## Architecture

### Entity model

| Type id | Access shape | Parent | `can_contain` | Typed fields (column-bound) |
| ------- | ------------ | ------ | ------------- | --------------------------- |
| `workspace.Workspace` | Personal; never shared | none | Window | `name`, `apps`, `shortcuts`, `focused_window_id` |
| `workspace.Window` | Its workspace's | Workspace | none | `address`, `title`, `x`, `y`, `width`, `height`, `z` |

`apps` is an ordered list of addresses: the catalog entries this workspace
shows, in icon order. An address with no catalog entry is skipped when
rendering and dropped on the next write.

`shortcuts` is an ordered list of `{label, address}`. A shortcut is not a
catalog entry: it is the person's own pointer to a page.

A window's `address` is the same path an agent opens and a person sees in
the address bar (Addresses). No field names a connection: which deployment
a place is on is part of its address. A window never stores a full URL.

`x`, `y`, `width` and `height` are canvas coordinates. `z` orders
overlapping windows; focusing a window sets its `z` above its siblings'.

Pan and zoom are not on the workspace. They differ per client and per
screen, so they are view state of the workspace view (`VIEW_ENTITY_TDD.md`).
Which workspace a person last had open is view state of `workspace.home`.

A window is not a kernel `View`. A view's `address` and `renders` are
write-once and its state is opaque to other clients; a window's address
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
| `NavigateWindow(address, title?)` | Window | Sets where the window is. Run by the host when the framed app reports a page, and by an agent to send the window somewhere. |
| `FocusWindow()` | Window | Raises `z` and sets the workspace's `focused_window_id`. |
| `DeleteEntity` | Window, Workspace | Closes a window; deletes a workspace and its windows. |

An address on the home connection is valid when the route table resolves
it. An address on a peer is valid when its backend id is in the peer
table; the peer decides the rest when the window loads. `OpenWindow`
refuses an address that would frame a workspace (Invariants).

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
- An entry is `{address, app_id, label, icon}`, identified by its address. `app_id` is the
  installed app that declared the route, which the same-app rule uses.
- `GRAPHCORE_CATALOG_HIDDEN` lists addresses the deployment's owner does
  not publish.
- The kernel serves it from one source, the way it serves the route
  table: `GraphAPI.catalog()`, `GET /api/catalog/` for the web client, and
  the agent frontend's home view, whose route list shows each entry's
  label. It is not a strategy. The catalog is a fact about the deployment,
  like its routes, and Workspace adds nothing to it.

`icon` is a URL path to an image, or null. A null icon renders as the
label's first letter.

When a deployment has peers, the kernel's catalog also lists each peer's
entries, since the peer table and the mounts are the kernel's. It fetches a peer's
`/api/catalog/` with a delegated token, caches it for a minute, and
returns each entry with its mounted address and the peer's backend id and
handle. Workspace applies the same-app rule to what it reads: a peer
entry whose `app_id` is installed on the home connection is left out of a
new workspace's apps and offered in settings. An icon on a peer is shown
with the peer's handle ("Agents · Stacks").

### Addresses

In a workspace, every address says which deployment it is on. There are
two forms and no special case for the home connection:

| Place | Address |
| ----- | ------- |
| A page an app declared, on any deployment | `/c/<backend_id><route>`, for example `/c/7k2m9q4x1c/notes` |
| An entity, on any deployment | `/e/<backend_id>/<local_id>` |

This is what a window stores, what a workspace's `apps` and `shortcuts`
hold, what the catalog lists and what an agent opens. gc's own pages carry
gc's own backend id.

`/c/<backend_id>` uses the backend id, as `/e` does, so an address
survives a deployment being renamed or moved. The deployment's handle is
shown beside it wherever a person reads it.

Inside a frame, an app uses its own routes, as it does when it runs alone:
`/notes`, not `/c/…/notes`. The frame's edge is the one place the two
meet, and the host converts the same way for every window:

- to load a frame, it takes the deployment's `web_url` (its own origin for
  the home connection) and appends the address without its `/c/<backend_id>`;
- when the framed app reports or requests a route, it prepends that
  frame's `/c/<backend_id>`.

An entity address is the same on both sides and is never converted.

A bare route given to a strategy or written in a setting means the home
connection, and is stored with gc's backend id.

### Windows and the canvas

The workspace view draws the canvas with React Flow (`@xyflow/react`), as
`graphcore_v1` did: each window is a node, with pan, zoom, drag by the
title bar, and resize.

- **A window is an iframe.** Its `src` is the web form of its address. The
  title bar shows the window's title and, for a peer, the peer's handle.
- **Writes happen when a gesture ends.** Drag stop and resize end run
  `MoveWindow`; nothing is written during the gesture. The local position
  is used until the stored one arrives.
- **Other tabs follow.** The view subscribes to the workspace and its
  children, so a move, an open or a close in one tab reaches the others
  through the kernel's entity broadcast.
- **Frames do not swallow gestures.** While the person pans or drags, a
  transparent layer covers every frame so pointer events reach the canvas.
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
  A test counts renders: moving, navigating or updating one window among
  several renders that window's node and no other.
- **Live windows are capped.** Each live window is a full app load with
  its own connection to its backend. At most `WORKSPACE_MAX_LIVE_WINDOWS`
  frames are loaded; the rest show a card with the window's title and
  address and load when focused, replacing the least recently focused live
  one.

### The bridge

The bridge is JSON-RPC 2.0 over `postMessage`, the envelope MCP Apps uses,
with gc's own methods under `gc/`. gc owns both ends: the host is the
workspace view, and the framed app's side is in the kernel's web frontend,
so every app on the framework speaks it without app code.

| Method | Direction | Kind | Meaning |
| ------ | --------- | ---- | ------- |
| `gc/initialize` | framed app → host | request | `{protocol, commands}`. The result is `{protocol, commands, token, expires_at}`. |
| `gc/token` | framed app → host | request | A current token: `{token, expires_at}`. |
| `gc/open-window` | framed app → host | request | `{address}`, a route of the framed app or an entity address. The host runs `OpenWindow`; the result is `{window_id}`. |
| `gc/notifications/navigated` | framed app → host | notification | `{address, title}`: the page the window is now on. |
| `gc/navigate` | host → framed app | request | `{address}`: go to this page. |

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
  not run its own sign-in or renewal. It asks `gc/token` shortly before
  `expires_at` and when a request is refused as expired. This keeps one
  renewer per session: two windows renewing one refresh token would race.
- **The token.** For the home connection and for a peer in gc's identity
  domain the host returns the token gc's own page holds, which every
  deployment in the domain accepts. The host renews it as it always does.
  Nothing is exchanged and nothing is stored.
- **Current page.** The kernel's router sends `navigated` on every
  location change. The host debounces it and runs `NavigateWindow`.
- **Sending a window somewhere.** When a window's stored `address` differs
  from the last page its frame reported, someone else changed it (an
  agent, another tab), and the host sends `gc/navigate`.

The kernel exposes this to app code as one hook:

```tsx
const { hosted, openWindow } = useHost();
<button onClick={() => openWindow('/notes/new')}>New note</button>
```

Outside a host, `openWindow` navigates the page instead, so an app written
for gc behaves sensibly alone.

### The app's own shell

A hosted app renders as it does alone, top bar included. A window shows
the app's title and its links inside the frame. One control changes: a
hosted app does not own its session (Sign-in, above), so its top bar
offers no sign-out. Signing out is done in gc.

Rendering without the top bar when hosted is left for later (Open items).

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
| `workspace.home` | — | The last workspace the person had open, placed as `<EntityView entityId={…} />`, with a switcher over their workspaces and "new". With no workspace, creates "My workspace" and opens it. Hosted, a notice instead: a workspace is not shown inside a window | last workspace |
| `workspace.workspace` | `Workspace` | The canvas and its windows; a dock of the workspace's apps and shortcuts; settings (name, apps from the catalog, shortcuts); the workspace agent as a side panel, placed `<EntityView entityKey="workspace.assistant" context={[workspaceId]} />` | pan, zoom, panel open |
| `workspace.window` | `Window` | The window alone, full size: the same frame and bridge without a canvas | — |

The views write only through the generated strategy builders and list
through `useEntityQuery` and the workspace's children.

### Agent views and tools

| Agent view | Default for | Render | Tools |
| ---------- | ----------- | ------ | ----- |
| `workspace.home` | — | My workspaces as places | `create_workspace(name)` |
| `workspace.workspace` | `Workspace` | Name; its apps as `label · address`; its windows, each as `title · address` and a place; the focused window placed in full, so what it shows is rendered inline | `open_window(address)`, `update(name?, apps?, shortcuts?)` |
| `workspace.window` | `Window` | Title, address, geometry; the place it shows, as a full placement of its address | `navigate(address)`, `move(…)`, `focus()`, and the type's `delete` |

A window's address is already an address the agent can open. The
workspace view renders one window's content, the focused one, as a full
placement: what the person is looking at arrives with the workspace in one
call. Every other window is a compact placement, a line the agent follows
with one more `open`.

Rendering every window in full is not done. A workspace is often an
agent's standing context, re-read whenever it changes, and a dozen pages
inline would cost every turn and pass the render size limit. If the
focused window cannot be rendered in full (too large, or its peer does not
answer), it falls back to the compact line with the reason.

To work in a window, an agent opens the window's address. That address
is the app's own place, so what comes back is the app's agent view of it,
written by the app, with the tools the app lists there; the agent then
uses `call` at the same address. For a window on a peer both calls are
forwarded. Workspace renders and knows nothing of what an app shows. A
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
- **The workspace agent.** Workspace's manifest declares an agent under
  the key `workspace.assistant` with a viewer grant to everyone. The
  workspace view places it with the workspace as context, so it begins
  each conversation looking at the workspace's agent view and needs no
  `start_address`.

An agent connected over MCP needs nothing new in 1a: gc's one endpoint
covers the workspace app and every built-in app.

### Peers and the identity document (1b)

The peer table is built as `ENTITY_REFERENCE_TDD.md` specifies:
`GRAPHCORE_PEERS` maps a backend id to an identity document URL. The
identity document, served at `/.well-known/graphcore/`, gains what a host
needs beside its API `endpoint`:

```json
{
  "backend_id": "7k2m9q4x1c",
  "deployment_entity_id": "gc://7k2m9q4x1c/000000000000",
  "handle": "stacks",
  "endpoint": "https://stacks.example.com/graphcore/",
  "web_url": "https://stacks.example.com",
  "mcp_url": "https://stacks.example.com/mcp",
  "issuer": "https://id.example.com/realms/gc"
}
```

A connection's sign-in method is not stored: it follows from comparing the
peer's `issuer` with this deployment's own. In phase 1 a peer whose issuer
differs is listed as unavailable.

### Delegated tokens (1b)

One kernel port answers "a token for this principal at this peer":

```python
class Delegation(ABC):
    @abstractmethod
    async def token_for(self, principal: Principal, backend_id: str) -> DelegatedToken:
        """A token `principal` may be acted for with at the peer, or raise
        `Undelegated` with the cause."""
```

- The same-domain adapter exchanges the principal's token at the issuer
  (RFC 8693) as this deployment's backend client. The result is for the
  same subject, names the backend in `azp`, and is accepted across the
  domain.
- Results are cached per `(principal, peer)` until shortly before they
  expire.
- A principal with no subject token cannot be delegated for, and the
  adapter raises `Undelegated`.
- The remote gateway, catalog fetching and forwarding all call this port.
  A framed window does not: it uses the token the page already holds.

### Framing by another origin (1b)

A deployment allows other origins to frame it with one setting,
`GRAPHCORE_FRAME_ORIGINS`, empty by default.

- The backend returns it from `GET /api/auth/client/`, so the framed app
  knows which origins may be its host.
- Whatever serves the web frontend sends
  `Content-Security-Policy: frame-ancestors 'self' <origins>` and no
  `X-Frame-Options`. The distro ships no frontend server, so this is a
  requirement on the deployment, stated in the production guide. In our
  deployments it is Caddy in `graphcore-deploy`, which sends
  `X-Frame-Options: SAMEORIGIN` today.
- The issuer's login page stays unframeable. A hosted app never shows it.

### Forwarding (1b)

gc's agent frontend mounts each peer at `/c/<backend_id>`, the same
prefix a window's address carries. Its own backend id is mounted too and
resolves locally, so an agent opens a home window's address as it is.

- `open` and `call` at a mounted address are sent to the peer's MCP
  endpoint with a delegated token, and the result is returned.
- The peer writes addresses in what it returns. gc sends its mount prefix
  with the call, and the peer's frontend prefixes route addresses with it.
  The agent frontend writes addresses in several places today (page
  headers, placements, call results, errors), so forwarding first routes
  them all through one formatter. Entity addresses are left alone: their
  backend segment already routes them.
- `find` takes an optional `at`, a mount prefix, and searches that peer.
- The peer applies its own permissions to the delegated subject. gc
  computes none.

The agent always sees gc's three tools (`open`, `find`, `call`), whatever
is behind a mount. An
app's own tools never need to match between deployments: they travel as
the `tool` and `params` of `call`, which gc passes on without reading.
Only the three tools themselves must be understood on both sides, and gc
absorbs the difference:

- gc asks each peer which tools it offers (MCP's tool listing) and caches
  the answer with the peer's identity document.
- gc relays only what the peer offers. A parameter the peer does not
  declare is left out; a tool it lacks is refused with an error naming the
  peer and the tool.
- A change to the three tools is additive and optional, as on the bridge.
  A test relays between the current frontend and the previous release's.

A later tier gives a third-party MCP server, which has none of the three,
its own adapter behind the same mount: `open` renders the server's tool
list as a place, `call` runs the named tool, and `find` is refused.

An agent in gc may also hold connections directly. `Agent.connections` is
a list of peer backend ids; the runtime opens one MCP client per entry,
with a delegated token, and offers each one's tools under the peer's
handle (`stacks__open`). An empty list is the default: gc alone, with
peers reached by forwarding.

### Kernel changes

The design relies on these additions to the kernel. They are built first,
all of them, before the app (Build order).

- **Catalog.** The `catalog` argument on `routes.add`; `GraphAPI.catalog()`;
  `GET /api/catalog/`; labels in the agent home view;
  `GRAPHCORE_CATALOG_HIDDEN`; peers' entries.
- **The framed side of the bridge.** The handshake before first render,
  taking the token from the host in place of sign-in and renewal, the
  `navigated` notification from the router, `gc/navigate`, and `useHost`.
- **No sign-out in a hosted app's top bar.**
- **Peer table**, and the identity document's added fields.
- **The `Delegation` port** and its same-domain adapter.
- **`GRAPHCORE_FRAME_ORIGINS`**: the setting, its list in
  `GET /api/auth/client/`, and the `frame-ancestors` header.
- **Mounts in the agent frontend**: forwarding, the address prefix, `at`
  on `find`.

### Settings

| Setting | Meaning | Default |
| ------- | ------- | ------- |
| `WORKSPACE_DEFAULT_APPS` | Addresses of the catalog entries a new workspace shows. A bare route means the home connection | every entry of the home connection |
| `WORKSPACE_MAX_LIVE_WINDOWS` | Frames loaded at once in one workspace view | 8 |
| `GRAPHCORE_CATALOG_HIDDEN` | Addresses left out of the catalog | none |
| `GRAPHCORE_FRAME_ORIGINS` | Origins that may frame this deployment and host its bridge | none |
| `GRAPHCORE_PEERS` | Backend id to identity document URL | none |

### Invariants

1. A window stores an address, never a URL and never a token.
2. No token is written to an entity, a strategy's parameters or result, or
   a broadcast. A token crosses the bridge and nothing else.
3. A hosted app runs no sign-in and no renewal of its own.
4. A framed app sends bridge messages only to origins its deployment
   allows. A host answers only frames it created, from the origin it
   expects.
5. A workspace is never shown inside a window: `OpenWindow` and
   `NavigateWindow` refuse `/`, `/workspaces` and any workspace's or
   window's own address, and `workspace.home` renders a notice when
   hosted.
6. A window on the home connection and a window on a peer run the same
   code. Only how the frame's `src` is formed differs.
7. gc decides no permission for an entity a peer owns.
8. Workspace code never reads another app's entities. It frames addresses
   and reads the catalog.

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
notes app calls `openWindow('/e/…/c3')`. The host runs `OpenWindow`, and a
second window appears beside the first.

**An agent on the canvas.** Alice asks the workspace agent to summarize
what she has open. Its conversation started with the workspace as context,
so it has read two windows and their addresses. It calls `open` on each,
answers, and at her request calls `open_window('/notes/new')`. The window
appears on her canvas through the entity broadcast.

**An outside agent.** Alice connects an AI client to gc's MCP endpoint and
asks what she was working on. The agent opens `/`, which is the workspace
home, opens her workspace, and reads the same window list.

**A peer (1b).** gc's peer table names Stacks, in gc's identity domain.
The catalog includes Stacks' entries, fetched with a delegated token, and "Guests
· Stacks" is offered in workspace settings. Alice adds it and opens it.
The frame loads `https://stacks.example.com/guests`; Stacks allows gc's
origin to frame it; the handshake hands over the token Alice's gc page
holds, which Stacks accepts. An agent reads the same page at
`/c/7k2m9q4x1c/guests`, the address the window stores, forwarded by gc.

### Trade-offs

- **Every window is a whole app, even two windows of the same app.** Each
  frame runs its own copy of the framed deployment's frontend, holds its
  own loaded data and opens its own connection to its backend. Only the
  download is shared, through the browser's cache. Accepted for isolation
  and one window model; bounded by the live window cap.
- **Built-in apps are framed although they could be placed directly.**
  Placing them with `EntityView` would be lighter and share state.
  Accepted so that a window behaves the same wherever its app lives.
- **In an identity domain one token works everywhere.** The host hands a
  framed app a token valid at every deployment in the domain. Accepted
  because only deployments we operate join gc's domain.
- **On the home connection the frame and the host share an origin.** A
  built-in app's page can reach the workspace page's script and storage.
  Accepted because built-in apps are our own code in our own deployment.
- **The handshake delays first paint when framed.** A framed app waits up
  to half a second for a host before running standalone. Accepted because
  a hosted app must not start its own sign-in.
- **A window shows a shell inside a shell.** Each framed app draws its own
  top bar under the window's title bar. Accepted to keep the first version
  small.
- **Window positions are not transactional across tabs.** Two tabs moving
  one window resolve to the last write. Accepted for a personal canvas.
- **A workspace's apps are a list of ids, not a copy of the catalog.** A
  renamed or removed app changes or disappears in every workspace at once,
  and a newly installed app does not appear until added.

### Open items

- **A credential for an agent's turn.** A delegated token needs the
  person's live token, which lasts minutes and which no executed strategy
  carries: the executor runs a strategy as an identity-only principal, so
  an agent's turn has no token even while the person is present. A
  browser window and an agent connected over MCP do carry one. Until this
  is settled an agent running in gc cannot reach a peer. The scope calls
  for one stored credential per person. How it is obtained, stored,
  limited and revoked is undecided, and depends on what the issuer's
  token exchange can return.
- **Icons.** Where an app's icon file is served from, and whether a fixed
  icon set would be simpler than image URLs.
- **Forwarding `find` across every peer.** Whether a `find` with no `at`
  searches peers too, and how results are merged and limited.
- **Tool names for direct connections.** Whether `<handle>__open` suits
  every model provider's naming rules.
- **Sharing between windows of one deployment.** Windows of the same
  origin could share one backend connection and one data cache through a
  shared worker, without changing the window model. Whether it is needed
  depends on the measured cost of one window, taken once the canvas
  exists.
- **Shared views for a shared workspace.** Out of scope. A shared
  workspace would need its windows to resolve to views the workspace
  holds, not each person's own.
- **Bare mode.** A hosted app rendering without its own top bar. Left
  out; `useHost().hosted` is what it would switch on.
- **Suspended windows.** Whether a suspended window keeps a snapshot image
  in place of a card.
- **Peers in another identity domain.** Listed as unavailable in phase 1.
  Tier 2 adds an adapter behind the `Delegation` port and a token for the
  frame that the host must fetch from its backend without it being stored
  (Invariant 2).

### Build order

Each slice ends with its tests green and is usable before the next begins.
The kernel changes come first, for both parts of the phase. With no peers
configured they change nothing for an existing deployment.

Kernel:

1. **Catalog.** `catalog` on routes, `GraphAPI.catalog()`, the endpoint,
   labels in the agent home view, `GRAPHCORE_CATALOG_HIDDEN`.
2. **The framed side.** The handshake, token from the host, `navigated`,
   `gc/navigate`, `useHost`, no sign-out when hosted, in the kernel's web
   frontend, with a test host page.
3. **Peers.** `GRAPHCORE_PEERS` and the identity document with its added
   fields.
4. **Delegation.** The port and the same-domain adapter; peers' entries
   in the catalog.
5. **Framing.** `GRAPHCORE_FRAME_ORIGINS`, its list in
   `GET /api/auth/client/`, the header.
6. **Forwarding.** Mounts in the agent frontend, the address prefix, `at`
   on `find`.

Phase 1a:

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

Phase 1b:

11. **Peers in a workspace.** Peers listed as connections; their catalog
    entries with the same-app rule and handle labels; peer windows.
12. **Direct connections.** `Agent.connections`.
13. **The first peer.** A mock app deployed in gc's identity domain and
    connected, end to end. Our existing deployments have their own
    realms and connect later as linked domains.

`WORKSPACE_IMPL_PLAN.md` gives the order of work per repository.
