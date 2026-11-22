# gc_mock — the mock connection

A second deployment in gc's identity domain, for building and checking gc's
connections (`docs/WORKSPACE_IMPL_PLAN.md`, slice 9). One app, `notes`, with
a page (`/notes`, in the catalog), an entity, a tool, and a button that opens
a note in a workspace window. Its backend runs on 8043 and its web app on
3043, with an audience of its own and gc's origin in `GRAPHCORE_FRAME_ORIGINS`.

Run it beside gc, with its own virtualenv (installing it into gc's would make
`notes` an app of gc):

```bash
cp .env.example .env              # then set SECRET_KEY
uv venv --python 3.13 .venv && uv pip install --python .venv/bin/python -r backend/requirements.txt
export PATH="$PWD/.venv/bin:$PATH"
graphcore identity apply && graphcore db create && graphcore migrate
graphcore run                     # and, in react_frontend/, npx vite
```

Then in gc: set `GRAPHCORE_CONNECTIONS` to the mock's backend id (from
`http://localhost:8043/graphcore/.well-known/graphcore/`), restart gc's
backend, check the catalog lists the mock as `refused`, and write the pair:

```bash
graphcore identity allow gc_product-backend gc_mock-backend
```

The rest of this file is the generated project README.

## gc_mock

A GraphCore project.

```
gc_mock/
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
