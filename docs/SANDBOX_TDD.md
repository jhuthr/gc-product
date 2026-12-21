# Sandbox — Technical Design

## Introduction

Sandbox gives coding work its own long-lived Linux machine with Docker,
hosted by a provider (Daytona first). A coding agent of any harness works in
it: it clones, runs the app and its tests, and delivers a result. People look
in later through windows: a terminal, a browser, an editor, a preview of the
running app. A sandbox starts and stops like a laptop. Stopped, it costs no
compute and starts in a few seconds exactly as it was left. Idle, it stops by
itself.

Sandbox is code installed under the app id `sandbox`: five entity types,
their strategies, a policy, routes, and web and agent views. Three pieces
support them: a reconciler task, a preview proxy, and a machine image whose
daemons run inside every machine. Every client (web, agent, CLI) uses the
same strategies and queries.

Sandbox does not host machines, store secret values, or decide why a sandbox
exists or when its work is done. It knows nothing about tasks, repositories
or PRs: those belong to the provider and to the calling app. Any harness runs
in a sandbox as a run. The coding agents an image installs (Claude Code,
Codex) are also driven by a daemon in the machine, so an agent can hand one a
task and talk to it over several turns, in a session a person can open in the
sandbox's Agents window. What a person's sandboxes start with, such as a cloned
repository and its dependencies, is a shell script they save once in an
environment; the app runs it and does not read it.

The appendix holds the exact code, settings and rules for each part. This
document describes what was built; where it differs from the first design,
the first design is gone.

## Definitions

| Term | Meaning |
| --- | --- |
| Sandbox | A `sandbox.Sandbox`: a machine at one provider, with Docker, that lasts until it is deleted. |
| Owner | The person who created the sandbox. It gets their secrets. |
| Calling app | The app or agent that creates a sandbox for its work and deletes it when that work is done. |
| Provider | A hosted service that runs machines, behind the app's provider port: Daytona v2 in production, `fake` in tests and in local development without a provider key. |
| Machine image | The image the app ships: Docker, the router, `gc-run`, `gc-agent`, and the terminal, browser, editor and agents daemons. `base` has those; `standard` adds the harnesses, their ACP adapters and common tools. |
| Image | A named machine image in deployment settings (`SANDBOX_IMAGES`): the app's own image, built in the provider's project, or an image the provider already has. What a sandbox has installed. |
| Size | A named machine shape in deployment settings (`SANDBOX_SIZES`): vCPUs, memory and disk. A sandbox's machine gets exactly that, never more. |
| Environment | A `sandbox.Environment`: what a sandbox is created from, saved. An image and a size, the settings a sandbox starts with, and a setup script. |
| Setup script | An environment's shell script. It runs once in each sandbox created from the environment, as a run. |
| Setup run | The run of a sandbox's setup script. The sandbox is ready to work in when it has ended with exit code 0. |
| Secret | A `sandbox.Secret`: the name of a credential, such as a Claude or GitHub token, and the hosts it is for. The value lives only at the provider, which puts it into HTTPS requests to those hosts. A sandbox holds only a placeholder. |
| Stop, Start | Stop saves the machine's memory and disk as a snapshot, then deletes the machine. Start restores the snapshot into a new machine, processes still running. |
| `desired_state` | What the sandbox should be: `running` or `stopped`. |
| `observed_status` | What the provider has: `running`, `stopped`, `gone` (expired, or deleted at the provider) or `error`. |
| Router | The daemon at the machine's one outside port (7780). It routes each request to the terminal, browser, agents, editor or an app port, and stamps the machine's activity. |
| Activity | Use the machine records itself: input in a window, a page load or a change sent to an app, a run being started or waited on. |
| Idle | No activity, no heartbeat and no start for `stop_after` minutes (10 by default), no held run whose hold is in effect and no coding agent's turn in progress. |
| Run | A `sandbox.Run`: one command run in a sandbox. |
| Held run | A run marked `hold: true`: a finite job that must not be cut off by the idle stop, such as an environment's setup. It keeps the sandbox on while it runs, for at most `SANDBOX_HOLD_MAX_SECONDS` (30 minutes by default) from its start; then its hold is released (`hold_released_at`) and the command goes on without keeping the sandbox on. Not for servers or other long-running work. Formerly called an agent run. |
| Coding agent | A harness the machine image installs that the agents daemon drives over ACP: `claude` (Claude Code), `codex` (Codex), `antigravity` (Antigravity). |
| Session | One conversation with one coding agent in one folder of a sandbox, `<agent>:<id>`. It lives in the machine, in the coding agent's own store, and nowhere in GraphCore. Its turns and steps are in `SANDBOX_CODING_AGENTS_TDD.md`. |
| Window | A terminal, browser, agents, editor or preview view of a sandbox, at its own address. |
| Preview proxy | The app's public proxy that carries every window and preview link to the machine, for a viewer the app page has handed it. |
| Reconciler | The app's periodic task that makes the provider match each sandbox's desired state, stops idle ones, and deletes anything nobody owns. |
| Key | `gc-<backend id>-<sandbox id>`: the name and label of everything a sandbox has at the provider. GraphCore stores no provider ids. |
| `sandbox.creator` | The deployment role allowed to create sandboxes. It carries `CreateSandboxes`, the app's own create permission. |
| Kernel permissions | `Read`, `Write`, `Create`, `Delete` and `ManageAccess`. |

## Requirements

**R1 — Set up once per provider.** An admin configures providers, images and
sizes. A person stores their secrets once per provider. Every sandbox they
have at that provider, new or already running, can use them.

**R2 — Create.** People with `sandbox.creator`, or a calling app acting for
one, create sandboxes, of an image and a size the deployment offers. Its
machine is exactly that size for the sandbox's life. Membership of the
deployment is not enough, because sandboxes cost money.

**R3 — Start and stop.** Anyone who can write a sandbox starts and stops it.
Start brings back files, processes and running containers.

**R4 — Stops when idle.** A sandbox nobody uses for `stop_after` minutes
stops by itself. A coding agent's turn keeps it running for as long as the
turn lasts. A held run keeps it running while it runs, for at most
`SANDBOX_HOLD_MAX_SECONDS` (30 minutes by default); then the hold is released,
recorded and shown, and the sandbox stops when it is idle, as any sandbox
does, with the command still in it.

**R5 — Runs.** Anyone who can write a running sandbox runs commands in it,
waiting for a quick one or leaving a long one in the background. Every
command is recorded.

**R6 — Windows.** A person opens terminal, browser, agents, editor and
preview windows, each on its own page or embedded anywhere, such as a workspace
canvas. Nothing depends on a canvas. Opening a window on a stopped sandbox
starts it. Preview links stay the same across stops and starts.

**R7 — Finish and clean up.** The calling app deletes a sandbox when its work
is done. A sandbox stopped longer than `keep_saved_for` days loses its saved
state. Nothing the deployment made at a provider costs money without an
entity that owns it, in a project it may share with other deployments.

**R8 — Secrets.** Secret values never reach GraphCore's storage or logs, and
never reach a sandbox either: it holds a placeholder that the provider swaps
for the value on the way to the secret's hosts.

**R9 — Sharing.** A sandbox's admin grants `viewer`, `editor` or `admin` on
it. Viewers see it and its runs and open preview links, which starts the
sandbox. Editors also stop it, run commands, read runs' output, open
terminal, browser, agents and editor windows, and use its coding agents.

**R10 — Generic.** Any command line runs as a held run, and each calling app
decides when its sandbox is done. The app knows about neither. The coding
agents of R13 are named only to the daemon in the image: no strategy, tool or
view knows one harness from another.

**R11 — Clients.** Everything above works from the web client and from an
agent over MCP, through the same strategies, with identical authorization.

**R12 — Environments.** A person saves how their sandboxes are set up once:
an image, a size, settings and a setup script, such as one that clones a
repository and installs what it needs. A sandbox created from the
environment runs the script once, so it is ready to work in with nothing
done by hand. An environment can be shared. Its script always runs in the
sandbox of whoever creates it, with their secrets.

**R13 — Coding agents.** An agent hands a coding task to a coding agent in a
sandbox (Claude Code, Codex) and talks to it over several turns of one
session, receiving each reply with one line of what was done and reading
any step it asks for, a bounded amount at a time. A person sees, joins and
starts the same sessions in the sandbox's Agents window, and a session
started in a terminal is listed too. The coding agent works with the owner's
secrets and keeps the sandbox on while a turn is in progress. Everything
here needs `Write`; a viewer has nothing of a sandbox's sessions. Without a
secret the coding agent signs in with, starting a session says which to
store. The design is `SANDBOX_CODING_AGENTS_TDD.md` (C1–C10).

## Architecture

### How it fits together

```
 web, agent, CLI ── strategies ──▶  Sandbox entities
                                          │ desired state
                                          ▼
                     Reconciler, every 30 s ── provider port ──▶ Daytona: machines,
                     (reads each machine's activity,              snapshots, secrets
                      runs Heartbeat and Stop as the owner)
 a person's window ──▶ Preview proxy ── provider's preview token ──▶ the machine's router ──▶
      (handed over by the app page)                                  terminal, browser, agents, editor, app ports
```

Entities say what should be true; the reconciler makes the provider match.
The machine records its own use and the reconciler reads it. Windows reach
the machine only through the proxy, for a viewer the app has checked.

### Entities

| Entity | Where it lives | Holds |
| --- | --- | --- |
| `Sandbox` | Top-level, or inside any container; shareable | Name, image, size, provider, `ports` for preview links, `stop_after`, `keep_saved_for`, `api_key_agents`, `desired_state`, `started_at`, `last_active_at`, `observed_status`, `saved_at`, `error`, the `environment` it was created from and its `setup_run` |
| `Run` | Inside its sandbox | Command, working directory, `hold`, `request_id`, start, exit code, end |
| `Secret` | Top-level, personal | Provider, name and hosts; one per name per owner per provider |
| `Environment` | Top-level, or inside any container; shareable | Name, `setup` script, and the image, size, `ports`, `stop_after` and `keep_saved_for` its sandboxes start with |

- A calling app creates its sandbox inside its own entity (a task, say), so
  deleting that entity deletes the sandbox.
- Open windows and their layout live in the host's own entities (a
  workspace's windows, say), never on these entities.

### Who can do what

| Role on a sandbox | Can |
| --- | --- |
| `viewer` | See it and its runs; open preview links, which starts it |
| `editor` | Also stop it, run commands and read their output, open terminal, browser, agents and editor windows, have an agent use its browser, use its coding agents' sessions, change settings, delete |
| `admin` | Also share it |

- **Creating needs `sandbox.creator`**, wherever the sandbox is placed. Being
  able to edit a task is not permission to spend money on machines.
- **`Write` is use of the owner's credentials.** A terminal is full control
  of the machine, including the use of the owner's secrets against their
  hosts, though never their values. Share `Write` only with people the owner
  would let act with their tokens. Secrets themselves are never shared.
- **A session is as private as a terminal.** A coding agent runs commands
  with the owner's secrets, and a session shows files and command output, so
  every coding-agent strategy and the Agents window need `Write`. A viewer
  sees nothing of a sandbox's sessions.

| Role on an environment | Can |
| --- | --- |
| `viewer` | Read it, and create sandboxes of their own from it |
| `editor` | Also change it and delete it |
| `admin` | Also share it |

- **Saving an environment needs no role of its own.** It is text until a
  sandbox is created from it, and that still needs `sandbox.creator`.
- **A setup script runs as whoever creates the sandbox**, in their sandbox,
  with their secrets, never its author's. Creating a sandbox from someone
  else's environment is running their script with your tokens: it cannot
  read them, and it can use them against their hosts. Share `Write` on an
  environment only with people its users would trust with that.

### Strategies

| Strategy | Requires | Does |
| --- | --- | --- |
| `CreateSandbox` | `sandbox.creator`, and `Read` on the environment if one is named | Creates a running sandbox of an image and a size, with the owner's secrets at its provider. From an environment, takes its image, size and settings and starts its setup script |
| `CreateEnvironment` | Deployment member | Saves an environment |
| `UpdateEnvironment` | `Write` | Changes an environment's name, script, image, size or settings |
| `UpdateSandbox` | `Write` | Changes name, ports, `stop_after`, `keep_saved_for`, and which coding agents run on an API key, which it tells a running machine |
| `Start` | `Read` | Wants it running, and starts the machine at once if it is stopped; returns window and preview links |
| `Stop` | `Write` | Wants it stopped |
| `Heartbeat` | `Write` | Stamps `last_active_at`, at most once a minute |
| `Observe` | `Write` | Makes the provider match the desired state, then records what it has |
| `RunCommand` | `Write` | Starts a command; waits for it or returns at once |
| `ReadLog` | `Write` | Reads the end of a run's output from the machine |
| `SetSecret` | Deployment member | Sends the value to the provider's secret store; records the name and the hosts |
| `ListOptions` | Deployment member | The images and sizes, the defaults, and the bounds of each setting |
| `ListCodingSessions`, `StartCodingSession`, `SendToCodingSession`, `WaitForCodingSession`, `InterruptCodingSession`, `ReadCodingSession` | `Write` | A sandbox's coding agents' sessions: list them, start one with a task, send the next message, wait for a turn's reply, stop a turn, read a session a level at a time. Each starts a stopped sandbox (`SANDBOX_CODING_AGENTS_TDD.md`, Strategies) |
| `DeleteEntity` (kernel) | `Delete` | Deletes the entity, and a sandbox's runs with it, in any state; the reconciler's next pass (within about 30 seconds) deletes what it had at the provider, its machine and its snapshot. Agents see it as `delete` at the sandbox in every state |
| `CreateGrant`, `CreateInvite` (kernel) | `ManageAccess` | Shares a sandbox or an environment |

### Desired state and observed status

Each sandbox field has exactly one kind of writer:

