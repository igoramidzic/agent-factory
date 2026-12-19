# 38 — Provider-specific workspace uniqueness

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include [migration 0021](../../packages/db/migrations/0021_provider_workspaces.sql) and the matching workspace upsert in the [store](../../packages/db/src/store.ts).

**Does any company-only workspace writer or reader rely on one personal team per owner across all providers?**

The unique index now includes the source control provider. Inspect private catalog synchronization, sign-in extensions and SQL for the previous conflict target, references to the old index name or lookups by owner alone that require a unique row. Keep existing GitLab authentication and Cloud SQL settings. The cloud profile still uses GitLab by default.

Report the affected component and smallest compatibility change if needed. Inspect source only.
