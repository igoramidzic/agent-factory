# 34 — Runner starts

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include [migration 0020](../../packages/db/migrations/0020_runner_starts.sql). After the update, inspect source only.

**Can a single reserved start still create more than one runner in the company job configuration?**

The [dispatcher](../../apps/worker/src/dispatcher.ts) now reserves one start in the shared queue before requesting a job execution. The [runner job](../runners.md#on-cloud-run) should start one task per execution, with parallelism one and platform retries disabled.

Check the private job definition, any deployment overrides and any separate queue consumers that start the job outside the dispatcher. Identify a source setting or launch path that could multiply starts for one request. Preserve the ability to run different tasks concurrently. Limit the finding to versioned source.
