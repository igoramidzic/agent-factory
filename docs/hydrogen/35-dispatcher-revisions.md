# 35 — Dispatcher overlap during service rollouts

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include [migration 0020](../../packages/db/migrations/0020_runner_starts.sql) and the [dispatcher reservation](../../apps/worker/src/dispatcher.ts). After the update, inspect source only.

**Can the private rollout configuration keep a service revision that predates runner reservations dispatching from the same queue as its replacement?**

Each service instance in dispatch mode watches the queue independently of incoming web requests. New dispatchers coordinate through PostgreSQL. An earlier dispatcher ignores the reservation even when the migration has been applied.

Trace the service definition, its Terraform modules and the release pipeline through promotion and rollback. Look for retained traffic targets, revision tags combined with revision minimums, or a separate startup override that leaves an older dispatcher running. Check whether those revisions would share a database and schema. Distinguish a persistent setting from temporary overlap during a rollout. Preserve intentional rollback access and parallel work on different tasks.

Report any source setting that can explain the overlap and the smallest company-only change needed. If the source cannot establish why a revision stayed active, say what remains undetermined.
