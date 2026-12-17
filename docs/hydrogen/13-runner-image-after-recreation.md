# 13 — Runner image after recreation

Follow the [snapshot guide](update-the-code.md) first. Then review company source only. **Which company definition, if any, needs to change so a recreated runner uses the deployed service image before it can accept executions, even when there is no new application release?**

The project build account deleted and recreated the job. The recreated job used the placeholder image. It exited successfully without claiming work, so the dispatcher launched another runner after 180 seconds. The account alone does not identify the pipeline, tool or reason for replacement.

The [runner contract](../runners.md#settings) requires the service image in runner mode. Trace these two paths in the available company checkouts.

1. **Job creation.** In `<RESOURCES_FOLDER>`, follow the environment inputs through the Terraform module to the container image. Check defaults, overrides, lifecycle rules and any CI scripts that delete or recreate the job. Identify what image a fresh create would use. Ignoring image changes during updates cannot preserve a previous manual selection after deletion.
2. **Image delivery.** Follow the service version through the runner project and shared deployment templates. Distinguish copying an image into the registry from setting the image on the job. Check whether the intended image reference exists at creation time, tracks the deployed release and survives recreation independently of the next application deploy.

If creation falls back to a placeholder, identify the smallest supported change that supplies the deployed runner image on every create. Prefer an existing environment input if available. If a shared module fixes the default or the image is unavailable at initial provisioning, explain where that constraint must be addressed. Preserve the existing release owner, runner command or `AF_START_ROLES=runner`, and environment-specific service identity and connectivity.

Use the [report format](README.md#report). Name the controlling component and the source evidence for the finding. Separate any replacement mechanism visible in source from what triggered this incident. If a module or template is unavailable, state what remains undetermined. Keep private values and source excerpts on the laptop.
