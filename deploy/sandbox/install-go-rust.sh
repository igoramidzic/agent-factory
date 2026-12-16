#!/bin/bash
# Run after installing the site's CA certificates. Keep toolchains supplied by a custom base.
set -euo pipefail

if ! command -v go >/dev/null; then
  version=$(curl -fsSL 'https://go.dev/VERSION?m=text' | sed -n '1p')
  arch=$(dpkg --print-architecture)
  curl -fsSL "https://go.dev/dl/${version}.linux-${arch}.tar.gz" | tar -xz -C /usr/local
fi

if ! command -v cargo >/dev/null || ! command -v rustc >/dev/null; then
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path \
    --profile minimal --component rustfmt,clippy --default-toolchain stable
fi
