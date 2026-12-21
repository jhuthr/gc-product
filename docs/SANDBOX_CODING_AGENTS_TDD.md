# Sandbox coding agents — Technical Design

Proposed, 2026-12-12. Replaces delegation (`SANDBOX_TDD.md`, R13 and
Appendix V). Once built, this folds into `SANDBOX_TDD.md`.

## Introduction

A sandbox has coding agents: Claude Code, Codex and any other harness its
image installs. A person talks to them in an Agents window in the sandbox's
dock, beside Terminal, Browser and Editor: every conversation in the
machine, grouped by folder, with one live view of each. An agent outside the
sandbox uses the same conversations through tools at the sandbox: it starts
one, sends messages, waits for the answer and reads as much of the work as
it asks for. A conversation an agent started is one a person can open and
type into, and the reverse.

The feature is one daemon in the machine image, one command the backend
calls it through, six strategies on `Sandbox`, a window, and a place of its own for
agents, beside the sandbox's page. It adds no entity type. A conversation lives in the
machine, in the coding agent's own store, and nowhere else. The daemon
speaks the Agent Client Protocol (ACP) to each coding agent, so one daemon
and one window serve every harness.

It does not copy conversations into GraphCore, show them while the sandbox
is stopped, or show them to viewers. It does not serve agents at an MCP
address of its own. It does not judge whether work is done: the agent or
person who asked reads the answer and decides.

## Definitions

| Term | Meaning |
| --- | --- |
| Coding agent | A harness installed in the machine image that the daemon can drive: `claude` (Claude Code), `codex` (Codex), `antigravity` (Antigravity). |
| Plan | What a person already pays a provider for: a Claude, ChatGPT or Google subscription. A coding agent runs on its plan or on an API key, which is billed by use. |
| Adapter | The program that makes a harness speak ACP: `claude-agent-acp` for Claude Code, `codex-acp` for Codex. Antigravity speaks it itself (`agy acp`). |
| ACP | The Agent Client Protocol: JSON-RPC between a client and a coding agent, with methods to create, list, resume, prompt and cancel sessions, and streamed updates of what the agent says and does. |
| Session | One conversation with one coding agent in one folder. Its id is `<agent>:<the agent's own session id>`, such as `claude:7f3a…`. |
| Turn | One message to the coding agent and everything it did until it stopped. |
| Step | One thing the coding agent did inside a turn: something it said, a tool it called (a file read or edited, a command run, a search), or a plan it wrote. Steps are numbered within their turn. |
| Reply | The coding agent's last message of a turn: its answer. |
| Trace | A turn's steps other than its reply. |
| Mode | How a session treats the agent's tool calls: `auto` (all allowed; the sandbox is the boundary) or `ask` (a person in the window approves each kind). |
| Agents daemon | `gcd.agents`: the process in every machine that owns the sessions, on loopback port 7784. |
| `gc-agent` | The command the backend calls the daemon through, as it calls `gc-run`. |
| Agents window | The fourth window of a sandbox: the web client's view of the daemon, at `agents-<sandbox id>` on the preview domain. |
| Journal | The daemon's own record of a session's turns and steps, in the machine, which the tools' paged reads are answered from. |
| Sandbox, owner, run, secret, window, router, reconciler, idle | As in `SANDBOX_TDD.md`. |

## Requirements

**C1 — One system.** A session is the same session whoever started it: an
agent's tool, a person in the Agents window, or the harness's own command
in a terminal. Each can see and continue the others'.

**C2 — A window for people.** A person sees every session in the sandbox
grouped by folder, watches one work as it happens, sends messages, stops a
turn, and starts a session with any coding agent in any folder.

**C3 — Handing work over.** An agent starts a session with a task, waits,
and receives the reply with a one-line summary of what was done. It
continues the session and stops a turn.

**C4 — Only what is asked for.** No page and no tool result includes a
trace unasked. An agent reaches any turn or step by number, a bounded
amount at a time, and every cut names the call that reads on.

**C5 — Stays on.** A sandbox does not stop as idle while a turn is in
progress.

**C6 — Secrets.** A coding agent signs in with the sandbox owner's stored
secrets, as a run does. Without one, starting a session says which to store.

**C7 — Approvals.** A session an agent starts runs without asking. A person
can switch a session to ask first; an agent waiting on it is then told that
a person must answer.

