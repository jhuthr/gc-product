# gc and Workspace — implementation plan, phase 1

This plan builds what `WORKSPACE_TDD.md` designs. It says which repository
each piece lands in, the order, what each slice touches, and how each is
checked. Paths are written from the workspace root
(`graphcore-internal-monorepo/`).

## Where the code goes

| Repository | What lands there |
| --- | --- |
| `graphcore` | The kernel changes, built and tagged as 0.4.0. `Agent.start_address` and the built-in apps' catalog entries follow in one pull request and the next release (slice 8). `Agent.connections` follows later in its own (slice 20). |
| `gc-product` | The gc project, the Workspace app at `apps/workspace/`, and the mock deployment at `mocks/connection/`. The design documents and this plan are in its `docs/`. |
| `graphcore-deploy` | The frame header, the `gc` realm's definition, the gc installation, and the mock's installation. |
| Workspace repo | `gc-product` added to the list of repositories (pull request #5, open). |

Workspace is an app of the gc project, like `wedding` in `toast`. It is
not a built-in app of the framework.

## Decided

1. **Names.** The repository is `gc-product`. The project's Python package is
   `gc_product`: `gc` is refused because it is a module in Python's
   standard library (`distro/backend/graphcore_cli/scaffold_cmd.py:60`),
   and a package name cannot hold a hyphen. The identity domain and the
   handle are `gc`, set explicitly.
2. **The word is connection.** The kernel calls a deployment it reaches a
   connection (`GRAPHCORE_CONNECTIONS`, the connection table). "Peer" is
   not used anywhere.
3. **gc is built on released versions.** The first plan generated gc
   linked (`--local-framework`) and proved each kernel feature with the
   thinnest piece of gc before releasing. The kernel was instead built,
   checked with throwaway projects, and tagged as 0.4.0 before gc was
   generated. So gc is generated pinned once 0.4.0 is on the registries.
   A kernel fix found while building gc is a patch release;
   `--local-framework` remains the way to try one before it is released.
4. **The first connection is a mock deployment** in gc's identity domain.
   Toast and Passero Realty each have their own realm. They connect later
   as linked domains (tier 2), which keeps their users' identities as they
   are.
5. **No deployment grants itself reach.** gc's connection table says where
   a connection is and allows nothing. The realm's operator writes the
   pair that lets gc's backend act at it: `graphcore identity allow`
   locally, the realm's definition in production.

## Still open

- **gc's public address**: the domain name gc is served at. Needed only
  at slice 16.
- **The production realm.** `graphcore-deploy`'s realm template does not
  yet write an audience scope per deployment, a pair, or the backend
  client's offline-access entry. Toast, Passero and Terminus are each
  alone in their realm and need none of it. The `gc` realm needs all
  three, at slice 16.

## Status (2026-11-23)

| Slice | State |
| --- | --- |
| 1. The gc repository and project | Built on branch `build/gc-phase-1`: generated with the released CLI, ports 8042 and 3042, CI from `toast`. Workspace-repo pull request #5 is open. |
| 2. Catalog | Built, in 0.4.0. The `agents` app's entry is slice 8. `audio` has no route, so no entry. |
| 3. Workspace definitions | Built: entities, policy, seven strategies, agent views, 17 unit tests and 9 spec scenarios. |
| 4. The framed side of the bridge | Built, in 0.4.0. |
| 5. A bare canvas | Built: the canvas, the host side of the bridge, 11 Vitest tests and a Playwright spec. |
| 6. Connections, delegation, framing | Built, in 0.4.0, with more than was planned (below). |
| 7. Forwarding | Built, in 0.4.0. |
| 8. `Agent.start_address` and the agents app's catalog entry | Built and released in 0.4.1 (`graphcore` PR #195). gc pins `~=0.6.0`. |
| 9. The mock deployment | Built: `mocks/connection` (notes app, 8043 and 3043, audience `gc_mock`). Checked: `refused` before the pair; catalog entries; a framed window on a delegated token; an outside agent through gc's `/mcp`; an agent's turn in the executor reaching it on offline access. |
| 10. Release | 0.4.0, 0.4.1, 0.4.2, 0.5.0 and 0.6.0 are on PyPI and npm. |
| 12. The canvas, complete | Built: dock, settings, switcher, the live window cap, and the render-count test (Vitest). The cap is a constant in the web app, not the `WORKSPACE_MAX_LIVE_WINDOWS` setting: 8, raised to 32 once windows of one deployment shared a connection. |
| 13. Connections in a workspace | Built, in the settings panel: each connection with whether it answered, its entries labelled with its handle, an entry of an app also installed here marked. |
| 14. Agents | Built: `workspace.assistant` in Workspace's manifest and its panel beside the canvas. Workspace depends on `graphcore-apps` (the built-in apps' one package from 0.5.0). |
| A refresh keeps the audience (found in slice 12) | See the last finding. Fixed and released in 0.4.2 (`graphcore` PR #197). |
| Intents and app headers | In 0.5.0 (`graphcore` PR #200). Framed apps raise `open` (`gc/open`, was `gc/open-window`) and show no user menu; the kernel draws no bar above an app's pages, so gc's canvas and window pages carry their own `UserMenu`. |
| `graphcore test` runs gc's own apps only | In 0.5.0 (`graphcore` PR #202). The runner took the agents and audio packages in gc's `.venv` for project apps. |
| One connection per deployment | In 0.6.0 (`graphcore` PR #211, and #212 for keys and off-screen views). Every page of a deployment shares one socket and one record of entities through a shared worker; `graphcore frontend prepare` wires it into `installedApps.ts`. gc raises the live window cap to 32 on it. |
| 15 to 18 | Not started. |
| 19. A credential for an agent's turn | Built, in 0.4.0, as offline access. |
| 20. Direct connections | Not started. No longer blocked. |

What the kernel gained beyond slices 2, 4, 6 and 7, all in 0.4.0:

- **A token per connection.** A person's own token is never sent to
  another deployment. Every hop is a token exchange addressed to the
  connection's backend client alone.
- **An audience per deployment**, opt-in
  (`GRAPHCORE_RESOURCE_SCOPES=<project>-audience`), so a sign-in for one
  deployment of a domain is refused by the others.
- **Pairs.** The issuer refuses an exchange unless it holds the pair
  (acting backend, target backend), written by the realm's operator.
- **A token for a framed connection**:
  `POST /graphcore/api/connections/<backend id>/token/`.
- **The remote gateway** (`HttpRemoteGateway`) as the one way to other
  deployments. Remote entity reads still answer tombstones.
- **Offline access**: a run with no live token acts for its owner at a
  connection (`graphcore/docs/IDENTITY.md`, Offline access).

It was checked end to end with two throwaway projects in one realm: the
catalog with a connection, forwarding over a real token exchange, a
connection's web app framed by a test host page, default deny and `allow`
at the issuer, and offline access in a real browser with two accounts.

Port 8040 is held by the paused `graphcore-platform` server, so gc took
8042 and 3042, and the mock 8043 and 3043.

## Findings that shape the build

Checked against `graphcore` `main` on 2026-11-21.

| Finding | Consequence |
| --- | --- |
| A host's page does not hand a framed connection its own token. It asks its backend (`entityApi.getConnectionToken(backendId)`), which exchanges and answers `{token, expires_at}`, 403 with the cause, or 502. | The host side of the bridge (slice 5) answers `gc/initialize` and `gc/token` from that call for a connection's window, and from gc's own session for a home window. |
| `graphcore identity allow` refuses a target that shares the domain's audience: any backend of the domain can already act there. | gc and the mock each take an audience of their own (slices 1 and 9). |
| The web app obtains offline access by one silent redirect after sign-in, when the deployment has connections. A hosted app does not; its host does, for itself. A person who has only used the CLI or MCP has none. | An agent's turn in gc reaches a connection for anyone who has opened gc's web app. Nothing to build in gc. The Playwright spec must expect the one redirect after sign-in. |
| `agents` declares no catalog entry in 0.4.0, `audio` has no route at all, and Workspace declares none by design. | gc's own catalog is empty until slice 8 is released. Slices 3 and 5 are proven with a route of gc's own or against `graphcore` `main`. |
| `/graphcore/api/catalog/` answers `{deployments, entries}`. A deployment is `{backend_id, handle, web_url, home, available, cause?}`. An entry is `{address, route, backend_id, handle, app_id, label, icon}`. | Workspace reads `web_url` and availability from `deployments` and never fetches an identity document itself. |
| The agent frontend has three tools, `open`, `find` and `call`. | Forwarding relays three tools. |
| The distro has no frontend server. Nothing in `graphcore` sets `X-Frame-Options`. Caddy in `graphcore-deploy` does (`deployments/shared-services/caddy/Caddyfile:13`). | The frame header is a `graphcore-deploy` change (slice 15). Locally, Vite sends no such header, so framing works. |
| A full placement of a route address renders that page, without its tools. A tool's result is data only. | The workspace view can show the focused window's page inline. `open_window` returns the window's id and address, and the agent opens the address to read it. |
| A view name is registered once per layer, and nothing forces an app prefix (`viewRegistry.ts`, `agent_frontend/registry.py`). | The Workspace app can register `home` on both clients. No second app in gc may. |
| Kernel web tests run on Jest. Playwright exists only in the devshell. A project's apps are npm workspaces. | `@xyflow/react` goes in the Workspace app's own `package.json`. gc carries its own Playwright spec. |
| A new built-in app is a new project on PyPI and a new package on npm, and each needs its registry entry before the tag. | Slice 10 stopped there for `audio`. |
| A strategy has no public way to read the catalog or the route table. | `Workspace.apps` is null until someone sets it, and views show the home connection's entries for null. `WORKSPACE_DEFAULT_APPS` writes addresses when the workspace is created. |
| In `GraphCoreTestCase`, `connect()` serves the process's runtime, whose backend id is not the test runtime's, so `/c/<own id>/…` is not mounted there. | `frameable` checks a home address by opening its route or entity id, not its `/c/` form. |
| `@graphcore/react-kernel` exports neither the bridge's channel nor `getConnectionToken` and `getApiUrl`. | gc's host side has its own channel (`bridge.ts`), posts to the connection token address itself, and reads `VITE_API_URL`. A kernel export would remove the copies. |
| A framed app asks for a token 60 seconds before expiry, the moment gc's own page renews. | The host waits for gc's renewal when its token has less than 90 seconds left, except in the handshake, which must answer within half a second. Any new token ends the wait, however short its life. |
| A spec stack installs the app and the apps its `pyproject.toml` lists, so `/agents` is not there. | Workspace's scenarios open the person's own entity as a window's address. |
| `useViewState` answers its defaults until the stored view has loaded, and does not say when it has. | `WorkspaceHome` remembers a workspace only when the person picks or makes one; saving its fallback overwrote their choice on every load. The first listed workspace can show for a moment before the remembered one. A loaded flag from the kernel would remove that. |
| Keycloak's token answer names `openid email profile` and leaves out the audience scope it granted. oidc-client-ts refreshes with the stored scope, so through 0.4.1 the first refresh got a token without the deployment's audience, and the page lost its session after one token lifetime. Only deployments with `GRAPHCORE_RESOURCE_SCOPES` were affected. | Fixed in `graphcore` 0.4.2: a refresh asks for the scopes the session signed in with. gc and the mock move to `~=0.4.2`. The Playwright token specs check it in seconds, on a fake clock that jumps to the renewal point. |

## Stage A — the kernel

Built and merged to `graphcore` `main` (pull requests #187, #188, #190,
#192 and #194). With no connections configured, none of it changes how an
existing deployment behaves. What follows records what each slice
delivered.

**2. Catalog.** Built.
- `routes.add(pattern, view_name, catalog=Catalog(label, icon))`, refused
  on a pattern with `{`.
- `GraphAPI.catalog()`, `GET /graphcore/api/catalog/` (signed in),
  `useCatalog()` on the web side, `catalog()` on the agent side, and
  labels in the agent home view.
- `/c/<own id>` resolves locally, so a stored window address can be
  opened and placed.
- Each connection's entries, under its mount, fetched with a delegated
  token and cached for a minute. A connection that does not answer leaves
  out its entries and fails nothing else.

**4. The framed side of the bridge.** Built, in
`kernel/react_frontend/src/host/`.
- JSON-RPC over `postMessage`: `gc/initialize` with the half-second
  timeout and the allowed-origin check, `gc/token`, `gc/navigate`,
  `gc/open` (named `gc/open-window` through 0.4), `gc/notifications/navigated`.
- `HostedSession`, the third branch of `GraphCoreProvider`: the token
  comes from the handshake, renewed through `gc/token` a minute before
  expiry and on a refused request. No sign-in, no renewal, no offline
  access of its own.
- `useHost()` and `HostRouting`, exported from `@graphcore/react`. No
  user menu in a hosted app.

**6. Connections, delegation, framing.** Built.
- *Connections.* `GRAPHCORE_CONNECTIONS`; the connection table, which
  fetches and caches identity documents; the document's `web_url`,
  `mcp_url`, `issuer`, `audience` and `scopes`.
- *Delegation.* The `Delegation` port; `SameDomainDelegation`: RFC 8693
  at the issuer as the backend client, asking for the connection's
  audience and scopes, cached per person and connection. A connection in
  another domain is `other-domain`.
- *Pairs.* `graphcore identity allow <a>-backend <b>-backend`
  (`--remove`; no names lists them). `graphcore identity apply` creates
  none.
- *Framing.* `GRAPHCORE_FRAME_ORIGINS`, returned by
  `GET /graphcore/api/auth/client/`; the `frame-ancestors` requirement in
  the production guide; the connection token address.

**7. Forwarding.** Built.
- One address formatter in the agent frontend.
- `/c/<connection id>`: `open` and `call` go to the connection's MCP
  endpoint with a delegated token. The mount travels as the
  `X-GraphCore-Mount` header. `find` takes `at`. Only what the
  connection's tool list declares is relayed.

**19. A credential for an agent's turn.** Built, as offline access. The
backend client holds an offline token per person, obtained silently in
their browser, stored encrypted, and refreshed into the subject of the
same exchange a live request makes. No new setting. The design and what
was verified are in `graphcore/docs/IDENTITY.md`.

**8. `Agent.start_address` and the agents app's catalog entry.**
`graphcore` PR #195. The field, a migration, the create and update
strategies (an address `open` does not find is refused), and the address
shown in a conversation's first context message, once. `/agents` is
listed with the label "Agents" and no icon. `audio` has no route, so no
entry. Released with the next version.

## Stage B — release

**10. Release.** `graphcore`. The version is set and the tag is pushed.
Finish the publish (Status), then check with `scripts/smoke-published`.

## Stage C — gc

Each slice is built on the released versions.

**1. The gc repository and project.** `gc-product`.
- From the workspace root: `graphcore startproject gc_product gc-product`,
  then `graphcore startapp workspace` inside it. The repository already
  holds `docs/`.
- `.env`: backend port 8042, frontend port 3042 (8000 to 8040 and their
  frontend ports are taken), `GRAPHCORE_IDENTITY_DOMAIN=gc`,
  `GRAPHCORE_HANDLE=gc`, and an audience of its own:
  `GRAPHCORE_OIDC_AUDIENCE=gc_product`,
  `GRAPHCORE_RESOURCE_SCOPES=gc_product-audience`. `.mcp.json` to match.
- `graphcore identity apply`, which registers `gc_product-backend`.
- Copy `tests.yml`, `publish-images.yml` and the frontend `Dockerfile`
  and `Caddyfile` from `toast`, so gc has CI from its first commit.
- Workspace repo: merge pull request #5.

**3. Workspace definitions.** `apps/workspace/backend/`.
- The two entity types, models, a migration, persistence, the TDD's
  policy block, the seven strategies, `WORKSPACE_DEFAULT_APPS`, the
  `/workspaces` route.
- Agent views in `workspace_agent_frontend/`: `home` (the person's
  workspaces, then the kernel's `routes_section`), `workspace.home`,
  `workspace.workspace`, `workspace.window`.
- Tests with `GraphCoreTestCase`: each strategy, the policy, addresses
  stored with gc's backend id, `open_place` and `call_tool` on each
  view.
- Usable through the CLI and MCP.

**5. A bare canvas.** `apps/workspace/react_frontend/`.
- `home` and `workspace.workspace` with React Flow: windows as frames,
  move and resize, nothing else.
- The host side of the bridge: answers only frames it created, at the
  origin their address resolves to; the token from gc's own session for
  a home window; `gc/open` runs `OpenWindow`; `navigated` is
  debounced into `NavigateWindow`; `gc/navigate` when a window's address
  changed elsewhere.
- The address to URL step at the frame's edge, with `web_url` from the
  catalog's `deployments`.
- A Playwright spec: open two built-in apps, move one, reload, navigate
  inside a window, open a window from inside an app, and stay signed in
  past one token lifetime.

**9. The mock deployment.** `gc-product`.
- A second small project in the same repository, `mocks/connection/`,
  with one app that has a page, an entity, a tool and a catalog entry.
  Backend port 8043, frontend port 3043. It is in the `gc` realm with an
  audience of its own, and lists gc's origin in
  `GRAPHCORE_FRAME_ORIGINS`.
- gc's `GRAPHCORE_CONNECTIONS` names it, and
  `graphcore identity allow gc_product-backend <mock>-backend` writes
  the pair. Before the pair, check that the mock is listed as `refused`.
- A connection's window on the bare canvas, signed in with no prompt, on
  a token from the connection token address.
- The mock's entries from gc's `/graphcore/api/catalog/`.
- An outside agent through gc: connect Claude to gc's `/mcp`, then read
  and act in the mock at `/c/<mock id>/…`.
- A background run: a strategy the executor runs in gc reaches the mock
  after the person has signed in to gc's web app once.

**12. The canvas, complete.** The dock, settings, `workspace.home` with
the switcher, `workspace.window`, the live window cap, the render-count
test (Vitest).

**13. Connections in a workspace.** Connections listed with whether they
answered; their catalog entries with the same-app rule and handle labels.

**14. Agents.** A manifest agent `workspace.assistant` (the pattern in
`graphcore/graphcore_projects/devshell/apps/execution_testbed/backend/execution_testbed/manifests.py`)
and its panel in the workspace view. Provider keys go in gc's `.env`,
which is not committed. With offline access the agent reaches the mock by
forwarding.

## Stage D — ship

**15. The frame header.** `graphcore-deploy`: the shared snippet sends
`frame-ancestors 'self'` plus an installation's `GRAPHCORE_FRAME_ORIGINS`
in place of `X-Frame-Options`; `scripts/validate` checks it. With no
origins set, the behaviour is the same as today.

**16. The gc installation.** `graphcore-deploy`:
`deployments/graphcore/gc/` copied from `toast`, an entry in
`scripts/validate`, the secret in Secret Manager, DNS, and the Google
redirect for the `gc` realm. The realm's definition gains what
`graphcore identity render` shows for gc: the audience scope, and the
backend client's offline-access entry with gc's callback address
(`GRAPHCORE_PUBLIC_URL`).

**17. The mock in production.** A second installation in the `gc` realm,
with its own audience, in gc's connection table, with gc's origin in its
frame origins. The pair gc to mock is an entry in the realm's definition.

**18. Check in production.** Sign in at gc's address, open each built-in
app and the mock in windows, talk to the workspace agent, and reach the
mock from an outside agent through gc.

Slices 16 to 18 are done with your go-ahead at the time.

## Stage E — direct connections

**20. Direct connections.** `Agent.connections` in
`graphcore/apps/agents`.

## Verification

- **Kernel slices:** `scripts/test` for the kernel (SQLite after each
  slice, Postgres before the pull request); `cd kernel/react_frontend && npm test`;
  `scripts/test agents` for slice 8.
- **gc slices:** `graphcore test -- workspace` and the root `npm test`.
  Slice 3 over MCP: open `/`, create a workspace, open a window, read
  it. Slices 5, 9, 12, 13 and 14 in the browser, with the Playwright
  spec.
- **Release:** `scripts/smoke-published` in `graphcore`.
- **Shipping:** `scripts/validate` in `graphcore-deploy`, then slice 18.

## Not in this plan

Suspended windows, shared
workspaces, connections in another identity domain, a person's consent as
the writer of a pair, the acting backend in a connection's audit trail,
and the lowercase "graphcore" rename outside these documents.
