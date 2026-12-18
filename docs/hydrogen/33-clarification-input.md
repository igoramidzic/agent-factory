# 33 — Task clarification replies

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include [migration 0019](../../packages/db/migrations/0019_clarification.sql). After the update, inspect source only.

**Can company-only task clients or database constraints accept the new `clarification` input kind?**

A coding agent that asks questions without changing files pauses in `implement` with status `awaiting_input`. The existing reply endpoint accepts an option ID or written text. Several questions share one written reply.

Look for private input allowlists, exhaustive handlers or schema overrides that would reject the kind or treat it as a review escalation. Generic clients that display the question and accept a written answer already support it. Preserve deliberate access restrictions.
