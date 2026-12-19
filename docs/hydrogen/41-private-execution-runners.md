# 41 · Can company runners support private checks?

Follow the [snapshot and comparison guide](update-the-code.md) first. The upstream snapshot must contain migration `0023_conversation_executions` and the matching [runner contract](../../packages/core/src/runner-contract.ts).

After the update, compare only versioned company job templates, image definitions and runner RPC filters with [private command execution](../runners.md#private-command-execution). Does a company override enable `AF_CONVERSATION_EXECUTION` on a process-only job, inject credentials into command containers, or block `claimWork`, `executionUpdate` or `executionToken` on an otherwise eligible isolated runner?

An intentional disabled configuration, ordinary process jobs for background work and existing GitLab identity controls should stay intact. Report the smallest company-only compatibility change indicated by source, or why none is needed. If the required definitions are unavailable, report the missing source. Follow the [report format](README.md#report) and stop after the read-only finding.