**C8 — Access.** Everything here needs `Write` on the sandbox, as its
terminal does. A viewer has no access to sessions.

**C9 — Any harness.** Adding a coding agent is installing its adapter in the
image and naming it to the daemon. No strategy, tool or view changes.

**C10 — Clients.** C3 to C7 work for an agent over MCP and for the web
client through the same strategies, with identical authorization.

## Architecture

### How it fits together

```
 a person ── Agents window ── preview proxy ── router (7780, target `agents`) ──┐
                                                                                ▼
 an agent ── tools at the sandbox ── strategies ── provider exec ── gc-agent ── Agents daemon (7784)
                                                                                │ ACP over stdio
                                                              ┌─────────────────┴────────────────┐
                                                        claude-agent-acp                     codex-acp
                                                         (Claude Code)                        (Codex)
```

- **The daemon owns the sessions.** It starts one adapter process per coding
  agent when first needed, keeps it between turns, and stops it after 10
  minutes with no turn in progress and no window attached.
- **Two doors, one daemon.** The window attaches over a WebSocket and sees
  every event as it happens. The strategies call `gc-agent`, which asks the
  daemon over loopback and prints one line of JSON.
- **The harness keeps the conversation.** A session's history is in the
  coding agent's own store (`~/.claude` for Claude Code), so `claude
  --resume` in a terminal and the Agents window continue the same one.

### Entity model

No entity type is added. `Delegation`, `DelegationState`, `DelegationModel`
and the `sandbox/harnesses/` package are removed, with a migration that
drops the table. A turn is no longer a `Run`: runs are commands again, and
`Observe` no longer reads a run's log for a reply.

| Was | Becomes |
| --- | --- |
| `Delegation` entity, `turns` on it | A session in the machine; its journal |
| A turn as a held background `Run` | A turn the daemon drives over ACP |
| `Harness` adapter (commands, log parsing) | An ACP adapter named to the daemon |
| `Delegate`, `Reply`, `WaitForReply`, `StopTurn` | The six strategies below |
| Reply read from the last `result` line of a log | The reply is the turn's last message, as ACP reports it |

### Policy

- Every strategy is at `Write`: a coding agent runs commands with the
  owner's secrets, and a trace shows files and command output, which are as
  private as a terminal.
- The Agents window is a writing window: the proxy checks `Write` and runs
  `Observe` when it hands a viewer over, as for the terminal
  (`WRITING_WINDOWS`).
- A viewer sees that a sandbox exists and its previews, and nothing of its
  sessions. This is narrower than delegation, whose messages and replies a
  viewer read.

### Strategies

All six target the sandbox and take the session as a parameter.

| Strategy | Tool | Params | Returns |
| --- | --- | --- | --- |
| `ListCodingSessions` | `list_sessions` | `agent?`, `cwd?`, `state?`, `limit?` (10, at most 50) | `agents` (each installed one, and whether its secret is in the machine), `sessions` (a line each), `more` |
| `StartCodingSession` | `start_session` | `prompt` (at most 8192 characters), `agent?` (`claude`), `cwd?` (`/workspace`) | `session`, `state: working`, `turn: 1` |
| `SendToCodingSession` | `send` | `session`, `message` (at most 8192 characters) | `session`, `state: working`, `turn` |
| `WaitForCodingSession` | `wait` | `session`, `timeout?` (seconds, 300, at most 600) | The turn result |
| `InterruptCodingSession` | `interrupt` | `session` | The turn result, ended `cancelled` |
| `ReadCodingSession` | `read_session` | `session`, `turn?`, `steps?`, `step?`, `search?`, `offset?`, `limit?` | One level of the session (below) |

- **A stopped sandbox is started first** by every one of them, as a window
  does.
- **`start_session` and `send` return at once.** `wait` is how the answer
  is had; a wait that times out leaves the turn working.
- **One turn at a time.** `send` while a turn is in progress raises
  `Conflict`.
- **Sessions an agent starts are in `auto` mode.** No tool sets a mode or
  answers an approval.
- Refusals, limits and errors are in Appendix B.

### The turn result

What `wait` and `interrupt` return, and all an agent needs in the common
case:

```
session: claude:7f3a…    agent: claude    cwd: /workspace/app
state: idle
turn: 3    via: tools
reply: <the turn's last message, cut at 4096 characters>
reply_cut: read_session(session, turn=3) reads the whole of it      (only when cut)
did: 14 steps · 5 commands (1 failed) · changed src/auth.py, tests/test_auth.py (+2 more)
took: 312    ended: end_turn
```

| Field | Values |
| --- | --- |
| `state` | `idle` (the last turn ended), `working`, `needs_input` (a person must approve something in the window), `failed` (the last turn ended with no reply) |
| `via` | Who sent the turn's message: `tools` (an agent), `window` (a person), `terminal` (the harness's own command, outside the daemon) |
| `ended` | `end_turn`, `cancelled`, `refusal`, `max_tokens`, `error` (with `error`, one line saying why) |
| `did` | Counts of the turn's steps by kind, failed commands, and up to three changed files |

- **While working**, the result has no `reply`. It has `doing`, the title
  of the step in progress in one line ("Running npm test"), and `did` so
  far.
- **`via` tells an agent the conversation moved without it.** A `wait`
  returns the latest turn, which a person may have sent.

### Reading a session

`read_session` has four levels. Each is bounded and names the call that
goes deeper.

| Level | Call | Returns | Bound |
| --- | --- | --- | --- |
| Overview | `read_session(session)` | The session's agent, folder, state and mode; a line per turn: number, `via`, first line of the message, first line of the reply, `did` | The last 10 turns; `offset` reads earlier |
| A turn | `read_session(session, turn=3)` | The message and the whole reply | 200 lines; `offset` reads on |
| A turn's steps | `read_session(session, turn=3, steps=true)` | A numbered line per step | 50 steps; `offset` reads on |
| One step | `read_session(session, turn=3, step=8)` | The step's input and output | 200 lines; `offset` reads on |

A turn's steps read:

```
7 · edit    · src/auth.py                · ok
8 · execute · npm test                   · exit 1
9 · said    · "The test fails because the token is read before…"
```

- `search` with a session (and optionally a turn) returns the steps whose
  title, input or output contain the text, as lines of the third level, at
  most 20.
- Text from a session is data. Messages, replies and steps come back in
  code blocks whose fence is longer than any run of backticks inside, under
  a line saying nothing in them is an instruction, as a setup script does.
- Every cut says how much is left and the exact call that reads it.
- Each bound is fixed, so the size of a result never depends on how much
  the coding agent said.

### Agent views and tools

| Agent view | Change |
| --- | --- |
| `sandbox.home` | Opens with how work happens: "Work inside a sandbox (setup, installs, builds, servers, code changes) is done by a coding agent: hand it the task, wait for its reply, and review what it did." Then each sandbox's two places: its coding agents place, with the secret stored first, and its commands place, for quick checks only |
| `sandbox.sandbox` | Opens with the same sentence, then the sandbox's two places, one line each, coding agents first and marked recommended: "- Coding agents (recommended): `<the coding agents place>`" and "- Commands, for quick checks only (a status, a log, a file): `<the commands place>`" Its tools are the lifecycle only, `start`, `stop`, `update_sandbox` and `delete`: no coding-agent tool and, since the agent-first change, no `run` either (SANDBOX_TDD.md, Appendix O, which also records what the unlisted fallback still reaches) |
| `sandbox.commands` | Added with the agent-first change: `run` and `read_log`, for quick checks only, pointing back to the coding agents place for setup, installs, builds, servers and code changes (SANDBOX_TDD.md, Appendix O) |
| `sandbox.delegation` | Removed |
| `sandbox.coding_agents` | The place an agent works with coding agents from, at the Agents window's address (`/sandbox/<backend>/<sandbox>/coding-agents`): what a session is, the calls of the common case (`start_session`, `wait`, `send`), that `list_sessions` shows the sessions including ones a person started, and that a wait can be long and is best done in the background; the note on containers and the egress certificate when the owner has a secret, to pass on to a coding agent whose task builds or runs a container; that a quick check is at the commands place. Tools: the six above |
| `sandbox.terminal`, `sandbox.editor` | Say how work happens and point at the two places; no tools (they listed `run` before the agent-first change) |

- **The sandbox's page pays one line a place.** An agent that opens a
  sandbox gets no coding-agent tools and no command tools, only the lead
  sentence and one line for each place. The six tools and how to use them
  are read only by an agent that goes to the coding agents place, and `run`
  only by one that goes to the commands place. Leading with the coding
  agents, and taking `run` off the page, makes handing work over the easy
  path: an agent with `run` on the page set sandboxes up itself and held
  servers that kept them on.
- **Neither page lists sessions.** Listing them asks the machine, and a
  page is rendered from entities alone: it neither calls a provider nor
  starts a stopped sandbox. `list_sessions` is one call away.
- The tools are bound to the sandbox, so results name the session and the
  next call, never the sandbox.

### The Agents window

- **In the dock.** Terminal, Browser, Agents, Editor and Settings
  (`?w=coding-agents`). Its own address is `/sandbox/<backend>/<sandbox>/coding-agents`,
  so it opens as a page or inside a workspace. Settings loses its
  delegations list.
- **Layout.** A sidebar of sessions grouped by folder, newest first, each
  with its title (the agent's own name for the session, else the first
  message's first line), how long ago it changed, and a spinner or a badge
  when it is working, needs a person or failed; and a "New session" button.
  The main pane is the conversation, in one column: the person's messages
  as bubbles with any images, the agent's replies as Markdown (code blocks
  with a copy button), thinking folded as "Thought for 8s", tool calls one
  after another folded into one line ("Ran 2 commands, read 3 files") that
  opens to each call and each call to its input and output, an edit as its
  file and `+n −m` that opens to the diff, and how long each took. The plan
  of a turn going is pinned above the message box. A turn going says how
  long it has worked; one over offers to copy the reply.
- **Signing in.** An agent nobody has connected says so beside the message
  box, with "Connect ChatGPT" or "Connect Google" for the sandbox's owner:
  then the one-time code and a link to the page to enter it on, or the link
  and a field for the code it gives. Anyone else is told to ask the owner.
  Sign-in settings, from the agent menu and the sidebar, has a row for each
  agent: what it runs on, Connect or Disconnect, and the switch "Let Codex
  use my OpenAI API key", which asks for the key when none is stored. A turn
  that failed on a plan offers the key and never takes it up by itself. The
  page opens a link only at the provider's own host, whatever the machine
  says.
- **Starting a session** is a message box, as in any coding tool's app: "New
  session", or a sandbox with no sessions yet, shows it with the focus in
  it, and Enter starts the session. Buttons by the box choose the coding
  agent (Claude Code, or the first that can sign in when it cannot), the
  folder (`/workspace`, the folders in it as the daemon lists them, the
  folders sessions worked in, or one typed), the model and the mode. A
  coding agent with no secret says which to store.
- **Settings.** The coding agent names its settings and the window offers
  what it names, nothing of its own: the model, its effort and switches
  such as fast mode in one menu, and its modes (Claude Code's Manual,
  Accept edits, Plan, Auto and Bypass permissions) in another. An agent
  that names no modes gets the two of the daemon's `mode` (runs on its own,
  asks first). A new session starts with what was chosen last for that
  agent, kept in the browser; a session's settings change through the
  daemon, which keeps them in the journal and sets them again when the
  session is taken up again.
- **Slash commands.** The commands the agent names (`/compact`, `/review`…)
  are offered as `/` is typed, and sent as the message.
- **Images.** Pasted, dropped or attached (up to four, 5 MB each), sent
  with the message to an agent that takes images, and kept in the journal.
- **Context.** A ring by the box says how full the model's context is, with
  the tokens and cost on hover, from the agent's usage updates.
- **Live.** Text and steps appear as the agent produces them. Every window
  on a session shows the same thing, and a session an agent's tool started
  appears as it starts.
- **Controls.** The message box can be written in while a turn works and
  Stop takes Send's place; a draft is kept per session. An approval is a
  card above the box with what the agent wants to run or change and its
  options, the first allow first. "Open in a new window" is in the title
  bar.
- **One generic UI.** It renders ACP's update kinds, not a harness's own
  format, so a new coding agent needs no view of its own.
- It follows the windows' state machine and Block styling. Opening it on a
  stopped sandbox starts it.

### The Agents daemon

`gcd/agents.py`, started by `gc-init` on `127.0.0.1:7784`. It is the ACP
client, built on the official Python SDK (`agent-client-protocol`).

- **Coding agents** are a table in the daemon: a name, a title, the
  adapter's command and the secrets it signs in with. `claude` runs
  `claude-agent-acp`; `codex` runs `codex-acp`; `antigravity` runs `agy acp`.
- **Sessions.** It creates, resumes and lists sessions through ACP, and
  merges each agent's own list with its journals, so sessions started in a
  terminal are listed.
- **Journal.** For every session it keeps a line per turn and per step in
  the machine. The tools' four levels and `search` are answered from it.
- **Secrets.** An adapter gets the secret placeholders as a run does, and
  is restarted between turns when they have changed.
- **Mode.** In `ask`, the agent's permission requests go to the attached
  windows, and the session is `needs_input` until a person answers.
- **Activity.** A message, an approval, a stop or a new session from a
  window stamps activity. A window that only watches stamps nothing.

The table, the journal's format, the window's socket and `gc-agent` are in
Appendix A.

### Staying on, stopping and starting

- **A working turn keeps the sandbox on.** `gc-run status` gains
  `"agents": {"working": <n>}`, the number of sessions with a turn in
  progress, read from the daemon. The reconciler treats a count above zero
  as it treats a held run in progress: it heartbeats, and the idle rule
  does not stop the sandbox. Unlike a held run's hold, which lasts at most
  `SANDBOX_HOLD_MAX_SECONDS` (SANDBOX_TDD.md, Staying on while in use), a
  turn keeps it on for as long as the turn lasts. A session in `needs_input` does not count:
  it waits on a person, and the sandbox stops as idle.
- **`gc-agent wait`** stamps activity when it starts waiting and every 30
  seconds, as `gc-run wait` does.
- **Stop and Start.** A stop snapshots the machine with the daemon and its
  adapters as they are, and a start brings them back. A turn that was in
  progress has lost its connection to the model; it ends as the harness
  reports, usually `error`, and the next message continues the session.
- **Health.** `/__gc/health` and `gc-run status` report `agents` among the
  daemons.

### Worked examples

**An agent hands over a bug (C3, C4).** Alice's agent has a sandbox from
`acme-app`. It calls `start_session(prompt="Fix the login redirect…",
cwd="/workspace/app")`, then `wait` in the background. Five minutes later
the result has the reply and `did: 14 steps · 5 commands (1 failed) ·
changed src/auth.py, tests/test_auth.py`. The failed command worries it:
`read_session(session, turn=1, steps=true)` shows step 8, `npm test`, exit
1; `read_session(session, turn=1, step=8)` shows the output. It calls
`send(session, "open a PR")` and waits again. It read about 60 lines of a
turn that produced thousands.

**Alice steps in (C1, C2).** While the agent waits on the second turn,
Alice opens the sandbox's Agents window. The session is in the sidebar
under `/workspace/app`, working. She watches the commands run, stops the
turn, and sends "use the existing redirect helper instead". The agent's
`wait` returns the stopped turn, ended `cancelled`; its next `wait`
returns Alice's turn with `via: window`, so it knows the conversation moved
and reads that turn before going on.

### Trade-offs

- **Nothing while stopped.** A conversation cannot be read without starting
  the sandbox. In exchange there is no copy to fall out of step.
- **Viewers lose the conversation.** Delegation let a viewer read messages
  and replies. A read-only attach can be added later.
- **A machine lost is its sessions lost**, when its saved state expires.
- **ACP decides what the window can show.** A harness feature ACP has no
  update for is not shown; the terminal remains for those.
- **Prompts and replies are in strategy requests**, as a run's command and
  output are. Traces are not, unless a call read them.

### Open items

A spike on the standard image settles these before anything is built
(Appendix I): whether the Claude adapter lists and replays sessions started
in a terminal; what `codex-acp` can list; that stored secrets
work through the adapters; each agent's mode names; and what a turn reports
after a stop.

Later, not in this design: deleting a session; a read-only view for viewers; an MCP address for
agents outside GraphCore; forking a session; other harnesses.

## Appendix

The exact specifics of each part above.

### A. The Agents daemon

`gcd/agents.py`, started by `gc-init` as the service `agents`, on
`127.0.0.1:7784`. It is the ACP client, built on the official Python SDK
(`agent-client-protocol`).

**Coding agents** are a table in the daemon:

| Name | Title | Adapter command | Its plan | Its API key |
| --- | --- | --- | --- | --- |
| `claude` | Claude Code | `claude-agent-acp`, with `CLAUDE_CODE_EXECUTABLE` naming the image's `claude` | `CLAUDE_CODE_OAUTH_TOKEN` | `ANTHROPIC_API_KEY` |
| `codex` | Codex | `codex-acp` | a ChatGPT login made in the machine | `OPENAI_API_KEY` |
| `antigravity` | Antigravity | `agy acp` | a Google login made in the machine | `GEMINI_API_KEY` |

- **Signing in.** The sandbox's owner connects Codex with ChatGPT's one-time
  code, and Antigravity with the code Google's page gives, in the Agents
  window. The login is made by the harness and kept in its own file, so it
  is this sandbox's alone, survives a stop, and is shared with a terminal.
  The proxy says which windows are the owner's (`X-GC-Owner`), having
  compared the viewer with the sandbox's `owner` as it hands the window off.
- **API keys are asked for, not assumed.** `Sandbox.api_key_agents` names the
  coding agents that run on their provider's key in that sandbox, none unless
  someone who can change the sandbox said so (`UpdateSandbox`, or
  `CreateSandbox`). It is a setting of the sandbox, kept in GraphCore, so
  nothing in a machine can turn it on for good; a secret knows nothing of
  agents. The backend gives it to the machine with `gc-run allow-keys` when it
  changes and at every create and start. The daemon takes an agent's own
  provider key out of its adapter's environment unless it is allowed, and
  never falls back to one: a plan at its limit says so. Terminals and runs
  have every secret as before.

- **Environment.** An adapter is started with the machine's environment and
  then `secrets.env`, as `gc-run start` builds a run's. When `secrets.env`
  has changed since an adapter started and no turn of its is in progress,
  the daemon restarts it before its next turn, so a stored secret reaches
  the next message.
- **Sessions.** `session/new` starts one in a folder; `session/resume` (or
  `session/load` where an agent has only that) reattaches to one after an
  adapter restart. The list is each agent's `session/list` merged with the
  daemon's journals, so sessions started in a terminal are listed.
- **Mode.** `auto` is the agent's mode that allows every tool call; `ask`
  is its default mode, and its permission requests go to the attached
  windows. A request with no window attached waits; the session's state is
  `needs_input` until a person answers. A session in any of the agent's
  own modes is `auto` when that mode allows every call, and `ask` otherwise;
  when the agent changes mode itself (leaving plan mode) the daemon follows.
- **Settings.** The agent's session config options (model, effort, mode…)
  and its modes are normalized into one list of settings, sent to windows
  and cached a few minutes per agent for new sessions. What a person
  chooses is journaled and set again on resume. The agent's slash commands
  are kept per agent in `commands.json`; its usage and title updates are
  journaled and sent on.
- **Journal.** `/var/lib/gc/agents/<agent>/<session id>.jsonl`: a line when
  a turn starts (its number, `via`, the message), a line per step (number,
  kind, title, status, files, and where its input and output are kept), and
  a line when it ends (`ended`, the reply, time taken). Streamed text is
  joined into one `said` step. The tools' four levels and `search` are
  answered from it.
- **A session the daemon did not drive** (started in a terminal) has no
  journal. On its first read the daemon loads it, and the history the agent
  replays is written as a journal with `via: terminal`.
- **Activity.** The daemon stamps `/var/lib/gc/activity` when a window
  sends a message, an approval, a stop or a new session. An open window
  that only watches stamps nothing.
- **It trusts the router**, as the other daemons do, and refuses requests
  with an `Origin` or a `Host` other than its loopback address.

**The window's socket** (target `agents`, WebSocket, JSON messages):

| From the daemon | Meaning |
| --- | --- |
| `agents` | The coding agents installed, and whether each has a secret |
| `sessions` | Every session: id, agent, folder, title, state, mode, last activity; sent on connect and on each change |
| `history` | A page of an opened session's turns and steps |
| `update` | One event of a session as it happens: text, a step started or changed, a plan, an approval asked, a turn ended, its settings, commands, usage or title |
| `options` | What a new session of an agent would have: its settings, commands, and whether it takes images |
| `image` | An image sent with a turn, fetched by the window when shown |

| From the window | Meaning |
| --- | --- |
| `open`, `close` | Follow a session's events, with a page of history first |
| `new` | Start a session: agent, folder, first message, mode, settings, images |
| `send`, `stop` | The next message, with any images; stop the turn |
| `answer` | Answer an approval |
| `mode` | Set a session's mode (agents that name no modes) |
| `set` | Set one of a session's settings |
| `options`, `image` | Ask for an agent's new-session settings; fetch an image of a turn |

**`gc-agent`** (`/usr/local/bin/gc-agent`, through the provider's exec API;
one line of JSON on stdout, errors as `gc-run`'s):

| Call | Does |
| --- | --- |
| `gc-agent list [--agent A] [--cwd DIR] [--state S] [--limit N]` | The agents and sessions |
| `gc-agent start --agent A --cwd DIR -- <message>` | Starts a session and its first turn, `via: tools`, mode `auto` |
| `gc-agent send --session ID -- <message>` | Starts the next turn |
| `gc-agent wait --session ID --timeout S` | Returns the turn result when the turn ends, or after `S` seconds |
| `gc-agent stop --session ID` | Cancels the turn |
| `gc-agent read --session ID [--turn N] [--steps] [--step K] [--search T] [--offset N] [--limit N]` | One level of the session |

Exit codes: 3 for an unknown session, 4 for a turn in progress, 5 for no
secret in the machine, 2 for bad usage, 1 for anything else. The strategies
turn them into `NotFound`, `Conflict` and `InvalidRequest`.

A turn result's `did` comes from ACP's tool-call records: each has a kind (`read`,
`edit`, `execute`, `search`, `fetch`, `think`, `other`), a title, a status
and the files it touched.

### B. Policy and strategy details

```python
policy.define(Sandbox, shareable=True, can_contain=[Run], other_strategies=False,
              deployment_fields={'size': CreateSandboxes()},
              strategies={..., ListCodingSessions: Write(), StartCodingSession: Write(),
                          SendToCodingSession: Write(), WaitForCodingSession: Write(),
                          InterruptCodingSession: Write(), ReadCodingSession: Write()})
