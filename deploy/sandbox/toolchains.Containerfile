# A base for the sandbox image with the common toolchains in it. Build it, then
# name it as AF_SANDBOX_BASE_IMAGE so that deploy/sandbox/Containerfile adds the
# agent CLI on top (docs/environments.md).
#
# It carries the common toolchains at their current versions, and two things that
# make the rest work without editing this file:
#   - rustup and mise, which install the exact versions a repository pins
#     (rust-toolchain.toml, .nvmrc, .python-version, .tool-versions, mise.toml, ...);
#   - BuildKit, which builds a repository's own Dockerfile into an image.
FROM node:24-bookworm

ARG TARGETARCH=amd64

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential pkg-config libssl-dev cmake \
    python3 python3-pip python3-venv python-is-python3 \
    jq ripgrep unzip zip xz-utils libicu72 \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable

ENV RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    MISE_DATA_DIR=/usr/local/share/mise \
    MISE_CACHE_DIR=/var/cache/mise \
    MISE_YES=1 \
    MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS=node,python,go,ruby,java,terraform,bun,deno \
    DOTNET_ROOT=/usr/local/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    PATH=/usr/local/share/mise/shims:/usr/local/cargo/bin:/usr/local/go/bin:/usr/local/dotnet:$PATH

# Sandbox commands run in a login shell, which resets PATH: repeat the environment there.
RUN printf '%s\n' \
    'export RUSTUP_HOME=/usr/local/rustup CARGO_HOME=/usr/local/cargo' \
    'export MISE_DATA_DIR=/usr/local/share/mise MISE_CACHE_DIR=/var/cache/mise MISE_YES=1' \
    'export MISE_IDIOMATIC_VERSION_FILE_ENABLE_TOOLS=node,python,go,ruby,java,terraform,bun,deno' \
    'export DOTNET_ROOT=/usr/local/dotnet DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1' \
    'export PATH=/usr/local/share/mise/shims:/usr/local/cargo/bin:/usr/local/go/bin:/usr/local/dotnet:$PATH' \
    > /etc/profile.d/af-toolchains.sh

# Rust: stable, with rustfmt and clippy. rustup installs a pinned toolchain on first use.
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \
    | sh -s -- -y --no-modify-path --profile default --default-toolchain stable \
  && chmod -R a+rwX /usr/local/rustup /usr/local/cargo

# Go: the current release.
RUN GO_VERSION="$(curl -fsSL 'https://go.dev/VERSION?m=text' | head -1)" \
  && curl -fsSL "https://go.dev/dl/${GO_VERSION}.linux-${TARGETARCH}.tar.gz" | tar -xz -C /usr/local

# .NET: the current LTS SDK. Other versions install side by side (see `af-dotnet` below).
RUN curl -fsSL https://dot.net/v1/dotnet-install.sh -o /usr/local/bin/dotnet-install.sh \
  && chmod +x /usr/local/bin/dotnet-install.sh \
  && dotnet-install.sh --channel LTS --install-dir /usr/local/dotnet --no-path

# Python tooling beyond pip.
RUN curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin UV_NO_MODIFY_PATH=1 sh

# mise: installs any other tool or version a repository asks for.
RUN curl -fsSL https://mise.run | MISE_INSTALL_PATH=/usr/local/bin/mise sh \
  && mkdir -p /usr/local/share/mise/shims /var/cache/mise

# BuildKit, to build a repository's Dockerfile inside a sandbox.
RUN BUILDKIT_VERSION="$(curl -fsSL -o /dev/null -w '%{url_effective}' https://github.com/moby/buildkit/releases/latest | sed 's#.*/##')" \
  && curl -fsSL "https://github.com/moby/buildkit/releases/download/${BUILDKIT_VERSION}/buildkit-${BUILDKIT_VERSION}.linux-${TARGETARCH}.tar.gz" \
    | tar -xz -C /usr/local

# Fail the build, not a task, if a toolchain is broken or a pinned version is not honoured.
RUN bash -lc 'set -e; node --version; cargo --version; cargo clippy --version; rustfmt --version; \
    go version; dotnet --version; python --version; uv --version; mise --version; buildctl --version; \
    mkdir /tmp/pin && cd /tmp/pin && echo 20 > .nvmrc && mise install && node --version | grep -q "^v20\." \
    && cd / && rm -rf /tmp/pin && mise uninstall --all node >/dev/null 2>&1 || true; rm -rf /usr/local/share/mise/shims/* /var/cache/mise/*'
