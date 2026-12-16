# Agent Factory

Use this guide across the monorepo and read any nearer `AGENTS.md` for the files you change. Run commands from the repository root.

## Getting started

- Use Node 24 (`.nvmrc`) and the pnpm version pinned in `package.json`. Install with `pnpm install`.
- For a local stack, read [docs/local.md](docs/local.md) before running `pnpm dev`. It can create local configuration and start containers. Local tasks can push branches using your git credentials. Use `pnpm dev:stop` to stop the stack.
- Keep credentials, local catalogs and runtime state out of commits. Document configuration changes in the relevant tracked examples. Check both profiles in `packages/core/src/config.ts` and preserve explicit overrides.

## Where changes belong

- Put domain rules, pipeline steps and port interfaces in `packages/core`. Implement ports in the database, SCM and sandbox packages. Wire execution dependencies in `apps/worker`.
- For public API changes, trace `packages/core/src/api-contract.ts` through `apps/api` and `packages/client`. Check consumers in `apps/cli`, `apps/mcp-server` and `apps/web`. Keep shared HTTP and event handling in the client.
- Use workspace package exports for cross-package imports. Keep browser entry points free of Node-only dependencies.
- For deployment changes, consult [Cloud Run](docs/cloud-run.md) and [runners](docs/runners.md). Company-side handoffs live in [docs/hydrogen](docs/hydrogen/README.md).

## Keybank and Hydrogen

- This checkout is upstream. The Keybank laptop has a separate GitLab repository on `igor-dev` with company-only changes. Preserve those changes. Hydrogen imports a fresh read-only snapshot of upstream `main` using [the snapshot procedure](docs/hydrogen/update-the-code.md). Never connect the two remotes or pull upstream history into GitLab.
- For every change, check whether the rollout needs company-only information, access, configuration, integration work or verification. Do the shared work here. When anything needs the laptop, proactively create or update a numbered handoff in [docs/hydrogen](docs/hydrogen/README.md) and its index. Follow [the handoff guide](docs/hydrogen/AGENTS.md). Include checks for company-specific edits and consumers, expected results, stop conditions and what Hydrogen should report. Use placeholders for private values.
- In the final report, link the handoff and distinguish local verification from work still pending on the laptop. The snapshot can include changes only after they reach upstream `main`.

## Verification

- Add regression tests beside the relevant Vitest tests. Run a focused file with `pnpm test packages/core/test/pipeline.test.ts` or a workspace with `pnpm --filter @af/core test`. Substitute the affected path or package.
- Run `pnpm check` for code changes. It checks formatting, lint, types and tests. Run `pnpm build` separately when changing bundled outputs. For Markdown alone, use `pnpm exec prettier --check <changed-files>`.
- Database suites need `TEST_DATABASE_URL` pointing to a test PostgreSQL server where the role can create and drop databases. Set `REQUIRE_DB_TESTS=1` to catch a missing URL. For real sandbox tests, run `AF_TEST_SANDBOX_RUNTIME=podman pnpm --filter @af/sandbox-docker test`.
- Report skipped integration coverage. When committing, follow the Conventional Commits examples in [README.md](README.md#development).
