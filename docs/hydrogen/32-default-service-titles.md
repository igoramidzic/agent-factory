# 32 — Default service titles

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the root image without the old `AF_TITLE_MODEL=off` default. After the update, inspect source only.

**Do the private service templates need an explicit title setting now that the image enables model requests by default?**

The [API](../runners.md#task-titles-during-startup) sends up to 4,000 prompt characters to the team's author model unless the service selects another model or sets `AF_TITLE_MODEL=off`. New tasks retain the prompt title if the call fails or is disabled. The runner no longer supplies a replacement for those tasks.

Check whether versioned service settings still force an unintended opt-out or rely on the previous image default to prevent prompt egress. Compare the service identity and model route with the approved provider configuration. Preserve deliberate restrictions. If the source cannot establish the intended access, report that dependency as undetermined.
