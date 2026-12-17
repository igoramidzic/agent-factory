# 29 — Task model picker

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the [task model picker](../pi-sdk.md#choose-a-model-per-task) and both pipeline roles reading the saved model. After the snapshot update, inspect source only.

**Do the private service and runner definitions support the API's model list and default for new tasks?**

Compare versioned `gcp-resources` service and job templates with the upstream configuration. The API service reads `AF_AVAILABLE_MODELS` as a single comma-separated string and `AF_DEFAULT_MODEL` as one exact entry. Runner-only settings cannot populate the picker. The runner uses the saved task model ahead of team and role defaults. Identify any private environment filtering, list splitting or model overrides that would prevent this. Preserve separate title settings, credentials and approved model routes.

Report the smallest company-only finding in the [index format](README.md#report). Use placeholders for private values. Mark unavailable source undetermined.
