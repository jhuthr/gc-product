# gc and Workspace — implementation plan, phase 1

This plan builds what `WORKSPACE_TDD.md` designs. It says which repository
each piece lands in, the order, what each slice touches, and how each is
checked. Paths are written from the workspace root
(`graphcore-internal-monorepo/`).

## Where the code goes

| Repository | What lands there |
| --- | --- |
| `graphcore` | Every kernel change and `Agent.start_address`, in one pull request against `main`, then one release. `Agent.connections` follows later in its own (slice 20). |
| `gc-product` (new) | The gc project, the Workspace app at `apps/workspace/`, and the mock peer at `mocks/peer/`. The design documents and this plan are in its `docs/`. |
| `graphcore-deploy` | The frame header, the gc installation, and the mock peer's installation. |
| Workspace repo | `gc-product` added to the list of repositories. |

Workspace is an app of the gc project, like `wedding` in `toast`. It is
not a built-in app of the framework.

## Decided

1. **Names.** The repository is `gc-product`. The project's Python package is
   `gc_product`: `gc` is refused because it is a module in Python's
   standard library (`distro/backend/graphcore_cli/scaffold_cmd.py:60`),
   and a package name cannot hold a hyphen. The identity domain and the
   handle are `gc`, set explicitly.
2. **Linked first, pinned as soon as the kernel is released.** gc is
   generated with `--local-framework` and runs against the `graphcore/`
   checkout beside it. It stays linked only for stage A, where each
   kernel feature is proven by the thinnest piece of gc that uses it.
   The kernel is then released and gc moves to released versions (stage
   B). Everything after that is built pinned.
3. **The first peer is a mock app** in gc's identity domain. Toast and
   Passero Realty each have their own realm. They connect later as linked
   domains (tier 2), which keeps their users' identities as they are.

## Still open

- **A credential for an agent's turn.** See the first finding below. It
  needs a short design before slice 19, and blocks nothing earlier.
- **gc's public address**: the domain name gc is served at. Needed only
  at slice 16.

## Status (2026-11-20)

- The kernel slices 2, 4, 6 and 7 are built on the `graphcore` branch
  `feat/gc-kernel`, in one pull request against `main`, except the parts
  that change `apps/agents` and `apps/audio`: their catalog entries and
  slice 8 wait on PR #144, which adds those apps.
- They were checked end to end with two throwaway projects in one realm:
  the catalog with a peer, forwarding over a real token exchange, and a
  peer's web app framed by a test host page.
- Port 8040 is held by the paused `graphcore-platform` server until it is
  torn down. Slice 1 uses it once it is free.

## Findings that shape the build

Checked against the code on 2026-11-20. The first four corrected the TDD.

| Finding | Consequence |
| --- | --- |
| A strategy the executor runs has no token: `StrategyExecutorService.py:194` and `:339` build `Principal(principal_entity_id=request.owner)`. An agent's turn is such a strategy. | An agent running in gc cannot get a delegated token, so it cannot reach a peer. A browser window and an agent connected over MCP can. Nothing before slice 19 depends on this. Slices 19 and 20 do. |
| The agent frontend has three tools, `open`, `find` and `call`. `act` was folded into `call` in #183. | Forwarding relays three tools. The TDD and the scope now say three. |
| Addresses are written in about ten places in the agent frontend (`render.py`, `tools.py`, `base/views.py`, `context.py`), and app views write raw ids. | Forwarding starts with a refactor that routes them through one formatter (slice 7). |
| The distro has no frontend server. Nothing in `graphcore` sets `X-Frame-Options`. Caddy in `graphcore-deploy` does (`deployments/shared-services/caddy/Caddyfile:13`). | The frame header is a `graphcore-deploy` change (slice 15) and a line in the production guide. Locally, Vite sends no such header, so framing works. |
| A full placement of a route address renders that page, without its tools (`render.py:186-195`). A tool's result is data only. | The workspace view can show the focused window's page inline. `open_window` returns the window's id and address, and the agent opens the address to read it. No kernel change. |
| `GraphCoreProvider` already accepts an outside token (`getToken`, `principalEntityId`), and the HTTP client already skips its own renewal when one is supplied (`entityApi.js:51`). | The framed side of the bridge extends this path instead of adding a second one. |
| A view name is registered once per layer, and nothing forces an app prefix (`viewRegistry.ts:43`, `agent_frontend/registry.py:14`). | The Workspace app can register `home` on both clients. No second app in gc may. |
| The identity document has `backend_id`, `deployment_entity_id`, `handle`, `endpoint` (`transport/views.py:59-72`). | Slice 4 adds `web_url`, `mcp_url`, `issuer`. `GRAPHCORE_WEB_URL` already exists. |
| No code performs a token exchange. The `<project>-backend` client is only provisioned. | Slice 5 writes the first runtime use of it. |
| The kernel has no HTTP client dependency and no MCP client over HTTP. It does depend on `mcp`. | Slices 4, 5 and 7 add one HTTP client dependency and use the MCP SDK's HTTP client. Check the SDK's names when writing it. |
| Kernel web tests run on Jest. Playwright exists only in the devshell. A project's apps are npm workspaces. | The bridge is unit-tested in Jest and exercised in a devshell Playwright spec. `@xyflow/react` goes in the Workspace app's own `package.json`. |

