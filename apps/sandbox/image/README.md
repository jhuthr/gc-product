# Machine image

What runs inside every hosted machine of the sandbox app. GraphCore calls the
machine; the machine never calls GraphCore. The wire contract is
[PROTOCOL.md](PROTOCOL.md): read that before changing a daemon or the backend
code that talks to one.

| Path | What |
|---|---|
| `base/Dockerfile` | `gc-sandbox-base`: Debian 13, Docker, Chromium, openvscode-server, the daemons. Every image here builds on it. |
| `base/gc-init` | The entrypoint: a supervisor that trusts the platform's CA, prepares Docker, and keeps dockerd, the router, the terminal daemon, the browser daemon, the agents daemon and the editor running. |
| `base/gc-agent` | The command the backend calls the coding agents through: sessions, turns, bounded reads of them. |
| `base/gc-run` | The command the backend calls through the platform's exec API: detached runs, status, secrets. |
| `base/profile.d/` | `IS_SANDBOX=1`, the locale, and the secrets file, for every login shell. |
| `base/bashrc` | Added to `/etc/bash.bashrc`: the same for interactive shells that are not login shells, the prompt, and the check that gives an open shell a secret stored or removed after it started. |
| `base/gitconfig` | Installed as `/etc/gitconfig`: git signs in to `https://github.com` with `GH_TOKEN` (Git and GitHub, below). |
| `gcd/` | The daemons (`router`, `activity`, `terminal`, `session`, `browser`, `cdp_forwarder`, `mcp`, `health`, `agents`, `journal`), `gcrun` and `gcagent`. Installed at `/opt/gc/src/gcd`, run by the venv at `/opt/gc`. |
| `gcd/tests/` | Their tests. They run inside the image: they need its shells, Chromium and paths. |
| `standard/Dockerfile` | `gc-sandbox-standard`: the base plus Python tooling and uv, `python3.14` beside Debian's `python3`, Node, git, gh, ripgrep, jq, build tools, Claude Code, Codex, their ACP adapters (`claude-agent-acp`, `codex-acp`), Antigravity (`agy`) and Playwright MCP, with the machine's browser registered for all three. |
| `build.sh` | Builds both locally. |

Both Dockerfiles build for `linux/amd64` (production) and `linux/arm64`
(Apple silicon laptops).

## Build

    ./build.sh                 # gc-sandbox-base:dev, then gc-sandbox-standard:dev
    ./build.sh base
    ./build.sh standard        # on the gc-sandbox-base:dev already built
    BASE_TAG=gc-sandbox-base:amd64 ./build.sh base --platform linux/amd64

The base image's build context is this directory; `standard`'s is
`standard/`, and its `BASE` build argument names the base image to build on
(default `gc-sandbox-base:dev`).

## Build in a provider's project

A deployment's machines boot the image its provider has, under a name made
from what the image is built from: `gc-sandbox-standard-<hash>`, where the hash
covers the Dockerfile the provider builds and every file it copies in. An
image in `SANDBOX_IMAGES` that says `'build': 'standard'` asks for exactly
that name, so the backend always runs the image of its own code. From
`backend/`, with the provider's key in the environment:

    python manage.py sandbox_image                    # each image and its name
    python manage.py sandbox_image standard --ensure  # build it, unless the project has it

A deployment runs the second before its backend starts, with the key the
backend uses, so its project has the image its backend asks for. It builds at
the deployment's provider (the first of `SANDBOX_PROVIDERS`) unless
`--provider` names another.

It sends this directory to the provider's own builder and waits for the
image (under a minute for the base image, under two for `standard`, on
Daytona). What a provider's builder takes shapes the Dockerfiles here:

- **One `FROM`.** It has neither this machine's local images nor build
  arguments, and it builds on exactly one image. So for an image that builds on
  the base image, the command writes the base image's instructions before the
  image's own, as one stage. A Dockerfile here has one stage and copies nothing
  from another image.
- **Its own Dockerfile frontend.** The `# syntax=` line is left out of what is
  sent, so nothing here uses what a newer frontend adds (heredocs, `RUN
  --mount`, `COPY --link`).
- **A name is built once.** A changed image has a new name, so it is a new
  build; old images stay in the project until deleted by hand.
