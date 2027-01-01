# Agent Factory

Use this guide across the monorepo and read any nearer `AGENTS.md` for the files you change. Run commands from the repository root.

## Getting started

- Use Node 24 (`.nvmrc`) and the pnpm version pinned in `package.json`. Install with `pnpm install`.
- For a local stack, read [docs/local.md](docs/local.md) before running `pnpm dev`. It can create local configuration and start containers. Local chats can push branches using your git credentials. Use `pnpm dev:stop` to stop the stack.
- Keep credentials, private settings, local catalogs and runtime state out of commits. Document configuration changes in the relevant tracked examples. Check both profiles in `packages/core/src/config.ts` and preserve explicit overrides.

## Where changes belong

- Put domain rules, pipeline steps and port interfaces in `packages/core`. Implement ports in the database, SCM and sandbox packages. Build sandbox and SCM providers in `packages/adapters`. The API in `apps/api` runs chat turns, commands, edits and publication.
- Auto review in `apps/auto-review` is a service of its own, with its own image, settings, database schema and migrations. Keep it free of `apps/api` and of the chats' tables, and keep the chats free of it. `scripts/start.mjs` can run it beside them in their container, as a process of its own. What both need goes in a package. See [its guide](docs/auto-review.md). When you change what its reviewer or its judge is told, run [an evaluation](docs/auto-review-evaluator.md) before and after.
- The chat evaluator in `apps/chat-evaluator` holds the test chats of `packages/chat-cases` with the real `apps/api`, which must not know of them. `scripts/start.mjs` can run it beside the chats in a deployment, as a process of its own. After a change to the prompts, the tools or the plugins of the chats, run `pnpm chat-evaluator` for the areas it touches, if `.env` has a model. Add a case with each new tool. See [the guide](docs/chat-evaluator.md).
- The codebase index has two sides that share `packages/codebase-index`: the job in `apps/codebase-index` writes, and the chats only read. Keep `apps/api` out of the job. Raise `ANALYSIS_VERSION` when the analysis finds more or other things, so that the next run reads every repository again. See [its guide](docs/codebase-index.md).
- The admin app only reads, except that it starts runs of the index, saves which repositories the index and auto review work on, and starts evaluations of auto review and of the chats. The index and auto review each keep that choice in its own schema, and its settings are the default. What it shows comes from `packages/admin-api`, which `apps/admin` serves on one machine and `apps/api` serves in a deployment, behind the sign-in. Nothing that chats do may depend on it. A run always happens in the job: `apps/admin` starts it as a process, and a deployment asks Cloud Run to. In its code, `review-evaluations` is auto review's Evaluator, `chat-evaluations` is the chats', and `evaluations` has only what both use. See [its guide](docs/admin.md).
- For public API changes, trace `packages/core/src/api-contract.ts` through `apps/api` and `packages/client`. Check its consumers in `apps/web`. Keep shared HTTP and event handling in the client.
- Across all packages, add a changelog entry in the same commit only for major user-facing features or significant bug fixes. Skip smaller changes, including renaming things and rearranging navigation. When in doubt, leave it out. Follow the [changelog rules](apps/web/AGENTS.md#changelog).
- Every new or changed feature in the web app must be captured by FullStory, in the same commit. Record that it was used, never its content. Follow the [analytics rules](apps/web/AGENTS.md#analytics).
- Work that asks a model is recorded in Braintrust where a deployment wants that. Give new work of that kind a span with `traced` from `@af/core`. Put words of people, models and files only in its `input`, `output` and `expected`, never in `facts` or an error. See [its guide](docs/braintrust.md#add-a-trace).
- Use workspace package exports for cross-package imports. Keep browser entry points free of Node-only dependencies.
- For deployment changes, consult [Cloud Run](docs/cloud-run.md) and [how chats work](docs/workspace-chat.md).

## Web workspace PRs

Use [the workspace handoff](docs/workspace-next.md) for the current direction, delivery record and next PR. When asked to **write the next PR**, reconcile the checkout with that record and refresh the implementation prompt only. When asked to **implement the next PR**, follow the active brief and update the handoff with actual results before finishing. Leave selection of the following PR for the next planning request.

## Verification

- Start from the requested behavior. For a bug, reproduce it with a failing test before fixing it. Assert observable results and cover the important failure path. See the [testing guide](docs/testing.md).
- Add regression tests beside the relevant Vitest tests. Run a focused file with `pnpm test packages/core/test/publication.test.ts` or a workspace with `pnpm --filter @af/core test`. Substitute the affected path or package.
- Run `pnpm check` for code changes. It checks formatting, lint, types and tests. Run `pnpm build` separately when changing the web app's build. For Markdown alone, use `pnpm exec prettier --check <changed-files>`.
- Database suites need `TEST_DATABASE_URL` pointing to a test PostgreSQL server where the role can create and drop databases. Set `REQUIRE_DB_TESTS=1` to catch a missing URL. For real sandbox tests, run `AF_TEST_SANDBOX_RUNTIME=podman pnpm --filter @af/sandbox-docker test`.
- Run `pnpm test:coverage` with the test database for the coverage gate. Cover at least 85% of changed executable lines. Investigate gaps before changing assertions, skips, exclusions or thresholds. Never weaken a check just to pass it.
- Report skipped integration coverage. When committing, follow the Conventional Commits examples in [README.md](README.md#development).
