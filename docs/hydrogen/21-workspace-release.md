# 21 — Workspace release

Follow the [source comparison guide](update-the-code.md) once upstream main includes `0015_workspace_deadline` and the matching API, client and web changes.

Could private task projections or route allowlists block the countdown or early release?

Compare company overrides with the optional `warmExpiresAt` field in task details and streamed updates, and with `POST /v1/tasks/:id/workspace/release` carrying the displayed `expiresAt`. Preserve owner-only authorization and rejection of stale windows. Intentional settings that disable retention should continue to hide the controls.

Report whether a private change is needed and the smallest change that would resolve the incompatibility, if any.