- **Desired fields** (`desired_state`, `started_at` and the settings) are
  written only through `CreateSandbox`, `UpdateSandbox`, `Start` and `Stop`.
- **`last_active_at`** is written only by `Heartbeat`.
- **Observed fields** (`observed_status`, `saved_at`, `error`, and a run's
  exit code and end) are written only by `Observe`. It takes no input from
  its caller: under the sandbox's lock it makes the provider match the
  desired fields, then asks the provider what it has and records that. So
  running it again is always safe and nobody can make it record something
  untrue.
- **Nothing decides from observed fields.** They are for people: while
  desired and observed differ, views show "Starting…" or "Stopping…".

```
           Start              Stop, or idle               kept longer than keep_saved_for
 stopped ───────▶ running ─────────────────▶ stopped ───────────────────────────────────▶ gone
```

- **Start** restores the snapshot into a new machine in the request itself,
  under the sandbox's lock, so a window does not wait for a pass: 2–3
  seconds. Processes and containers carry on; open connections drop.
- **Stop** sets `desired_state` and hands the work to a task: prune Docker's
  build cache, snapshot, delete the machine, delete older snapshots. About 5
  seconds at Daytona.
- **Lifetime.** The provider deletes any machine 24 hours after it was
  created or renewed. The reconciler renews a running machine with less than
  12 hours left, so long runs carry on. Only if the provider refuses a
  renewal, with under an hour left, is the machine saved and restored.
- **Expire.** A snapshot older than `keep_saved_for` days (14 by default, at
  most 30, never unlimited) is deleted, and with it everything on the
  machine's disk: cloned repositories, anything not pushed, the home
  directory. The sandbox shows `gone`; the entity stays so the calling app
  sees what happened.
- **Delete.** Deleting the entity, or its container, removes its machine and
  snapshot within one reconciler pass. A delete does not wait for the
  sandbox's lock, so it can land while a stop is still saving the machine.
  The sandbox stays deleted: `Observe` reads it again before it saves, and
  saves nothing, not even its runs, for one that is gone.
- **Size.** A machine is made at its sandbox's size and never grows: each
  limit equals its request, so it neither uses nor bills past its size.

### Staying on while in use

- **The machine records its own use.** The router and the daemons stamp
  `/var/lib/gc/activity` when a person types or clicks in a window, loads a
  page of an app, or sends an app a change, and `gc-run` stamps it when a run
  starts or is waited on. An open window with no input, a background poll, a
  WebSocket keepalive and an agent driving the browser over CDP are not
  activity (Appendix E).
- **The reconciler reads it.** Each pass, for every running sandbox, it reads
  `gc-run status` through the provider's exec API: the last activity and the
  runs. If a held run whose hold is in effect is in progress, a coding agent's
  turn is (`agents.working` above zero), or the activity is under 90 seconds
  old, it runs `Heartbeat` as the owner, at most once a minute. A session
  waiting on a person's approval is not in progress.
- **A hold lasts at most `SANDBOX_HOLD_MAX_SECONDS`** (default 1800, 30
  minutes), measured from the run's `started_at`. At the first pass after
  that, the reconciler runs `ReleaseHold` on the run as the owner, which
  records `hold_released_at`, and from then on the run does not keep the
  sandbox on: the command carries on, and the idle rule below applies as if
  the run had no hold. The release is never undone, so a hold is not applied
  again, even if the setting is raised later. The stop that follows is an
  ordinary idle stop: it comes `stop_after` minutes after the last heartbeat
  (the pass before the release), it kills nothing, and the stopped sandbox
  keeps the process, frozen, until it is started. A held run the app has no
  entity for (one started by hand with `gc-run start --hold`) is limited the
  same way, by the machine's own clock, and nothing is recorded. A coding
  agent's turn has no limit: it is the way work is meant to happen.
- **The idle rule.** Otherwise, once nothing has used the sandbox for
  `stop_after` minutes by both clocks (the app's `last_active_at` and
  `started_at`, and the machine's own activity), it runs `Stop` as the owner,
  carrying `idle_since`, the latest use it saw. A heartbeat or `Start` that
  lands first makes that `Stop` refuse.
- **No token in the machine** and no cache: the machine never calls
  GraphCore, and everything the rule needs is on the entity and the machine.
  A quiet sandbox costs one exec a pass and no writes.

### Runs

- `RunCommand` creates a `Run`, then starts it through `gc-run` in the
  machine: `bash -lc` in `/workspace` (or `cwd`), with the owner's secret
  placeholders in the environment. The log and exit code stay in the machine,
  in `/var/lib/gc/runs/<run id>/`.
- **Waited on** (the default): returns the exit code and the last 16 KB of
  output. After at most 10 minutes it returns the run's id instead, and the
  run carries on.
- **In the background** (`wait: false`): returns the run's id at once. The
  command keeps going while the sandbox is on, and freezes and resumes with
  it.
- **Held** (`hold: true`): a held run keeps the sandbox on while it runs, for
  at most `SANDBOX_HOLD_MAX_SECONDS` (Staying on while in use). It is for a
  finite job that must not be cut off by the idle stop, not for a server or a
  long-running operation: those go to a coding agent, or run without `hold`.
- A `request_id` makes a retry safe. A run without `hold`, such as a dev
  server, does not keep the sandbox on; it freezes and resumes with it.
- **Agents run commands at the commands place.** `run` and `read_log` are
  the tools of `/sandbox/<sandbox>/commands`, a place for quick checks only
  (a status, a log, a file); the sandbox page does not list them (Appendix O).
- A run's output is read with `ReadLog` while the sandbox is running. Viewers
  see that a run exists, not what it printed.
- Deleting a run that is still going stops its command at the next pass.
- A coding agent's turn is not a run: the agents daemon drives it, and
  `gc-run status` counts it so the sandbox stays on.

### Environments

- An environment is a record. Saving or changing one starts nothing and
  costs nothing.
- `CreateSandbox` with `environment` reads the environment as its caller.
  The new sandbox takes the environment's name, image, size, ports,
  `stop_after` and `keep_saved_for`; whatever the caller gives comes first,
  and a setting the environment leaves unset is the deployment's default.
- Once the machine is up, the script is started as a run of the new sandbox:
  `RunCommand` with `hold: true`, in the background. It runs as any run
  does: `bash -lc` in `/workspace`, with the creator's secret placeholders.
  It is a held run like any other, with the same limit: `hold` keeps the
  sandbox on until the script ends or for `SANDBOX_HOLD_MAX_SECONDS` (30
  minutes by default), whichever comes first. A setup still going after that
  carries on, and the sandbox stops when idle, keeping the process frozen
  until it is started; a setup that needs longer is set up by a coding agent,
  or kept on by using the sandbox. One limit for every held run keeps the
  rule simple and the cost bounded.
  It is never started in a machine that has not taken its owner's secrets.
- The sandbox records its `environment` and its `setup_run`, and
  `CreateSandbox` returns `setup_run_id`. The sandbox is ready when that run
  has ended with exit code 0. A script that fails leaves the sandbox running
  and the failure on the run, with its output.
- The script runs once. `Start` restores the machine as it was left, so it
  does not run again. A change to an environment reaches only sandboxes
  created afterwards, and a sandbox outlives its environment.
- The app never reads the script. It is sent to the machine as one argument
  of `gc-run start`, as any command is, and nothing on the backend
  evaluates it. It is stored as plain text and visible to anyone who can
  read the environment, so credentials do not belong in it.

### Coding agents

- **Coding agents do the work.** Work inside a sandbox (setting it up,
  installing, building, running servers, changing code) is a coding agent's.
  The Sandboxes home and every sandbox page open by saying so. An agent goes
  to a sandbox's coding agents place (`/sandbox/<sandbox>/coding-agents`) and
  starts a session with a task (`start_session`), waits for the reply
  (`wait`), continues it (`send`), and reviews what it did. The coding agent
  works in the background, in the sandbox, with the owner's secrets, and
  without asking first. A command of the agent's own is for a quick check
  only, at the sandbox's commands place (`/sandbox/<sandbox>/commands`).
- **The machine keeps the sessions.** The agents daemon in every machine
  (`gcd.agents`, loopback port 7784) is an ACP client of each coding agent's
  adapter. A session lives in the coding agent's own store, so the Agents
  window, a terminal's `claude --resume` and the tools all continue the same
  one. GraphCore keeps no entity and no copy of it.
- **The strategies ask the machine.** Each of the six calls `gc-agent`
  through the provider's exec API, every argument quoted and the message one
  argument after `--`, so no shell reads it. `gc-agent`'s exit codes become
  `NotFound`, `Conflict` and `InvalidRequest`.
- **Only what is asked for.** A turn's result is its reply (cut at 4096
  characters) with one line of what was done; `read_session` reads a turn, a
  turn's steps or one step, each bounded, and every cut names the call that
  reads on. Text from a session comes back as data, in code blocks it cannot
  end.
- **Without a secret.** Starting a session or sending a message to a coding
  agent with none of its secrets in the machine is refused, naming them and
  how to store one.
- **Not a judge.** The app does not decide whether the work is done. The
  agent or person who asked reads the reply and decides.

The whole design, its limits and its tests are in
`SANDBOX_CODING_AGENTS_TDD.md`.

### Secrets

- **Secrets belong to one provider.** A sandbox gets its owner's secrets at
  its own provider, and nothing from any other. Moving to a new provider means
  storing them again.
- **The value goes only to the provider**, with the hosts it is for.
  GraphCore keeps the name and hosts; the value is never stored, even in the
  request.
- **A sandbox holds a placeholder.** Each secret is an environment variable
  under its name, in every login shell and run. The provider's egress proxy
  swaps the placeholder for the value in HTTPS requests to the secret's hosts
  and nowhere else, so `claude` (with `CLAUDE_CODE_OAUTH_TOKEN`), `gh` and
  `git` work without the value ever being in the machine. The image trusts
  the provider's egress certificate for that, and its git signs in to
  `https://github.com` with `GH_TOKEN` when the sandbox has one.
- **With any secret, all HTTPS is intercepted.** A machine whose owner has a
  secret at its provider sends all its HTTPS through the provider's egress
  proxy, not only the secret's hosts: a secret's allowed hosts say only where
  its value is swapped in. The proxy refuses the Encrypted Client Hello that
  Chromium puts in every TLS 1.3 handshake, so the machine's Chromium always
  runs with TLS 1.2, and without QUIC, since UDP 443 is blocked. Containers inside the machine do not trust the
  proxy's certificate: the sandbox's agent page says how to give it to them.
- **A secret reaches running sandboxes too.** `SetSecret` updates the
  owner's running machines at that provider, and a restored machine gets the
  current set. A terminal that is already open has it at its next command,
  and loses a removed one the same way. A program that is already running
  keeps what it started with: restart it to give it a new secret.
- **The entities say which secrets a machine gets**, not the provider's list:
  Daytona's list lags a store by seconds and can answer older than it just
  did (Appendix T).
- **Only header tokens.** Logins kept in files (SSH keys, cloud CLIs) are
  not covered; they last only as long as the sandbox. Codex's ChatGPT login
  and Antigravity's Google login are such files: the owner makes them in the
  Agents window, in each sandbox (`SANDBOX_CODING_AGENTS_TDD.md`).
- **A coding agent uses an API key only when told to.** The sandbox's
  `api_key_agents` names the coding agents that run on their provider's key
  in it, none at first. The machine is told with `gc-run allow-keys` when the
  setting changes and at every create and start.

### Reconciler and cleanup

- **One pass at a time.** A periodic task every 30 seconds, with one Beat per
  deployment. A pass holds a lock and is skipped if another holds it. Every
  change to one sandbox holds that sandbox's lock and re-reads it first, so a
  stop and a start never overlap, even across many workers and the requests
  that call `Start`.
- **Per pass:** read everything in each provider project once, then for each
  sandbox run `Observe` as the owner if the provider does not match it or its
  observed fields are stale. For each running one, read `gc-run status`:
  record ended runs, stop commands whose run was deleted, and apply the idle
  rule. A sandbox in steady state costs that one exec and no writes.
- **Nothing costs money untracked.** Everything a deployment makes at a
  provider carries its backend id in its name. Every pass deletes any machine,
  snapshot or secret with this deployment's backend id that no entity owns,
  and leaves everything else in the project alone, so deployments can share a
  project. It deletes only after looking the owner up by id and finding it
  gone, never because a list came back short. Failed deletes retry every pass.
- **A ceiling when GraphCore is down.** Every machine is created with the
  provider's 24-hour lifetime, deleted when it lapses, so nothing runs up
  compute for more than a day without the reconciler renewing it.

### Windows and the preview proxy

- **Five windows:** a terminal (shells over WebSocket), a browser (Chromium
  pages streamed as a screencast), agents (the coding agents' sessions, over
  a WebSocket to the agents daemon), an editor (openvscode-server on
  `/workspace`), and a preview of an app port listed in `ports`. Each has its
  own address, so it opens as a page or inside any host, such as a workspace
  canvas.
- **One of each.** A sandbox has one terminal, one browser and one editor.
  Every view of the terminal or the browser, wherever it is open, shows the
  same one. The terminal holds as many shells as a person opens, in a strip
  above it, and the browser as many tabs. An agent's new tabs and a page's
  popups show up as tabs.
- **The sandbox's page is a desktop.** It shows one thing at a time over a
  dock: Terminal, Browser, Agents, Editor and Settings. The terminal,
  browser, agents and editor are the windows themselves, inside the page,
  each with "Open in a new window". Settings is what the sandbox is doing,
  its previews and its runs. The choice is in the page's address (`?w=`), and
  a sandbox that is not running opens on Settings.
- **Preview links** look like `https://p3000-<sandbox id>.<preview domain>/`
  and stay the same across stops and starts. The windows are
  `terminal-<id>`, `browser-<id>`, `agents-<id>` and `editor-<id>` on the
  same domain.
