# Sandboxes — Product Scope

Draft, 2026-11-24; brought up to date with what was built, 2026-11-30.
Technical design: `SANDBOX_TDD.md`.

## 1. Domain language

| Term | Meaning |
|---|---|
| Sandbox | A private Linux machine, with Docker, where coding work happens. It lasts until someone deletes it. |
| Owner | The user a sandbox belongs to. Its logins and settings are the owner's. |
| Provider | A hosted service that runs the machines (Daytona first). |
| Template | What a new sandbox starts from: its provider, the operating system, Docker, the coding agent harnesses and common tools. |
| Secret | A credential a user stores once at a provider, such as a Claude or GitHub token, with the hosts it is for. Their sandboxes there use it without holding it: a sandbox sees a placeholder, and the provider puts the real value into requests to those hosts. |
| Running | The sandbox is on and costs compute. |
| Stopped | The sandbox is frozen exactly as it was left, including running apps. It costs only storage. |
| Start | Bring a stopped sandbox back, as it was, in a few seconds. |
| Stop | Freeze a sandbox. Its owner or an editor can stop it; an idle one stops by itself. |
| Idle | Nobody has used a sandbox for a while (10 minutes), no coding agent is working in it, and no held run is keeping it on. |
| Run | One command run in a sandbox. Every run is recorded. |
| Coding agent | An agent harness working inside a sandbox: it runs commands, starts apps, runs tests and delivers the result. Claude Code, Codex and Antigravity. |
| Held run | A command marked to keep the sandbox on until it ends, for 30 minutes at most: for a job that must finish, not for a server. Work in a sandbox is a coding agent's, and the sandbox stays on for as long as a coding agent is working. |
| Window | A view into a sandbox: terminal, browser, code editor, or a preview of a running app. It works on its own page or inside a workspace. |
| Preview link | A stable link to an app running in a sandbox. |

## 2. Problem and context

Coding agents need a real machine: they install things, run the app and its
services in Docker, run tests and deliver a result. Users then need to look
closely, often hours later: click through the running app, open a terminal,
read files.

Today (GraphCore v1) sandboxes are Docker containers on our own server. They
run with elevated privileges, can reach each other, never stop when idle and
cannot be saved. So they either cost compute all day or lose their state.

The product: long-lived sandboxes from a hosted provider, ready with the
owner's logins. A sandbox runs while an agent works or a person is using it.
Otherwise it stops, costs no compute, and starts again exactly as it was
left.

Sandboxes are infrastructure. How they are used (one per task, several per
task, one long-lived machine per project) is up to the app or agent that
creates them. The task-based flow below is the first use.

## 3. Users and roles

| Role | Responsible for |
|---|---|
| Owner | Storing their secrets once per provider; using sandboxes through windows; starting, stopping or deleting them. |
| Coding agent | Doing the coding work in a sandbox. |
| Calling app or agent | Creating sandboxes for its work, handing tasks to coding agents in them, and deleting them when its work says so (for example, a task app when a task closes). |
| Collaborator | Anyone the owner shares a sandbox with. A viewer opens its preview links; an editor also opens terminals, the browser and the editor, and runs commands. |
| Deployment admin | Connecting provider accounts, choosing the templates available, and choosing who may create sandboxes. Being a member of the deployment is not enough, because sandboxes cost money. |

## 4. Workflows

**Set up, once per provider.**
1. The admin connects the provider account and publishes a template with the
   coding agent harnesses installed.
2. Each user stores their secrets: their Claude subscription (the token
   `claude setup-token` prints) and a GitHub token.
3. Every sandbox they have there, new or already running, can use them: the
   harness and `git` work without logging in.

**Agent does the work.**
1. A calling app (say, a task app) creates a sandbox for the owner and starts
   a coding agent in it on a task, with instructions.
2. The coding agent works: clones the repo, runs the app and tests, and
   delivers the result (a PR, a branch, a report).
3. The sandbox stays running for the whole run, however long it takes.
4. When the run ends and nobody is using the sandbox, it stops by itself.

**Owner inspects later.**
1. The owner opens a window on the sandbox (browser, terminal, editor or
   preview link), on its own page or in a workspace.
2. The sandbox starts in seconds with the app still running.
3. The owner clicks through, runs commands, or hands a coding agent another task.
4. When the owner leaves, the sandbox stops by itself. They can also stop it
   themselves.

**Finish.** When the calling app's work is done (its own rule: a PR merged, a
task archived), it deletes the sandbox and everything it holds at the
provider.

**How a sandbox stops and gets cleaned up.** Explicit signals do the work;
timeouts only catch what the signals miss:

| Moment | Primary signal | Safety net |
|---|---|---|
| Coding agent finishes | Its turn ends | Stops after 10 idle minutes |
| Owner leaves | None is reliable (a closed tab sends nothing) | Stops after 10 minutes with no use |
| Work is done | The calling app deletes the sandbox | A sandbox stopped for 14 days loses its saved state |
| Something is orphaned (a crash, a lost signal) | — | A periodic check deletes what no sandbox owns |

## 5. Boundaries

| System | Owns |
|---|---|
| GraphCore (sandbox app) | Which sandboxes exist, who owns them and can use them, whether each should be running, their runs, and the names of each user's secrets. It stores no provider ids and no secret values. |
| Calling apps and agents | Why a sandbox exists and when its work is done. The sandbox app knows nothing about tasks or PRs. |
| Provider (Daytona) | The machines, their saved state and secret values. It bills compute and storage. Secrets do not move to another provider. |
| Code host (GitHub) | Repositories, branches and PRs, reached with the owner's token. |
| Model provider (Anthropic first) | The coding agent's model usage, under the owner's own login. |

## 6. Open questions

1. **Defaults:** stop after 10 idle minutes; keep a stopped sandbox's saved
   state for 14 days, at most 30. When it goes, everything on its disk goes
   with it: cloned repositories, anything not pushed, the home directory.
2. **Unpushed work:** warn the owner before a stopped sandbox with changes
   that were never delivered loses its saved state?
3. **Long runs (as built):** a machine can run 24 hours at a time, and the
   app renews it while it runs, so long runs carry on. Only if the provider
   refuses a renewal does it get a brief stop and start that drops open
   connections.
4. **Templates:** one standard template, or can admins (or users) add their
   own, for example with project dependencies preinstalled?
5. **Busy terminals (as built):** typing counts as use; a program's output
   does not. A build someone starts by hand keeps the sandbox running for 10
   minutes after their last keystroke. Anything longer goes in as an agent
   run, which keeps it running until the command ends.
6. **Other logins:** a secret works for tools that send a token in a request
   header. For Codex and Antigravity the owner also signs in to ChatGPT or
   Google in each sandbox's Agents window. SSH keys and cloud CLIs that keep a
   login in files are not covered yet.
