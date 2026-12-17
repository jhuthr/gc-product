# gc_product — agent instructions

This is a GraphCore project. GraphCore is opinionated: how entities,
strategies, policies and views behave follows framework rules that general
Django or React knowledge will not predict. Learn them from the framework's
own documentation, which ships with the installed `graphcore` package and
always matches the installed version; there are no doc copies in this repo.
See [README.md](README.md) for project layout, setup, and the local dev loop.

## Read the framework docs first

```bash
graphcore docs           # list documentation packages
graphcore docs <package> # list package topics
graphcore docs <topic>   # read one topic in full
```

- **Before building anything with GraphCore** (an app, entity, strategy,
  policy, web view or agent view), read `graphcore docs distro/app-design`.
  It walks the design decisions, the app's technical design (its template
  is `graphcore docs distro/app-design/template`), building the app, and
  using it over MCP while you build.
- **Before changing a specific area** (entities, strategies,
  authorization, web views, agent views, identity), list
  `graphcore docs distro` and read that topic.
- **To understand how the framework works underneath,** read the kernel's
  design documents (`graphcore docs kernel`). The guides about app code end
  with the kernel documents behind them.
- Prefer `graphcore docs` over assumptions, memory or web search. Fetch only
  the topics the current task needs.

## Working in this project

Apps register by presence: `graphcore startapp <name>` creates
`apps/<name>/` and adds its backend package to `backend/requirements.txt` —
no settings or package.json edits. An app's Python dependencies go in its
`backend/pyproject.toml`; `pip install -r backend/requirements.txt` installs
them, on the host and in the Docker image.
Inspect with `graphcore apps list`. Frontend imports come from
`@graphcore/react`. From the project root, `graphcore frontend up` prepares
(manifests, strategy codegen, `npm install`) and starts the frontend;
`graphcore frontend prepare` does the prepare steps without starting.
Upgrade by raising `graphcore-distro` in `backend/requirements.txt` and
`@graphcore/react` in `react_frontend/package.json` to the same release, then
`pip install -r backend/requirements.txt` and `npm install`.

`.graphcore/template.json` records what the CLI generated here, the baseline
`graphcore upgrade` reads: commit it, and never edit it by hand.
`.graphcore/local/` is this machine's state and is not committed. See
`graphcore docs distro/upgrading`.

## App styling

Every app here, and gc's own workspace, follows one visual standard, called
Block: [docs/APP_STYLING.md](docs/APP_STYLING.md), with its tokens in
`react_frontend/src/theme.css`. **Before you build or change any frontend
(a new app, a new screen, a restyle), load the `gc-app-styling` skill**
(`.agents/skills/gc-app-styling/`, `.claude/skills/gc-app-styling/`). It is
the checklist: tokens only, graphite primary buttons, the app's hue as its
accent, `LABEL` for group and section labels, both themes at 4.5:1 contrast,
how a new app claims its hue so gc's title bar and dock wear it, and how
every screen works on a phone (Phones and tablets in the doc: mobile first,
no sideways page scroll, drawers and bottom sheets for side panels, 44px tap
targets, 16px inputs, `dvh` and safe-area insets, no hover-only actions).
Before a pull request that changes a view, screenshot every changed view at
390×844 and 768×1024 with Playwright and put the screenshots in the pull
request.
`apps/workspace/react_frontend/tests/styling.test.ts` fails when the doc,
`theme.css`, the hue assignments or the skill's two copies disagree.

## Routes and agent views

Routes give a view an address; agent views render places for agents over
MCP. Both live in the app (`routes.py`, and the
`backend/<app>_agent_frontend/` package beside the Django app): `graphcore docs distro/agent-views`.

## Web views

Every web view works on a phone from its first version: build it mobile
first at a 390px-wide phone and a 768px tablet, following *Phones and
tablets* in `graphcore docs distro/frontend`. Before opening a pull request
that changes a view, screenshot every changed view at 390×844 and 768×1024
with Playwright and put the screenshots in the pull request.

## Tests

**An app is complete only when it has both unit tests and spec tests.**
Write them as you build it, not afterwards:

- **Unit tests** (`backend/<app>/tests/`): `GraphCoreTestCase` tests of
  its strategies, policy and agent views (`open_place`, `call_tool`), one
  for every invariant the app enforces. They run in-process with
  `graphcore test`. See `graphcore docs distro/writing-strategies`.
- **Spec tests** (`backend/<app>/specs/`): Given/When/Then scenarios in the
  app's own vocabulary, at least one for every requirement. Each runs
  against a live stack of the app (a web process, a worker, Redis and a
  database of its own) and reaches it only through the HTTP API, the
  WebSocket and `/mcp`. Run them from `apps/<app>/backend/` with
  `python -m graphcore.testing.live <app>`; they need Postgres and Redis
  (`graphcore infra up`). See `graphcore docs distro/spec-tests`.

## Local API testing

Use `graphcore api` to exercise a running local backend during development
(`graphcore api --help` for subcommands). The backend trusts this project's
realm (its identity domain) on the Keycloak `graphcore infra up` runs, created
by `graphcore identity apply` (`graphcore docker up` runs it), so
`graphcore api ensure-test-user` signs in as that realm's `test@example.com` user without a browser and saves a session
whose token the CLI refreshes on its own. Against any other issuer, sign in
with `graphcore api login` (a browser approval). For target URL and auth
details, see [README.md](README.md) or `graphcore docs distro/readme`.

## Agent frontend over MCP

The backend serves the agent frontend at `/mcp` (Streamable HTTP, bearer
auth with the same tokens as the HTTP API). Connected, an agent gets three
tools: `open`, `find`, `call`; start with `open("/")`.

The backend points MCP hosts at its issuer: an unauthenticated request gets
a 401 naming `/.well-known/oauth-protected-resource/mcp`, which names the
issuer. Claude Code signs in there in a browser and refreshes the token on
its own; there is no token to paste.

`.mcp.json` in this directory registers it as `gc_product`, with the
`graphcore-mcp` client, for a Claude Code session started here; if `.env`
sets another `BACKEND_PORT`, change the port in its `url`. Ask the person
to run `/mcp`, pick `gc_product` and authenticate; an agent never
signs in itself. The steps are in `graphcore docs distro/app-design` (Use
the app over MCP while building).

The MCP tools act as whoever signed in. The issuer asks once to approve the
Claude Code client.

## Agent Skills

`.agents/skills/graphcore-*/` and `.claude/skills/graphcore-*/` hold
framework-shipped Agent Skills — real, independent copies (the
[Agent Skills](https://agentskills.io) open standard: `.agents/skills/` is
read natively by Cursor, Codex, and other compatible tools; `.claude/skills/`
by Claude Code). They are generated — do not hand-edit them. Run
`graphcore skills sync` to regenerate both after upgrading the installed
`graphcore` package; it replaces every `graphcore-*` skill folder. Add your
own project skills beside them under any name without the `graphcore-`
prefix. This project's own: `gc-app-styling` (see App styling), kept as
identical copies in both folders.
