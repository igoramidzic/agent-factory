# 43 · Do company queue readers route private publication safely?

Follow the [snapshot and comparison guide](update-the-code.md) first. The upstream snapshot must include [migration 0025](../../packages/db/migrations/0025_private_publications.sql), the [queue predicates](../../packages/db/src/store.ts) and the [runner contract](../../packages/core/src/runner-contract.ts).

Inspect only versioned company queue overrides, runner RPC wrappers and allowlists. Can a conversation with `tasks.publication_id` still reach an ordinary inference or background claim, or can a wrapper drop the `claimWork` publication and recovery limits or the lease on `publicationUpdate`? A compatible path must preserve [publication routing](../runners.md#publishing-private-drafts) and keep a read-only recovery claim from dispatching a write.

Keep intentional process-only restrictions, disabled providers and authentication boundaries intact. Follow the [report format](README.md#report). Identify the smallest source change required, why the current source is compatible, or the missing evidence. Stop at the read-only finding.
