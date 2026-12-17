# 14 — Runner image input

Follow the [snapshot guide](update-the-code.md) first. After the update, inspect source only.

**Can the company resources project alone supply a runner image that follows the deployed release in every enabled environment, including after job recreation?**

Review 13 found that the runner module accepts `image` but its caller omits it. A fresh create therefore uses a placeholder that exits without claiming work. The module ignores subsequent image changes during in-place updates. Treat those findings as established. The [runner contract](../runners.md#settings) requires the service image in runner mode. The cause of the earlier deletion is outside this review.

## Trace the proposed fix

1. In `<RESOURCES_FOLDER>`, compare the runner module call with other jobs that supply an image. Trace any existing image locals, registry outputs, environment inputs and release mappings. Determine whether one already identifies the runner artifact for the deployed service version. A registry hostname alone is insufficient.
2. Check the scope of a proposed `codi_boxes_runner_image` input in the root variables, environment variable files and module call. Identify whether a required root variable would affect environments where the runner is disabled or the first image has yet to be published. Look for an existing provisioning condition that would keep an unconfigured runner from accepting work. Distinguish that case from a deployed environment missing its image.
3. Compare the candidate reference with the runner pipeline and any available shared deployment source. Trace what updates it on release and rollback. A stable tag such as `:latest` is suitable only if the release process maintains it for that environment. A version or digest needs a source that advances with the release. If the publishing script is unavailable, report which part remains unverified without guessing a registry path.

## Finding

Use the [report format](README.md#report). Identify the smallest supported change, the component that owns the image value and how it reaches the module. Explain whether it covers recreation after a later release and whether an existing placeholder job would remain unchanged under `ignore_changes`. If a resources-only fix is insufficient, identify the missing release input or shared dependency. Preserve runner mode, service identity, connectivity and release ownership. Use placeholders for private values.
