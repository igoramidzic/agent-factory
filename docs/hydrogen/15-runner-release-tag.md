# 15 — Runner release tag

Follow the [snapshot guide](update-the-code.md) first. Then inspect company source only.

**Does the release process maintain an environment-specific runner image reference that Terraform can use on every job creation, including after rollback?**

The [runner contract](../runners.md#settings) requires the same image as the deployed service. Reviews 13 and 14 established that the job accepts an image input and otherwise starts with a placeholder. The proposed resources change passes `codi_boxes_runner_image` to the module and sets it in each deployed environment, retaining the placeholder for initial provisioning. An existing job ignores in-place image changes. This review concerns the value used on creation.

## Confirmed DEV image

The image that restored the DEV runner after manual selection was `<REGION>-docker.pkg.dev/<DEV_PROJECT>/cloud-run/<RUNNER_APP>:latest`. Treat that destination as established for DEV. The proposed Terraform mapping is:

```hcl
# environments/dev/vars.tfvars
codi_boxes_runner_image = "<REGION>-docker.pkg.dev/<DEV_PROJECT>/cloud-run/<RUNNER_APP>:latest"
```

The runner module would receive `image = var.codi_boxes_runner_image`. Keep the existing image lifecycle rule and runner settings. The successful recovery establishes that the tag worked at that time. Whether it follows later releases and rollbacks remains open. Do not assume other environments share the DEV destination.

## Evidence to inspect

The [first deployment guide](https://github.com/igoramidzic/agent-factory-runner/blob/main/docs/04-first-deploy.md) records a copy to `<JOB_IMAGE>`, a registry address ending in `:latest`, without updating the job. Treat this as historical evidence. Review 14 could trace the versioned source image only as far as the shared deployment script.

Use the runner CI configuration, its pinned or selected shared template and the referenced publishing script or equivalent versioned deployment configuration available on the laptop. If the destination logic is still unavailable, report **Undetermined** and identify the missing component. Skip the earlier Terraform investigation.

1. Trace the runner application's `SERVICE_VERSION` through `CS_IMAGE` to the registry write. Compare the destination with the confirmed DEV reference above, including the `cloud-run` repository, runner application name and `:latest` tag. Distinguish publishing a tag from assigning an image to an existing job.
2. Compare a normal release, promotion to another environment and rollback to an older version. Determine whether each successful path moves the same destination tag within its target environment, whether another environment can overwrite it and whether rollback can skip publication.
3. Follow a release from A to B and back to A in the source. Explain which image a fresh job would select after each completed operation using the proposed reference. Flag any step where the source cannot establish that result.

Use the [report format](README.md#report) for the question of whether a **release pipeline change** is needed in addition to the resources change. If the reference is maintained, give its redacted form and the controlling definition. Otherwise identify the smallest missing release or rollback behavior, or state the evidence gap. Keep private values on the laptop.
