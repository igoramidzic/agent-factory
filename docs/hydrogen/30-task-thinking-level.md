# 30 — Task thinking level

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the [per-task thinking level](../pi-sdk.md#choose-a-model-per-task), where both pipeline roles read the saved `effort` ahead of `AF_MODEL_EFFORT`. After the snapshot update, inspect source only.

**Do private configuration and model routes support a thinking level chosen per task, and a model list ordered lightest first?**

With three or more entries in `AF_AVAILABLE_MODELS`, the composer offers a slider of up to six model and thinking level pairs (`low`, `medium`, `high`), lightest first in list order. The API publishes `AF_MODEL_EFFORT` as the starting level. The runner passes the task's level as the AI SDK `reasoning` setting. Compare versioned service and job templates and any private model routing or gateway code with upstream. Identify a list order that would put a stronger model before a lighter one, environment filtering that drops `AF_MODEL_EFFORT` from the API service, or a route that rejects or rewrites per-request reasoning settings. Preserve approved model routes and credentials.

Report the smallest company-only finding in the [index format](README.md#report). Use placeholders for private values. Mark unavailable source undetermined.

- **Change needed**: Identify the company component, the incompatibility in its source and the smallest change that would resolve it.
- **No company change needed**: State which code supports that conclusion.
- **Undetermined**: Name the missing source or unresolved dependency and limit the conclusion accordingly. Do not turn the gap into a checklist.

Keep private paths, hostnames, credentials and source excerpts on the laptop. Use component names and placeholders in the report.
