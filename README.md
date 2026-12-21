# gc_product

A GraphCore project.

```
gc_product/
  backend/               plain Django project - manage.py, settings.py, urls.py, asgi.py (yours to edit)
  react_frontend/        this project's own React frontend (npm workspace root)
  apps/<name>/           graphcore apps - backend/ + react_frontend/ siblings inside each
  docker-compose.yml, package.json, .env.example, ...   composition-level files (project root)
  .graphcore/template.json   what the CLI generated - commit it (.graphcore/local/ is this machine's state)
```

`backend/manage.py` is what CLI commands look for to recognize this
directory as a project root; every `graphcore` command runs from the
project root (not `backend/`).

## Documentation

Full framework documentation ships with the installed `graphcore` package —
run `graphcore docs` for the package index and `graphcore docs <topic>` to
read one. It always matches the installed version, so it's preferred over
this README for anything beyond a quick pointer:

- `graphcore docs distro/readme` — setup, the dev loop (Docker and
  host), creating an app, `graphcore api` live testing, DB backup/restore
- `graphcore docs distro/app-design` — designing, building and
  extending an app, and using it over MCP while you build
- `graphcore docs distro/production` — running the project outside your
  machine: what it needs, which settings change, deploy steps

Agents: see `AGENTS.md`.

## First-time setup

From the project root (this directory — where `backend/manage.py` lives):

```bash
cp .env.example .env               # once per clone; set SECRET_KEY
graphcore infra up                 # once per machine: shared Postgres, Redis, Keycloak
graphcore docker up --build        # creates the DB and this project's realm if needed, migrates, starts backend
graphcore frontend up              # prepare manifests/codegen + start the frontend
```

