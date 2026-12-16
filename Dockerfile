# The whole factory as one container on one port: the API, the web app it serves,
# and the worker, with tasks running as processes inside this same container
# (AF_SANDBOX_PROVIDER=process). For a platform that runs one container per
# service and has no container runtime to give the worker: Cloud Run and the
# like. See docs/cloud-run.md.
#
# Nothing about any one organisation is in this file. What a deployment has to
# change is marked SITE.

# SITE 1: the base image. Any Debian-based Node.js 24 image, from the registry
# the build may pull from.
ARG BASE_IMAGE=node:24-slim
FROM ${BASE_IMAGE}

ENV APP_HOME=/app
WORKDIR $APP_HOME

# git and bash: the pipeline's own needs. procps and util-linux: stopping a command
# with everything it started, and `script` for AF_AGENT_PTY.
RUN apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends \
      bash ca-certificates curl git jq procps ripgrep util-linux && \
    rm -rf /var/lib/apt/lists/*

# PostgreSQL, for AF_DB_EMBEDDED below: a database inside this container, for a
# deployment whose own database is not ready yet. Debian would also create and
# start a cluster of its own on install; it is told not to.
RUN mkdir -p /etc/postgresql-common/createcluster.d && \
    echo "create_main_cluster = false" > /etc/postgresql-common/createcluster.d/no-main-cluster.conf && \
    apt-get update && \
    apt-get install -y --no-install-recommends postgresql && \
    rm -rf /var/lib/apt/lists/*

# What tasks need beyond Node: they run inside this container, so a tool that is not
# here is "command not found" for the agent. Python with pip and venv, and a compiler
# for the npm and Python packages that build native code. libicu: .NET needs it.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      build-essential pkg-config libssl-dev unzip xz-utils zip \
      python-is-python3 python3 python3-dev python3-pip python3-venv \
      libicu-dev && \
    rm -rf /var/lib/apt/lists/*

# SITE 2: the organisation's root certificates, for a network that re-signs TLS.
# Every *.crt (PEM) in deploy/cloud-run/certs/ is trusted by the system, Node and git.
COPY deploy/cloud-run/certs/ /usr/local/share/ca-certificates/site/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt

# SITE 5: the .NET SDKs tasks can use, as release channels, installed side by side.
# DOTNET_INSTALL_URL is Microsoft's install script and DOTNET_FEED where it downloads
# the SDKs from: name a mirror of each where the build cannot reach Microsoft, or set
# DOTNET_CHANNELS to nothing for an image without .NET.
ARG DOTNET_CHANNELS="8.0 10.0"
ARG DOTNET_INSTALL_URL=https://dot.net/v1/dotnet-install.sh
ARG DOTNET_FEED=https://builds.dotnet.microsoft.com/dotnet
ENV DOTNET_ROOT=/usr/local/dotnet
ENV PATH=$DOTNET_ROOT:$PATH
# Install as the task user so future pinned SDKs can share this directory.
RUN install -d -o node -g node "$DOTNET_ROOT" && \
    if [ -n "$DOTNET_CHANNELS" ]; then \
      curl -fsSL "$DOTNET_INSTALL_URL" -o /usr/local/bin/dotnet-install.sh && \
      chmod 755 /usr/local/bin/dotnet-install.sh; \
    fi

# Give each default SDK its own Kaniko snapshot before Go and Rust expand the
# filesystem. Keep the original channel order for the shared dotnet host.
USER node
RUN set -ef; set -- $DOTNET_CHANNELS; \
    if [ "$#" -gt 0 ]; then \
      dotnet-install.sh --channel "$1" --install-dir "$DOTNET_ROOT" --no-path \
        --azure-feed "$DOTNET_FEED"; \
    fi
RUN set -ef; set -- $DOTNET_CHANNELS; \
    if [ "$#" -gt 0 ]; then shift; fi; \
    for channel do \
      dotnet-install.sh --channel "$channel" --install-dir "$DOTNET_ROOT" --no-path \
        --azure-feed "$DOTNET_FEED"; \
    done
USER root

ENV CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup
ENV PATH="$CARGO_HOME/bin:/usr/local/go/bin:$PATH"
COPY deploy/sandbox/install-go-rust.sh /tmp/install-go-rust.sh
RUN bash /tmp/install-go-rust.sh go
# Limit rustup's unpacking buffers to 210 MiB and use one I/O thread while
# sharing the build container with Kaniko. Leave runtime rustup defaults alone.
RUN RUSTUP_IO_THREADS=1 RUSTUP_UNPACK_RAM=220200960 bash /tmp/install-go-rust.sh rust \
    && chown -R node:node "$CARGO_HOME" "$RUSTUP_HOME"

# A task's commands get a clean environment and a login shell, not this image's
# variables: what they need is said here. Debian's pip refuses to install outside a
# virtual environment unless told otherwise; here that only fills the user's own folder.
RUN printf '%s\n' \
      "export DOTNET_ROOT=$DOTNET_ROOT DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1" \
      'export PIP_BREAK_SYSTEM_PACKAGES=1 PIP_DISABLE_PIP_VERSION_CHECK=1' \
      'export CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup' \
      'export PATH="$HOME/.local/bin:$CARGO_HOME/bin:/usr/local/go/bin:$DOTNET_ROOT:$PATH"' \
      > /etc/profile.d/af-toolchains.sh

# pnpm, at the version package.json pins.
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

# Not root: the image's own user (UID 1000 in the official Node images).
RUN chown node:node $APP_HOME
USER node
ENV HOME=/home/node \
    PATH=/home/node/.local/bin:$PATH

COPY --chown=node:node pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/api/package.json apps/api/
COPY --chown=node:node apps/worker/package.json apps/worker/
COPY --chown=node:node apps/cli/package.json apps/cli/
COPY --chown=node:node apps/mcp-server/package.json apps/mcp-server/
COPY --chown=node:node apps/web/package.json apps/web/
COPY --chown=node:node packages/core/package.json packages/core/
COPY --chown=node:node packages/db/package.json packages/db/
COPY --chown=node:node packages/client/package.json packages/client/
COPY --chown=node:node packages/scm-git/package.json packages/scm-git/
COPY --chown=node:node packages/scm-gitlab/package.json packages/scm-gitlab/
COPY --chown=node:node packages/sandbox-docker/package.json packages/sandbox-docker/
COPY --chown=node:node packages/sandbox-process/package.json packages/sandbox-process/
# tsx is a dev dependency, and it is what runs the services.
# pnpm and Kaniko share the build container's memory. Bound the installer
# workers and discard its download store before Kaniko snapshots this layer.
RUN store="$(mktemp -d)" && \
    RAYON_NUM_THREADS=2 TOKIO_WORKER_THREADS=2 \
      pnpm install --frozen-lockfile --prod=false --network-concurrency=4 --store-dir="$store" && \
    rm -rf "$store"

# SITE 3: the agent CLI that does the coding, installed for the user above. The
# default is the Antigravity CLI's own installer; give another command where that
# address cannot be reached from the build, or `true` to install nothing.
ARG AGENT_INSTALL="curl -fsSL https://antigravity.google/cli/install.sh | bash"
RUN bash -c "set -o pipefail; ${AGENT_INSTALL}"

# Fail the build, not a task, if a tool is missing: asked the way a task asks, as its
# user, in a login shell with a clean environment.
RUN env -i HOME="$HOME" CHANNELS="$DOTNET_CHANNELS" bash -lc 'set -e; \
    node --version; npm --version; git --version; gcc --version; make --version; \
    go version; rustc --version; cargo --version; rustfmt --version; cargo clippy --version; \
    python --version; python3 -m pip --version; \
    python3 -m venv /tmp/check-venv; /tmp/check-venv/bin/pip --version; rm -rf /tmp/check-venv; \
    test -w "$DOTNET_ROOT"; \
    for channel in $CHANNELS; do \
      dotnet --list-sdks | grep "^${channel%.*}\." || { echo "No .NET SDK $channel"; exit 1; }; \
    done'

COPY --chown=node:node . .
RUN RAYON_NUM_THREADS=2 TOKIO_WORKER_THREADS=2 pnpm --filter @af/web build

# How this container runs the factory. Every one of these can be set again by the
# platform; secrets (DATABASE_URL, GITLAB_TOKEN, AF_BOOTSTRAP_TOKEN) come only from there.
ENV NODE_ENV=production \
    PORT=8080 \
    AF_API_HOST=0.0.0.0 \
    AF_AUTH_PROVIDER=token \
    AF_AGENT_ENGINE=cli \
    AF_AGENT_CLI=antigravity \
    AF_SANDBOX_PROVIDER=process \
    AF_WEB_DIR=apps/web/dist \
    AF_DATA_DIR=/tmp/agent-factory \
    AF_CONFIG_PATH=deploy/cloud-run/factory.yaml \
    AF_WORKER_CONCURRENCY=1

# The database: a PostgreSQL server started inside this container, empty, at every
# start (scripts/start.mjs). Everything the factory stored is lost when the container
# stops, and DATABASE_URL and the AF_DB_* settings are not used. Set AF_DB_EMBEDDED
# to false on the platform to use the database those settings name.
ENV AF_DB_EMBEDDED=true

# SITE 4: the proxy this container reaches the outside through, if there is one.
# Uncomment and fill in. NO_PROXY must keep the metadata server and internal hosts direct.
# ENV HTTP_PROXY=http://proxy.example.com:80 \
#     HTTPS_PROXY=http://proxy.example.com:80 \
#     http_proxy=http://proxy.example.com:80 \
#     https_proxy=http://proxy.example.com:80 \
#     NO_PROXY=localhost,127.0.0.1,.internal,169.254.169.254,metadata.google.internal \
#     no_proxy=localhost,127.0.0.1,.internal,169.254.169.254,metadata.google.internal \
#     NODE_USE_ENV_PROXY=1 \
#     AF_SANDBOX_ENV=HTTP_PROXY,HTTPS_PROXY,http_proxy,https_proxy,NO_PROXY,no_proxy

EXPOSE 8080
CMD ["node", "scripts/start.mjs"]
