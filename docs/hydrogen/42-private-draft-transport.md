# 42 · Can the company runner transport carry private draft claims?

Follow the [snapshot and comparison guide](update-the-code.md) first. The upstream snapshot must include migration `0024_private_drafts`, the [RPC schemas](../../packages/core/src/runner-contract.ts) and [execution types](../../packages/core/src/ports/execution.ts).

After the update, inspect only versioned company gateway definitions, runner RPC wrappers and response validators. Would a company-only body limit or field filter truncate a `claimWork` response carrying two 2 MiB deltas plus operation metadata, remove `limits.drafts` from the request, or reject the `progress` update or `captured` digest on finish? These fields allow an isolated runner to [restore and validate a draft](../runners.md#reconstructing-private-drafts).

Keep intentional process-only restrictions, disabled flags, identity checks and credential boundaries intact. Report the smallest source-level compatibility change indicated, why no change is needed, or which source is unavailable. Follow the [report format](README.md#report) and stop after the read-only finding.
