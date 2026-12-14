# syntax=docker/dockerfile:1
#
# gc-sandbox-standard: the default image. The base image (daemons, Docker,
# Chromium, editor) plus what a person or an agent expects on a development
# machine. Nothing here changes how the machine is run: the entrypoint, the
# ports and PROTOCOL.md are the base image's.
#
# Build context: this directory (it copies nothing). BASE is the base image to
# build on: a local tag (build.sh) or a registry reference by digest (CI).
# One stage, and nothing copied from another image: a provider's builder
# (manage.py sandbox_image) takes one FROM.
ARG BASE=gc-sandbox-base:dev

FROM ${BASE}

ARG DEBIAN_FRONTEND=noninteractive
ARG UV_VERSION=0.13.10
# The current Node LTS line (NodeSource packages include npm).
ARG NODE_MAJOR=26
# A release channel (stable, latest) or an exact version of Claude Code.
ARG CLAUDE_CODE_VERSION=stable
# An npm version or tag of @openai/codex.
ARG CODEX_VERSION=latest
# @playwright/mcp, exactly: the browser daemon starts it with flags of this version (gcd/mcp.py).
ARG PLAYWRIGHT_MCP_VERSION=0.0.86
# The ACP adapters the agents daemon drives Claude Code and Codex through (gcd/agents.py), exactly: the
# daemon knows their mode ids and how each signs in.
ARG CLAUDE_AGENT_ACP_VERSION=0.117.1
ARG CODEX_ACP_VERSION=0.16.0

# Toolchain and everyday tools; Node from NodeSource, gh from GitHub's repository.
# openssh-client: git remotes over ssh. python-is-python3: `python` exists.
RUN curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o /etc/apt/keyrings/nodesource.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_${NODE_MAJOR}.x nodistro main" \
        > /etc/apt/sources.list.d/nodesource.list \
 && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && chmod a+r /etc/apt/keyrings/nodesource.asc /etc/apt/keyrings/githubcli-archive-keyring.gpg \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
        > /etc/apt/sources.list.d/github-cli.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
        build-essential gh jq less nodejs openssh-client \
        python-is-python3 python3-dev python3-pip python3-venv \
        ripgrep unzip vim-tiny \
 && rm -rf /var/lib/apt/lists/*

# uv and uvx, from the release's own archive for this architecture.
RUN curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-$(uname -m)-unknown-linux-gnu.tar.gz" \
        | tar -xz --strip-components=1 -C /usr/local/bin \
 && chmod 0755 /usr/local/bin/uv /usr/local/bin/uvx

# The newest Python beside Debian's: python3 stays Debian's (apt's packages need
# it), and python3.14 is uv's build. UV_PYTHON_INSTALL_DIR keeps uv's Pythons
# out of a home directory, and lets `uv venv -p 3.14` find this one.
ARG PYTHON_NEW=3.14
ENV UV_PYTHON_INSTALL_DIR=/opt/uv-python
RUN uv python install "${PYTHON_NEW}" \
 && ln -sf "$(uv python find --managed-python "${PYTHON_NEW}")" "/usr/local/bin/python${PYTHON_NEW}"

# OpenAI Codex CLI.
RUN npm install -g "@openai/codex@${CODEX_VERSION}" \
 && npm cache clean --force

# Playwright MCP, which the browser daemon starts behind port 8931 the first
# time an agent asks for it, pointed at the machine's own Chromium (PROTOCOL.md,
# Agents in the browser). It drives that browser over CDP and needs none of its
# own, so none is downloaded. Nothing is started here; Claude Code and Codex are
# told of it below.
RUN PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install -g "@playwright/mcp@${PLAYWRIGHT_MCP_VERSION}" \
 && npm cache clean --force

# The coding agents' ACP adapters (PROTOCOL.md, Agents WebSocket and gc-agent). The agents daemon starts
# one when a session first needs it: claude-agent-acp runs the image's own `claude` (it is told where by
# CLAUDE_CODE_EXECUTABLE), codex-acp brings the Codex it speaks for.
RUN npm install -g "@agentclientprotocol/claude-agent-acp@${CLAUDE_AGENT_ACP_VERSION}" \
        "@zed-industries/codex-acp@${CODEX_ACP_VERSION}" \
 && npm cache clean --force

# Claude Code, the native build, from the official installer. It installs for
# the user (~/.local/bin/claude, where it also updates itself). On PATH three
# ways: ENV for processes started without a shell profile (the exec API),
# /etc/profile.d/gc-env.sh for login shells (which reset PATH), and a link in
# /usr/local/bin for everything else.
RUN curl -fsSL https://claude.ai/install.sh | bash -s -- "${CLAUDE_CODE_VERSION}" \
 && ln -sf /root/.local/bin/claude /usr/local/bin/claude
ENV PATH=/root/.local/bin:${PATH}

# The build fails here rather than a machine later, if a tool did not install
# or is not found the way each kind of shell looks for it.
RUN node --version && npm --version && python --version && pip --version && uv --version \
 && python3.14 --version && python3.14 -c 'import ssl, sqlite3, venv' \
 && gcc --version | head -1 && git --version && gh --version | head -1 && rg --version | head -1 \
 && jq --version && codex --version && claude --version && playwright-mcp --version \
 && bash -lc 'command -v claude codex node uv playwright-mcp python3.14 claude-agent-acp codex-acp' \
 && env -i /bin/sh -c 'command -v claude' \
 && rm -rf /root/.codex
# (codex leaves a scratch directory behind when run; left in the image, it
# warns at every start where the machine's disk is an overlay.)

# Claude Code and Codex in the machine have its browser as the MCP server
# `browser`. A client connecting starts only the MCP server (a Node process);
# Chromium starts at the first tool that needs a page. Claude Code starts at
# its prompt: it signs in with CLAUDE_CODE_OAUTH_TOKEN, a secret, and has no
# first-run screens to show. Written after the check above, which removes
# Codex's directory.
# (Written here, not copied: this image's build context is the base image's when a provider builds it.)
RUN printf '%s\n' '{"hasCompletedOnboarding": true,' \
        '  "mcpServers": {"browser": {"type": "http", "url": "http://localhost:8931/mcp"}}}' > /root/.claude.json \
 && mkdir -p /root/.codex \
 && printf '%s\n' '[mcp_servers.browser]' 'url = "http://localhost:8931/mcp"' > /root/.codex/config.toml \
 && python3 -m json.tool /root/.claude.json >/dev/null

WORKDIR /workspace