Create your `.env` first (`cp .env.example .env`, then set `SECRET_KEY` — the
example's comment shows how). Its defaults already match the shared infra; `graphcore docker up`
publishes on this project's `BACKEND_PORT` (default `8000`) and `graphcore frontend up`
serves on its `FRONTEND_PORT` (default `3000`); the frontend's backend URL and the
backend's allowed origins follow from the two. So does `GRAPHCORE_WEB_URL`,
the web app's URL that agents link users to; if you mount the app under a
`basePath` in `react_frontend/src/App.tsx`, append the same path there. The backend trusts this
project's own Keycloak realm, its identity domain, which `graphcore identity apply`
creates from `.env`; `graphcore docker up` runs it for you, and on the host you run it
once after `graphcore infra up`, beside `graphcore db create`. For the host
(non-Docker) dev loop, debug mode, `graphcore startapp`, and everything
else, see `graphcore docs distro/readme`.

## Browser specs

With gc on 8042/3042 and the mock (`mocks/connection/README.md`) on 8043/3043:

```bash
npm run test:integration    # Playwright, headless, about a minute
```

They sign in as `integration@example.com`, registering it in the local realm
on the first run, and reset its workspaces before each spec. Don't use that
account by hand. The token specs put the page on a fake clock and jump to the
renewal point; the renewals themselves are real.

The Tracks specs (`tracks*.spec.ts`) need only gc itself. They also sign in
as `tracks-reviewer@example.com` and `tracks-viewer@example.com`, and scan
every Tracks view for accessibility in light and dark.
`TRACKS_SCREENSHOTS=1 npm run test:integration -- tracks.screens` retakes the
pictures in `docs/screenshots/tracks/`.

## Tracks

Tracks (`apps/tracks`) is the task tracker: projects of work items in an
outline, boards over them, and artifacts (a product scope, a technical
design, a pull request) attached to an item and sent to a person for review.
Its scope is `docs/TRACKS_PRODUCT_SCOPE.md` and its design
`docs/TRACKS_TDD.md`, which ends with what was built and how each tier of
tests is run.

| | |
|---|---|
| ![The outline](docs/screenshots/tracks/outline-window-light.png) | ![A board](docs/screenshots/tracks/board-window-dark.png) |
| ![A work item](docs/screenshots/tracks/work-item-window-light.png) | ![The review inbox](docs/screenshots/tracks/inbox-window-dark.png) |

## Sandboxes

The sandbox app ([docs/SANDBOX_TDD.md](docs/SANDBOX_TDD.md)) rents Linux
machines from a provider and shows them through its preview proxy, a process
of its own. `SANDBOX_PROVIDER` in `.env` names the provider: `daytona` (the
default) or `fake`. With `fake`, nothing is rented, and one local container of
the machine image stands in for every machine:

```bash
apps/sandbox/image/build.sh base
docker run -d --name gc-machine --privileged -p 127.0.0.1:7780:7780 gc-sandbox-base:dev
```

Put `SANDBOX_PROVIDER=fake` and `SANDBOX_FAKE_CONTAINER=gc-machine` in `.env`, then run the proxy beside
the backend. It serves every window and preview link at
`*.sbx.localhost:8144`:

```bash
cd backend && python manage.py sandbox_proxy
```

With `daytona`, sandboxes are real machines in the Daytona project whose key
is `DAYTONA_API_KEY` (without it, every call to Daytona fails). Deployments may
share a project: each deletes only what it made itself and no sandbox owns any
more. The deployment's settings name the images a sandbox can run
(`SANDBOX_IMAGES`) and the sizes it can be (`SANDBOX_SIZES`, each a fixed
number of vCPUs and GB of memory and disk); the first of each is the default.
Machines are made in `SANDBOX_DAYTONA_REGION` (default `us`, a group of
regions; Daytona picks the region in it) and the image is built in
`SANDBOX_DAYTONA_IMAGE_REGION` (default `us-east-ash-1`); see
[apps/sandbox/image/README.md](apps/sandbox/image/README.md#regions).
Machines boot the `standard` image, named by a hash of its files
(`gc-sandbox-standard-<hash>`). A deployment builds it into its project before
its backend starts, and after changing the image locally you build it with
`python manage.py sandbox_image standard --ensure` (see
[apps/sandbox/image/README.md](apps/sandbox/image/README.md)).

A sandbox's coding agents (Claude Code, Codex, Antigravity) are in its Agents window, and
an agent hands them work from the sandbox's coding agents place
(`/sandbox/<backend>/<sandbox>/coding-agents`: `start_session`, `wait`,
`send`, `read_session`); see
[docs/SANDBOX_CODING_AGENTS_TDD.md](docs/SANDBOX_CODING_AGENTS_TDD.md).
Each runs on the sandbox owner's own plan. Claude Code takes it from the
`CLAUDE_CODE_OAUTH_TOKEN` secret (the output of `claude setup-token`, for
`api.anthropic.com`), and the owner connects Codex to ChatGPT and Antigravity
to Google in the Agents window, once per sandbox. An API key (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `GEMINI_API_KEY`) is used only by an agent whose switch is on
in the window's Sign-in settings.

The browser specs (`sandbox.*.spec.ts`) need the proxy and the container.
`sandbox.windows` also runs in Firefox and WebKit; the others in Chromium.
`SANDBOX_SCREENSHOTS=1 npx playwright test sandbox.screens --project chromium`
takes every view and state into `docs/screenshots/sandbox/`, which is not
committed. The tests against real Daytona machines
are skipped unless their key is set, and need a project holding nothing else:
not one a running deployment uses, whose sweep deletes what the tests make.

```bash
cd backend && DAYTONA_TEST_API_KEY=… python manage.py test sandbox.live
```

## Agent Skills

`.agents/skills/graphcore-*/` and `.claude/skills/graphcore-*/` are
framework skills for coding agents — real, independent copies, one per
[Agent Skills](https://agentskills.io) discovery convention (Cursor, Codex,
and others read `.agents/skills/`; Claude Code reads `.claude/skills/`).
Both are generated — don't hand-edit them; run `graphcore skills sync` to
regenerate both against whatever `graphcore` version is currently
installed. Your own project skills go beside them, under names without the
`graphcore-` prefix. `CLAUDE.md` imports `AGENTS.md`, so Claude Code and
other agents read the same instructions.