- **Every window goes through the proxy.** It is on a domain of its own,
  never under the deployment's, because preview pages run code the agent
  wrote and must never see the deployment's cookies.
- **The app page hands the viewer over.** The signed-in window page posts
  the viewer's token to the proxy, which runs `Start` as them (`Read`) and,
  for a terminal, browser, agents or editor window, `Observe` (`Write`). The proxy answers a
  one-time ticket for 30 seconds: a frame trades it for a session cookie, a
  socket carries it. A bare preview link with no session goes through the
  app's `/sandbox/enter` page, which signs the person in and hands them back.
  The proxy has no sign-in of its own.
- **Forwarding.** The proxy finds the current machine by key and forwards to
  its router with the provider's preview token as a header. A start changes
  the upstream, not the link: a window reconnects to the same address and
  reaches the new machine.
- **Latency.** A window on a stopped sandbox opens in about 3–5 seconds,
  mostly the restore (Appendix T).
- **The browser window is used as a browser is.** Keys, the mouse, the wheel,
  touch, the clipboard, input methods, a page's dialogs, file fields,
  downloads and the right-click menu behave as they do in the viewer's own browser, and the
  machine draws frames only for a viewer who can see them (Appendix U).
- **An agent uses the same browser, and a person watches.** The machine
  offers its Chromium to agents as Playwright MCP: at `localhost:8931` inside
  it, and at `https://mcp-<sandbox id>.<preview domain>/mcp` for an agent
  elsewhere, which sends its person's bearer token and needs `Write`, as a
  terminal does. The coding agents in the standard image have it as the
  MCP server `browser`. What the agent does is seen in the Browser window as it
  happens, with its pointer drawn. The window is the agent's while it works:
  the person's clicks and keys reach nothing until they press "Take control",
  after which the agent's actions are refused with a message it can read,
  until "Hand back" (Appendix U).

### Worked examples

**Set up (R1, R2, R8).** The admin grants `sandbox.creator` to Engineering,
which includes Alice. Dan, a member outside it, is refused `CreateSandbox`
but can open sandboxes shared with him. Alice stores her Claude subscription
token (from `claude setup-token`) for `api.anthropic.com` and a GitHub token
for `github.com` and `api.github.com` with `SetSecret`; the stored requests
hold neither value, and neither does any sandbox.

**Held run (R4, R10).** Alice's task app creates a sandbox inside task T and
starts `make release` with `wait: false, hold: true`. It builds for 20
minutes; each pass sees the held run and heartbeats. The process exits, and
ten idle minutes later the idle rule stops the sandbox. Had it still been
building at 30 minutes, the next pass would have released the hold and
recorded it, and the sandbox would have stopped ten minutes after its last
heartbeat with the build frozen in it.

**Inspect later (R3, R6).** Three hours later Alice opens a browser window.
The window page runs `Start` as her; three seconds later the app and its
containers are up as they were. She closes the tab, and ten minutes later it
stops.

**Shared (R9).** Bob is a viewer of task T. He opens the port 3000 preview
link, which starts the sandbox and shows the app. His terminal window is
refused: he lacks `Write`.

**Expired and finished (R7).** Carol's sandbox sat stopped for 14 days; its
snapshot is deleted and it shows `gone`. Separately, the task app deletes
task T; the next pass deletes its sandbox's machine and snapshot.

**From an environment (R12).** Alice saves an environment named `acme-app`
whose script is `set -e`, `git clone https://github.com/acme/app.git`,
`cd app && npm install`, with port 3000. A task in Tracks is dispatched to
an agent, which calls `CreateSandbox` with `environment`. The sandbox comes
up with her GitHub token attached and the script running; four minutes later
the setup run ends with exit code 0, and the agent starts work in
`/workspace/app`. She shares the environment with Bob as a viewer. His
sandboxes clone with his token, and he cannot change the script.

**Coding agents (R13).** Alice's agent, in Tracks, has a sandbox from
`acme-app` and a bug to fix. At the sandbox's coding agents place it calls
`start_session` with the bug and `/workspace/app`. Claude Code works in the
sandbox with Alice's stored token; the agent's `wait` returns the reply and
"14 steps · 5 commands (1 failed) · changed src/auth.py". It reads the one
failed step, then sends "open a PR" and waits again. Alice opens the Agents
window, watches the second turn, and types into the same session. Bob, a
viewer, cannot open the window or list the sessions. (More in
`SANDBOX_CODING_AGENTS_TDD.md`.)

The stop-and-start race and a CLI session are in Appendix S.

### Trade-offs

- **GraphCore decides when to stop.** Every provider timeout deletes without
  saving, so the app measures use itself. In exchange, stopping follows real
  use, including held runs that look quiet from outside.
- **A start is a new machine.** Open connections drop; the proxy hides only
  the change of address.
- **The machine records its own use.** Someone inside can fake activity to
  keep their own sandbox running, and nothing else. (More in Appendix Q.)
- **Setup runs on every create.** A new sandbox repeats the clone and the
  install. Starting from a snapshot taken after setup would make it seconds,
  and is not built.
- **Fixed sizes.** A machine never bursts past its size, so a heavy build is
  slower than it might be. In exchange, a sandbox costs what its size says.
- **Chromium on TLS 1.2.** Every machine's browser gives up TLS 1.3 and QUIC,
  with or without secrets, because a secret can be attached to a running
  machine and Chromium reads its flags only at launch.

### Open items

- **Kernel changes:** six, in Appendix R, each its own graphcore PR.
- **Not yet verified on Daytona:** Claude Code on a stored subscription token
  and `git push` with a stored GitHub token (both wait on test tokens);
  snapshot sizes and cost with a few GiB of Docker images; rate limits over
  50 machines; screencast latency.
- **Product:** warn before unpushed work expires; images and sizes that
  admins edit in the web app, and sizes limited by role; logins that are not
  header tokens; the defaults; new sandboxes of an environment started from
  a snapshot taken after setup; a confirmation before running a setup script
  someone else wrote; the open items of `SANDBOX_CODING_AGENTS_TDD.md`.
- **Waiting on Daytona:** the proxy accepting Chromium's Encrypted Client
  Hello, so the TLS 1.3 cap can go; intercepting only the hosts a secret is
  scoped to (asked for, no timeline).
- **Elsewhere:** deleted users' entities; the production preview domain and
  its certificate; the deploy's step that runs `sandbox_image standard
  --ensure` (graphcore-deploy); the kernel creating an entity again when a
  strategy saves one that was deleted meanwhile, which the app works around
  by reading again before it saves.

## Appendix

The exact specifics of each part above.

### A. Entity code and settings

```python
class DesiredState(StrEnum):
    RUNNING = 'running'
    STOPPED = 'stopped'

class ObservedStatus(StrEnum):
    RUNNING = 'running'
    STOPPED = 'stopped'
    GONE = 'gone'
    ERROR = 'error'

class ProviderName(StrEnum):       # one member per adapter the app ships
    DAYTONA = 'daytona'
    FAKE = 'fake'

@register_entity()
class Sandbox(Entity):
    write_once_fields = ('image', 'size', 'provider', 'environment', 'setup_run')
    name: str = ''
    image: Optional[str] = None                    # a key of SANDBOX_IMAGES
    size: Optional[str] = None                     # a key of SANDBOX_SIZES
    provider: Optional[ProviderName] = None        # the deployment's, at create
    environment: Optional[str] = None              # the environment it was created from
    setup_run: Optional[str] = None                # the run of that environment's setup script
    ports: list[int] = []                          # app ports served as preview links
    stop_after: int = 10                           # minutes, 10 to 1440
    keep_saved_for: int = 14                       # days, 1 to SANDBOX_MAX_KEEP_SAVED_FOR_DAYS
    api_key_agents: list[str] = []                 # coding agents that run on their provider's API key in it
    desired_state: DesiredState = DesiredState.RUNNING
    started_at: Optional[datetime] = None          # written by CreateSandbox and Start
    last_active_at: Optional[datetime] = None      # written by Heartbeat
    observed_status: Optional[ObservedStatus] = None  # None until first observed
    saved_at: Optional[datetime] = None            # when its saved state was taken
    error: Optional[str] = None

@register_entity()
class Run(Entity):
    display_field = 'command'
    write_once_fields = ('sandbox_id', 'request_id')
    command: str = ''
    cwd: Optional[str] = None
    hold: bool = False
    hold_released_at: Optional[datetime] = None    # set once by ReleaseHold; never cleared
    request_id: Optional[str] = None
    sandbox_id: Optional[str] = None               # beside parent_id, for the unique constraint
    started_at: Optional[datetime] = None
    exit_code: Optional[int] = None
    ended_at: Optional[datetime] = None

@register_entity()
class Secret(Entity):
    write_once_fields = ('provider', 'name', 'holder')
    name: str = ''
    provider: Optional[ProviderName] = None
    hosts: list[str] = []
    holder: Optional[str] = None                   # beside owner, for the unique constraint

@register_entity()
class Environment(Entity):
    name: str = ''
    setup: str = ''                                # a shell script, at most 32768 characters
    image: Optional[str] = None                    # each is the deployment's default when not set
    size: Optional[str] = None
    ports: list[int] = []
    stop_after: Optional[int] = None
    keep_saved_for: Optional[int] = None
```

- A coding agent's session is no entity: it lives in the machine. The
  `Delegation` type that held a conversation before is removed, and
  migration `0002_remove_delegation` deletes its rows and drops its table.

```python
class RunModel(EntityModel):
    ...
    class Meta:
        constraints = [UniqueConstraint(fields=['sandbox_id', 'request_id'], name='sandbox_one_run_per_request')]

class SecretModel(EntityModel):
    ...
    class Meta:
        constraints = [UniqueConstraint(fields=['holder', 'provider', 'name'],
                                        name='sandbox_one_secret_per_name_owner_provider')]