- **Built in one concrete region.** An image is built in one region, and
  Daytona refuses a group of regions (`us`) for it ("too broad for an image").
  The provider's `image_region` (`SANDBOX_DAYTONA_IMAGE_REGION`, default
  `us-east-ash-1`) is where `build_image` builds. It does not decide where
  machines run: measured on Daytona, a machine is made from an image in any
  region. An image's name belongs to the project, not a region (the same name
  again in another region is refused), and `image_status` finds it by name
  wherever it is.

### Regions

Two settings, both in `gc_product/settings.py`:

| Setting | Env var | Default | Used for |
|---|---|---|---|
| `region` | `SANDBOX_DAYTONA_REGION` | `us` | Creating and restoring machines, and finding a sandbox's machine by name. A region or a group (`daytona region list`). |
| `image_region` | `SANDBOX_DAYTONA_IMAGE_REGION` | `us-east-ash-1` | Building the image (`sandbox_image`). One concrete region. |

Measured on Daytona (`/regions`, 2026-12-12):

- `us` is a group: `us` > `us-east` > `us-east-ash-1`, `us-east-bos-1`,
  `us-east-iad-1`, `us-east-iad-2`. There is no other US region, so `us` places
  a machine in one of those. In eight creates with `us` all but one landed in
  `us-east-ash-1`; Daytona, not the app, chooses.
- A lookup by name with `us` (or `us-east`) finds a machine in any region inside
  the group; a lookup with a concrete region finds only machines there. The app
  looks up with `region`, so a group is the safe setting.
- A snapshot is bound to the CPU model it was taken on: restoring it with a
  concrete region that does not offer that CPU is refused (`ConflictError`,
  "cannot be restored in region ..."). With `us` Daytona restores it in a region
  that does (an `us-east-iad-2` snapshot came back in `us-east-iad-2`, an
  `us-east-ash-1` one in `us-east-ash-1`). The app saves state by snapshotting
  and deleting a machine and restores by a new machine from the snapshot, so
  this is its stop and start.
- A group is placed by Daytona, so which concrete region a machine runs in (and
  what it costs there) is Daytona's to say: read it from a machine's id, which
  ends with its region (`sbx_...-us-east-ash-1`).

### Changing the region

Changing `SANDBOX_DAYTONA_REGION` moves what the deployment makes from then on:
new machines and restores. Look-ups follow it, so:

- From a concrete region to a group that contains it (`us-east-ash-1` to
  `us`), nothing is orphaned: the group finds the machines and saved state that
  are already there.
- To a concrete region, or to a region that does not contain the old one,
  machines left in the old one are not found: their sandbox shows as stopped (it
  has saved state) or gone, and the machine runs until its 24 hour lifetime
  ends. Saved state restores only where Daytona has the CPU it was taken on. A
  failed restore is not replaced by a fresh machine: the sandbox keeps its
  error and the next pass tries again.
- Images need nothing: `sandbox_image --ensure` finds the image by name in the
  project, in whatever region, and machines start from it anywhere.
- Old images and snapshots stay in the project until deleted by hand.

## Test

The tests run in the image just built. Its entrypoint is the supervisor, which
runs nothing it is given, so the command replaces it:

    docker run --rm --entrypoint /opt/gc/bin/python gc-sandbox-base:dev \
        -m pytest /opt/gc/src/gcd/tests

No privileges are needed. While changing code, mount the sources over the
installed copy instead of rebuilding:

    docker run --rm --entrypoint /opt/gc/bin/python \
        -v "$PWD/gcd:/opt/gc/src/gcd:ro" \
        -v "$PWD/base/gc-init:/usr/local/bin/gc-init:ro" \
        gc-sandbox-base:dev -m pytest /opt/gc/src/gcd/tests

`-m "not chromium"` skips the tests that start the real Chromium, and
`-m "not large"` the ones that move 200 MB through the router. On a slow or
emulated machine, `-e GC_TEST_BROWSER_WAIT=120` gives Chromium more time.

## Run one machine locally

    docker run -d --name machine --privileged -p 127.0.0.1:7780:7780 gc-sandbox-base:dev
    curl -s http://127.0.0.1:7780/__gc/health
    docker exec machine gc-run status
    docker exec machine docker run --rm hello-world

- `--privileged` is for Docker inside the machine. Without it the terminal,
  browser and editor still work and `daemons.docker` stays false.