## Stage A — the kernel, with gc linked

The kernel slices are commits on one `graphcore` branch, merged as one
pull request at the end of this stage; their paths are inside
`graphcore/`. With no peers configured, none of them changes
how an existing deployment behaves. Each kernel slice is followed by the
piece of gc that proves it. gc is linked, so it runs whatever branch
`graphcore/` has checked out.

**1. The gc repository and project.** `gc-product`.
- Create `graphcore-org/gc-product`, private, and push the local
  repository that holds the documents.
- From the workspace root:
  `graphcore startproject gc_product gc-product --local-framework`, then
  `graphcore startapp workspace` inside it.
- `.env`: backend port 8040, frontend port 3040 (8000, 8001, 8002, 8020,
  3000, 3002 and 3020 are taken), `GRAPHCORE_IDENTITY_DOMAIN=gc`,
  `GRAPHCORE_OIDC_AUDIENCE=gc`, `GRAPHCORE_HANDLE=gc`. `.mcp.json` to
  match.
- Workspace repo: `repos.txt`, `.gitignore`, `AGENTS.md`, `README.md`,
  `graphcore.code-workspace`, `.vscode/settings.json`.

**2. Catalog.** `graphcore`.
- `kernel/backend/graphcore/routes/__init__.py`: a `Catalog(label, icon)`
  value; `Route` gains `catalog`; `add(pattern, view_name, catalog=None)`,
  refused on a pattern with `{`.
- `api/graph_api.py`: `GraphAPI.catalog()` beside `routes()`.
  `transport/urls.py`, `transport/views.py`: `GET /api/catalog/`, signed
  in. `GRAPHCORE_CATALOG_HIDDEN`.
- Agent side: `catalog()` on `GraphClient` (`agent_frontend/client.py`),
  `InProcessGraphClient` and `Context`; labels in `routes_section`
  (`agent_frontend/base/views.py:97`).
- Web side: `getCatalog()` in `kernel/react_frontend/src/api/entityApi.js`
  and a `useCatalog` hook.
- `/c/<own id>` resolves locally (`agent_frontend/render.py:152`), so a
  stored window address can be opened and placed.
- `apps/agents` and `apps/audio` declare their entries, once PR #144 is
  merged.
- The routes user guide.

**3. Workspace definitions.** `gc-product`, `apps/workspace/backend/`. Proves
slice 2.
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

**4. The framed side of the bridge.** `graphcore`, in
`kernel/react_frontend/src/`.
- A new `host/` module: JSON-RPC over `postMessage`, `gc/initialize` with
  the half-second timeout, the allowed-origin check, `gc/token`,
  `gc/navigate`, and `useHost`, exported from `lib/index.ts`.
- `lib/GraphCoreProvider.tsx:229`: a third branch beside `TokenInjector`
  and `OidcSession`. When hosted it takes the token from the handshake,
  reads `/auth/me/` for the principal, and asks `gc/token` before expiry
  and on a refused request. No `UserManager` is created.
- `state/graphCoreBridge/bridge.ts`: the socket re-authenticates with the
  host's token.
- A location listener inside the router (`GraphCoreApp.tsx`) sends
  `navigated`. Entity pages render outside the top bar and must report
  too.
- `components/TopBar/TopBar.tsx:103`: no sign-out when hosted.
- Tests: Jest for the module and the provider branch.

**5. A bare canvas.** `gc-product`, `apps/workspace/react_frontend/`. Proves
slice 4.
- `home` and `workspace.workspace` with React Flow: windows as frames,
  move and resize, nothing else.
- The host side of the bridge: answers only frames it created, at the
  origin their address resolves to; the token from gc's own session;
  `gc/open-window` runs `OpenWindow`; `navigated` is debounced into
  `NavigateWindow`; `gc/navigate` when a window's address changed
  elsewhere.
- The address to URL step at the frame's edge.
- A Playwright spec: open two built-in apps, move one, reload, navigate
  inside a window, open a window from inside an app, and stay signed in
  past one token lifetime.

**6. Peers, delegation, framing.** `graphcore`.
- *Peers.* `GRAPHCORE_PEERS`; a peer table that fetches and caches
  identity documents; `transport/views.py:59`: `web_url`, `mcp_url`,
  `issuer`. Follows the peer table in
  `kernel/backend/graphcore/docs/ENTITY_REFERENCE_TDD.md`; correct that
  document's wording on token scope.
- *Delegation.* The `Delegation` port and a default that refuses, wired
  in `runtime.py` beside the remote gateway. The same-domain adapter:
  RFC 8693 at the issuer's token endpoint as the backend client, cached
  per principal and peer. Peers' entries in `GraphAPI.catalog()`,
  fetched with a delegated token and cached for a minute; one
  unreachable peer leaves out its entries and does not fail the rest.
  Correct the `act` claim statement in `docs/IDENTITY.md`: the exchange
  returns `azp` and no `act`.