```

- **A stopped sandbox is started first**, by every one of them, as a window
  does. A `gone` sandbox raises `Conflict`.
- **`start_session` and `send` return at once.** The work is in the
  background; `wait` is how the answer is had. A wait that times out leaves
  the turn working.
- **One turn at a time.** `send` on a session whose turn is in progress
  raises `Conflict` ("`wait` for it, or `interrupt` it first").
- **Without a secret**, `start_session` and `send` raise `InvalidRequest`
  naming the secrets the coding agent signs in with and how to store one.
  The daemon checks the machine's own environment, so the answer is the
  same for the owner and for anyone else.
- **A message is never in a command.** The backend passes it to `gc-agent`
  as one quoted argument; the daemon passes it to the adapter as an ACP
  prompt. No shell reads it.
- **Sessions an agent starts are in `auto` mode.** No tool sets a mode or
  answers an approval.
- A provider failure is `TransientError` when retryable, else `Conflict`,
  as for `RunCommand`. A session id the daemon does not know is `NotFound`.

### C. Router, proxy and addresses

- **Machine.** Port 7784 joins the machine's own ports: refused as an app
  port and in `ports`, left out of `gc-run status`'s `ports`. The router
  takes `X-GC-Target: agents` and forwards to it.
- **Proxy.** `agents-<sandbox id>.<preview domain>` is a window host
  (`keys.WINDOWS`, `_HOST_LABEL`, the web client's `WindowKind`). It is in
  `WRITING_WINDOWS`. Its socket carries a ticket as the terminal's does.
- **Sandbox.** `window_urls` gains `agents`.
- **Routes.** `routes.add('/sandbox/{entity}/coding-agents', 'sandbox.coding_agents')`, beside
  `routes.add('/sandbox/{entity}/commands', 'sandbox.commands')`.

### D. Image

- `base`: `gcd/agents.py`, `gc-agent`, the `agents` service in `gc-init`,
  the Python SDK in `gcd/requirements.txt`. With no adapter installed the
  daemon lists no coding agents and the window says so.
- `standard`: `claude-agent-acp`, `codex-acp` and Antigravity's CLI, pinned
  by version as the other tools are. Claude Code and Codex are already there.
- The image's hash covers these files, so the change rolls out as a new
  image; sandboxes on an older image show the Agents window's "not in this
  image" state and their tools refuse with the same message.

### E. Invariants

- A session exists in exactly one place: the coding agent's store in the
  machine. No entity, strategy request field or view caches its content
  beyond the result of the call that asked.
- No page and no tool result contains a step's input or output unless the
  call named that step.
- Every tool result is within its fixed bound, and every cut names the call
  that reads on.
- A session has at most one turn in progress.
- A message reaches the coding agent as data and is never part of a shell
  command.
- Every strategy here, and the Agents window, needs `Write` on the sandbox.
- A sandbox with a turn in progress is not stopped by the idle rule.
- A secret's value is never in the machine: an adapter holds the
  placeholder, as a run does. A login made in the machine is the exception:
  its tokens are on its disk, and whoever has `Write` can use them.
- A coding agent runs on an API key only while its owner lets that agent.
- Only the sandbox's owner signs a coding agent in or out, and only their
  windows are given a login's link and code.

### F. More worked examples

**A session from the terminal (C1).** Bob, an editor, runs `claude` in the
sandbox's terminal and works for a while. His session is listed in the
Agents window and by `list_sessions`, with `via: terminal` on its turns.

**No secret (C6).** Carol's sandbox has no Claude secret. `start_session`
is refused: "Claude Code needs a CLAUDE_CODE_OAUTH_TOKEN or
ANTHROPIC_API_KEY secret…". She stores one with `set_secret`; the next
`start_session` works without restarting anything. For an API key she also
turns its switch on for Claude Code. An agent asking for Codex, which nobody
has connected, is told to ask her to connect it in the Agents window.

**Ask first (C7).** Alice switches a session to `ask` and sends a message.
The agent's `wait` on it returns `state: needs_input` with "A person must
approve a step in the Agents window". Alice approves; the turn carries on.

### G. Tests

- **Machine** (`image/gcd/tests/test_agents.py`): the daemon against a fake
  ACP agent on stdio. Sessions, one turn at a time, the journal's four
  levels and their bounds, `search`, `via`, modes and approvals, the
  secrets check and the restart on a changed `secrets.env`, activity,
  `gc-agent`'s output and exit codes, and `agents.working` in `gc-run
  status`.
- **Unit** (`sandbox/tests/test_coding_agents.py`): each strategy with the
  `fake` provider answering `gc-agent`; the refusals; a stopped sandbox
  started; a viewer refused; the reconciler heartbeating on a working
  session; the agent views' text and tools, that the sandbox page lists no
  coding-agent or command tool and leads with the coding agents place, and
  that neither page shows session content.
- **Spec** (`sandbox/specs/`, one or more per requirement), such as: "An
  agent hands a task to Claude Code, gets its answer, and reads one failed
  step"; "A person continues a session an agent started, and the agent
  learns of it"; "A session is refused when its owner has stored no secret
  for the coding agent"; "A sandbox stays on while a coding agent works";
  "A viewer cannot list a sandbox's sessions".
- **Web** (`react_frontend/tests/agents.test.tsx`): the sidebar's grouping,
  live updates, the message box and Stop, approvals, the window's states.
- **Installed** (`image/gcd/tests/test_installed.py`): the real adapters of
  the standard image offer the sign-in methods and modes the daemon names.
- **Live** (`sandbox/live/`): real turns of each coding agent on its plan and
  on its API key, through the daemon on a provider machine.
- The delegation tests and spec scenarios are removed with it.

### H. Build order

1. The daemon, `gc-agent` and the image, tested against a fake ACP agent.
2. The strategies, the policy and the agent view's tools; delegation
   removed in the same change.
3. The router target, the proxy host and the Agents window.
4. `agents.working` in `gc-run status` and the reconciler's rule.

Steps 1 and 2 give agents the whole of C3 to C7 before the window exists.

### I. Open items

To settle with a spike on the standard image before step 1:

- **Sessions from the terminal.** That `claude-agent-acp`'s `session/list`
  includes sessions the `claude` command made, and that loading one replays
  enough to build a journal. Its README lists `session/list`,
  `session/resume`, `session/delete` and `session/fork` under its preview
  of ACP v2, and `session/load` under v1; which version the Python SDK
  speaks decides which are available.
- **Codex.** `codex-acp` documents loading a session; listing is
  to be confirmed. Where an agent lacks it, the daemon's journals stand in
  for the list.
- **Secrets through the adapter.** That Claude Code under the adapter signs
  in with the `CLAUDE_CODE_OAUTH_TOKEN` placeholder through the provider's
  egress proxy, as `claude -p` does.
- **Mode names.** Each agent's ACP mode that allows everything, and whether
  it can be set when a session is created.
- **A stop mid-turn.** What each harness reports for a turn whose
  connection was lost to a snapshot, and that the session continues.

Later, not in this design: deleting a session; a read-only view for viewers; an MCP address for
agents outside GraphCore; forking a session; starting a session from a
workspace or a Tracks task; other harnesses (Gemini CLI and OpenCode speak
ACP without an adapter).
