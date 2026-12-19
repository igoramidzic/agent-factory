# 39 — Private conversation isolation

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include [migration 0022](../../packages/db/migrations/0022_conversations.sql) and the [service claim path](../../packages/db/src/store.ts).

**Would any company-only task reader or queue consumer expose or dispatch a private conversation as an ordinary task?**

Private chats share task rows and events. The API restricts rows with `options.workflow = conversation` to the requester even when team visibility is enabled. The dispatcher and box workers exclude them from reservations, slot counts, recovery and claims. Inspect private SQL, task feeds and worker overrides for paths that bypass those checks. Preserve existing stricter access rules and the default disabled flag.

Report the affected component and smallest compatibility change if needed. Inspect source only.
