# Sandbox review: implementation and test plan

The fixes from the 2026-12-10 review of gc-product#9, all on branch
`sandbox-tdd`. Each item says what changes, where, and how it is tested. The
last section is the order of work and the final checks.

Paths are relative to the repository root. `app/` means `apps/sandbox/`,
`be/` means `apps/sandbox/backend/sandbox/`, `fe/` means
`apps/sandbox/react_frontend/`, `img/` means `apps/sandbox/image/`.

Test tiers, used below:

- **unit**: `be/tests/`, with the fake provider (`SandboxTestCase`, `self.cloud`).
- **spec**: `be/specs/test_sandbox.py`, Given/When/Then against a live stack of the app.
- **image**: `img/gcd/tests/`, inside the built image (CI job `images`).
- **vitest**: `fe/tests/`, via `npm test`.
- **browser**: Playwright, `react_frontend/tests/integration/sandbox.*.spec.ts`, against the local stack.
- **live**: by hand, through the local stack, on real Daytona.

---

## A. Machines and providers

### A1. Fixed machine shapes (request = limit)

Today Daytona gets only requests, so a 2-core / 4 GB / 20 GB sandbox boots
with 32 vCPUs and 251 GB of disk (measured).

- `be/providers/daytona.py` `create()`: `Resources(cpu=c, cpu_max=c,
  memory=m, memory_max=m, disk=d, disk_max=d)`. The idempotency key covers the
  maxima too.
- Sizes are written in vCPUs in settings (A2). Daytona counts cores (1 core =
  2 vCPUs), so the adapter passes `vcpu / 2`. A size whose vCPUs are odd is
  refused by the system check.
- **Tests**: unit, in `test_daytona_adapter.py`: the `Resources` passed has
  each maximum equal to its request, and cores are half the vCPUs. Live: a
  new sandbox reports `nproc` = its vCPUs, memory = its GB, and `df /` = its disk.

### A2. Images and sizes instead of templates

Templates (provider + image + size in one name) are split in two.

