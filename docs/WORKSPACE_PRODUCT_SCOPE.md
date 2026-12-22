# gc product: scope

Status: draft for review. It is a product scope, not a technical design. What exists in the code and what has been verified is kept in `WORKSPACE_CONTEXT_NOTES.md`, so this document does not go out of date as the product is built.

## Domain language

Identity terms (identity domain, linked account, token exchange) mean what `docs/IDENTITY.md` says; they are repeated here in short form.

| Term | Meaning |
| --- | --- |
| Deployment | One running project built on the graphcore framework. It owns its data, permissions and keys, and exposes a web frontend and one MCP endpoint. |
| gc | The product, and the deployment that runs it. A user signs in to gc and has one or more workspaces there. It is an ordinary deployment with the workspace app installed, not a layer above deployments. |
| Workspace | A personal space a user owns inside gc: an infinite canvas holding a chosen set of apps, their arrangement, and the open windows. A workspace holds configuration only. A user can have several. |
| Connection | What gc knows about one deployment it can reach: the web address it frames, the MCP endpoint, and a sign-in method. Connections and sign-in belong to gc, not to a workspace. gc's own deployment counts as a connection, so its apps and agents work the same way as a remote deployment's. |
| Connection table | The framework's way for one deployment to name the others it reaches: operator configuration (`GRAPHCORE_CONNECTIONS`), not an entity, never changed at runtime. An entry says where a deployment is and allows nothing there. Each deployment serves an identity document stating where it is reachable, the issuer it trusts and the audience a token for it must name. Specified in `ENTITY_REFERENCE_TDD.md`. |
| Built-in connection | A connection we ship, available to every user, like a connector that comes with an AI client. It is an entry in gc's connection table. |
| Custom connection | A connection a user adds for themselves by giving a URL, like adding their own MCP server to an AI client. It is a record the user owns, not an entry in the connection table: it lets that user's windows and agents reach the deployment and grants nothing else. |
| Identity domain | The set of people who share accounts: one issuer, one login page. With Keycloak, a realm. Every deployment belongs to exactly one. |
| Sign-in method | How a connection gets the user access. *Same domain*: the deployment is in gc's identity domain. *Linked domain*: it is in another domain that trusts gc's, and the user has linked their two accounts by signing in there once. *User-authorized*: no trust between domains; the user logs in there and approves access (three-legged OAuth). |
| Token exchange | gc trading the user's token for one it may present at another deployment, on demand, with no token stored per connection. The result is for that deployment alone; the user's own token never leaves gc. Within a domain it is one exchange; across linked domains it is an exchange followed by a JWT authorization grant at the other issuer. |
| Pair | (acting deployment, target deployment): what the issuer must hold before it exchanges, one way. Whoever operates the identity domain writes it. No deployment writes its own. |
| Offline access | The issuer's standing permission for gc's backend to get tokens for a user who is not signed in (OIDC `offline_access`). gc holds one long-lived token per user and uses it only as the subject of a token exchange. |
| Catalog | The list of apps a deployment publishes: for each, the installed app it comes from, a name, an icon, a web address and an agent address. For a deployment on the framework it is derived from the installed apps' routes, so its HTTP and MCP sides always agree. The owner chooses which apps it publishes. |
| App | The icon a user clicks. One entry point inside a connection: a name, an icon, a web address, and the matching agent address (for example `/notes`). One connection yields many apps. |
| Shortcut | An app entry a user adds that points at a deeper page. Same shape as an app. |
| Window | An open app or page on a workspace's canvas, shown in an iframe. |
| Bridge | The message channel between gc and a window. It uses the same envelope as MCP Apps (JSON-RPC over the browser's frame messaging), with gc's own handshake and commands under gc's own prefix, versioned by us. It starts with sign-in, "open a window" and "report the current page"; each side announces the commands it supports, so more can be added. |
| Widget | A small piece of an app's interface shown inside an agent conversation, served as an MCP Apps resource. |
| Forwarding | gc carrying an agent's calls through to a connected deployment. Each connection appears as a branch of gc's own address space (for example `/c/stacks/guests`), so an agent with one connection to gc can read and act in every deployment gc is connected to. gc obtains the token for the downstream deployment; the agent never holds it. |
| Agent | An agent lives in exactly one deployment. Its reach is a list of connections, each its own MCP client with an optional starting address. The list is configurable: it may hold gc alone and rely on forwarding, or several deployments directly. An agent outside gc, such as an AI client, reaches gc the same way. |

"App" in this document means the icon. A package installed in a deployment is an "installed app" where the difference matters. The product is called "gc", lowercase. The framework deployments are built on is "the graphcore framework", also lowercase.

## Problem and context

Apps built on the graphcore framework live inside separate deployments. A person who uses several has to visit each one separately, and an agent can only reach the one deployment it runs in.

gc, the product, is one place that brings apps from many deployments together: the ones we ship and run, and ones other people deploy elsewhere. A user organizes them into workspaces. It returns to the original aim of connecting apps dynamically.

Two outside standards shape the design:

- **MCP Apps** (the `io.modelcontextprotocol/ui` extension). A tool points at a `ui://` HTML resource; the host renders it in a sandboxed iframe and talks to it in JSON-RPC over `postMessage`. The UI never holds a token and never calls its server directly: the host proxies every call. It offers inline, fullscreen and picture-in-picture display, but the host may tear a view down at any time, and it can only show an HTML document the server hands over, not frame a web address. So it fits widgets, not full long-lived apps, and gc's windows sit outside it. Its `ui/` message names are reserved.
- **MCP enterprise-managed authorization.** A cross-domain sign-in without a consent screen, built from a token exchange and a JWT authorization grant. It is the same shape as the framework's linked-domain flow.

## Users and roles

| Role | What they do |
| --- | --- |
| User | Signs in to gc, creates workspaces, opens apps, adds custom connections, arranges icons and shortcuts, talks to agents. |
| gc admin | Us, as operators of gc and of its identity domain. Configures the built-in connections, writes the pairs that let gc act at them, and sets the default apps of a new workspace. |
| Deployment owner | Runs a deployment. Turns on trust in gc with one setting; the framework does the rest. Chooses which apps the catalog publishes. |
| App developer | Builds an installed app. Its catalog entry and the bridge come from the framework, not from extra work. |
| Agent | Acts for the user who invoked it, within that user's permissions on each connection. |

## Workflows

1. **Use a built-in connection.** We connect a deployment in gc's identity domain. gc reads its catalog and the apps become available to every user.
2. **Create a workspace.** A user creates a workspace and switches between their workspaces. A new workspace starts with the default apps configured in gc's settings; the user changes which apps appear in the workspace's settings.
3. **Open an app.** A user clicks an icon. The app opens in a window on the canvas, already signed in.
4. **Stay signed in.** Refreshing gc, or opening several windows of one app, never asks the user to sign in again.
5. **Arrange a workspace.** A user hides, reorders and adds apps and shortcuts, and moves and resizes windows on the canvas.
6. **An app drives the workspace.** A framed app asks gc to open another window, and reports the page it is on.
7. **Use a workspace agent.** A user talks to an agent that sees the windows on the canvas by address and opens them to read their content.
8. **Use an agent across deployments, directly.** A user talks to an agent that has several connections. Each is a separate MCP client, as connectors are in an AI client: three connected deployments give the agent three sets of `open`, `find` and `call`, one per connection.
9. **Use an agent across deployments, through gc.** An agent with a single connection to gc works in a connected deployment by address. gc forwards the call and the deployment applies its own permissions.
10. **Work in gc from an outside agent.** A user connects an AI client to gc's MCP endpoint. The agent opens the workspace, sees the apps and the windows the user has open, and works in any of them through that one connection.
11. **Configure an agent's reach.** A user chooses which connections an agent has (gc alone, or several deployments directly) and where it starts, for example already looking at `/notes`.
12. **Add a custom connection.** A user gives a deployment's URL. gc reads its catalog and signs the user in by whichever sign-in method the deployment supports.

## Boundaries

### Connection tiers

Four kinds of app are supported, in this order. Each tier is a kind of connection.

| Tier | What it is | Sign-in | What the user gets |
| --- | --- | --- | --- |
| 1. Our own apps | Apps installed in gc, and deployments we run in gc's identity domain | Same domain. One account, no linking, no extra sign-in | Everything: catalog, framed windows, bridge, agents |
| 2. Trusted framework apps | Other developers' deployments whose owner has turned on trust in gc | Linked domain. The user links their account there once; token exchange after that | Everything, after the one-time link |
| 3. Other framework apps | Deployments on the framework whose owner has not turned on trust | User-authorized (three-legged OAuth), with stored tokens | Catalog and agents. A framed window signs in by itself |
| 4. Third-party apps | Apps not built on the framework | User-authorized (three-legged OAuth), with stored tokens | An MCP connection for agents, widgets, and hand-defined app icons. No places or permissions |

Tiers 3 and 4 share one mechanism, so there are three pieces of sign-in work: same domain, linked domain, and user-authorized.

### Phase 1: tier 1

Our built-in apps are installed apps inside the gc deployment. A deployment is a list of installed apps, so gc stays a thin shell: another client's gc installs a different list.

Phase 1a, gc with its built-in apps:

- gc as a deployment with the workspace app and the built-in apps installed, and one or more personal workspaces per user on an infinite canvas.
- The catalog, served over HTTP and MCP, derived from routes.
- App icons, default apps from gc's settings, per-workspace arrangement, and shortcuts.
- Windows as iframes, with an extensible bridge carrying sign-in, "open a window" and "report the current page". gc's own apps are framed the same way as remote ones, so there is one window model.
- An agent with a starting address, for example already looking at `/notes`. It is not limited to that path.
- Agent views for the workspace app, as for any app: a workspace lists its windows by address.
- Bare mode: a window's app leaves out the chrome the window already shows (its badge, heading and account menu) and keeps its own navigation, so there is no shell inside a shell. The same app opened on its own gets the kernel's bar with a way home. Apps learn which from the kernel's host context, never from the workspace.

Phase 1b, the first separate deployment:

- A built-in connection to a separate deployment in gc's identity domain. The first is a mock app.
- The connection table and identity document, and the token service behind them: a token per connection, by exchange, allowed pair by pair at the issuer.
- The framework setting that allows a configured gc origin to frame a deployment, so connecting one needs no custom work.
- Several connections on an agent, each its own MCP client.
- Forwarding to connected deployments. Forwarding to gc's own built-in apps needs nothing: one endpoint already covers every installed app, so an outside agent can work in gc from phase 1a.
- Offline access: one stored credential per user, held by gc's backend, so an agent's turn or any other background run reaches a connection when no live token is at hand. No token is stored per connection.

### Built so later tiers fit

Phase 1 implements only tier 1, but these are fixed from the start so tiers 2 to 4 are additions, not rewrites:

- A connection records its sign-in method, even while only one value is implemented. gc works it out when the connection is added, from the issuer the deployment publishes.
- Everything that needs access asks one service in the kernel: "a token for this user at this deployment". The bridge, an agent's MCP client and the kernel's remote gateway all use it. Each tier adds one way of answering. It is the interop client `docs/IDENTITY.md` specifies.
- A person is identified by issuer and subject. The framework already does this; gc keeps it true and never passes its own user id to another deployment as if it meant something there.
- An agent reaches every connection except gc's own over the network, as a remote MCP client would, including tier 1 deployments.
- The bridge and the catalog do not assume the framed deployment shares gc's identity domain.

### Later

- **Tier 2.** Linked-domain connections, the trust setting for owners, and the one-time linking screen.
- **Tiers 3 and 4.** Custom connections a user adds by URL, three-legged OAuth, and per-user token storage and refresh.
- Widgets through MCP Apps, in both directions: third-party widgets in gc conversations, and framework views in other AI clients.
- Shared, collaborative workspaces.
- gc's agents screen listing a connected deployment's agents alongside the user's own, grouped by deployment.
- A per-user switch for offline access, and the issuer's consent page for an identity domain that requires consent.

### Apps talking to each other

Separate from gc reaching apps is app A reaching app B for a user.

- **In one identity domain** this is a framework feature, not a gc feature. The kernel's remote gateway is the port for it, and it uses the same token exchange and the same pairs. The gateway reaches a connection's catalog, pages and tools today. Reading a connection's entities through it is not built.
- **Across domains**, direct links would need every pair of domains to trust each other. The simpler shape is gc as the hub: each app links only to gc, and an agent or the bridge in gc carries work between them.

Direct cross-domain links between apps are left open. Nothing in phase 1 depends on the choice.

### Noted, not planned

- **Connecting a local deployment.** While developing an app on `localhost`, a developer connects it to gc themselves, through a desktop app (a UI onto the gc product) or a tunnel from their machine, the way a coding agent's remote mode exposes a local session. Feasibility is unknown.

### Out of scope

- Loading another deployment's frontend code into the gc page.
- A product shell that is not itself a deployment built on the framework.
- Moving or copying data between deployments.

## Decided

| Question | Decision |
| --- | --- |
| Is the product a layer above deployments? | No. gc is a deployment with the workspace app. |
| Who may add a connection? | We ship built-in connections; users add custom ones by URL. Custom connections come after phase 1. |
| Order of support | Four tiers: our own apps, trusted framework apps, other framework apps, third-party apps. Phase 1 is tier 1. |
| Our own apps and gc | One account. They share gc's identity domain, with no linking and no second sign-in. |
| Where do built-in apps live? | Installed inside the gc deployment. The first separate deployment is a mock app in gc's identity domain, connected in phase 1b. Our existing deployments each have their own identity domain, so they connect as linked domains (tier 2) without their users changing identity. |
| Workspace layout | Infinite canvas, as in `graphcore_v1`. |
| What belongs to a workspace? | Configuration only: which apps appear, their arrangement, its windows. Connections, sign-in and default apps belong to gc. |
| Are workspaces shared? | Personal for now. Collaborative later. |
| Catalog transport | HTTP and MCP together, derived from routes. |
| First bridge commands | Sign-in, "open a window" and "report the current page", on an interface built to be extended. |
| Several connections on one agent | One MCP client per connection, each with its own copy of the tools. |
| Reaching a deployment through gc | gc forwards. Each connection is a branch of gc's address space, and a window's address is the same address an agent opens. Which connections an agent has is configuration: gc alone, or several directly. Both are supported. |
| How does an owner allow framing and sign-in? | The framework does it: a deployment on the framework is connectable by configuration, not by custom work. |
| Is that trust on by default? | No. A deployment owner turns it on with a setting. It then adds gc's issuer to the deployment's own realm as a trusted identity provider and allows gc's origin to frame it. |
| Connection table | Built in the framework (0.4.0), for built-in connections: the table, the identity document and the token service. Reading a connection's entities through the remote gateway is not built, and gc does not need it. |
| What lets gc act at a deployment in its own domain? | A pair at the issuer, written by whoever operates the domain: us. gc's connection table only says where the deployment is, and nothing gc sets gives it reach. Without the pair the connection is listed as unavailable. |
| What the identity document states | Beside the API endpoint: the web address, the MCP endpoint, the issuer, and the audience and scopes a token for the deployment needs. The catalog is not in it; gc reads it from the deployment with a token. |
| Token scope | A token is for one deployment. Each deployment in gc's domain has an audience of its own, so a sign-in for gc is refused everywhere else, and what gc presents at a connection is an exchanged token addressed to that connection alone. Only deployments we operate may join gc's domain; another developer's deployment always has its own. |
| How a framed window gets a token | From gc over the bridge. The browser never exchanges tokens. A window on gc's own apps gets the token gc's page holds. A window on a connection gets a token for that connection, which gc's page asks gc's backend to exchange for. Tier 2 adds a second step to that exchange and changes nothing in the window. |
| Framing by another origin | Off by default. A deployment lists the origins that may frame it in one setting, and its web app accepts only those as a host. The framing header is sent by whatever serves the web frontend, which the framework does not ship: in our deployments, the proxy. |
| Agents acting in the background | Offline access. gc's backend holds one long-lived token per user, obtained by a silent redirect the first time they open gc's web app, stored encrypted, and used only as the subject of a token exchange. It adds no reach: a pair still decides where gc may act. It is always on, with no per-user switch yet; we end it at the issuer, and the issuer's lifetimes bound it (30 days idle, 60 at most). A user who has only reached gc from an outside agent has none. |
| Who is the actor in an exchanged token? | The acting backend, as `azp`. The issuer adds no `act` claim. Recording the actor in the receiving deployment's audit trail is not built. |
| Who owns agents? | The agents app is installed once per deployment. In gc, one set of agents is shared by the workspace and every built-in app, and belongs to the user's account; a workspace only chooses which to show. A connected deployment's agents are its own. |
| Agents in a connected deployment | Two routes: a gc agent reaching in through the connection, or that deployment's agents app opened as a window. |
| Can an app use another app? | Yes. The workspace app depends on the agents app, calls its strategies and embeds its views. The deployment decides what is installed. |
| Who sets a new workspace's default apps? | We do, in gc's settings. |
| Bridge format | The MCP Apps envelope, with gc's own handshake and commands under gc's own prefix. gc owns both ends of a window, so the bridge's stability is ours and does not rest on the standard. The standard's `ui/` messages are spoken only when a view runs as a widget. |
| The same app in two deployments | gc hides, by default, a connection's icon for an app gc itself has installed (for example agents); the user can show it in workspace settings. Icons from other connections carry the deployment's name, for example "Agents · Stacks". |
| What an agent knows about the canvas | Nothing special: the workspace app has agent views like every other app. A workspace's agent view lists each window's connection and current address and which is focused, and its strategies ("open a window", "close a window") appear as tools. The agent reads a window's content by opening its address. An agent that starts at the workspace sees every window; one that starts elsewhere sees them only if it opens the workspace. |
| Product name | gc. The framework stays graphcore. |

## Open questions

1. A linked-domain exchange needs an entry in gc's own realm naming the target domain. How does gc register a target domain at runtime when a user adds a custom connection?
2. How does a user tell gc's agents from a connected deployment's own?
3. Can a custom connection to a deployment in an unrelated domain work without three-legged OAuth, given that linking needs the other domain to trust gc's issuer?
4. How does a framed third-party web app that does not speak the bridge sign in reliably, given browser limits on cookies in frames?
5. Where does a custom connection live? The connection table is deliberately fixed configuration, so a user-added connection must be a record. The agents app and the workspace app both need to read it, and neither should depend on the other.
6. Linking for tier 2: how does a person whose existing account signs in through another provider (for example Google) add a link to gc? Should the linking screen keep "Review profile", which lets a person create a second account under a different email?
7. Do apps in different identity domains ever link to each other directly, or always through gc?
8. How is a third-party MCP server, whose tools are not the framework's three, presented through forwarding? One option is a place whose tool list is that server's tools.
9. Can an outside agent's connection to gc be narrowed to some connections, so that connecting an AI client to gc does not expose everything the user has connected?
10. Should a user's background runs reach connections when they have never opened gc's web app, for example someone who uses gc only from an AI client? They have no offline access today.
