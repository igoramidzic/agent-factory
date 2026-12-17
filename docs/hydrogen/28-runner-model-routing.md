# 28 — Runner model routing

Follow the [source comparison guide](update-the-code.md) first. Compare the [model registry](../../packages/models/src/models.ts) with the private worker and versioned `gcp-resources` runner definitions. After the snapshot update, inspect source only.

**Can changing the configured runner model alone select Claude through the company's existing Vertex route?**

The snapshot must include the registry's `createVertexAnthropic` support. With the default Vertex provider, upstream routes bare and `vertex:`-prefixed `claude-*` IDs to Anthropic on Vertex using Google credentials. The `anthropic:` prefix selects Anthropic directly.

Trace the runner's author and reviewer settings through any team overrides and private provider or gateway mapping. Identify whether the private code pins a model or already maps Claude IDs to the appropriate publisher. Preserve intentional role differences and approved provider boundaries. Distinguish an upstream provider gap from a company configuration change.

Report the finding in the [index format](README.md#report). Keep private values on the laptop and mark missing routing definitions undetermined.
