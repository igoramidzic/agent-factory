# 31 — Conversation summary output limit

Follow the [snapshot update guide](update-the-code.md) first. The upstream [compaction code](../../packages/core/src/agent/pi/compact.ts) must include the 8,192-token retry.

**Does private model routing allow the worker to retry a truncated conversation summary with an 8,192-token output limit?**

The worker requests 4,096 output tokens for a tool-free summary. If the model reaches that limit, the worker repeats the request once on the same model with an 8,192-token limit. Both requests retain the task's reasoning setting.

Inspect private model wrappers and versioned gateway configuration for a lower enforced cap, a rewritten output limit or a finish reason mapping that hides truncation. Preserve intentional model restrictions and identity controls. If a route cannot support this request, identify the smallest compatible adjustment. A limit defined only outside the available source remains undetermined.

Use the [index report format](README.md#report).
