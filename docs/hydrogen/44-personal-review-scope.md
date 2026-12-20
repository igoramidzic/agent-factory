# 44 — Personal GitLab reviews outside the catalog

Follow the [source comparison guide](update-the-code.md) once upstream `main` includes the [Reviews API](../../apps/api/src/reviews.ts) and [personal GitLab reader](../../packages/scm-gitlab/src/reviews.ts).

**Does the company enforce project or namespace restrictions only during catalog selection that must also apply to personal MR reads outside the catalog?**

The upstream reader admits GitLab readers without adding a project or checking push rights. It verifies the linked personal identity and queries GitLab directly for lists, pasted links, versioned evidence and replay. Compare company-only project filters, identity adapters and versioned access policy with that path. A mandatory namespace restriction confined to project selection could leave review evidence outside the intended scope. Preserve stricter company limits and intentional shared-token-only deployments where Reviews stays unavailable.

Report the source finding and the smallest compatibility change if needed. Inspect source only.