- **Settings** (`backend/gc_product/settings.py`):
  - `SANDBOX_IMAGES = {'standard': {'build': 'standard'}}`: names of what a
    sandbox runs. Each is `build` (the app's image, named by content) or
    `image` (a name at the provider).
  - `SANDBOX_SIZES = {'standard': {'vcpu': 4, 'memory_gib': 4, 'disk_gib': 20},
    'large': {'vcpu': 4, 'memory_gib': 8, 'disk_gib': 40}}`.
  - The provider is the first of `SANDBOX_PROVIDERS`. The first image and
    the first size are the defaults.
- **conf.py**: `images()`, `sizes()`, `default_image()`, `default_size()`,
  `default_provider()` replace `Template`, `templates()` and
  `default_template()`. The system check (E001/E002/E004) checks both
  settings: names, exactly one of `build`/`image`, whole positive sizes,
  even vCPUs.
- **Entities**: `Sandbox.template` becomes `image` and `size`, both write-once
  (`provider` stays). `Environment.template` becomes `image` and `size`,
  both optional.
- **Strategies**:
  - `CreateSandbox(image?, size?)`. Each is an enum of the configured names,
    so no one can name an image at the provider. Defaults come from the
    environment, else the deployment.
  - `CreateEnvironment` and `UpdateEnvironment` take `image?` and `size?`.
  - `ListTemplates` becomes `ListOptions`, which returns `images`, `sizes`
    (each with vcpu, memory and disk), `default_image`, `default_size`, and
    the existing bounds.
  - `SetSecret`'s default provider becomes `default_provider()`.
- **Authorization** (`be/authorization.py`): the create-cost check moves from
  `template` to `size`, and `ListOptions` is readable.
- **Command**: `manage.py sandbox_image` defaults `--provider` to the
  default provider.
- **Migrations**: `0001_initial` and `0002_environments` are folded into one
  fresh `0001`. There's no data migration. Locally, drop the sandbox app's
  tables and its migration rows, migrate again, and delete leftovers at
  Daytona. Production has no sandbox data.
- **Agent views**: `list_templates` becomes `list_options`. The sandbox page
  shows "Size: large (4 vCPU, 8 GB, 40 GB)". Environment text is updated.
- **Web app**: in the create dialog, size choice cards (name and the three
  numbers) take the place of the template cards. An image picker shows only
  when more than one image is configured. The environment dialog gets the same
  two fields. The sandbox's Settings shows its size.
- **Docs**: `docs/SANDBOX_TDD.md` (template → image and size), `README.md`,
  `.env.example`.
- **Tests**:
  - unit: `test_settings` (each check), `test_sandboxes` (defaults, an
    environment's choice, an unknown name is refused, the create role is
    needed for every size), `test_environments`, `test_agent_views`,
    `test_fake_provider`.
  - spec: R1 is reworded to "images and sizes listed", R2 gains "creates a
    large sandbox", and the DSL patches sizes instead of templates.
  - vitest: the create dialog shows the sizes and sends the chosen one, and
    `model.test.ts` covers the size line.

### A3. A deleted sandbox stays deleted

Stop → Observe holds the sandbox while Daytona snapshots it. A Delete in that
window succeeds. Then Observe's save recreates the row, because the kernel
treats a save of a missing row as a create. The kernel side is filed in
Waylink.

- `be/strategies/sandboxes.py` `Observe._observe_sandbox`: after the
  provider step, re-read the sandbox. If it is gone, save nothing, including
  the runs loop. The sweep removes the machine and the snapshot within 30 s.
- The same re-read-before-save goes where a save follows a slow provider
  call: `CreateSandbox._set_up` (it re-reads already, so check it skips a
  gone sandbox), `Observe._observe_run`, and `Start`'s returned entity.
- **Tests**:
  - unit: patch `actions.converge` to delete the sandbox and then return
    "stopped". The sandbox stays gone, and no row or run comes back. The
    same for a run observed after its sandbox was deleted.
  - spec R7: a new scenario, "A sandbox deleted while it is stopping stays
    deleted".

### A4. The browser works in sandboxes with secrets

With any secret attached, Daytona intercepts all HTTPS. Its proxy breaks
Chromium's TLS 1.3 and QUIC: every site fails, while curl works (measured).

- `img/gcd/browser.py` `CHROMIUM_ARGS`: always add `--disable-quic` and
  `--ssl-version-max=tls1.2`. Always, not only behind the proxy: Daytona can
  attach a secret to a running machine, and Chromium reads flags only at
  launch. TLS 1.2 is still secure. The comment says why and names the Daytona
  question, so the flag can go when they fix it.
- **Tests**: image, the launch arguments include both flags. Live, a
  sandbox with a secret opens https://www.google.com and https://github.com
  in its Browser window.

### A5. Containers and the egress certificate: a note only

- On the sandbox's agent page, only when its owner has a secret at its
  provider:
  > Containers here don't trust the egress certificate: copy
  > `/usr/local/share/ca-certificates/gc-platform-ca-0.crt` into the image and
  > add it to its CA store, or pass it with `-v` and `SSL_CERT_FILE`.
- **Tests**: unit (`test_agent_views`): the note shows only when the owner
  has a secret.

### A6. Questions for Daytona (the user sends them)

Interception scope, containers, the CA path, billing above the request, and
Chromium's TLS 1.3. The draft is in the review conversation.

---

## B. The machine image

### B1. `git` uses `GH_TOKEN` for GitHub

- `img/base/gitconfig`, installed as `/etc/gitconfig`:
  ```
  [credential "https://github.com"]
      helper =
      helper = "!f() { test \"$1\" = get || exit 0; test -n \"$GH_TOKEN\" || exit 0; echo username=x-access-token; echo password=$GH_TOKEN; }; f"
  ```
  With no `GH_TOKEN` it says nothing, and git asks as before.
- **Tests**:
  - image: `git credential fill` for `https://github.com` returns
    `x-access-token` and the token when `GH_TOKEN` is set, and nothing when it
    is not or the host is another.
  - live: an environment whose setup clones a private repository succeeds.
    This was proven by hand on 2026-12-10 with `ls-remote`.

### B2. Python 3.14

- `img/standard/Dockerfile`: `uv python install 3.14`, with `python3.14`
  linked into `/usr/local/bin`. `python3` stays Debian's 3.13, which apt
  packages need. The final version check runs `python3.14 --version`.
- **Tests**: the image build's version check. Image: `python3.14 -c 'import
  ssl, venv'` works, and `python3.14 -m venv` makes a venv.

### B3. Agents in the machine know its browser

The image registers the browser's MCP for Claude Code and Codex. This
reverses README's "no agent is told of it".

- `img/standard/Dockerfile`: `claude mcp add --scope user --transport http
  browser http://localhost:8931/mcp`, and the same with `codex mcp add`. Keep
  `/root/.codex/config.toml` and remove only Codex's caches.
- **Check first** whether connecting an MCP client starts Chromium (a Node
  process plus Chromium, about 300 MB) at every `claude` start. If it does,
  `gcd/mcp.py` should answer `initialize` and `tools/list` itself, from a
  cached list, and start Playwright MCP only on the first tool call.
- **Tests**:
  - image: `~/.claude.json` and `~/.codex/config.toml` name the server.
    Starting `claude mcp list` doesn't start Chromium, if that rule is
    needed.
  - live: Claude Code in a sandbox lists the browser tools and takes a
    screenshot of a page.

### B4. Claude starts signed in

- Once the user's token is stored correctly, run `claude` in a sandbox. If it
  still shows the login or first-run screens, the image's `~/.claude.json`
  also gets `"hasCompletedOnboarding": true`, merged with B3's file.
- **Tests**: live, `claude` opens straight to its prompt. Image: the file
  holds the flag, if it was needed.

---

## C. The web app

### C1. The green header on every tab

The title bar finds the app by the window's path, which includes `?tab=…`.
`/sandbox?tab=shared` matches no app, so the bar goes grey. This is a
workspace bug.

- `apps/workspace/react_frontend/shared.tsx` `appIdOf`: strip `?…` and `#…`
  before matching.
- **Tests**: vitest, `apps/workspace/react_frontend/tests/windowApp.test.ts`:
  `/sandbox?tab=shared`, `/sandbox#x` and `/tracks/inbox?y=1` each find
  their app.

### C2. The sandbox page as a desktop

Opening a sandbox shows one window at a time, with a dock at the bottom:
**Terminal · Browser · Editor · Settings**.

- `fe/SandboxView.tsx` becomes the desktop:
  - The dock shows the sandbox's state and the four items. The chosen item is
    in the page's address (`?w=terminal`), so reload and links keep it.
    Settings is the default for a sandbox that is not running.
  - **Settings** is today's page: state, start and stop, previews, agents,
    runs, and the settings dialog.
  - **Terminal, Browser, Editor** render the window inside the page. Each has
    an "Open in a new window" button that opens today's workspace window at
    `/sandbox/<id>/<kind>`.
  - A stopped sandbox shows a start prompt in place of the window.
- The window views (`fe/windows/TerminalView.tsx`, `BrowserView.tsx`,
  `FrameViews.tsx`) are split into a pane, used by the page and the window,
  and a thin shell around it (`WindowShell`).
- The page and a separate window can show the same terminal or browser at
  once. Both already allow several viewers of one session.
- **Tests**:
  - vitest: the dock switches panes, the address keeps the choice, a stopped
    sandbox shows the start prompt, and "Open in a new window" opens the
    window route.
  - browser: `sandbox.page.spec.ts` gets the dock, typing in the embedded
    terminal, and opening it in a window. `sandbox.screens` gets new
    screenshots.

### C3. One terminal, one browser, one editor per sandbox

- Remove the "+" buttons (`TerminalView.tsx:213`, `BrowserView.tsx:899`) and
  `newSession()` use. Every view of a kind attaches to session `1`. The data
  model and the daemons still allow more.
- **Tests**: vitest, no "New terminal" or "New browser window" control. The
  socket opens with `s=1`.

### C4. Tabs in the browser

The daemon already keeps a stack of pages per browser session but shows only
the top one.

- **Daemon** (`img/gcd/browser.py`, PROTOCOL.md §Browser):
  - The server sends `tabs` (`[{id, url, title}]`, in the order the tabs were
    opened, plus the `active` id) on connect and on every change.
  - Client messages: `tab_open {url?}`, `tab_switch {id}`, `tab_close {id}`.
  - Ids are the CDP target id. Closing the last tab opens a blank one.
  - Popups and an agent's new tabs show up as tabs.
- **Web app**: a tab strip above the address bar in the browser pane:
  switch, close, and "+".
- **Tests**:
  - image (`test_browser`, `test_browser_live`): open, switch, close and
    order. A popup becomes a tab. Closing the active tab shows its
    neighbour.
  - vitest: the strip renders `tabs` and sends the messages.
  - browser: open a second tab, switch, and close it.

### C5. Shells in the terminal

The daemon already keys shells by `?s=`. What's missing is a list and a close.

- **Daemon** (`img/gcd/terminal.py`, PROTOCOL.md §Terminal):
  - The server sends `{"type":"shells","ids":[…]}` on connect and whenever a
    shell starts or ends.
  - Client `{"type":"close"}` ends its own shell.
  - The terminal window's shells are `s=1`, `s=2`, and so on.
  - No proxy change is needed: it all goes over the WebSocket.
- **Web app**: a shell strip in the terminal pane, in the style of VS Code:
  "Shell 1, Shell 2, +, ×". Switching attaches to that shell, and closing
  ends it.
- **Tests**:
  - image (`test_terminal`, `test_session`): the list on connect, the list
    after a spawn and after an exit, and close ends the shell and tells the
    other viewers.
  - vitest: the strip and its messages.
  - browser: add a shell, type in each, switch back, and close one.

### C6. A setup run shows its script

`fe/RunView.tsx`: a one-line setup shows nowhere, and a multi-line one is
shown in a closed `<details>`.

- A setup run always shows "The script it ran", open, in a code block.
- **Tests**: vitest, both a one-line and a multi-line setup show their
  script.

---

## D. Agent views

### D1. The sandbox page, trimmed

`be/../sandbox_agent_frontend/agent_views.py` `sandbox()`:

- Remove "Its browser, for agents" (`BROWSER_HINT`). The MCP address moves to
  the browser window's view (D2).
- Runs: one line each, `- <run id> · running | exit N | no exit code`, with
  `setup` marked. That's every run in progress and the 10 newest that ended,
  then "Open a run for its command and output." No commands on this page.
- Add the Docker note (A5), and "Size: …" (A2).
- **Tests**: unit (`test_agent_views`): the page has no browser section,
  runs show id and status only, and the cap and the "earlier" line work.

### D2. Views for the window routes

New `agent_view`s for `sandbox.terminal`, `sandbox.browser` and
`sandbox.editor`, each a few lines:

- **Terminal and editor**: "This is a person's window. To run commands, use
  `run` at the sandbox" (with a link to it).
- **Browser**: "Drive this browser over MCP: `<sandbox mcp_url>`. Inside the
  sandbox it is `http://localhost:8931/mcp`."
- **Tests**: unit, each route's view says that and links the sandbox.

### D3. A note on the sandbox home

Under `ABOUT`:

> You can run commands in a sandbox yourself, which is fine for small things.
> For coding work, hand the task to a coding agent in the sandbox with
> `delegate` at the sandbox: store a `CLAUDE_CODE_OAUTH_TOKEN` secret first.

- **Tests**: unit, the home shows the note.

---

## E. Delegation to a coding agent

An agent hands a task to a coding agent in a sandbox and talks to it over
several turns. Claude Code now, others later.

### Model

- **New entity `sandbox.Delegation`**, a child of its sandbox:
  - `harness` (`claude`), `cwd`, `session_id` (the harness's own, once
    known), `state` (`working` | `waiting` | `failed`), `last_reply`
    (truncated to 16 KB), `error`.
  - `turns`: the run ids, oldest first.
  - The first prompt is its display name.
- **Each turn is a `Run`** with `hold: true` and `wait: false`, so logs,
  holding the sandbox on, stop and the idle rule all work as for any run.
  `request_id` is `delegation-<id>-<n>`, so a retried turn does not start
  twice.
- **Harness adapters**, in `be/harnesses/`, one module each with:
  - `secret` (`CLAUDE_CODE_OAUTH_TOKEN`);
  - `start(prompt) -> command`;
  - `resume(session_id, message) -> command`;
  - `read(log) -> (session_id, reply, error)`.
  - Claude: `claude -p "$GC_PROMPT" --output-format stream-json --verbose`,
    and `--resume <session_id>` to continue. The session id comes from the
    `system/init` event, the reply from the `result` event.
  - The prompt goes in the run's `env`, never into the command line, so it
    needs no shell quoting.

### Strategies

- **`Delegate`** at a sandbox, with `prompt`, `harness` (default `claude`)
  and `cwd` (default `/workspace`).
  - It is refused, with a clear message, if the owner has no secret the
    harness needs, or if the sandbox is gone.
  - It starts the sandbox if it is stopped.
- **`Reply`** at a delegation, with `message`. It is refused while a turn is
  still working.
- **`Stop`** at a delegation stops its working turn.
- **Recording a turn's end**: when the reconciler records that a turn's run
  has ended (`Observe._observe_run`), it reads the run's log through the
  adapter and records `session_id`, `last_reply` or `error`, and `state`.
  Opening a delegation also observes a working turn, as the web app does
  for runs, so the answer shows up within seconds, not 30.

### Views

- **Agent view `sandbox.delegation`**: harness, state, the latest reply (cut
  to a window, with the rest through `read_log` on the turn), the turns as id
  and status, and the tools `reply`, `stop` and `read_log`. Tools at the
  sandbox gain `delegate`.
- **Web app**: the sandbox's Settings lists its delegations (first prompt,
  state, latest reply's first line), and a delegation opens on a small page
  with the conversation.

### Tests

- **unit**:
  - Claude's adapter reads sample `stream-json` logs (success, error, cut
    off).
  - `Delegate`: refused without the secret; starts a held background run
    with the prompt in `env`; records the turn.
  - `Reply`: resumes with the session id; refused while working.
  - A turn's end updates the delegation.
  - The agent views.
