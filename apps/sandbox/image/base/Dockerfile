# syntax=docker/dockerfile:1
#
# gc-sandbox-base: what every GraphCore machine runs, whatever its template.
#
#   gc-init (the entrypoint) supervises dockerd, the router (0.0.0.0:7780) and,
#   behind the router on loopback, the terminal daemon (7781), the browser
#   daemon (7782, one Chromium) and the editor (7783, openvscode-server).
#   gc-run runs detached commands for agents. The agents daemon (7784) drives
#   the coding agents an image installs, and gc-agent is the command for it.
#   The wire protocol is PROTOCOL.md.
#
# Build context: apps/sandbox/image (see build.sh). Builds for linux/amd64
# (production) and linux/arm64 (Apple silicon laptops).
FROM debian:13-slim

ARG DEBIAN_FRONTEND=noninteractive
ARG TARGETARCH

# The machine's own tools. kmod: dockerd loads kernel modules where it may.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        ca-certificates curl git iproute2 kmod libnss3-tools locales procps sudo \
        python3 python3-venv \
 && sed -i 's/^# *\(en_US.UTF-8 UTF-8\)/\1/' /etc/locale.gen \
 && locale-gen \
 && rm -rf /var/lib/apt/lists/*

# Docker Engine from Docker's own repository. Nothing starts at build time, and
# /var/lib/docker must reach the machine empty: the host platform snapshots the
# disk, and dockerd initialises its storage on first start (gc-init starts it).
RUN install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
 && chmod a+r /etc/apt/keyrings/docker.asc \
 && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian trixie stable" \
        > /etc/apt/sources.list.d/docker.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends \
        docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin iptables \
 && rm -rf /var/lib/apt/lists/* /var/lib/docker /var/lib/containerd \
 && install -d -m 0710 /var/lib/docker

# Chromium (the browser daemon drives the distribution's build: one binary for
# both architectures, security updates from Debian) and fonts, so pages in
# other scripts and emoji do not render as boxes.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
        chromium \
        fonts-liberation fonts-dejavu-core fonts-freefont-ttf fonts-noto-color-emoji \
        fonts-ipafont-gothic fonts-wqy-zenhei \
 && rm -rf /var/lib/apt/lists/*

# The editor: openvscode-server, pinned and checked. Upgrading = new version
# and both checksums (sha256 of the release tarballs).
ARG OPENVSCODE_VERSION=1.109.5
ARG OPENVSCODE_SHA256_AMD64=b433bf4f0227321a7014d8460d10a8f958adc0f45aa79bd889e84e65e8f88363
ARG OPENVSCODE_SHA256_ARM64=36d9c14036489b63de84ebace837fcacf7e60e669a0dc715802c5443684ea4dc
RUN arch="${TARGETARCH:-$(dpkg --print-architecture)}" \
 && case "$arch" in \
        amd64) vsarch=x64;   sum="$OPENVSCODE_SHA256_AMD64" ;; \
        arm64) vsarch=arm64; sum="$OPENVSCODE_SHA256_ARM64" ;; \
        *) echo "unsupported architecture: $arch" >&2; exit 1 ;; \
    esac \
 && name="openvscode-server-v${OPENVSCODE_VERSION}-linux-${vsarch}" \
 && curl -fsSL -o /tmp/openvscode.tar.gz \
        "https://github.com/gitpod-io/openvscode-server/releases/download/openvscode-server-v${OPENVSCODE_VERSION}/${name}.tar.gz" \
 && echo "${sum}  /tmp/openvscode.tar.gz" | sha256sum -c - \
 && mkdir -p /opt/openvscode-server \
 && tar -xzf /tmp/openvscode.tar.gz -C /opt/openvscode-server --strip-components=1 --no-same-owner \
 && rm /tmp/openvscode.tar.gz

# The daemons' Python: a venv at /opt/gc, apart from whatever Python the
# template or the user installs. Dependencies first, so editing gcd rebuilds
# only the last layers.
COPY gcd/requirements.txt /opt/gc/src/requirements.txt
RUN python3 -m venv /opt/gc \
 && /opt/gc/bin/pip install --no-cache-dir --disable-pip-version-check -r /opt/gc/src/requirements.txt \
 && echo /opt/gc/src > "$(/opt/gc/bin/python -c 'import sysconfig; print(sysconfig.get_paths()["purelib"])')/gcd.pth"

COPY gcd /opt/gc/src/gcd
COPY base/gc-init base/gc-run base/gc-agent /usr/local/bin/
COPY base/profile.d/ /etc/profile.d/
COPY base/gitconfig /etc/gitconfig
# The editor's settings for everyone who opens it in this machine: its theme follows the viewer's
# system, and it opens on the files, with no welcome page and no chat panel. A person's own settings
# (kept by their browser) still win.
COPY base/editor-settings.json /root/.openvscode-server/data/Machine/settings.json
# Interactive shells that are not login shells (the editor's terminals) read
# /etc/bash.bashrc, not /etc/profile.d. Login shells read it too, after /etc/profile.
COPY base/bashrc /tmp/gc-bashrc
RUN chmod 0755 /usr/local/bin/gc-init /usr/local/bin/gc-run /usr/local/bin/gc-agent \
 && chmod 0644 /etc/profile.d/gc-env.sh /etc/profile.d/gc-secrets.sh /etc/gitconfig \
 && cat /tmp/gc-bashrc >> /etc/bash.bashrc && rm /tmp/gc-bashrc \
 && /opt/gc/bin/python -m compileall -q /opt/gc/src/gcd \
 && install -d -m 0755 /var/lib/gc /var/log/gc /workspace \
 && install -d -m 0700 /var/lib/gc/runs

# IS_SANDBOX: Claude Code runs as root here, and asks for this to do so.
ENV LANG=en_US.UTF-8 \
    IS_SANDBOX=1

WORKDIR /workspace
# No CMD: gc-init ignores its arguments and runs nothing it is given.
ENTRYPOINT ["/usr/local/bin/gc-init"]
