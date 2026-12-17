# 17 — Does the private task runner require Antigravity?

Follow the [source comparison guide](update-the-code.md) first. After the snapshot update, inspect source only.

**Would using the upstream Pi worker on Vertex without AGY require a company-only change?**

The [upstream worker](../pi-sdk.md) uses embedded Pi for both roles. It uses the factory model registry for `vertex:<model>` names and has no AGY execution path.

Trace the private task image, build arguments, runner launch configuration and team model overrides. Distinguish replaceable defaults from a required AGY wrapper, enforced installer, login, managed policy or consumer of raw AGY session events. Compare the versioned runner identity, model gateway, allowed endpoints, project and region definitions with what the Vertex provider expects. Preserve intentional identity, routing, audit and model restrictions. An AGY login alone does not establish direct Vertex access.

Report the finding using the [index format](README.md#report). If a dependency binds the runner to AGY, identify whether it would also apply to another in-sandbox CLI. If effective permissions or approval are outside the available source, mark that portion undetermined. Use component names and placeholders only.
