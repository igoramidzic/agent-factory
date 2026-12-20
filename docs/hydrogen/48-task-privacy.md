# 48 — Task and chat privacy

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the requester-only [task routes](../../apps/api/src/app.ts) and [live updates](../../apps/api/src/events.ts).

**Does any company-only task reader or visibility override still expose another account’s background tasks or chat history?**

The upstream API ignores `AF_TASKS_VISIBLE_TO`, returns only the caller’s tasks for `scope=everyone` and returns none for `scope=others`. Inspect private task queries, event feeds and overrides that relied on team visibility. A leftover setting alone has no effect. Preserve stricter restrictions and internal worker access.

Report the affected component and smallest compatibility change if needed. Inspect source only.
