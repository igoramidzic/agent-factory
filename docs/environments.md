# Environments: what a repository's commands run in

A task's commands (dependency installs, the agent's own commands, the checks) run in a sandbox. The repository decides what is in that sandbox, using files that repositories already have. Nobody edits the factory to add a language.

This page describes the model loop engine (`AF_AGENT_ENGINE=api`, the default). With the agent CLI engine (`AF_AGENT_ENGINE=cli`, the `local` profile) the agent itself is part of the image, so every task runs in `AF_SANDBOX_IMAGE`, or in a `sandboxImage` from the catalog that also contains the agent; a repository's image, dev container and version files are not used, and its `setup` and `verify` commands are. That image is built by `pnpm sandbox:build` from `deploy/sandbox/Containerfile` on any Debian or Ubuntu base (`AF_SANDBOX_BASE_IMAGE`), including the toolchains image below. See [local.md](local.md).

With `AF_SANDBOX_PROVIDER=process` ([cloud-run.md](cloud-run.md)) there are no images: every task runs in the worker's own, and only the version files, `setup` and `verify` below apply. What that image has, and which version files it can follow, is in [What tasks can use](cloud-run.md#what-tasks-can-use).

## How the environment is chosen

The factory reads the base commit, never the change, so a change cannot pick the environment it is judged in. The first of these that applies wins:

1. **The catalog.** `sandboxImage` on a repo or TLA in `config/factory.yaml`. This is the operator's override.
2. **`.agent-factory.yml` in the repository**:

   ```yaml
   image: registry.example.com/dotnet/sdk:9.0 # any image the container runtime can pull
   ```

3. **A dev container**: `.devcontainer/devcontainer.json` (or `.devcontainer.json`), its `image`. One that relies on `features` or Docker Compose is not used, and the task log says so.
4. **The default image**, where the repository's version files are honoured:

   | File                                                                                          | What happens                                       |
   | --------------------------------------------------------------------------------------------- | -------------------------------------------------- |
   | `rust-toolchain.toml`, `rust-toolchain`                                                       | rustup installs that toolchain and components      |
   | `.nvmrc`, `.node-version`, `.python-version`, `.go-version`, `.ruby-version`, `.java-version` | [mise](https://mise.jdx.dev) installs that version |
   | `.tool-versions`, `mise.toml`                                                                 | mise installs every tool listed, at its version    |
   | `global.json`                                                                                 | that .NET SDK is installed if it is not present    |
   | `Gemfile`, `pom.xml`, `build.gradle`, `bun.lock`, `deno.json` without the tool on the machine | mise installs the current version of the tool      |

The factory does not build Dockerfiles: one named in `.agent-factory.yml` or a dev container is reported in the task log and ignored.

A repository with several toolchains needs nothing special: the default image has the common ones together, and a `.tool-versions` or `mise.toml` pins any mix.

## The default image

`deploy/docker/sandbox.Dockerfile`. It has Node, Rust (with rustfmt and clippy), Go, the .NET SDK, Python with uv and pytest, a C toolchain, and rustup and mise for other versions and tools. Its build ends with a self-test, so a broken toolchain fails the build and not a task.

For local runs with Docker or Podman, build it and name it in `.env`:

```sh
docker build -f deploy/docker/sandbox.Dockerfile -t af-sandbox .
```

```sh
AF_SANDBOX_IMAGE=localhost/af-sandbox
```

## What an image needs

`bash`, `coreutils` and `base64`. If `git` is missing the factory installs it with the image's package manager.

If a declared image cannot be started, the task log says why and the task continues in the default image.

## Checks and setup

Chosen separately, in this order: `setup` and `verify` in the catalog, then in `.agent-factory.yml`, then detection from the repository's files:

| Found                                                                                              | Setup                                                     | Checks                                                                  |
| -------------------------------------------------------------------------------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| `package.json`                                                                                     | install with npm, pnpm or yarn                            | the `lint`, `typecheck` and `test` scripts that exist                   |
| `Cargo.toml`                                                                                       | `cargo fetch`                                             | `cargo fmt --all --check`, `cargo clippy ... -D warnings`, `cargo test` |
| `go.mod`                                                                                           |                                                           | `go vet ./...`, `go test ./...`                                         |
| `*.sln`, `*.csproj`, `global.json`                                                                 | `dotnet restore`                                          | `dotnet build`, `dotnet test`                                           |
| `uv.lock`, `poetry.lock`, `pyproject.toml`, `requirements.txt`, `requirements-dev.txt`, `setup.py` | uv, poetry, or a virtual environment outside the checkout | `ruff check` and `pytest` when the project uses them                    |
| `Makefile` (when nothing else matched)                                                             |                                                           | `make lint`, `make test`                                                |

The bundled images include pytest for commands such as `python3 -m pytest`. A project's virtual environment normally hides system packages. When setup and checks are both detected, the factory tries to import pytest in the environment that will run the tests. If the import fails, it installs pytest there using the configured package source. Declare pytest in the project's test dependencies to pin its version. Custom setup commands must provide any tools their checks need.