- *Framing.* `GRAPHCORE_FRAME_ORIGINS`; `api_auth_client`
  (`transport/views.py:93`) returns the list; the framed side reads it
  before the handshake when its parent is another origin. The
  `frame-ancestors` requirement in
  `distro/backend/graphcore_user_guides/production.md`.
- Tests: a fake token endpoint and a fake identity document fetcher.

**7. Forwarding.** `graphcore`.
- First, one address formatter for the agent frontend, with no change in
  output.
- Then `/c/<peer id>` in `agent_frontend/tools.py`: sent to the peer's
  MCP endpoint with a delegated token. The mount prefix travels as a
  request header, and the peer's formatter applies it to route
  addresses. `find` gains `at`. The peer's tool list is cached with its
  identity document, and only what it declares is relayed.
- Tests: two in-process frontends relaying to each other, and a relay
  against the previous release's recorded tool list.
- `AGENT_FRONTEND_TDD.md` gains the mounts.

**8. `Agent.start_address`.** `graphcore`, after PR #144,
`apps/agents/backend/agents/`: the field (`entities/agent.py`), a
migration, the create and update strategies, and opening it at the start
of a turn (`runtime/loop.py:289`).

**9. The mock peer.** `gc-product`. Proves slices 6 and 7.
- A second small project in the same repository, `mocks/peer/`, with one
  app that has a page, an entity and a tool. Backend port 8041, frontend
  port 3041. It is in the `gc` realm, lists gc's origin in
  `GRAPHCORE_FRAME_ORIGINS`, and is named in gc's `GRAPHCORE_PEERS`.
- A peer window on the bare canvas, signed in with no prompt.
- The peer's entries from gc's `/api/catalog/`.
- An outside agent through gc: connect Claude to gc's `/mcp`, then read
  and act in the mock at `/c/<mock id>/…`.

## Stage B — release and pin

**10. Release.** `graphcore`: merge the kernel pull request, then
`scripts/release set-version 0.4.0` in its own pull request, then the
tag. No new packages, so nothing to publish by
hand first.

**11. Pin gc.** `gc-product`: replace the links with `graphcore-distro~=0.4.0`
and `@graphcore/react ^0.4.0`, in gc and in the mock. Copy `tests.yml`,
`publish-images.yml` and the frontend `Dockerfile` and `Caddyfile` from
`toast`. From here gc has CI, and a kernel fix means a patch release.

## Stage C — finish gc

**12. The canvas, complete.** The dock, settings, `workspace.home` with
the switcher, `workspace.window`, the live window cap, the render-count
test (Vitest).

**13. Peers in a workspace.** Peers listed as connections; their catalog
entries with the same-app rule and handle labels.

**14. Agents.** A manifest agent `workspace.assistant` (the pattern in
`graphcore/graphcore_projects/devshell/apps/execution_testbed/backend/execution_testbed/manifests.py`)
and its panel in the workspace view. Provider keys go in gc's `.env`,
which is not committed. The agent works in gc's own apps until slice 19.

## Stage D — ship

**15. The frame header.** `graphcore-deploy`: the shared snippet sends
`frame-ancestors 'self'` plus an installation's `GRAPHCORE_FRAME_ORIGINS`
in place of `X-Frame-Options`; `scripts/validate` checks it. With no
origins set, the behaviour is the same as today.

**16. The gc installation.** `graphcore-deploy`:
`deployments/graphcore/gc/` copied from `toast`, an entry in
`scripts/validate`, the secret in Secret Manager, DNS, and the Google
redirect for the `gc` realm.

**17. The mock peer in production.** A second installation in the `gc`
realm, in gc's peer table, with gc's origin in its frame origins.

**18. Check in production.** Sign in at gc's address, open each built-in
app and the mock in windows, talk to the workspace agent, and reach the
mock from an outside agent through gc.

Slices 16 to 18 are done with your go-ahead at the time.

## Stage E — agents that reach peers

**19. A credential for an agent's turn.** Design first, then build.

**20. Direct connections.** `Agent.connections` in
`graphcore/apps/agents`. Needs slice 19.

## Verification

- **Kernel slices:** `scripts/test` for the kernel (SQLite after each
  slice, Postgres before the pull request); `cd kernel/react_frontend && npm test`;
  `scripts/test agents` for slice 8; `scripts/smoke-generation` for
  slice 6, which adds settings and a dependency.
- **gc slices:** `graphcore test -- workspace` and the root `npm test`.
  Slice 3 over MCP: open `/`, create a workspace, open a window, read
  it. Slices 5, 9, 12, 13 and 14 in the browser, with the Playwright
  spec.
- **Stage B:** `scripts/smoke-published` in `graphcore`; in gc, the
  whole suite and the Playwright spec again on the released versions.
- **Shipping:** `scripts/validate` in `graphcore-deploy`, then slice 18.

## Not in this plan

Rendering a hosted app without its top bar, suspended windows, shared
workspaces, peers in another identity domain, and the lowercase
"graphcore" rename outside these documents.
