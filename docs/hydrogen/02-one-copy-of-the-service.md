# 02 — Cloud Run service scaling

Use the [source comparison guide](update-the-code.md). Do company scaling settings keep old dispatchers alive or limit the new task streams?

Inspect the service definition in `<RESOURCES_FOLDER>/terraform/codi_boxes.tf`, any module it calls, the pinned provider and company deployment scripts. Distinguish the service from the runner job.

- Trace service-level and revision-level minimums, including template scaling blocks, annotations and command flags that override Terraform.
- For a service with an embedded database and dispatcher, a minimum of one per revision can keep old dispatchers alive. The intended minimum is one at the service level with no positive revision minimum. Preserve existing maximums.
- Compare the service concurrency limit and any proxy route or buffering overrides with [Cloud Run](../cloud-run.md). Each signed-in tab now holds an authenticated `/v1/tasks/stream` open, in addition to streams for task details or logs. For 100 concurrent tabs, identify any explicit limit that leaves no capacity for ordinary requests or a route that blocks streaming. Preserve company access controls.
- If a private module or provider constrains where the minimum can be set, identify the relevant definition.

Report which source, if any, would need to change. Limit the conclusion to the configuration in source.
