# 45 — Personal GitLab action permissions

Follow the [source comparison guide](update-the-code.md) once upstream `main` includes [personal discussion actions](../../apps/api/src/discussion-actions.ts) and [job excerpt reads](../../packages/scm-gitlab/src/review-ci.ts).

**Does company-only credential routing or versioned permission policy require a separate authorization check for personal discussion writes or job traces?**

The [upstream service](../../apps/api/src/main.ts) gates these capabilities separately. The [review reader](../../apps/api/src/reviews.ts) verifies the linked personal GitLab identity. A reply or resolution uses that credential on a writable catalog project. A trace uses it for a selected job on a personally readable MR. Neither action can substitute shared credentials. This question concerns additional rights once MR read access has already been established.

Compare the company-only sign-in adapter, token forwarding and action policy definitions with those calls. A wrapper selecting a shared token for these routes, or a mandatory action-specific restriction applied only in another consumer, could require a company change. Preserve intentional read-only deployments, disabled traces and stricter permissions.

Report the source finding and the smallest compatibility change if needed. Inspect source only.
