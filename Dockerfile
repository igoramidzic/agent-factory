# The API serves the web app and runs chat work on one port.
# The process provider defaults to no shell. Development deployments may
# explicitly allow commands in the service container. See docs/cloud-run.md.
#
# Nothing about any one organisation is in this file. What a deployment has to
# change is marked SITE.

# SITE 1: the base image. Any Debian-based Node.js 24 image, from the registry
# the build may pull from.
ARG BASE_IMAGE=node:24-slim
FROM ${BASE_IMAGE}

ENV APP_HOME=/app
WORKDIR $APP_HOME

# git and bash: repository access and workspace commands. procps and util-linux: stopping a command
# with everything it started. openssl: certificates for the simulated GitLab of the chat evaluator.
RUN apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends \
      bash ca-certificates curl git jq openssl procps ripgrep util-linux && \
    rm -rf /var/lib/apt/lists/*

# Tools for optional dev commands. A tool that is not
# here is "command not found" for the agent. Python with pip and venv, and a compiler
# for the npm and Python packages that build native code. libicu: .NET needs it.
RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      build-essential pkg-config libssl-dev unzip xz-utils zip \
      python-is-python3 python3 python3-dev python3-pip python3-pytest python3-venv \
      libicu-dev && \
    rm -rf /var/lib/apt/lists/*

# SITE 2: the organisation's root certificates, for a network that re-signs TLS.
# Every *.crt (PEM) in deploy/cloud-run/certs/ is trusted by the system, Node and git.
COPY deploy/cloud-run/certs/ /usr/local/share/ca-certificates/site/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt \
    SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt

# Loaded into every Cloud Run sandbox that has network. The source says why.
COPY deploy/sandbox/tcp-mss.c /tmp/tcp-mss.c
RUN gcc -shared -fPIC -O2 -nostdlib -o /usr/local/lib/af-tcp-mss.so /tmp/tcp-mss.c && \
    rm /tmp/tcp-mss.c && \
    test -z "$(LD_PRELOAD=/usr/local/lib/af-tcp-mss.so /bin/true 2>&1)"

# SITE 5: the .NET SDKs tasks can use, as release channels, installed side by side.
# DOTNET_INSTALL_URL is Microsoft's install script and DOTNET_FEED where it downloads
# the SDKs from: name a mirror of each where the build cannot reach Microsoft, or set
# DOTNET_CHANNELS to nothing for an image without .NET.
ARG DOTNET_CHANNELS="10.0"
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

# Snapshot the default SDK separately from any extra channels before Go and Rust expand the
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
# NODE_ENV=production is for the API. As a sandbox template's image, it would reach
# commands and make package managers skip development dependencies.
RUN printf '%s\n' \
      'unset NODE_ENV' \
      "export DOTNET_ROOT=$DOTNET_ROOT DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1" \
      'export PIP_BREAK_SYSTEM_PACKAGES=1 PIP_DISABLE_PIP_VERSION_CHECK=1' \
      'export CARGO_HOME=/usr/local/cargo RUSTUP_HOME=/usr/local/rustup' \
      'export PATH="$HOME/.local/bin:$CARGO_HOME/bin:/usr/local/go/bin:$DOTNET_ROOT:$PATH"' \
      > /etc/profile.d/af-toolchains.sh

# pnpm, at the version package.json pins.
COPY package.json ./
RUN npm install -g "$(node -p "require('./package.json').packageManager")"

# Not root: the image's own user (UID 1000 in the official Node images).
# /workspace: checkouts, when this image is also a Cloud Run sandbox template.
RUN chown node:node $APP_HOME && install -d -o node -g node /workspace
USER node
ENV HOME=/home/node \
    PATH=/home/node/.local/bin:$PATH

# Fail the build, not a task, if a tool is missing: asked the way a task asks, as its
# user, in a login shell with a clean environment.
RUN env -i HOME="$HOME" CHANNELS="$DOTNET_CHANNELS" bash -lc 'set -e; \
    node --version; npm --version; git --version; gcc --version; make --version; \
    go version; rustc --version; cargo --version; rustfmt --version; cargo clippy --version; \
    python --version; python -m pytest --version; python3 -m pytest --version; pytest --version; python3 -m pip --version; \
    python3 -m venv /tmp/check-venv; /tmp/check-venv/bin/pip --version; rm -rf /tmp/check-venv; \
    test -w "$DOTNET_ROOT"; \
    for channel in $CHANNELS; do \
      dotnet --list-sdks | grep "^${channel%.*}\." || { echo "No .NET SDK $channel"; exit 1; }; \
    done'

# Keep Vite, React and their dependencies out of Kaniko's final snapshot.
# Reuse the download store within this RUN, then keep only the server dependency
# trees and root tsx (scripts/start.mjs). Skip the root Husky prepare hook.
# Auto review and the evaluator of the chats are in here for AF_START_ROLES=api,auto-review,chat-evaluator.
# The evaluator starts the job of the index for its test chats, so that is in here, too.
COPY --chown=node:node . .
RUN export RAYON_NUM_THREADS=1 TOKIO_WORKER_THREADS=1 && \
    store="$(mktemp -d)" && \
    pnpm --filter @af/web... --filter @af/admin... install --frozen-lockfile --prod=false \
      --network-concurrency=2 --store-dir="$store" && \
    pnpm --filter @af/web --filter @af/admin build && \
    rm -rf node_modules apps/*/node_modules packages/*/node_modules && \
    pnpm --filter . --filter-prod @af/api... --filter-prod @af/auto-review... \
      --filter-prod @af/chat-evaluator... --filter-prod @af/codebase-index-job... \
      install --frozen-lockfile --prod --ignore-scripts --network-concurrency=2 --store-dir="$store" && \
    rm -rf "$store"

# How this container runs the factory. Every one of these can be set again by the
# platform; secrets (DATABASE_URL, GITLAB_TOKEN, AF_BOOTSTRAP_TOKEN) come only from there.
ENV NODE_ENV=production \
    PORT=8080 \
    AF_API_HOST=0.0.0.0 \
    AF_AUTH_PROVIDER=token \
    AF_SANDBOX_PROVIDER=process \
    AF_WEB_DIR=apps/web/dist \
    AF_DATA_DIR=/tmp/agent-factory \
    AF_CONFIG_PATH=deploy/cloud-run/factory.yaml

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
