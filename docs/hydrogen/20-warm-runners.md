# 20 — Warm runner compatibility

Follow the [source comparison guide](update-the-code.md) once upstream main includes migration `0014_warm_runners` and the matching worker and API changes.

Could private cleanup rules or runner call filters prevent a process runner from waiting for a follow-up after releasing its task lease?

Compare company worker wrappers, versioned job definitions and cleanup code with [warm follow-ups](../runners.md). Look for termination on a terminal task status or cleanup of a workspace solely because the active task lease ended. Where the runner uses `AF_STORE_URL`, check whether private filters accept the optional warm claim flag, the authenticated `pollWarmTask` call and the sweeper's optional `includeWarm` flag. Preserve intentional retention limits, ownership checks and explicit settings that disable reuse.

Report whether a private rule conflicts with the idle window and identify the smallest company change needed, if any.
