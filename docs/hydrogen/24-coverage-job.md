# 24 — PostgreSQL in the GitLab coverage job

Follow the [snapshot guide](update-the-code.md) once upstream `main` includes the unconditional thresholds in `vitest.config.ts`. After the update, inspect source only.

Does the private GitLab pipeline run workspace coverage without the database suites?

The [upstream coverage gate](../testing.md) now checks the database package even when `TEST_DATABASE_URL` is absent. Compare the preserved GitLab job, its included templates and any test wrapper with that requirement. A coverage job that omits PostgreSQL, filters out database tests or shards reports without combining them could fail. Ordinary `pnpm test` and `pnpm check` still support runs without PostgreSQL. Preserve private CI conventions and intentional restrictions on container access.

Report whether the versioned configuration requires a company change. If the answer depends on settings outside source, identify that dependency as undetermined.
