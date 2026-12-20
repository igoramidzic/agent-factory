# Agent Factory

Use this guide across the monorepo and read any nearer `AGENTS.md` for the files you change. Run commands from the repository root.

## Getting started

- Use Node 24 (`.nvmrc`) and the pnpm version pinned in `package.json`. Install with `pnpm install`.
- For a local stack, read [docs/local.md](docs/local.md) before running `pnpm dev`. It can create local configuration and start containers. Local tasks can push branches using your git credentials. Use `pnpm dev:stop` to stop the stack.
- Keep credentials, local catalogs and runtime state out of commits. Document configuration changes in the relevant tracked examples. Check both profiles in `packages/core/src/config.ts` and preserve explicit overrides.

## Where changes belong

- Put domain rules, pipeline steps and port interfaces in `packages/core`. Implement ports in the database, SCM and sandbox packages. Wire execution dependencies in `apps/worker`.
- For public API changes, trace `packages/core/src/api-contract.ts` through `apps/api` and `packages/client`. Check consumers in `apps/cli`, `apps/mcp-server` and `apps/web`. Keep shared HTTP and event handling in the client.
- Across all packages, add a changelog entry in the same commit only for major user-facing features or significant bug fixes. Skip smaller changes, including renaming things and rearranging navigation. When in doubt, leave it out. Follow the [changelog rules](apps/web/AGENTS.md#changelog).
- Use workspace package exports for cross-package imports. Keep browser entry points free of Node-only dependencies.
- For deployment changes, consult [Cloud Run](docs/cloud-run.md) and [runners](docs/runners.md). Company-side handoffs live in [docs/hydrogen](docs/hydrogen/README.md).

## Web workspace PRs

Use [the workspace handoff](docs/workspace-next.md) for the current direction, delivery record and next PR. When asked to **write the next PR**, reconcile the checkout with that record and refresh the implementation prompt only. When asked to **implement the next PR**, follow the active brief and update the handoff with actual results before finishing. Leave selection of the following PR for the next planning request.

## Keybank and Hydrogen

- The Keybank laptop has a separate GitLab repository on `igor-dev`. Preserve company edits. Before each review, Hydrogen updates local `igor-dev` from a fresh read-only copy of upstream `main` using the [snapshot guide](docs/hydrogen/update-the-code.md). Never connect the two remotes or pull upstream history into GitLab.
- Do shared work and verification upstream. Create a new [numbered Hydrogen review](docs/hydrogen/README.md) and append it to the index only when private code, consumers or versioned configuration could require a change that upstream cannot determine. Each review runs once. Give follow-up questions a new number even when an earlier review covers the same topic. Name the specific compatibility question. Follow the [handoff guide](docs/hydrogen/AGENTS.md).
- After the local snapshot update, Hydrogen only reads source and reports whether a company-only change is needed. Never assign implementation, testing, deployment, live checks or manual steps for Igor. If there is no company-only code question, skip the handoff.
- Link any relevant review in the final report and distinguish upstream results from unresolved company code questions. A change is available for comparison only after it reaches upstream `main`.

## Verification

- Start from the requested behavior. For a bug, reproduce it with a failing test before fixing it. Assert observable results and cover the important failure path. See the [testing guide](docs/testing.md).
- Add regression tests beside the relevant Vitest tests. Run a focused file with `pnpm test packages/core/test/pipeline.test.ts` or a workspace with `pnpm --filter @af/core test`. Substitute the affected path or package.
- Run `pnpm check` for code changes. It checks formatting, lint, types and tests. Run `pnpm build` separately when changing bundled outputs. For Markdown alone, use `pnpm exec prettier --check <changed-files>`.
- Database suites need `TEST_DATABASE_URL` pointing to a test PostgreSQL server where the role can create and drop databases. Set `REQUIRE_DB_TESTS=1` to catch a missing URL. For real sandbox tests, run `AF_TEST_SANDBOX_RUNTIME=podman pnpm --filter @af/sandbox-docker test`.
- Run `pnpm test:coverage` with the test database for the coverage gate. Cover at least 85% of changed executable lines. Investigate gaps before changing assertions, skips, exclusions or thresholds. Never weaken a check just to pass it.
- Report skipped integration coverage. When committing, follow the Conventional Commits examples in [README.md](README.md#development).
