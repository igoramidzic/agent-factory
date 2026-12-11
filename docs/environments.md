# Environments: what a repository's commands run in

A task's commands (dependency installs, the agent's own commands, the checks) run in a sandbox.

**With the agent CLI engine (`AF_AGENT_ENGINE=cli`, the default on this branch)** the agent itself is part of the image, so the image is the deployment's to choose: every task runs in `AF_SANDBOX_IMAGE`, or in the `sandboxImage` the catalog gives a repo or TLA (which must also contain the agent). A repository's `.agent-factory.yml` image, Dockerfile, dev container and version files are not used to pick or change the environment; its `setup` and `verify` commands are. To give tasks more toolchains, build the sandbox image on a bigger base: see [The default image](#the-default-image).

**With the model loop engine (`AF_AGENT_ENGINE=api`)** the repository decides what is in the sandbox, using files that repositories already have, as the rest of this page describes. Nobody edits the factory to add a language.

## How the environment is chosen

The factory reads the base commit, never the change, so a change cannot pick the environment it is judged in. The first of these that applies wins:

1. **The catalog.** `sandboxImage` on a repo or TLA in `config/factory.yaml`. This is the operator's override.
2. **`.agent-factory.yml` in the repository**, with one of:

   ```yaml
   image: mcr.microsoft.com/dotnet/sdk:9.0 # any public image
   ```

   ```yaml
   dockerfile: ci/agent/Dockerfile # built once, then reused
   context: ci/agent # optional; defaults to the Dockerfile's folder
   ```

3. **A dev container**: `.devcontainer/devcontainer.json` (or `.devcontainer.json`). Its `image`, or its `build.dockerfile` and `build.context`, are used as above. A dev container that relies on `features` or Docker Compose is not used, and the task log says so.
4. **The default image**, where the repository's version files are honoured:

   | File                                                                                          | What happens                                       |
   | --------------------------------------------------------------------------------------------- | -------------------------------------------------- |
   | `rust-toolchain.toml`, `rust-toolchain`                                                       | rustup installs that toolchain and components      |
   | `.nvmrc`, `.node-version`, `.python-version`, `.go-version`, `.ruby-version`, `.java-version` | [mise](https://mise.jdx.dev) installs that version |
   | `.tool-versions`, `mise.toml`                                                                 | mise installs every tool listed, at its version    |
   | `global.json`                                                                                 | that .NET SDK is installed if it is not present    |
   | `Gemfile`, `pom.xml`, `build.gradle`, `bun.lock`, `deno.json` without the tool on the machine | mise installs the current version of the tool      |

A repository with several toolchains needs nothing special: the default image has the common ones together, and a `.tool-versions` or `mise.toml` pins any mix.

## The default image

`pnpm sandbox:build` builds `agent-factory-sandbox:latest` from `deploy/sandbox/Containerfile`: a base image plus the agent CLI. The base is Node on Debian unless `AF_SANDBOX_BASE_IMAGE` names another.

`deploy/sandbox/toolchains.Containerfile` is a base with more in it: Node, Rust (with rustfmt and clippy), Go, the .NET SDK, Python with uv, a C toolchain, rustup and mise for other versions and tools, and BuildKit. Its build ends with a self-test, so a broken toolchain fails the build and not a task. To use it, build it once and name it as the base:

```sh
podman build -f deploy/sandbox/toolchains.Containerfile -t af-toolchains deploy/sandbox
```

```sh
# .env
AF_SANDBOX_BASE_IMAGE=localhost/af-toolchains
```

```sh
pnpm sandbox:build
```

It downloads a great deal from the public internet, so on a restricted network a base image from your own registry that already has your toolchains is the easier route. The combination has not been built on this branch.

## Repositories with a Dockerfile

When the environment is a Dockerfile, the factory builds it inside a sandbox with BuildKit, pushes the result to the sandbox provider's image store, and starts the task's sandbox from it. The image is stored under a key made from the Dockerfile and the committed content of its build context, so:

- it is built once and reused by every later task, until the Dockerfile or something in its context changes;
- keeping the Dockerfile in a folder of its own (the default context) means ordinary code changes never rebuild it. A context of `.` rebuilds on every commit.

The sandbox that did the build held push credentials, so it is destroyed and never given to an agent. Build steps run in containers of their own and cannot read those credentials.

No sandbox provider on this branch has an image store, so a `dockerfile:` is reported in the task log and the default image is used.

## What an image needs

`bash`, `coreutils` and `base64`. If `git` is missing the factory installs it with the image's package manager. With the agent CLI engine it also needs the agent, and `setsid` and `pgrep` (util-linux, procps) so a steered agent can be stopped with everything it started.

If a declared image cannot be started, or a build fails, the task log says why and the task continues in the default image.

## Checks and setup

Chosen separately, in this order: `setup` and `verify` in the catalog, then in `.agent-factory.yml`, then detection from the repository's files:

| Found                                                          | Setup                                                     | Checks                                                                  |
| -------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| `package.json`                                                 | install with npm, pnpm or yarn                            | the `lint`, `typecheck` and `test` scripts that exist                   |
| `Cargo.toml`                                                   | `cargo fetch`                                             | `cargo fmt --all --check`, `cargo clippy ... -D warnings`, `cargo test` |
| `go.mod`                                                       |                                                           | `go vet ./...`, `go test ./...`                                         |
| `*.sln`, `*.csproj`, `global.json`                             | `dotnet restore`                                          | `dotnet build`, `dotnet test`                                           |
| `uv.lock`, `poetry.lock`, `pyproject.toml`, `requirements.txt` | uv, poetry, or a virtual environment outside the checkout | `ruff check` and `pytest` when the project uses them                    |
| `Makefile` (when nothing else matched)                         |                                                           | `make lint`, `make test`                                                |
