# 36 — Task page versions during a release

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the open-ended response kind in [the API contract](../../packages/core/src/api-contract.ts). After the update, inspect source only.

**Can a fresh page load receive a web bundle built before clarification support while the API serves clarification questions?**

The reported task page listed only repository confirmation, pull request confirmation and escalation as valid kinds. An already open tab could retain that validator across a release. Check whether company build inputs, static asset publication, routing or HTML cache rules could also serve it on a fresh load. Preserve caching for content-hashed assets and intentional rollback support.

Identify any private setting that permits this mismatch and the smallest change needed. Source alone cannot establish which bundle an individual tab loaded.