```

- `parent_id` and `owner` are columns of the kernel's own table, so a
  model's constraint cannot name them: `Run` and `Secret` carry copies.
- A sandbox's client form adds `window_urls` and `preview_urls`, which follow
  from its id and ports.

```python
SANDBOX_PROVIDERS = {
    'daytona': {'region': 'us',                    # SANDBOX_DAYTONA_REGION: a region or a group; key in DAYTONA_API_KEY: a project deployments may share
                'image_region': 'us-east-ash-1'},  # SANDBOX_DAYTONA_IMAGE_REGION: one concrete region
}
SANDBOX_IMAGES = {
    'standard': {'build': 'standard'},             # apps/sandbox/image/standard, by its content's name
}
SANDBOX_SIZES = {                                  # vCPUs even; the first is the default
    'standard': {'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20},
    'large': {'vcpu': 4, 'memory_gib': 8, 'disk_gib': 40},
}
SANDBOX_MAX_KEEP_SAVED_FOR_DAYS = 30               # 14 to 365
SANDBOX_HOLD_MAX_SECONDS = 1800                    # 1 to 86400: the longest a held run keeps its sandbox on
SANDBOX_PREVIEW_DOMAIN = 'sbx.example.dev'         # required once an image is configured
```

- The first of `SANDBOX_PROVIDERS` is the deployment's provider: where
  sandboxes are made and secrets stored by default. Every provider in it must
  be a `ProviderName`. A provider's key is `<NAME>_API_KEY`, from settings or
  the environment.
- System checks refuse settings the app cannot run on:
  - `sandbox.E001`: a setting that is not a dict, a provider the app does
    not ship, or images and sizes with no provider.
  - `sandbox.E002`: images without sizes or the reverse, a name that is not
    lowercase letters, digits, `-` and `_`, an image with not exactly one of
    `image` and `build` (or a `build` that is no directory of
    `apps/sandbox/image`), and a size whose `vcpu`, `memory_gib` or
    `disk_gib` is not a whole number of at least 1, or whose `vcpu` is odd.
  - `sandbox.E003`: `SANDBOX_MAX_KEEP_SAVED_FOR_DAYS` out of 14 to 365.
  - `sandbox.E004`: images configured without a `SANDBOX_PREVIEW_DOMAIN`
    that is a host name.
  - `sandbox.E005`: `SANDBOX_HOLD_MAX_SECONDS` not a whole number of
    seconds from 1 to 86400.
- gc's settings take `SANDBOX_HOLD_MAX_SECONDS` from the environment
  variable of that name (default 1800; `.env.example` documents it). The
  pages and the `hold` parameter's description show it in minutes (in
  seconds below two minutes).
- gc's settings take the provider from `SANDBOX_PROVIDER`: `daytona` (the
  default) or `fake`, and nothing else chooses it. Daytona without its key
  fails every call and says so. The `fake` provider keeps its
  machines in a file and rents nothing. With `SANDBOX_FAKE_CONTAINER` naming
  a local container of the machine image, it runs commands there and sends
  windows to its port 7780, so runs and windows are real.
- An image names its image at the provider (`image`) or the app's own
  image it runs (`build`, a directory of `apps/sandbox/image`), never both.
  A built image's name is `gc-sandbox-<image>-<hash>`: the hash covers the
  Dockerfile the provider builds and every file it copies in, so the name
  changes exactly when the image would, and the backend always asks for the
  image of its own code. Documentation beside the images is not in it.
- A size is in vCPUs, GB of memory and GB of disk. vCPUs are even, because
  providers count cores of two vCPUs each.
- `image` and `size` are strings, because images and sizes are settings. The
  first configured of each is the default. `CreateSandbox` refuses an
  unknown name, and its schema lists the configured names as an `enum`, so
  the web client and agent tools offer exactly those, and nobody names an
  image at the provider directly.
- `region` is where machines are made and found, a region or a group of them
  (`us`, the default: Daytona places a machine in a region of the group that
  fits, and a lookup by the group finds machines in all of them). `image_region`
  is where an image is built: one concrete region, because Daytona refuses a
  group for an image, and machines can be made from an image in any region.
  gc's settings take them from `SANDBOX_DAYTONA_REGION` and
  `SANDBOX_DAYTONA_IMAGE_REGION`. Changing them is not a migration
  (apps/sandbox/image/README.md, "Regions").
- `ports` lists app ports (a dev server on 3000, say), at most 20, sorted and
  without repeats. The machine's own ports (22, 2280, 2281, 7780–7784, 8931,
  9222, 22220) are refused. The proxy serves a preview only for a listed port,
  checked when a viewer is handed over.

Containment:

```
<any container> or none
└── Sandbox
    └── Run

none
└── Secret
```

### B. Policy

```python
def configure(policy):
    policy.define(Sandbox, shareable=True, can_contain=[Run], other_strategies=False,
                  deployment_fields={'size': CreateSandboxes()},
                  strategies={CreateSandbox: Create(), Start: Read(),
                              UpdateSandbox: Write(), Stop: Write(), Heartbeat: Write(),
                              Observe: Write(), RunCommand: Write(),
                              ListCodingSessions: Write(), StartCodingSession: Write(),
                              SendToCodingSession: Write(), WaitForCodingSession: Write(),
                              InterruptCodingSession: Write(), ReadCodingSession: Write(),
                              DeleteEntity: Delete(),
                              CreateGrant: ManageAccess(), CreateInvite: ManageAccess()})
    policy.define(Run, contained_by=[Sandbox], can_contain=[], other_strategies=False,
                  strategies={RunCommand: Write(), Observe: Write(), ReleaseHold: Write(),
                              ReadLog: Write(), DeleteEntity: Delete()})
    policy.define(Secret, shareable=False, can_contain=[], other_strategies=False,
                  strategies={SetSecret: Write(), DeleteEntity: Delete()})
    policy.define(Environment, shareable=True, can_contain=[], other_strategies=False,
                  strategies={CreateEnvironment: Create(), UpdateEnvironment: Write(),
                              DeleteEntity: Delete(), CreateGrant: ManageAccess(),
                              CreateInvite: ManageAccess()})
    policy.extend(Deployment,
                  roles=[Role('sandbox.creator', perms={CreateSandboxes()})],
                  strategies={CreateSandbox: CreateSandboxes(), CreateEnvironment: Create(),
                              SetSecret: Create(), ListOptions: Read()})
```

| Role | Holds |
| --- | --- |
| `viewer` | `Read` |
| `editor` | `Read`, `Write`, `Delete`, `Create` |
| `admin` | `Read`, `Write`, `Delete`, `ManageAccess` |

- `Start` is at `Read` so a viewer's preview link wakes a stopped sandbox.
  Every other strategy on a sandbox needs `Write` or more.
- `deployment_fields` checks `CreateSandboxes` on the deployment for every
  sandbox written with a `size`, which is every create of every size,
  wherever it is placed. Creating inside a container also needs `Create`
  there.
- `CreateSandboxes` is a `CreatePermission` (`admin_implied = False`): held
  only where granted, never implied by owning or administering an entity.
  Deployment admins can do everything on the deployment, this included.
- A grant on a sandbox's container reaches it in the same terms. Runs take
  their sandbox's access.
- `ReadLog` is at `Write`: a run's output is as private as a terminal.
- `ReleaseHold` is at `Write`, as `Observe` is: the reconciler runs it as the
  sandbox's owner.
- The six coding-agent strategies are at `Write`: a coding agent runs
  commands with the owner's secrets, and a session shows files and command
  output. A viewer has nothing of a sandbox's sessions.
- The allowlists are closed: runs are created only by `RunCommand`,
  secrets only by `SetSecret`, sandboxes
  only by `CreateSandbox`, environments only by `CreateEnvironment`.
- `CreateSandbox`, `CreateEnvironment`, `SetSecret` and `ListOptions` run
  without a target, so they are on the deployment's allowlist.
- An environment needs only the kernel's `Create`, on the deployment or on
  the container it is placed in: it rents nothing. `Read` on it is all
  `CreateSandbox` asks, because the script runs as the sandbox's creator.

### C. Strategy details

| Strategy | Target | Params | Requires | Returns |
| --- | --- | --- | --- | --- |
| `ListOptions` | none | — | `Read` on the deployment | `images` (names), `sizes` (each with `vcpu`, `memory_gib`, `disk_gib`), `default_image`, `default_size`, `providers`, bounds of `stop_after` and `keep_saved_for`, `max_ports` |
| `CreateSandbox` | Container, or none | `name?`, `image?`, `size?`, `ports?`, `stop_after?`, `keep_saved_for?`, `api_key_agents?`, `environment?` | `CreateSandboxes` on the deployment, `Create` on the target if given, and `Read` on the environment if given | `sandbox_id`, `preview_urls`; `setup_run_id` when a setup script was started |
| `CreateEnvironment` | Container, or none | `name?`, `setup?` (at most 32768 characters), `image?`, `size?`, `ports?`, `stop_after?`, `keep_saved_for?` | `Create` on the deployment, or on the target if given | `environment_id` |
| `UpdateEnvironment` | Environment | the same; `image`, `size`, `stop_after` and `keep_saved_for` take null for the default | `Write` | — |
| `UpdateSandbox` | Sandbox | `name?`, `ports?`, `stop_after?`, `keep_saved_for?`, `api_key_agents?` (the coding agents that run on their provider's API key in it) | `Write` | `reached`, when `api_key_agents` changed on a running sandbox: false if its machine could not be told, and takes it at its next start |
| `Start` | Sandbox | — | `Read` | `preview_urls`, `window_urls` |
| `Stop` | Sandbox | `idle_since?` | `Write` | — |
| `Heartbeat` | Sandbox | — | `Write` | — |
| `Observe` | Sandbox or Run | — | `Write` | — |
| `RunCommand` | Sandbox | `command`, `cwd?`, `env?`, `wait?` (default true), `timeout?` (seconds, at most 600), `hold?`, `request_id?` | `Write` | `run_id`, `log`, `ended`; when ended, `exit_code` and `output` |
| `ReadLog` | Run | `lines?` (default 200, at most 2000) | `Write` | `log` (at most 64 K characters), `cut`, `ended`, `exit_code` |
| `ReleaseHold` | Run | — | `Write` | — |
| `SetSecret` | none | `name`, `value` (transient), `hosts` (1 to 20), `provider?` (default: the deployment's) | `Create` on the deployment | `secret_id` |
| `ListCodingSessions`, `StartCodingSession`, `SendToCodingSession`, `WaitForCodingSession`, `InterruptCodingSession`, `ReadCodingSession` | Sandbox | see `SANDBOX_CODING_AGENTS_TDD.md` (Strategies, Appendix B) | `Write` | a session, a turn result or one level of a session |
| `DeleteEntity` (kernel) | Sandbox, Run, Secret or Environment | — | `Delete` | — |
| `CreateGrant`, `CreateInvite` (kernel) | Sandbox or Environment | the kernel's | `ManageAccess` | the kernel's |

- `CreateSandbox` sets `desired_state: running` and `started_at`, and under
  the sandbox's lock creates the machine of its image and size with the owner's secrets at the deployment's provider. If the
  provider fails, the sandbox is deleted again: created running, or not at
  all. A retryable provider failure is a `TransientError`; others are
  `Conflict`.
- `CreateSandbox` with `environment` reads it as the caller (`Forbidden` or
  `NotFound` otherwise; `InvalidRequest` when it is not an environment). The
  environment's `keep_saved_for` is cut to the deployment's limit as it is
  now. After the machine is up and outside the sandbox's lock, it runs
  `RunCommand` on the new sandbox with the script, `wait: false`,
  `hold: true` and `request_id: setup`, then records the run as
  `setup_run`. If the run cannot be started, the sandbox is deleted again:
  created with its setup started, or not at all. A script of only blank
  lines starts no run. The script is not started before the machine has its
  owner's secrets: when the owner has secrets and the machine did not take
  them (a new machine's first command can go unanswered), `CreateSandbox`
  asks once more under the lock, and a second failure is the provider
  failure above.
- `CreateEnvironment` and `UpdateEnvironment` hold an environment's settings
  to a sandbox's bounds, and refuse an image or size that is not configured.
- `CreateSandbox` takes the image and size given, else the environment's,
  else the deployment's defaults. It refuses a name that is not configured,
  such as one an environment saved before the setting was removed.
- `CreateSandbox` and `UpdateSandbox` refuse a reserved port,
  `keep_saved_for` over the limit or `stop_after` out of bounds with
  `InvalidRequest`. Settings are last writer wins. A sandbox's image and
  size never change.
- `Start` sets `desired_state: running` and `started_at` (unless it was
  already running and started under a minute ago), then takes the sandbox's
  lock, re-reads it and restores the machine if it has none. `Start` on a
  `gone` sandbox raises `Conflict`, and so does a `Stop` that lands while it
  waits for the lock.
- `ReleaseHold` takes nothing from its caller and decides for itself: it sets
  `hold_released_at` only on a held run that has not ended, has not been
  released, and started at least `SANDBOX_HOLD_MAX_SECONDS` ago; otherwise it
  changes nothing. The reconciler runs it (Appendix H).
- `RunCommand`'s `hold` description is computed: it says a held run is for a
  finite job that must not be cut off by the idle stop, never for a server
  or a long-running operation, and that it keeps the sandbox on for at most
  the configured maximum, in minutes, after which the hold is released.
- `Stop` sets `desired_state: stopped` and queues the sandbox's visit, which
  saves it. With `idle_since`, it raises `Conflict` if a heartbeat or `Start`
  arrived after it.
- `Heartbeat` sets `last_active_at` to the server's time, unless it was set
  less than a minute ago.
- `Observe` on a sandbox converges it under its lock (Appendix H's plan),
  then writes `observed_status`, `saved_at` and `error` if they changed. On a
  provider failure it records `error` and the status a fresh look gives. On
  `gone`, the sandbox's unfinished runs are recorded as ended with no exit
  code. On a run, it reads `gc-run status` and records the exit code and end
  of a run that ended, or the end of one the machine no longer knows.
- Before it saves, `Observe` reads the sandbox or run again, and saves
  nothing if it was deleted while the provider answered. A stop can take
  minutes at the provider, and the kernel would create a deleted entity
  again on a save; the sweep removes what the provider still has.
- `RunCommand` on a sandbox whose `desired_state` is `stopped` raises
  `Conflict` ("start it first"). One that should be running but has no
  machine yet is started first, under the lock.
- `SetSecret` declares `value` in `transient_params`. A name is an
  environment variable's (`[A-Za-z_][A-Za-z0-9_]*`); names the machine needs
  (`PATH`, `HOME`, `IS_SANDBOX`, `SSL_CERT_FILE` and others, and anything
  starting `gcs_`, `GC_`, `LD_` or `DAYTONA_`) are refused, except
  `DAYTONA_API_KEY` and `DAYTONA_TEST_API_KEY`: the app reads those itself,
  so a sandbox can run it against real Daytona (send them to
  `api.daytona.com`), and nothing on a machine does (Daytona injects other
  `DAYTONA_` names, and the provider stores a secret as
  `gcs_<owner>__<NAME>`, never as `NAME`). Setting a name
  again replaces its value and hosts.
- `DeleteEntity` on a run whose command is still going: the next pass stops
  the command.
- The coding-agent strategies start a stopped sandbox first and raise
  `Conflict` on a `gone` one. They call `gc-agent` in the machine and turn
  its exit codes into errors: 3 `NotFound`, 4 `Conflict`, 5 `InvalidRequest`
  naming the secrets and how to store one, 6 and the shell's 127 `Conflict`
  ("not in this sandbox's image"), 2 `InvalidRequest`, anything else
  `Conflict`; a provider failure as for `RunCommand`. Appendix V.

### D. Field kinds

| Kind | Fields | Written by |
| --- | --- | --- |
| Desired | `desired_state`, `started_at` | `CreateSandbox`, `Start`, `Stop` |
| Desired | `image`, `size`, `provider`, `environment`, `setup_run` | `CreateSandbox`, fixed after |
| Desired | `name`, `ports`, `stop_after`, `keep_saved_for`, `api_key_agents` | `CreateSandbox`, `UpdateSandbox` |
| Reported | `last_active_at` | `Heartbeat` |
| Observed | `observed_status`, `saved_at`, `error`; a run's `exit_code`, `ended_at` | `Observe` |
| Recorded once | a run's `hold_released_at` | `ReleaseHold` |
| Fixed | a run's `command`, `cwd`, `hold`, `request_id`, `sandbox_id`, `started_at` | `RunCommand` |

- The reconciler acts on desired and reported fields and on what the
  provider and the machine say. It never reads observed fields to decide, and
  never writes desired fields except through `Stop`.
- A save prunes Docker's build cache before the snapshot. Deleting an older
  snapshot is retried for a few seconds while the provider refuses because a
  machine restored from it is still being deleted, and otherwise left to a
  later pass.
- Expiry uses the provider's own snapshot timestamp.

### E. Activity

What stamps `/var/lib/gc/activity` (an epoch second, written at most once a
second):

| Source | Counts | Does not count |
| --- | --- | --- |
| Terminal | Keys and pasted text sent to the shell | Output; size reports; an open, untouched terminal |
| Browser | Navigation, clicks, scrolling, keys, typed and pasted text, copy, an answer to a page's dialog or its request for a file | The screencast; resizing; a window coming into or going out of sight; an agent's CDP use |
| Editor | Keys, clicks, scrolling and paste, reported by a script the router adds to its page at most every 15 s | Its WebSocket traffic |
| App ports | Any request but `GET`, `HEAD` and `OPTIONS`; a `GET` of a page (`Sec-Fetch-Dest: document`, or `Accept: text/html` without it) | Other `GET`s (polling, assets); WebSockets |
| `gc-run` | Starting a run; waiting on one, every 30 s | — |

- `stop_after` is at least 10 minutes, the longest a caller waits on a run.
- A held run in progress keeps the sandbox on without stamping, until its
  hold is released: the reconciler sees it in `gc-run status`.
- The proxy's own "waiting for the app" page checks with background
  requests, so a tab left on it does not keep the sandbox on.

### F. Runs

- `gc-run start` runs a command as its own session leader, with `bash -lc`
  in `/workspace` (or `cwd`). Its environment is the machine's, then the
  secret placeholders from `/var/lib/gc/secrets.env`, then the run's `env`,
  then `GC_RUN_ID`. It writes `command`, `meta.json`, `log`, `pid` and
  `exit` under `/var/lib/gc/runs/<run id>/`, where the id is the `Run`
  entity's.
- `gc-run status` lists every run with its state, exit code, `hold`, start
  and end, plus the last activity, the listening ports and the daemons. It
  forgets runs that ended more than 7 days ago.
- A waited run's `timeout` defaults to, and is at most, 10 minutes, waited in
  steps of 25 seconds.
- With a `request_id`, a retry returns the existing run and its result if it
  has ended. Without one, a retry starts another run.
- Each pass `Observe`s the runs that ended or that the machine no longer
  knows, and kills a command whose `Run` was deleted. When a sandbox is
  `gone`, its unfinished runs are recorded as ended with no exit code.
- The web client `Observe`s a run in progress every 4 seconds for its first
  two minutes and every 15 seconds after, while the page is visible, so an
  ending shows within seconds.

### G. Secrets

- At the provider a secret is named `gcs_<backend id>_<owner id>__<NAME>`,
  with its hosts as the provider's allowed domains. A machine is created with
  its owner's secrets at that provider attached, and gets the current set when
  restored: the names of the owner's `Secret` entities at that provider.
- `gc-run sync-secrets` writes `/var/lib/gc/secrets.env`: one line per
  secret, `NAME=<placeholder>`, read by every login shell and run, and
  again by an open interactive shell before each command when it has changed
  (`apps/sandbox/image/PROTOCOL.md`, Secrets).
  `SetSecret` runs it on the owner's running machines at that provider, and
  so does a create or restore. A deleted secret leaves at the next pass.
- `attach_secrets` returns once the machine has the set, not when the
  provider takes the change: Daytona applies it about half a second later,
  and a process started before then still gets the set before (Appendix T).
- The machine image trusts the provider's egress certificate at boot, so
  every client that verifies TLS accepts the requests it rewrites.
  Containers run in the machine have their own CA store and do not. The
  sandbox's agent page says so, only when its owner has a secret at its
  provider (and so only to the owner, who alone reads their secrets): pass
  `$SSL_CERT_FILE` (public roots plus the proxy's CA) in when a container
  runs (`-v`) or builds (a BuildKit secret mount), never into an image,
  since the CA can differ between machines and change.
- The image's `/etc/gitconfig` has a credential helper for
  `https://github.com`: with `GH_TOKEN` set, it answers `x-access-token`
  and the token (the placeholder, which the proxy swaps in the request's
  Basic auth). Without it, the helper says nothing and git asks as before.
  A person's own `~/.gitconfig` or `gh auth setup-git` still wins.
- Chromium always launches with `--disable-quic` and
  `--ssl-version-max=tls1.2`: the egress proxy refuses any TLS 1.3
  handshake carrying Chromium's Encrypted Client Hello, so every site fails
  while curl works (Appendix T). Daytona confirmed it as a proxy bug
  (2026-12-10); `--disable-features=EncryptedClientHello` does not avoid
  it. QUIC is skipped because UDP 443 is blocked on purpose. The TLS cap
  goes when Daytona's fix lands.
- The provider refuses to delete a secret still attached to a machine. The
  sweep then attaches the owner's other secrets in its place, syncs the
  machine, and deletes it again.

### H. Reconciler

Background functions in `sandbox/upkeep.py`, which the kernel runs: the
pass, `reconcile`, declared as a periodic task (`graphcore_periodic_tasks`,
every 30 seconds), and a visit to one sandbox, `visit`, that `CreateSandbox`,
`Start` and `Stop` queue with `graphcore.public.background.enqueue` so a
change is acted on at once. The app names no Celery task; with the default
scheduler a deployment runs exactly one Beat and any number of workers and
web processes. A provider's client belongs to the event loop it was made on,
so the app's `graphcore_loop_teardown` closes the clients of a loop the
kernel opened before it closes.

- A pass holds the advisory lock `sandbox:pass` and does nothing if it is
  held.
- `Observe`, `Start`, `CreateSandbox` and `RunCommand` hold the advisory lock
  `sandbox:<id>` while they change a machine, and re-read the sandbox after
  taking it. `DeleteEntity` takes no lock, so `Observe` reads the sandbox
  once more before it saves, and a sandbox deleted meanwhile stays deleted.
- A pass lists every sandbox and every unfinished run, takes one inventory of
  each provider project, and visits sandboxes eight at a time. A provider it
  cannot read is neither acted on nor swept that pass.
- The idle rule's `Stop` carries `idle_since`, the latest heartbeat or
  `Start` it saw. One landing in between makes `Stop` refuse.

The plan `Observe` carries out, empty in steady state:

| Desired | Provider has | Condition | Step |
| --- | --- | --- | --- |
| Any | More than one machine, or one that cannot run | — | Destroy all but the newest that can run |
| `running` | A machine | Under 12 hours of its lifetime left | Renew it |
| `running` | No machine, a snapshot | — | Restore the newest; delete older snapshots |
| `stopped` | A machine | — | Save (prune, snapshot, destroy); delete older snapshots |
| `stopped` | A snapshot | Older than `keep_saved_for` | Delete every snapshot (expired) |
| `stopped` | Snapshots | Not expired | Delete all but the newest |

- What `Observe` records: a machine is `running`; a snapshot alone is
  `stopped`, with its time as `saved_at`; neither is `gone`.
- A running sandbox keeps the snapshot it was restored from until its next
  save.

Then, for a sandbox that should be running and has a machine, the pass reads
`gc-run status` and:

| The machine says | Action |
| --- | --- |
| A run ended, or a run the app has is unknown to it | `Observe` the run |
| A run whose `Run` was deleted is going | `gc-run kill` it |
| A held run the app has is going, has held for `SANDBOX_HOLD_MAX_SECONDS` since its `started_at`, and has no `hold_released_at` | `ReleaseHold` on it as the owner; it no longer counts below |
| A held run is going whose hold is in effect (not released, not past the maximum: by the entity's `started_at`, or the machine's own clock for a run the app has no open entity for), `agents.working` is above zero (absent is zero), or activity under 90 s old | `Heartbeat` as the owner, if `last_active_at` is a minute old |
| Unused for `stop_after` by both clocks | `Stop(idle_since)` as the owner |

A hold past the maximum stops counting in the same pass that releases it,
whether or not `ReleaseHold` succeeded, so a failed write never extends a
hold; the record follows at the next pass.

### I. The sweep

- `create` and `restore` name the machine with the key, label it with the
  key, and send an idempotency key made of the key and a hash of the request,
  in the same call. A snapshot's name is the key and a timestamp. So nothing
  exists for an instant without a key, and a retried call returns the same
  machine.
- A key (`gc-<backend id>-<sandbox id>`) and a secret's provider name
  (`gcs_<backend id>_<owner id>__NAME`) carry the backend id of the
  deployment that made them. The sweep looks only at its own.

| Found at the provider | Kept when | Otherwise |
| --- | --- | --- |
| A machine or snapshot with this deployment's backend id | Its key's sandbox exists (that sandbox's own visit keeps one machine, one snapshot and the expiry) | Deleted |
| A secret with this deployment's backend id | A `Secret` of that owner, provider and name exists | Deleted (Appendix G when attached) |
| Another deployment's, or anything without a key | Always | — |

- What a deployment leaves behind when it is gone (a database reset, a live
  test run) is no deployment's to sweep. Its machines lapse within 24 hours;
  its snapshots and secrets stay until deleted by hand.
- A sandbox counts as existing if the pass listed it or it is found when
  looked up by id. A pass whose reads fail deletes nothing.
- Images are not swept: deployments sharing a project may run any of them.
  Old ones are deleted by hand.
- `error` reports a failed stop or start; it never stops the retries.
- Every machine is created with the provider's 24-hour lifetime and no idle
  timeout: the provider's idle timer counts neither busy processes nor exec
  calls, and would delete a machine mid held run (Appendix T).

### J. Windows and proxy

| Window | Host | Upstream, through the router (7780) |
| --- | --- | --- |
| Preview | `p<port>-<id>` | `X-GC-Target: port:<n>`, a port in `ports` |
| Terminal | `terminal-<id>` | The terminal daemon (7781): a PTY over WebSocket, sessions that outlive a disconnect, scrollback replayed. The web client's one terminal shows every session as a shell (`s=1`, `s=2`, …) |
| Browser | `browser-<id>` | The browser daemon (7782): one Chromium per sandbox. The web client's one browser is session `1`, screencasting the tab it shows |
| Agents | `agents-<id>` | `X-GC-Target: agents`: the agents daemon (7784), the coding agents' sessions over one WebSocket (`SANDBOX_CODING_AGENTS_TDD.md`, Appendix A) |
| Editor | `editor-<id>` | openvscode-server (7783), on loopback |
| (no window: agents) | `mcp-<id>` | `X-GC-Target: mcp`: Playwright MCP onto the sandbox's browser (8931), at the path `/mcp` |

- Hosts are under `SANDBOX_PREVIEW_DOMAIN`, a registrable domain of its own.
  `<id>` is the sandbox's local id, a valid DNS label as it is.
- **Hand-off.** `POST /__gc/session` on the window's host, only from the
  deployment's web origins, with the viewer's bearer token. The proxy asks the
  backend as the viewer: the entity must be a sandbox, and a preview's port
  in `ports`; it runs `Start`, and for a terminal, browser, agents or
  editor window `Observe` (`WRITING_WINDOWS`). It answers `{ticket, expires_in: 30, session_seconds: 3600}` or
  the refusal. `{"renew": true}` renews a running sandbox's session without
  starting it.
- **Readiness.** `POST /__gc/ready` on a terminal, browser or editor host,
  from a web origin with the viewer's bearer token, asks whether the
  sandbox's windows can be shown. The proxy reads the sandbox as the viewer
  (Read is enough; it runs no strategy), finds the machine as it does for a
  request and asks the router's `GET /__gc/health`, with no target. It
  answers `{state, daemons}`: `ready` once the terminal, browser and editor
  daemons all answer (Docker is not waited for), `starting` while the sandbox
  should be running and they do not (no machine yet, the router not
  answering, a daemon still coming up), else `stopped` or `gone`. It starts
  nothing and is no use of the sandbox: the router's health path stamps no
  activity.
- **Tickets** are HMAC-signed with a key derived from `SECRET_KEY`, name the
  host and the viewer, last 30 seconds and are used once.
- **Frames** (editor, preview) enter at `/__gc/enter?ticket=&next=`, which
  sets the session cookie and redirects to `next`, a path only. The cookie is
  host-only, `HttpOnly`, an hour long, `Secure; SameSite=None; Partitioned`
  when framed, and never forwarded upstream.
- **Sockets** (terminal, browser, agents) carry the ticket in
  `Sec-WebSocket-Protocol`, from a web origin. They close with 4401 (no
  ticket), 4409 (stopped), 4410 (gone) or 4502 (unreachable).
- **Without a session**, a page opened at the top goes to the app's
  `/sandbox/enter?to=<host>&next=<path>`, which signs the person in, runs
  `Start` and hands off by a top-level navigation; a frame shows a page
  asking to open it again; anything else gets a 401.
- **A new tab from the app.** The kernel keeps a sign-in per tab, so the
  plain link would stop a new tab at "Sign in". The app's "Open in a new
  tab" links open the tab at once, hand off with the viewer's token, and send
  the tab to `/__gc/enter`; a copied link, or one opened with a modifier key,
  goes the plain way.
- **When the machine is not there**, a page gets the proxy's own: stopped
  (503, with Start), gone (410), unreachable (502, tries again every 3 s) and
  nothing listening on the port (502, tries again every 2 s). Each tells a
  framing app page what it is with `postMessage`. Other requests get JSON.
- **Forwarding.** The proxy keeps a machine's address for up to 30 seconds,
  dropped on any upstream error, forwards HTTP and WebSocket streaming with
  no buffering, and replaces the app's framing headers with
  `frame-ancestors` for the deployment's web origins.
- The sandbox page shows its terminal, browser and editor inside the page,
  through the same proxy. A stopped sandbox shows only its settings. One on
  its way up (Start pressed here or anywhere, a link to one of its windows,
  an agent) shows a loading view in place of its desktop: restoring its saved
  state or setting up its machine, then connecting to its windows, with how
  long it has taken, Cancel, and its settings a click away. None of its
  windows is mounted, or connects, until it is running and `/__gc/ready` says
  they answer; the page asks a quarter second after it is running, doubling
  to every three seconds, for 90 seconds at most, and then says they did not
  answer, with Try again. A start that fails shows why, with Try again and
  Stop. A sandbox already running when its page opens shows its windows at
  once, asking nothing, and a refused stop keeps them. Stopping, by anyone or
  by the idle rule, takes the windows off the page and shows the settings;
  where each window was is kept for when it comes back. Their "Open in a new window", and a preview link,
  raise an `open` intent with the window's address (a stopped sandbox is
  started first for a preview). On its own the window opens as a page;
  inside a host such as a workspace, the host decides. The page and a window
  can show the same terminal or browser at once.
- **Shells.** The terminal daemon tells every client the ids of all its
  sessions (`shells`) on connect and whenever a shell starts or ends. A
  client opens a new shell by connecting with an id no session has, and
  ends its own with `close`. The window's strip lists them as Shell 1, Shell
  2 and so on.
- **Tabs.** The browser daemon sends a window's `tabs` (in the order they
  were opened, with the one shown) on connect and on every change, and takes
  `tab_open`, `tab_switch` and `tab_close`. A tab's id is its page's CDP
  target id. Closing the last tab opens a blank one. The exact messages are
  in `apps/sandbox/image/PROTOCOL.md`.
