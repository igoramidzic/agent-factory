# 06 — Task submission, drafts and search

Use the [source comparison guide](update-the-code.md). Do any company clients still rely on automatic repository selection or the old task list layout?

- Trace private callers of `POST /v1/tasks`, `createTask`, MCP `submit_task` and `af submit`. Look for callers that omit the user's explicit repository. HTTP and MCP take `repo` with `prompt`, using a qualified name or a separate `tla`. The CLI uses `--repo`.
- Identify dependencies on Scout or model-based selection. An unused `AF_RESOLVER_MODEL` setting alone does not require a code change. Older repository questions remain answerable.
- Inspect private navigation, search and draft storage overrides for duplicate search controls, lost filters or drafts shared between accounts, deployments or tasks. Compare against `apps/web/src/lib/drafts.ts` and the task toolbar.

Report only incompatible company callers or overrides and the smallest change each needs.
