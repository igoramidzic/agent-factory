# 08 — Cancelling and resuming a task

Use the [source comparison guide](update-the-code.md). Could a private override keep a cancelled task from accepting a new message?

- Compare company API and store changes with `apps/api/src/app.ts` and `packages/db/src/store.ts`. Cancellation blocks messages only while the task is running with a pending request. Older cancelled rows can still have `cancel_requested` set. A follow-up must requeue the same task and clear the flag.
- Trace private worker and sandbox code for cancellation treated as failure or automatic retry. Where runners use `AF_STORE_URL`, inspect authenticated route allowlists and timeout definitions for the 25-second `waitForCancel` call. Preserve lease, authentication and ownership checks.
- Inspect private task clients and composer overrides for strict parsing of the optional `cancelling` field or a permanent send restriction after cancellation. Only the requester can resume with the default message or new instructions.

Report the company code that would block cancellation or resumption, if any.