- **spec R13**: "An agent delegates a task and replies to it", over two turns,
  with the fake provider's runs returning sample harness logs.
- **live**:
  - Through the local stack, as an agent over MCP: `delegate` "create
    hello.txt saying hi", then `reply` "now add a second line". Both turns
    finish and the file has both lines.
  - Needs a valid `CLAUDE_CODE_OAUTH_TOKEN`.

---

## Order of work

1. **Backend core**: A2 (images and sizes, migrations folded), A1, A3, D1–D3.
   Unit and spec tiers green after each.
2. **Delegation**: E, backend first (adapters, entity, strategies, views),
   then its web page. Unit, spec R13.
3. **Image**:
   - A4, B1, B2, B3 (with the MCP check first), C4 and C5 daemon parts.
   - Image tests.
   - Rebuild with `manage.py sandbox_image standard --ensure` (a new hash
     name).
4. **Web app**:
   - C1, C3, then C2 (the desktop, which embeds the panes).
   - C4 and C5 strips, C6, and the size picker (A2).
   - vitest, `tsc`, build.
5. **Docs**: `docs/SANDBOX_TDD.md` (images and sizes, delegation as R13,
   fixed shapes, interception findings), `README.md`,
   `apps/sandbox/image/README.md` and `PROTOCOL.md` (tabs, shells, MCP
   registration, git helper, Chromium flags).
6. **Reset the local stack**:
   - Drop the sandbox tables and migrate, then rebuild the backend image.
   - Restart backend, proxy and frontend.
   - Delete Daytona leftovers: old machines, snapshots, the
     `gc_rpjh63yptq_claim` secret and old images.
7. **Final checks**:
   - All tiers: unit (whole project), spec (sandbox and the others), image
     (in the new image), vitest, `tsc` and build, browser (sandbox specs).
   - **Live walkthrough on Daytona**:
     - a large sandbox reports its exact shape;
     - a private clone in setup works;
     - the browser opens Google with a secret attached;
     - the dock, tabs and shells work;
     - delete while stopping stays deleted;
     - Claude in the sandbox has the browser tools;
     - a two-turn delegation works.
   - One commit per section, pushed to PR #9 with the user's go-ahead. The PR
     description gets a dated section for the review round.

## Not in this round

- Automatic CA trust for containers (a runtime wrapper). Waits on Daytona's
  answer.
- The kernel's save-recreates-a-deleted-entity bug (Waylink).
- The devshell's `/opt` requirements (Waylink).
- Admins editing sizes in the web app, and sizes limited by role.
- Delegation to harnesses other than Claude (the adapter is the seam).
