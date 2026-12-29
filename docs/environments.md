# Toolchains and repository setup

A chat reads and edits committed files without a checkout. Its first command starts a [workspace](projects.md#what-stays-alive): the service checks out the pinned commit, runs setup and applies the saved draft. Later commands reuse what setup installed.

## How the environment is chosen

With Docker or Podman, the service picks an image before any repository code runs.

1. A `sandboxImage` on the repository or its team in the catalog.
2. The image of the [project type](projects.md), when the project sets one.
3. With **Automatic**, the image of the only toolchain that the files in the repository's root point to. Mixed and unrecognized repositories use the universal image, and so does a toolchain that has none of its own.

A chat has one image for all its repositories. When they would each get another one, it is the universal image, so build that one with every toolchain that your projects combine. A `sandboxImage` counts as long as no other repository of the chat names a different one.

`AF_SANDBOX_IMAGE` fills in wherever an image is not configured.

The [selector](../packages/adapters/src/environment-image.ts) recognizes Node.js (`package.json`), Python (`pyproject.toml`, `requirements.txt` and similar), .NET (`global.json`, solutions and projects), Rust (`Cargo.toml`) and Go (`go.mod`, `go.work`). Operators set the images in `AF_ENVIRONMENT_NODE_IMAGE`, `AF_ENVIRONMENT_PYTHON_IMAGE`, `AF_ENVIRONMENT_DOTNET_IMAGE`, `AF_ENVIRONMENT_RUST_IMAGE`, `AF_ENVIRONMENT_GO_IMAGE` and `AF_ENVIRONMENT_UNIVERSAL_IMAGE`.

- With [Cloud Run sandboxes](cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes), the same choice selects a sandbox template named `node`, `python`, `dotnet`, `rust`, `go` or `universal`. The image settings have no effect, and a repository with a `sandboxImage` runs in `universal`.
- The [development process shell](cloud-run.md#temporary-dev-shell-commands) uses the tools installed in the service.

## Images

An image needs Bash, Git, Node, `pgrep`, `setsid` and the tools the repository uses. Keep credentials out of images and mounts: setup and commands can read both, and reach whatever the workspace network allows.

- **The default local image.** `pnpm dev` builds [it](../deploy/sandbox/Containerfile) on first use, and `pnpm sandbox:build` rebuilds it. It has Node.js, Python, Go and Rust.
- **One image per toolchain.** `pnpm environments:build` builds [all five](../deploy/profiles/Containerfile), or only those you name, such as `pnpm environments:build node python`. It uses Podman unless `AF_SANDBOX_RUNTIME=docker` is set in the shell. The local API finds these images when it starts, so restart it afterwards. An image set in `.env` wins. To build from other registries or versions, set `AF_BUILD_NODE_BASE`, `AF_BUILD_DOTNET_BASE`, `AF_BUILD_RUST_BASE`, `AF_BUILD_GO_BASE` or `AF_BUILD_PNPM_VERSION` in the shell.
- **The cloud profile** defaults to `node:24-bookworm` with a container provider. [An example image](../deploy/docker/sandbox.Dockerfile) adds .NET, uv and mise.

## Setup

Setup comes from the first of these that exists, always read from the pinned commit and before the draft is applied.

1. `setup` on the repository in the catalog.
2. `setup` in `.agent-factory.yml` in the repository's root.
3. [Detection](../packages/core/src/pipeline/setup.ts) from the files in the root: for example `npm ci` for a package lock, `pnpm install --frozen-lockfile` for a pnpm lock, `cargo fetch`, `dotnet restore`, or a Python environment with the project's requirements. Pinned toolchain versions are installed first where the image has `rustup`, `dotnet-install.sh` or `mise`.

```yaml
setup:
  - pnpm install --frozen-lockfile
```

In a chat with several repositories, each has its own setup. It runs before the first command that starts in its folder or changes to it, such as `cd api && npm test`. A command that only looks at files installs nothing.

`setup: []` turns setup off. Each command has `AF_VERIFY_TIMEOUT_SECONDS` seconds (default 300). A command that fails ends setup but not the chat's command, and its output appears at the top of that command's result. Read it before trusting a check.

Setup installs. It runs no tests: ask the chat for the checks you want. After a push, the repository's own CI decides what runs.
