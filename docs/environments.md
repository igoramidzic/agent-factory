# Toolchains and repository setup

[Saved environments](saved-environments.md) select repositories and a toolchain. The service reads and edits committed files without creating a checkout. The first shell command starts a [workspace](saved-environments.md#what-stays-alive), checks out the pinned commit, runs setup and restores the saved draft. Later commands can reuse the installed tools.

## How the environment is chosen

For Docker and Podman, the service chooses the image before running repository code.

1. A catalog `sandboxImage` on the repository takes priority.
2. A specific environment profile uses the matching operator image, or `AF_SANDBOX_IMAGE` when that profile has no configured image.
3. **Automatic** considers regular filenames in the pinned root. A single recognized family selects its configured image. Mixed, unknown or truncated trees use the universal image. Missing automatic choices fall back to the universal image, then `AF_SANDBOX_IMAGE`.

The [selector](../packages/adapters/src/environment-image.ts) recognizes Node.js (`package.json`), Python (for example `pyproject.toml` and `requirements.txt`) .NET (for example `global.json`, project files and solutions), Rust (`Cargo.toml`) and Go (`go.mod` or `go.work`). Operators can configure `AF_ENVIRONMENT_NODE_IMAGE`, `AF_ENVIRONMENT_PYTHON_IMAGE`, `AF_ENVIRONMENT_DOTNET_IMAGE`, `AF_ENVIRONMENT_RUST_IMAGE`, `AF_ENVIRONMENT_GO_IMAGE` and `AF_ENVIRONMENT_UNIVERSAL_IMAGE`. Local profile builds are [discovered at startup](saved-environments.md#local-setup).

With [Cloud Run sandboxes](cloud-run.md#isolated-shell-commands-with-cloud-run-sandboxes) the same choice selects a sandbox template named `node`, `python`, `dotnet`, `rust`, `go` or `universal`. The image settings above have no effect. A repository with a catalog `sandboxImage` runs in `universal`.

The [development process shell](cloud-run.md#temporary-dev-shell-commands) uses tools installed in the service. Image settings have no effect there.

## The default image

Local `pnpm dev` builds [the sandbox image](../deploy/sandbox/Containerfile) on first use. Run `pnpm sandbox:build` to rebuild. The cloud profile defaults to `node:24-bookworm` with the container provider. [An example image](../deploy/docker/sandbox.Dockerfile) adds common toolchains.

An image needs Bash, Git, Node and the tools the repository uses. Keep credentials out of images and mounts. Restrict network access to approved destinations. Setup and command scripts can reach whatever the workspace network allows.

## Checks and setup

The [setup planner](../packages/core/src/pipeline/verify.ts) reads the pinned base before draft files are applied. A catalog `setup` or `verify` entry selects catalog overrides. Otherwise the planner looks for `.agent-factory.yml` in the repository root. Missing setup instructions use automatic detection. An explicit `setup: []` skips automatic installation.

```yaml
setup:
  - pnpm install --frozen-lockfile
```

Detection considers installed toolchain helpers and root manifests. Examples include `npm ci` for a package lock, `pnpm install --frozen-lockfile` for a pnpm lock, `cargo fetch`, `dotnet restore` and Python environment setup. A step has `AF_VERIFY_TIMEOUT_SECONDS` seconds (default 900). A failure stops the setup sequence and adds a diagnostic to the first command. Check its output before relying on results.

Ask chat to run focused checks. A `verify` list does not start a separate publication test run. Publication records matching chat checks. The repository's CI configuration decides what runs after a push.
