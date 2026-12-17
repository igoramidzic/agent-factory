# 27 — Task source compatibility

Follow the [source comparison guide](update-the-code.md) once upstream `main` includes the MCP task badge. After the update, inspect source only.

Do private task consumers accept `"mcp"` as a value of `startSource` in task lists, details and live updates?

The [task contract](../../packages/core/src/api-contract.ts) adds a third creation source. A private validator restricted to `"manual"` and `"automatic"` could reject an entire page or update containing an MCP task. The existing `followUpSource` values are unchanged. Preserve the distinction between creation and follow-ups.

Report whether a private consumer needs a change and the smallest compatible adjustment. If all consumers use the updated upstream contract, identify that in the finding.