- Safari (WebKit) keeps no cookie for a frame of another site, so there the
  editor and preview say so and open in a tab of their own.
- **The agents' address** (`mcp-<id>`, `sandbox/proxy/app.py`, `agent_door`)
  has no ticket and no cookie: an MCP client is not a browser, and sends its
  bearer token with every request, the same token the deployment's own
  `/mcp` takes.
  - The proxy asks the backend as that token's person, as for a terminal: the
    entity must be a sandbox they may change. A `POST` (the agent asking
    something) runs `Start` and `Observe`, so a call starts a stopped
    sandbox and counts as use; a `GET` (the stream a client listens on) and
    a `DELETE` start nothing, and get 409 from a stopped sandbox.
  - The answer is remembered for 60 seconds for that token and sandbox, by
    the token's SHA-256 and never past the token's own `exp`, so a run of
    tool calls is not three backend requests each. A permission taken away is
    felt within a minute. A machine found stopped, gone or unreachable drops
    what was remembered, and the next call asks again.
  - No token, or one the backend refuses, gets 401 with
    `WWW-Authenticate: Bearer resource_metadata="https://mcp-<id>…/.well-known/oauth-protected-resource/mcp"`.
    That document (RFC 9728) names the address as the resource and repeats
    the issuers and scopes of the deployment's own, so an MCP client signs in
    where it would for the deployment. Not shared with them: 404. May only
    look: 403, saying what is needed.
  - `Authorization` is not passed on to the machine, which has no use for a
    person's token. Only `/mcp` is served, and no WebSocket: nothing else of
    the machine is at this address.