- Only 7780 is published. Every request needs the `X-GC-Target` header the
  backend's proxy adds, for example
  `curl -H 'X-GC-Target: editor' http://127.0.0.1:7780/`.
- The image ships an empty `/var/lib/docker`. On a machine's real disk Docker
  uses overlayfs. Under plain `docker run` that directory is itself on
  overlayfs, which cannot be stacked, so gc-init starts dockerd with the
  slower copying snapshotter (it says so in `/var/log/gc/init.log`). Add
  `-v machine-docker:/var/lib/docker` to get overlayfs locally.
- Logs are in `/var/log/gc/` (`init`, `dockerd`, `router`, `terminal`,
  `browser`, `agents`, `editor`); the supervisor's also go to `docker logs`.
- `docker pause` and `docker unpause` approximate a snapshot restore: the
  processes freeze and carry on. They do not reproduce the new network
  identity or the dropped connections.

### As the `fake` provider's machine

With no provider key, a `DEBUG` deployment uses the `fake` provider: it keeps
its sandboxes' state in a file and rents nothing. Name a container run as above
in `.env`, and the `fake` provider runs commands in it with `docker exec` and
sends windows and previews to its port 7780:

    SANDBOX_FAKE_CONTAINER=machine

Runs, terminals, the browser, the editor and previews are then real. Every
`fake` sandbox shares the one container, so two sandboxes see each other's
files and ports. Without the setting, a command gets the scripted answer the
backend's tests give it, and windows find nothing on port 7780.

The base image has no Node and so no Playwright MCP: an agent's request for
the browser is answered 503, and the integration specs that need one
(`sandbox.agent`, and one of `sandbox.access`) are skipped, saying so. Run the
standard image, or give the base image this computer's Node and a copy of
the package and say how to start it:

    npm install --prefix /tmp/pwmcp @playwright/mcp@0.0.86
    docker run -d --name machine --privileged -p 127.0.0.1:7780:7780 \
        -v "$(dirname "$(dirname "$(command -v node)")")":/opt/node:ro -v /tmp/pwmcp:/opt/pwmcp:ro \
        -e BROWSER_MCP_COMMAND="/opt/node/bin/node /opt/pwmcp/node_modules/@playwright/mcp/cli.js" \
        gc-sandbox-base:dev

