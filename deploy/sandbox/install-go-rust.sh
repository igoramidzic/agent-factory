#!/bin/bash
# Run after installing the site's CA certificates. Keep toolchains supplied by a custom base.
set -euo pipefail

install_go() {
  command -v go >/dev/null && return 0
  version=$(curl -fsSL 'https://go.dev/VERSION?m=text' | sed -n '1p')
  arch=$(dpkg --print-architecture)
  curl -fsSL "https://go.dev/dl/${version}.linux-${arch}.tar.gz" | tar -xz -C /usr/local
}

install_rust() {
  command -v cargo >/dev/null && command -v rustc >/dev/null && return 0
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path \
    --profile minimal --component rustfmt,clippy --default-toolchain stable
}

# The sandbox installs both together. Kaniko snapshots each toolchain separately.
case ${1-both} in
  go) install_go ;;
  rust) install_rust ;;
  both) install_go; install_rust ;;
  *) echo "Usage: $0 [go|rust|both]" >&2; exit 2 ;;
esac