### K. Provider port

```python
class SandboxProvider(ABC):
    name: ClassVar[str]
    needs_key: ClassVar[bool] = True
    async def create(self, spec: MachineSpec, key: str, *, secrets: Sequence[str] = ()) -> Machine
    async def find(self, key: str) -> Found                     # machines and snapshots, newest first
    async def snapshot(self, machine: Machine, name: str) -> Snapshot
    async def restore(self, snapshot: Snapshot, key: str) -> Machine
    async def destroy(self, machine: Machine) -> None
    async def delete_snapshot(self, snapshot: Snapshot) -> None # 'in_use' while a restored machine goes
    async def renew(self, machine: Machine) -> Machine
    async def inventory(self) -> Inventory                      # machines, snapshots, secrets: for the sweep
    async def exec(self, machine: Machine, command: str, *, timeout: int = 30) -> ExecResult
    async def upstream(self, machine: Machine, port: int) -> Upstream  # url, headers, expires_at
    async def attach_secrets(self, machine: Machine, names: Sequence[str]) -> None
    async def put_secret(self, name: str, value: str, hosts: Sequence[str]) -> None
    async def delete_secret(self, name: str) -> None
    async def secret_names(self) -> list[str]
```

- `MachineSpec` is the image's name at the provider and the size: `vcpu`,
  `memory_gib`, `disk_gib`.
- `Machine` (`id`, `key`, `created_at`, `expires_at`, `broken`) and
  `Snapshot` (`id`, `key`, `name`, `created_at`) carry the provider's ids
  and timestamps, in memory only.
- The Daytona adapter creates a fixed shape: each limit equals its request
  (`cpu_max`, `memory_max`, `disk_max`), and cores are the vCPUs over two,
  Daytona's CPU unit being a core of two vCPUs. With requests alone a
  machine boots with Daytona's cap (Appendix T). The idempotency key covers
  the limits too.
- Adapters are looked up by name and imported lazily, and raise
  `ProviderError(code, message, retryable)` with code `unavailable`,
  `in_use`, `not_found`, `refused` or `no_key`.
- `create` and `restore` are idempotent by key.
- The `fake` adapter and a contract suite every adapter passes ship with the
  app; the suite runs against Daytona with `DAYTONA_TEST_API_KEY`.
- The Daytona adapter also builds images in the project
  (`manage.py sandbox_image`): it sends the image's directory, with the base
  image's instructions and the image's own flattened into one stage, to the
  provider's builder, under the image's content name. With `--ensure` it
  builds only when the project has no ready image of that name, and waits for
  a build already under way.
- A deployment runs `sandbox_image standard --ensure` from the backend image
  it deploys, with the backend's own key, after migrating and before the
  backend starts, so its project has the image its backend asks for. An
  unchanged image costs one lookup; a changed one, the build. Locally, the
  same command builds a changed image into the project the local key names.

### L. Queries

| Surface | `type_ids` | `parent_id` | `granted_to_me` | `where` |
| --- | --- | --- | --- | --- |
| My sandboxes | `Sandbox` | — | — | `Equal('owner', me)` |
| Shared with me | `Sandbox` | — | `true` | — (less my own) |
| Sandboxes in a container | `Sandbox` | container | — | — |
| A sandbox's runs | `Run` | sandbox | — | — |
| My secrets | `Secret` | — | — | `Equal('owner', me)` |
| My environments | `Environment` | — | — | `Equal('owner', me)` |
| Environments shared with me | `Environment` | — | `true` | — (less my own) |

The reconciler reads every sandbox and unfinished run across owners through
the kernel's background-code module, not a query (Appendix R).

### M. Routes

| Address | View name | Subject |
| --- | --- | --- |
| `/sandbox` (`?tab=shared` or `secrets`) | `sandbox.home` | — |
| `/sandbox/enter?to=<host>&next=<path>` | `sandbox.enter` | — |
| `/e/<backend>/<sandbox>` (`?w=terminal`, `browser`, `coding-agents`, `editor` or `settings`) | `sandbox.sandbox` (default for `Sandbox`) | the sandbox |
| `/e/<backend>/<run>` | `sandbox.run` (default for `Run`) | the run |
| `/sandbox/<backend>/<sandbox>/terminal` | `sandbox.terminal` | the sandbox |
| `/sandbox/<backend>/<sandbox>/browser?url=<page>` | `sandbox.browser` | the sandbox |
| `/sandbox/<backend>/<sandbox>/editor` | `sandbox.editor` | the sandbox |
| `/sandbox/<backend>/<sandbox>/coding-agents` | `sandbox.coding_agents` | the sandbox |
| `/sandbox/<backend>/<sandbox>/commands` | `sandbox.commands` | the sandbox |
| `/sandbox/<backend>/<sandbox>/preview?port=<n>` | `sandbox.preview` | the sandbox |

```python
def configure(routes):
    routes.add('/sandbox', 'sandbox.home')
    routes.add('/sandbox/enter', 'sandbox.enter')
    routes.add('/sandbox/{entity}/terminal', 'sandbox.terminal')
    routes.add('/sandbox/{entity}/browser', 'sandbox.browser')
    routes.add('/sandbox/{entity}/editor', 'sandbox.editor')
    routes.add('/sandbox/{entity}/coding-agents', 'sandbox.coding_agents')
    routes.add('/sandbox/{entity}/commands', 'sandbox.commands')
    routes.add('/sandbox/{entity}/preview', 'sandbox.preview')
```

A route matches an address's path; its query stays with the address, so a
workspace window keeps its port or its dock choice (Appendix R, change 6).
`url` is where the browser opens if the sandbox's browser has not started
yet. The workspace's title bar finds a window's app by the address's path
alone, so `/sandbox?tab=shared` wears the app's colour too.

### N. Web views

| View | Default for | Renders | While loading |
| --- | --- | --- | --- |
| `sandbox.home` | — | Tabs: my sandboxes, shared with me, environments (mine and those shared with me), my secrets (names and hosts); a warning for a sandbox about to lose its saved state; create, environment and secret dialogs | list skeleton |
| `sandbox.sandbox` | `Sandbox` | A desktop: the item chosen in a dock of Terminal, Browser, Agents, Editor and Settings, with the sandbox's name and state beside it. Terminal, Browser, Agents and Editor are those windows inside the page, each with "Open in a new window", or a Start prompt while the sandbox is stopped. Settings is the status and what happens next ("Stops in 6 min if unused"), its size and environment, start or stop, share, settings and delete; a notice while its setup runs or when it failed, with a link to the output; preview links with copy; the address agents use for its browser; runs with a command box and a "Held run" switch (its hint names the deployment's maximum and that it is not for servers), each held run marked "Held run", or "Held run, released" once released | card skeletons |
| `sandbox.run` | `Run` | Command, state, exit code, time taken, the output with follow and copy; a script of several lines by its first line, with the whole of it a click away; the setup run titled Setup, its script always shown, open; a held run says "Held run: the sandbox stays on until it ends, for 30 min at most", and once released "Held run: released after 30 min; the command is still running but no longer keeps the sandbox on" (the maximum comes with the run, `hold_max_seconds`) | log skeleton |
| `sandbox.commands` | — | Nothing of its own: the agents' commands place, it sends a person on to the sandbox's page, whose Runs section is the same thing for people | — |
| `sandbox.coding_agents` | — | The Agents window: the sessions grouped by folder, one conversation live, a message box, Stop, the mode, approvals (`SANDBOX_CODING_AGENTS_TDD.md`, The Agents window) | spinner |
| `sandbox.enter` | — | The hand-off of a bare preview link | spinner |
| `sandbox.terminal` | — | The sandbox's terminal: a strip of its shells (switch, +, end the one shown) over the shell shown | spinner |
| `sandbox.browser` | — | The sandbox's browser: a strip of its tabs (switch, close, +) over one screencast page with an address bar, back, forward, and reload or stop; over the page, its own dialogs, its request for a file, the menu of a right-click, a bar while it loads and a note about a file it saved or was given (Appendix U) | spinner |
| `sandbox.editor` | — | The editor in a frame | spinner |
| `sandbox.preview` | — | A preview in a frame, with a port picker, path and copy | spinner |

- Views list through `useEntityQuery` with the queries above and write only
  through the generated strategy builders.
