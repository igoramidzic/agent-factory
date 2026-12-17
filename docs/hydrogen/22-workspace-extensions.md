# 22 — Workspace extensions

Follow the [source comparison guide](update-the-code.md) once upstream main includes `0016_workspace_extensions` and the matching worker, API and web changes.

Could a private idle cutoff or request filter prevent a task owner from extending the current reservation?

Compare versioned company timeout settings and runner wrappers with the [idle window](../runners.md#warm-follow-ups), including its three optional one-minute extensions. Check private route filters for the owner-only `POST /v1/tasks/:id/workspace/extend` request, and runner payload filters for the optional `runnerId` in `pollWarmTask`. Keep intentional company retention limits and ownership restrictions.

Report whether a company change is needed and the smallest change that would resolve any incompatibility.