(a Node built for the container's own system: a Linux one, of its architecture).

Settings read from the container's environment, all optional:
`BROWSER_LAUNCH_TIMEOUT_MS` (60000), `BROWSER_HEADLESS` (true),
`BROWSER_EXECUTABLE` (`/usr/bin/chromium`), and any
`gcs_<backend>_<owner>__<NAME>` secret placeholders, which gc-init writes to
`/var/lib/gc/secrets.env` at boot.

What the browser costs the machine is set by these, also optional. The
defaults are chosen for the smallest machine (1 CPU, 2 GiB); what each one
does is in [PROTOCOL.md](PROTOCOL.md) (Browser WebSocket, "What is drawn, and
when").

| Setting | Default | Meaning |
|---|---|---|
| `BROWSER_MAX_DPR` | `2` | The sharpest picture a client may ask for. 2× costs about four times the CPU of 1× to draw and encode. |
| `BROWSER_RENDER_FPS` | `30` under four CPUs, else `60` | Frames a second Chromium draws (`30` or `60`). |
| `BROWSER_MAX_FPS` | the render rate | The most frames a second a window is sent. |
| `BROWSER_JPEG_QUALITY` | `80` | Quality of a frame. |
| `BROWSER_MOTION` | `true` | Above 1×, send frames with fewer pixels while a wheel turns. |
| `BROWSER_ATTEND_S` | `5` | Seconds without input after which a page that keeps changing is sampled instead of screencast. |
| `BROWSER_IDLE_FPS` | `10` | The most samples a second then. `0`: never sampled. |
| `BROWSER_BACKGROUND` | `true` | Minimize a page nobody is watching, so that it draws nothing. |
| `BROWSER_IDLE_EXIT_S` | `1800` | Seconds without a client after which a window is closed and its address kept; Chromium exits with the last. `0`: never. |
| `BROWSER_DOWNLOADS_DIR` | `~/Downloads` | Where files a page downloads are kept. |
| `BROWSER_MAX_UPLOAD_MB` | `200` | The most a viewer may give a page's file field at once, all files together. They are kept on the machine's disk until Chromium exits. |
| `BROWSER_MCP_PORT` | `8931` | The loopback port agents speak MCP to. The backend's `mcp` address and the app's pages name 8931. |
| `BROWSER_MCP_IDLE_S` | `600` | Seconds with no client connected and nothing asked after which the Playwright MCP process is stopped. `0`: never. |
| `BROWSER_MCP_COMMAND` | `playwright-mcp` on `PATH` | How that process is started, as shell words. |
| `BROWSER_MCP_ARGS` | none | More flags for it, after the daemon's own (`playwright-mcp --help`). |
| `BROWSER_AGENT_PRESENT_S` | `60` | Seconds after an agent's last change to a page during which the page's window is the agent's. |
| `BROWSER_AGENT_ATTEND_S` | `15` | Seconds after an agent's last command during which pages nobody watches are still drawn for it. |
| `BROWSER_HOLD_GRACE_S` | `30` | Seconds a person who took control may be gone from their window before control returns to the agent. |

## Agents and the browser

An agent uses the machine's browser at `http://localhost:8931/mcp` from
inside it, and from outside at the sandbox's `mcp-<id>` address, which the
app shows in the sandbox's Settings and GraphCore's own MCP server gives at
the sandbox's browser window (`sandbox.browser`) ([PROTOCOL.md](PROTOCOL.md), Agents in the browser; the address and
who it lets in are the backend's, `sandbox/proxy/`). A person with the
sandbox's Browser window open sees what the agent does and can take control.

The standard image installs Playwright MCP and registers it for Claude Code,
Codex and Antigravity as the MCP server `browser`, at
`http://localhost:8931/mcp`: in `/root/.claude.json`,
`/root/.codex/config.toml` and `/root/.gemini/config/mcp_config.json`. An MCP client connects
to every server it knows when it starts, and stays connected, so each run of
an agent starts the Playwright MCP process (Node, about 110 MB) and keeps it
for as long as the agent runs. That is all a connection starts: Chromium
itself is started only by the first tool that needs a page.

`/root/.claude.json` also has `"hasCompletedOnboarding": true`, so `claude`
opens straight at its prompt, signed in with the sandbox's
`CLAUDE_CODE_OAUTH_TOKEN` secret, with no first-run screens.

## Coding agents

The agents daemon (`gcd/agents.py`, loopback port 7784) drives the coding
agents the image installs over the Agent Client Protocol: Claude Code through
`claude-agent-acp`, Codex through `codex-acp`, Antigravity through its own
`agy acp`. The Agents window reaches it
through the router's target `agents`, and the backend through `gc-agent`
([PROTOCOL.md](PROTOCOL.md), Agents WebSocket and gc-agent). The base image
has none of them: there `gc-agent list` shows each agent with
`installed: false`, and `start` exits 6.

Each runs on its person's plan or on its provider's API key (`gcd/signin.py`).
The plan is Claude Code's `CLAUDE_CODE_OAUTH_TOKEN` secret, and for Codex and
Antigravity a login the sandbox's owner makes in the Agents window, kept in
the harness's own file on the machine's disk. A key (`ANTHROPIC_API_KEY`,
`OPENAI_API_KEY`, `GEMINI_API_KEY`) is used only by an agent the sandbox's
settings let use it. `/usr/local/bin/agy` is a wrapper that has Antigravity keep its login
in a file, since a machine has no desktop keyring, and not update itself.
Conversations stay in each harness's own store, so
`claude --resume` in a terminal continues one the window or an agent
started, and a session started in a terminal is listed and can be read.

Settings, all optional: `GC_AGENTS_IDLE_S` (`600`), the seconds after which
an adapter with no turn in progress and no window attached is stopped (`0`:
never), and `GC_AGENTS_<AGENT>_COMMAND` (`GC_AGENTS_CODEX_COMMAND`), how an
adapter is started, as shell words (the tests start a fake one this way).

## Git, Python and HTTPS

- **Git and GitHub.** `/etc/gitconfig` gives `https://github.com` a
  credential helper: when `GH_TOKEN` is set (a secret's placeholder, which
  the provider's egress proxy swaps for the token), git signs in as
  `x-access-token` with it. Without `GH_TOKEN` the helper says nothing and
  git asks as before. A person's own `~/.gitconfig`, or `gh auth setup-git`,
  still wins.
- **Python.** `python3` is Debian's, which apt's packages need. The standard
  image adds the newest, `python3.14`, built by uv under `/opt/uv-python`
  and linked into `/usr/local/bin`; `uv venv -p 3.14` finds it.
- **HTTPS through the egress proxy.** A machine whose owner has any secret
  has all its HTTPS intercepted by the provider's proxy, whose certificate
  gc-init installs. The proxy refuses the Encrypted Client Hello extension
  Chromium puts in every TLS 1.3 handshake, so the browser daemon always
  launches Chromium with `--ssl-version-max=tls1.2`, and with
  `--disable-quic` because UDP 443 is blocked (`CHROMIUM_ARGS` in
  `gcd/browser.py`): a secret can be attached to a running machine, and
  Chromium reads its flags only at launch. Containers have their own CA
  store and do not trust the proxy. Pass the certificate in when they run or
  build, never into an image, since it can differ between machines and
  change: `$SSL_CERT_FILE` is the public roots plus the proxy's CA, so
  `docker run -v "$SSL_CERT_FILE":/etc/ssl/certs/ca-certificates.crt:ro -e
  SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt …`, or a BuildKit secret
  (`docker build --secret id=ca,src="$SSL_CERT_FILE"` and
  `RUN --mount=type=secret,id=ca,target=/etc/ssl/certs/ca-certificates.crt`).

## How the images reach the host platform

CI ([sandbox-images.yml](../../../.github/workflows/sandbox-images.yml))
tests the base image on every pull request that touches this directory. On
main it pushes both images to GHCR for `linux/amd64`, tagged `sha-<commit>`,
and writes the two digests to the run's summary:

    ghcr.io/<owner>/<repo>/sandbox-base@sha256:…
    ghcr.io/<owner>/<repo>/sandbox-standard@sha256:…

A platform that pulls from a registry takes those references. One that builds
from a context can build the base image from this directory with
`base/Dockerfile` and no build arguments. `standard/Dockerfile` cannot be
built that way as it stands: its `FROM` is the `BASE` argument, whose default
is a local tag, so the builder must be given `BASE` as a reference it can
pull.

## Updating pinned versions

- `OPENVSCODE_VERSION` and its two checksums, in `base/Dockerfile`.
- `playwright` in `gcd/requirements.txt` drives the Chromium that Debian
  ships (`/usr/bin/chromium`), not a browser of its own: after raising either,
  run the tests marked `chromium`.
- `NODE_MAJOR`, `UV_VERSION`, `PYTHON_NEW` and `CLAUDE_CODE_VERSION`, in
  `standard/Dockerfile`. `CLAUDE_CODE_VERSION` is an exact version, never a
  channel such as `stable`: a build installs what its arguments name, so the
  same files build the same image, and a deploy does not install a release
  published minutes before.
- `CLAUDE_AGENT_ACP_VERSION`, `CODEX_ACP_VERSION` and `ANTIGRAVITY_RELEASE`
  (with its two checksums), in `standard/Dockerfile`, are exact on purpose:
  the agents daemon knows their mode ids and how each signs in (`AGENTS` in
  `gcd/signin.py`). `CODEX_VERSION` is of the minor version codex-acp brings,
  since a terminal's `codex` shares its login and history. After raising one,
  run `gcd/tests/test_installed.py` in the new image, which compares the real
  adapters with that table, then one real turn of each and a sign-in of Codex
  and Antigravity.
- `agent-client-protocol` in `gcd/requirements.txt` is the ACP SDK the daemon
  is built on; `gcd/tests/test_agents.py` runs it against a fake agent made
  with the same SDK.
- `PLAYWRIGHT_MCP_VERSION`, in `standard/Dockerfile`, is exact on purpose: the
  browser daemon starts the server with its flags (`--cdp-endpoint`, `--host`,
  `--port`, `--output-dir`, `--file-paths`) and knows by name the tools that
  only read (`READING_TOOLS` in `gcd/mcp.py`; every other tool waits while a
  person has control). After raising it, compare `tools/list` with that set
  and run the `sandbox.agent` integration specs against a machine that has
  the new version.