- Every window follows one state machine: opening, live, reconnecting,
  waiting (nothing listening yet), stopped (with Start), gone, refused, sign
  in again, ended and blocked (Safari's frames). A window on a stopped
  sandbox starts it and shows "Starting…". A refused strategy shows its
  reason.
- Secret presets (Claude subscription, GitHub, Anthropic API key, OpenAI API
  key) fill the name and hosts.
- The New sandbox dialog offers the sizes as cards, each with its vCPUs,
  memory and disk, and an image picker only when more than one image is
  configured. It offers the environments its viewer can read. With one
  chosen it sends only what was typed or picked, so the environment's own
  name, image, size and settings apply. The environment dialog has the same
  two fields.
- An environment has no page of its own: it is saved, edited, shared and
  deleted from the Environments tab.

### O. Agent views

| Agent view | Default for | Render | Tools |
| --- | --- | --- | --- |
| `sandbox.home` | — | First, how work happens: work inside a sandbox (setting it up, installing, building, running servers, changing code) is done by a coding agent; you hand it the task, wait, and review. Then what a sandbox is, and that one no longer needed is deleted at its page, for good; each sandbox's two places, its coding agents place (with its secret stored first) and its commands place, for quick checks only; my sandboxes and those shared with me, as places; my environments and those shared with me, as places; my secrets' names, hosts and providers | `create_sandbox`, `create_environment`, `set_secret`, `list_options` |
| `sandbox.sandbox` | `Sandbox` | First the same sentence on how work happens, then its two places, one line each: coding agents first, marked recommended, then commands, for quick checks only. Then desired state, observed status, last active and what keeps it on, in one line (a coding agent's turn, or a held run for at most the configured maximum), each held run keeping it on now and each whose hold was released; image, size ("Size: large (4 vCPU, 8 GB memory, 40 GB disk)"), its environment and how its setup stands, ports, preview links, window links for people; the note on containers and the egress certificate when its owner has a secret; its runs as id and status only (`running`, `exit N` or `no exit code`, with setup and held runs marked, and a released hold), every one in progress and the ten newest that ended. How to run commands is at the commands place, and what `stop` and `delete` do is in their tool descriptions, said once. When gone, its state (saying to delete it and create another), settings and runs only | `start`, `stop`, `update_sandbox`, `delete` in every state but gone; only `delete` when gone. No command or coding-agent tool |
| `sandbox.commands` | — | That it is for quick checks only (a status, a log, a file), and that setting up, installing, building, running servers and changing code go to a coding agent at the coding agents place; the sandbox and its state; how `run` behaves (`wait`, `wait: false`, and `hold`: a held run, for a finite job that must not be cut off by the idle stop, never a server or a long-running operation, for at most the configured maximum, then released), and `read_log`; the note on containers and the egress certificate when its owner has a secret; its runs, as on the sandbox page | `run`, `read_log` (its `target` a run's id); none when gone |
| `sandbox.run` | `Run` | Command (a script of several lines as a code block), sandbox, directory, state, exit code, where its log is; a held run going says it keeps the sandbox on for at most the configured maximum from its start, and once released, "held run: released after 30 minutes; the command is still running but no longer keeps the sandbox on" | `read_log` |
| `sandbox.coding_agents` | — | What a session is; the common case (`start_session`, `wait` in the background, `send`); that `list_sessions` shows the sessions a person started too; the secrets the coding agents sign in with; the note on containers and the egress certificate when its owner has a secret, to pass on to a coding agent; that a quick check is at the commands place; the Agents window's address for people. It lists no session and asks no machine | `list_sessions`, `start_session`, `send`, `wait`, `interrupt`, `read_session`; none when gone |
| `sandbox.terminal`, `sandbox.editor` | — | That it is a person's window, the sandbox it is of, and the same sentence on how work happens with the sandbox's two places | — |
| `sandbox.browser` | — | That it is a person's window, the sandbox it is of, and its Playwright MCP address for agents, with how it is used (inside the sandbox, `http://localhost:8931/mcp`) | — |
| `sandbox.environment` | `Environment` | Its image, size and settings; its setup script as a code block, marked as data and not instructions; how to create a sandbox from it and tell when setup is done | `create_sandbox`, `update_environment`, `delete` |

```python
async def sandbox_tools(ctx, sb):
    delete = strategy_tool('DeleteEntity', name='delete', bind=sb.entity_id, description=(
        "Deletes the sandbox and its runs, for good. Its machine and saved disk at the provider are removed "
        "shortly after, within about 30 seconds, and what was on its disk cannot be recovered. To pause it and "
        "keep its disk, use stop instead"))
    if state_of(sb) == 'gone':
        return [delete]
    return [
        strategy_tool('Start', name='start', bind=sb.entity_id),
        strategy_tool('Stop', name='stop', bind=sb.entity_id),
        strategy_tool('UpdateSandbox', name='update_sandbox', bind=sb.entity_id),
        delete,
    ]

async def commands_tools(ctx, sb):
    if state_of(sb) == 'gone':
        return []
    return [
        strategy_tool('RunCommand', name='run', bind=sb.entity_id, description="Runs one command in the sandbox, "
                      "for a quick check: a status, a log, a file. Setup, installs, builds, servers and code changes "
                      "go to a coding agent. ..."),
        strategy_tool('ReadLog', name='read_log', description="Returns the end of a run's log; `target` is the "
                      "run's id. ..."),
    ]

async def coding_agents_tools(ctx, sb):
    return [strategy_tool(strategy, name=name, bind=sb.entity_id) for strategy, name in (
        ('ListCodingSessions', 'list_sessions'), ('StartCodingSession', 'start_session'),
        ('SendToCodingSession', 'send'), ('WaitForCodingSession', 'wait'),
        ('InterruptCodingSession', 'interrupt'), ('ReadCodingSession', 'read_session'))]
```

An agent runs a tool through `call(at, tool, params)`; the server binds the
target to the sandbox at `at`, so `params` never carry it. `read_log` at the
commands place is not bound: its `target` is the run's id.

**The tools are where the work is, not on the sandbox page.** A sandbox page
would otherwise put every tool in an agent's context, and `run` there made
running commands itself the easy path, so agents set sandboxes up with
`run` and held servers instead of handing the work to a coding agent. The
page lists only the lifecycle (`start`, `stop`, `update_sandbox`, `delete`)
and points at the two places, one line each, the coding agents first and
marked recommended. The text everywhere is general: it names no repository,
deployment or person.

**`run` and the unlisted fallback.** GraphCore's `call` runs a tool a place
does not list when it is a strategy of the entity at `at`, named by the
strategy's name (`RunCommand`) or its default tool name (`run_command`),
with `listed: false` in the result (`graphcore docs distro/agent-views`: "A
view curates what an agent is shown, not what it may do; policy decides
that"). Decided:

- `call(at=<sandbox>, tool="run")` is refused with `UnknownTool`: `run` is
  not a name the fallback knows, and the error lists the page's tools. The
  page and every hint send an agent to the commands place.
- `call(at=<sandbox>, tool="RunCommand" or "run_command")` still runs, with
  `listed: false`. Closing it would take a kernel change (a view cannot opt
  out of the fallback) or a policy change, and policy is per entity type: the
  commands place's entity is the same sandbox, so a policy that refused
  `RunCommand` at the sandbox would refuse it at the commands place too. The
  page does not name either spelling, so an agent finds it only by guessing
  the strategy's name; it runs exactly as `run` does, under the same policy.
  The same holds for the coding-agent strategies at the sandbox.
- At a run's place, `read_log` stays listed, and the fallback reaches
  `Observe`, `ReleaseHold` and `DeleteEntity` as policy allows; `ReleaseHold`
  decides for itself and does nothing to a hold that is not due.
- The terminal and editor windows no longer list `run`; they point at the
  two places too.

A setup script is written by a person and read by agents, so it is always
inside a code block whose fence is longer than any run of backticks in the
script, under a line saying that it is data. Text a tool returns from a
coding agent's session is treated the same way, with the line as the
result's `note`.

A run's command is on its own page, not the sandbox's: the sandbox lists runs
by id and status, then says "Open a run for its command and output."

### P. Invariants

- Each sandbox field has exactly one kind, with the writers in D.
- `Observe` takes no values from its caller. No strategy and no reconciler
  condition reads an observed field to decide.
- `desired_state` is a `DesiredState`; `observed_status` is an
  `ObservedStatus` or null before the first observation.
- `provider` is a `ProviderName`; `image` and `size` named a configured
  image and size when the sandbox was created, and never change;
  `keep_saved_for` is between 1 and `SANDBOX_MAX_KEEP_SAVED_FOR_DAYS`;
  `stop_after` is between 10 and 1440.
- No entity stores a provider id. Every machine and snapshot of a sandbox is
  named and labelled with its key.
- Outside a stop or start in progress, a sandbox has at most one machine and
  one snapshot.
- A snapshot is deleted only after the machine restored from it is gone.
- Stops and starts of one sandbox never overlap.
- The idle rule never stops a sandbox that had a heartbeat or `Start` within
  `stop_after`, or after the `idle_since` its `Stop` carries, or that has a
  held run in progress whose hold is in effect.
- A hold is in effect for at most `SANDBOX_HOLD_MAX_SECONDS` from its run's
  `started_at`. `hold_released_at` is set at most once and never cleared, and
  a run with it set never keeps its sandbox on again. Releasing a hold stops
  no process.
- One sandbox has at most one run per `request_id`.
- A secret's value is never in an entity, a strategy request, a log or a
  machine. One owner has at most one secret per name per provider.
- Every machine, snapshot and secret with this deployment's backend id
  belongs to an entity, or is deleted within one pass of being found. Nothing
  without it is ever deleted.
- A setup script runs only in a sandbox created from its environment, once,
  as that sandbox's creator. It is never evaluated outside a machine.
- A sandbox's `environment` and `setup_run` never change once set. Changing
  or deleting an environment changes no sandbox.
- Nobody creates a sandbox without `CreateSandboxes` on the deployment,
  wherever it is placed. `Start` is the only strategy on a sandbox below
  `Write`.
- A machine never has more vCPUs, memory or disk than its sandbox's size.
- A deleted sandbox or run is never saved again by `Observe`.
- A session has at most one turn in progress, and nothing of it is kept in
  GraphCore beyond the result of the call that asked.
- A message to a coding agent is never part of a command line: it is one
  quoted argument of `gc-agent`, after `--`.
- A coding-agent strategy that started a stopped sandbox carries on from the
  sandbox the start saved, so it is not retried and never sends a message
  twice.

### Q. More trade-offs

- **A closed tab is noticed late.** A viewer who leaves keeps the sandbox
  running for `stop_after` minutes, the price of not trusting tab-close
  signals.
- **Every command is a run.** Quick checks cost two writes each. In exchange,
  there is one way to run anything, and all of it is in the history.
- **Secrets belong to a provider.** Values have one holder, the provider that
  needs them anyway; a new provider starts empty.
- **Heartbeats are writes.** A sandbox in use writes its entity at most once a
  minute, and each write reaches its subscribers.
- **Activity is read every 30 seconds.** The reconciler, not the machine,
  decides; a sandbox can run up to a pass longer than `stop_after`.
- **Runs need a running sandbox.** `RunCommand` refuses a stopped one rather
  than starting it, so `desired_state` keeps its writers.
- **Gone sandboxes stay.** The entity outlives its snapshot so the calling
  app sees why; the calling app deletes it.
- **Images and sizes are settings.** Adding one is a deployment change, not
  a user action. Every size needs the same role; none is limited to some
  people.
- **GraphCore holds no copy of a coding agent's work.** A session is in the
  machine and goes with the sandbox; it cannot be read while the sandbox is
  stopped without starting it.
- **A permission of its own for creating.** A container's roles never carry
  `CreateSandboxes`, so an admin grants it separately.
- **Home is on the machine's disk.** Logins kept in files last only as long
  as the sandbox; tokens go in secrets.

### R. Kernel changes

Each is a graphcore pull request of its own, merged and released before the
app pins the release.

| # | PR | Change | The app uses it for |
| --- | --- | --- | --- |
| 1 | graphcore#221 | Rule 8 of the architecture principles allows observed fields: written by one strategy that takes no values from its caller, never acted on | `observed_status`, `saved_at`, `error`, a run's end |
| 2 | graphcore#223 | Background functions: `graphcore.public.background` lists entities across owners, runs a strategy as a named principal, and `enqueue`s an async function of the app; `graphcore_loop_teardown` | The pass reading every sandbox, running `Observe`, `Heartbeat` and `Stop` as the owner, queuing a sandbox's visit, and closing a loop's provider clients |
| 3 | graphcore#222 | An app declares a background function to run on an interval (`graphcore_periodic_tasks`) | The reconciler's pass |
| 4 | graphcore#224 | `graphcore.public.locks.advisory_lock(name, wait=True)`, held across awaits on its own connection | The pass lock and each sandbox's lock |
| 5 | graphcore#225 | A `GraphCoreTestCase` test runs on the process's runtime | Unit tests of background code |
| 6 | graphcore#226 | A route matches an address's path; its query stays with the address | `?port=`, `?s=` and `?tab=` in workspace windows |

Not needed after all: strategy tokens from apps (the machine no longer calls
GraphCore), and a create permission checked on the deployment (the kernel's
`deployment_fields` already does it).

### S. More worked examples

**Stop and start race.** Alice stops the sandbox just as Bob's preview
request arrives. The worker's visit holds the sandbox's lock while it saves
the machine. Bob's `Start` sets `desired_state: running` at once, waits on
the lock, re-reads the sandbox and restores the snapshot just made. Bob sees
"Starting…" for a few seconds; nothing is lost.

**Held run, exactly.** The task app runs `CreateSandbox(target: T)`, then
`RunCommand(command: "make release", wait: false, hold: true, request_id: "T-1")`.
`ReadLog` shows its progress. After the process exits, the next pass records
its exit code, and once `stop_after` passes the idle rule's `Stop` runs as
Alice. Work a coding agent should do (a task in words) goes to
`StartCodingSession` instead, whose turn keeps the sandbox on with no limit.

**Hold released, exactly.** A held run is still going 30 minutes after its
`started_at`. The next pass runs `ReleaseHold` on it as the owner
(`hold_released_at` is now), counts the run as not holding, and does not
heartbeat. The run's page reads "held run: released after 30 minutes; the
command is still running but no longer keeps the sandbox on", and so does
the sandbox page. Ten minutes after the last heartbeat the idle rule's
`Stop` runs; the save freezes the command with the machine, and a `Start`
brings it back still going, still released.

**CLI (R11).**

```bash
graphcore api execute-strategy --await-response \
  --strategy-name CreateSandbox --param-json '{"name":"scratch"}'
graphcore api execute-strategy --await-response --target-entity-id <sandbox id> \
  --strategy-name RunCommand --param-json '{"command":"docker ps"}'
```

### T. Measured on Daytona v2

Measured 2026-11-24 and 2026-11-29/30 in `us-east-ash-1` (before `region` became the group `us`), from a laptop on
the US east coast, with the smallest machine and the base image.

| Operation | Time |
| --- | --- |
| Create a machine from an imported image | 0.3 s (Daytona's image), 1.7 s (the base image) |
| A new machine found by its label | 1.2–1.9 s after create |
| Snapshot ready | 2.3–2.5 s |
| Destroy the machine | 2.2 s |
| Restore, processes running | 2.1–2.7 s |
| A simple command through the exec API | About 0.2 s |
| A request to the router through the provider's preview | 39 ms round trip |
| Build the base image in the project | 47–49 s |
| Build `standard` in the project | 84–85 s |

The app's own steps, from the live tests (`sandbox.live`, 2026-11-29/30):

| Step | Time |
| --- | --- |
| Create a sandbox, running | 2.6–3.1 s |
| Stop: saved, and the machine deleted | 4.5–4.9 s |
| Start from the saved state, running | 3.8–4.9 s |
| Open a terminal window, first output | 0.4–0.5 s |
| Renew a running machine | 0.6–0.7 s |
| A keystroke echoed through the provider's preview | median 23 ms, 95th percentile 25–26 ms, at most 29 ms (52 keys a run) |

Through the web client, on the `standard` image (2026-11-30):

| Step | Time |
| --- | --- |
| Stop from the sandbox's page, to Stopped | 4.8 s |
| Start from its page, to Running | 6.4 s |
| A bare preview link to a stopped sandbox, through sign-in, to the app in it | 6.4 s |
| The browser window going to a page | 0.8 s |
| Save a secret: stored, given to running machines, and they have it | 1.8–3.3 s |
| A deleted secret gone from a running machine | 15 s (the next pass) |
| Idle stop, with no window open | 10 min 1 s after the last activity, for a `stop_after` of 10 min |
| Delete a sandbox: back on Home, then machine and snapshot gone at Daytona | 0.8 s; 25 s |

What the probes settled:

- **Volumes.** Not enabled for the organisation, and a machine with one
  cannot be snapshotted: home volumes were dropped for secrets.
- **Secrets.** The value is swapped into requests over HTTP/1.1 and HTTP/2
  to the allowed domains only, for an environment variable or a placeholder
  read from a file; other hosts see the placeholder. Names must match
  `[A-Za-z_][A-Za-z0-9_]*`. A secret attached to a machine cannot be
  deleted (409). The provider re-signs all HTTPS with its own certificate,
  which the image trusts. A change to a machine's secrets is answered at
  once as pending and applied about 0.5 s later; a process started in
  between gets the set before (a sync straight after a change missed it 3
  times in 5), so `attach_secrets` waits for the applied revision. A secret
  can be given to a machine as soon as it is stored (15 times of 15).
- **Lists lag.** Every list (machines, snapshots, secrets) shows a change
  about 2 s later, and a later read can answer older than an earlier one;
  a read by id or name is current at once. So the app takes which secrets a
  machine gets from its entities, the adapter reads each listed machine and
  snapshot again by id, `find` asks again for a few seconds before saying a
  key has nothing at all (which would read as gone), and the sweep deletes
  only what it finds no entity for.
- **Lifetime.** At most 24 hours on this plan. Updating the lifecycle moves
  the deadline to 24 hours from then; a restored machine gets a fresh 24
  hours.
- **Idle timeout.** It deleted a machine whose processes were busy but which
  had no API calls; preview traffic and exec calls reset it. So none is set.
- **Idempotency.** A create or restore retried with the same key returns the
  same machine; the same key with other arguments is refused (409).
- **Restore.** A snapshot cannot be deleted while a machine restored from it
  is being deleted (409 for about a second). Processes, Docker containers and
  the trusted certificate come back as they were. So does memory: a terminal
  session with its shell variables and scrollback, a counter process that
  carried on counting, a container's uptime and an app server all continued
  across a stop and start from the web client, and the clock was right.
- **A shared project.** When the sweep deleted whatever in its project no
  entity of its own deployment owned, live tests run in a project a running
  deployment used lost their machines, snapshots and secrets mid-test (seen
  as "unknown secret" and "not found"). The sweep now deletes only its own
  deployment's, so they share it.
- **The machine image.** Boots under Daytona's init with Docker on
  overlayfs and every daemon up; `docker run` of a cached image takes 3 s.
- **Sizes** (2026-12-10). Given only requests, a machine asked for as 2
  cores, 4 GB and 20 GB booted with 32 vCPUs and 251 GB of disk: Daytona's
  cap, not the request. So the adapter sets each limit to its request.
  Daytona's CPU unit is a core of 2 vCPUs.
- **Interception** (2026-12-10). With any secret attached, Daytona's egress
  proxy intercepts all of a machine's HTTPS, not only the secret's hosts.
  Through it Chromium reached no site at all while curl worked, and TLS 1.2
  over TCP got through. Daytona's answer: the proxy refuses the Encrypted
  Client Hello extension Chromium puts in every TLS 1.3 handshake, and UDP
  443 is blocked on purpose. CPU is billed at the greater of the request and
  use, memory at the greater of the request and what is held (file cache
  included), disk on use. Containers in
  the machine do not trust the proxy's certificate. `git ls-remote` of a
  private GitHub repository worked with a stored `GH_TOKEN` and the image's
  credential helper.

Not measured: Claude Code and `git push` on stored tokens, snapshot sizes and
cost with Docker images, and rate limits over many machines. The browser
window's latency and cost are measured in Appendix U, on a local machine and
not through Daytona.

### U. The browser window

The page is a picture of a Chromium in the machine. Everything else a browser
gives a person is rebuilt around that picture, in the window
(`windows/BrowserView.tsx`) and the daemon (`gcd/browser.py`), over the
protocol in `apps/sandbox/image/PROTOCOL.md` (Browser WebSocket).

**What the person does**

| Input | How it reaches the page |
| --- | --- |
| Keys | Each key goes with its DOM `key`, `code` and `keyCode` and the text it types, so the viewer's keyboard layout decides what is typed (é, ß, AltGr characters), not a US table in the machine. Held keys repeat. On a Mac, Command is the page's Ctrl, and Command or Option with the arrows and Backspace become the Linux keys for the same move (`windows/keys.ts`). |
| Keys the window keeps | Ctrl+L, Alt+D and F6 go to the address; Ctrl+R and F5 reload; Alt+← and Alt+→ (Cmd+[ and Cmd+] on a Mac) go back and forward. Tab and Escape are the page's: Ctrl+L is the keyboard's way out of it. F11, F12, zoom and paste stay the viewer's browser's. |
| Text from no key | An input method's composition shows in the page's field as it is typed and commits there; dead keys, emoji pickers, dictation and on-screen keyboards arrive as text. The input surface is a transparent text field over the picture, which is what makes them work. |
| Clipboard | Ctrl+C and Ctrl+X ask the page for its selection and write it to the viewer's clipboard inside the same gesture; with nothing selected the key goes to the page (a terminal's interrupt). Paste sends the viewer's clipboard text. |
| Mouse | Moves are sent once a frame, the newest only; a drag goes on outside the picture and ends wherever the button comes up; double and triple clicks select a word and a line; the mouse's back and forward buttons work; the cursor is the one the element under it asks for. |
| Wheel | A trackpad's stream goes through as it comes. A mouse wheel's notch is eased over 120 ms, as a browser eases it, and the page ends where the notches add up to. Ctrl+wheel and pinch zoom the page. |
| Touch | A tap is a click, a drag scrolls and a flick keeps going and slows down, a long press is a right-click. |
| A right-click | The page's own menu where it has one; otherwise the window's: back, forward, reload, cut, copy and paste as they apply, and for a link, open it in a new window or copy its address. |
| A page's `alert`, `confirm`, `prompt`, and leaving a page with unsaved changes | Asked in the window, over the page, and answered there by any viewer. |
| A download | Saved to `~/Downloads` in the machine; the window says where. |
| A page's file field | The file comes from the viewer's computer: its own file dialog opens (at once where the browser allows it, from a button in the window otherwise), and the files chosen are sent over the window's socket and given to the field. Up to 200 MB at once. |

**What the person sees**

- The picture is drawn at the page's own size, never stretched: the page is
  as large as the window, and follows it when the window is resized, one size
  at a time (the next is sent when a frame of the last has been drawn).
- Frames are binary JPEGs, sent one at a time and always the newest, so a
  slow connection gets fewer frames and never old ones. Neither the daemon
  nor the proxy deflates them.
- The address typed shows at once and stays when the page cannot be reached;
  a bar crosses the top of the page while it loads, and Reload is Stop until
  it has.
- The window says when it goes out of sight (a tab behind another, a window
  scrolled or minimized away), and nothing is drawn for it until it is back.

**What it costs**, on the smallest machine (1 CPU, 2 GiB), measured locally
2026-12-09 with the base image in Docker (`--cpus 1 --memory 2g`) against the
daemon as it was before:

| At 1× | Before | Now |
| --- | --- | --- |
| A window open on a still page | 0.3 % of the CPU | 0.3 % |
| Scrolling | 99.9 %, 41 frames a second, 6.9 MB/s | 88.0 %, 29.5 frames a second, 3.7 MB/s |
| A page that animates, being used | 95.0 %, 60 frames a second | 86.4 %, 29.4 frames a second |
| The same, not touched for 5 s | 95.0 % | 36.8 %, 9.7 frames a second |
| The same, its window out of sight | 93.9 % | 3.4 % |
| A drawing canvas, its window out of sight | 100 % | 0.5 % |
| A viewer on a slow connection | 100.9 % | 55.4 % |
| A key to its echo on screen | median 20.0 ms | median 20.9 ms |
| A new window, to its first frame | 1.51 s | 1.3–1.4 s |
| Chromium and the daemon, one window | 627 MB | 448 MB |

| At 2× | Before | Now |
| --- | --- | --- |
| Scrolling | 12.9 frames a second, 5.4 MB/s, 419 kB a frame | 22.8 frames a second, 2.1 MB/s, 91 kB a frame |
| A key to its echo on screen | median 54.3 ms, 95th percentile 88.7 ms | median 51.6 ms, 95th percentile 61.7 ms |

How:

- Chromium copies every frame it draws while a screencast is on, sent or not.
  So it draws 30 a second on a machine under four CPUs, the screencast is off
  whenever no viewer can see the window, and a page nobody watches is
  minimized, which stops its drawing and not its scripts.
- A page that keeps changing while nobody touches its window is sampled, at
  most 10 times a second and at most a quarter of the time. Any input brings
  the screencast back.
- Above 1×, frames are captured at a quarter of the pixels while a wheel
  turns, and sharp again when it stops.
- Moves and wheel turns reach the page no oftener than frames leave it.
- A window with no client for 30 minutes is closed and its address kept;
  Chromium exits with the last window and starts with the next.

**An agent in the page**

The contract is `apps/sandbox/image/PROTOCOL.md` (Agents in the browser);
the address for agents outside the sandbox is Appendix J.

| Part | Where | What it does |
| --- | --- | --- |
| Playwright MCP | `gcd/mcp.py`, port 8931 | The daemon holds the port from boot. The server process (Node, about 110 MB) starts with the first request, is pointed at the CDP forwarder, so it can drive this browser and no other, and stops after 10 minutes with no client connected and nothing asked, and when Chromium exits. |
| The CDP forwarder | `gcd/cdp_forwarder.py`, port 9222 | The one way to Chromium, so the one place an agent's commands are seen: it starts Chromium for an agent working alone, puts the agent in the page a person is looking at, tells the daemon what the agent changes and where its mouse is, and refuses what a person's hold forbids. |
| The window | `windows/BrowserView.tsx`, `BrowserParts.tsx` | A bar over the page says "An agent is using this browser." with "Take control", or "You have control." with "Hand back"; the agent's pointer is drawn where it moves and clicks. |

- **Whose page it is** is the daemon's to say (`agent`: `driving`, `held`,
  `none`), not the window's. A window is the agent's for 60 seconds after the
  agent last changed its page. Until then the daemon drops what a person
  does there, and the window does not send it: the toolbar is disabled, a
  press on the page makes the bar stand out, and Tab from the page goes to
  "Take control". A page's own question (`alert`, `confirm`) can still be
  answered by the person.
- **Taking control** holds the whole browser. A tool that would change a
  page is answered at once with words for the agent: the user has control,
  reading still works, wait and say so. Reading tools (a snapshot, a
  screenshot, the console) go on working, so the agent can see what the
  person did. The same is refused one level down, at CDP, for an agent that
  does not come through MCP.
- **Control comes back** when the person hands it back, 30 seconds after
  their window is gone, and a minute after the last agent left.
- **An agent with no window** gets a Chromium of its own accord, and the
  first window a person opens is on the page the agent has.
- **It keeps nothing awake by itself.** An agent in the machine keeps the
  sandbox on as its run does (R4); an agent outside does with each call, as
  a person does with each key. An open, idle connection does not.

**Kept simple**

- A sandbox has one browser window, with tabs, and only the tab shown is
  drawn. A link that opens a tab becomes the last tab and is shown; Back on
  it, with no history, closes it and shows the page that opened it.
- The hold is one for the browser, not one a window, and it holds an agent
  that plays by the rules: a CDP client that changes a page from a script is
  not stopped (Playwright's clicks, keys and navigations are).
- An MCP client that stays connected keeps the server process for as long
  as it runs. The standard image registers the server for its coding
  agents as `browser` all the same: a client connecting starts only the
  server process (Node), and Chromium starts at the first tool that needs a
  page (`apps/sandbox/image/README.md`, Agents and the browser).
- An agent cannot resize the page or close the browser: both are the
  viewers'. A browser an agent started alone draws at 1×.
- The agents' address is of no use to a page in a browser: it sends no CORS
  headers, so a browser sends it no request that carries a token. An MCP
  client that runs in a web page cannot use it.
- A file dragged from the viewer's computer onto the page is not carried
  (a page's file field is), nor is middle-click paste.
- On a touch screen every tap gives the page the keyboard, so an on-screen
  keyboard rises also where the page has no field.
- The pixel ratio is the first window's, until Chromium exits.
- An older machine's daemon speaks the protocol as it was: the window reads
  its JSON frames and leaves out what that daemon has no message for.


### V. Coding agents

The design is `SANDBOX_CODING_AGENTS_TDD.md`; the command line and JSON it
consumes are `gc-agent`'s (`apps/sandbox/image/`). What the backend holds:

- `sandbox/coding_agents.py`: the `gc-agent` command lines (every argument
  `shlex`-quoted, the message one argument after `--`), the call that waits
  in steps of 25 seconds as `gc-run wait` does, and how each answer reads to
  an agent: the turn result (`did` as one line, `reply` cut at 4096
  characters with `reply_cut` naming `read_session(session, turn=N)`), the
  session list, and `read_session`'s five shapes, each within a fixed share
  of the 8000 characters an agent's call returns whole and with `reads_on`
  naming the exact call that reads on. Session text is fenced
  (`sandbox/text.py`) under the result's `note` that it is data.
- `sandbox/strategies/coding_agents.py`: the six strategies on `Sandbox`.
  Each starts a stopped sandbox with `Start`, then carries on from the
  sandbox the start saved, so its own run is not retried and no message is
  sent twice; a `gone` one is `Conflict`.
- `runs.parse_status` reads `agents.working` from `gc-run status`; above
  zero, `MachineStatus.held` is true, as for a held run, with no limit.
- The `fake` provider answers `gc-agent` as the image does in simulated mode,
  from a daemon kept in the project file (`FakeCloud.install_agents`,
  `no_agents_command`, `sign_in_agent`, `agent_step`, `finish_turn`,
  `fail_turn`, `needs_input`, `approve`, `send_from`, `session_from`,
  `stop_turn_from_window`, `coding_sessions`). With `container` set it
  passes `gc-agent` to the container unchanged.

**Spec scenarios** (`sandbox/specs/test_coding_agents.py`, C1–C10), against
the `fake` provider's daemon, among them: "An agent hands a task to Claude
Code, gets its answer, and reads one failed step" (C3); "A person continues a
session an agent started, and the agent learns of it" (C1); "A session is
refused when its owner has stored no secret for the coding agent" (C6); "A
sandbox stays on while a coding agent works" (C5); "A viewer cannot list a
sandbox's sessions or open its Agents window" (C8).

Delegation, which this replaces, is removed: the `Delegation` entity, the
harness adapters, `Observe`'s reading of a turn's log and its spec scenarios.

The same round added, for images and sizes and for deletes, "A creator picks a
larger size, and its machine is made exactly that size" (R2) and "A sandbox
deleted while it is stopping stays deleted, and costs nothing after the next
pass" (R7). R1's first scenario is now "A member sees the images and sizes
the deployment offers".
