# 40 — GitLab access for private chat

Follow the [source comparison guide](update-the-code.md) first. The snapshot must include the [API repository reader](../../apps/api/src/repositories.ts) and [GitLab adapter](../../packages/scm-gitlab/src/repository.ts).

**Would moving repository reads into the API bypass a company-only GitLab credential or project restriction applied in the worker?**

The upstream service checks active catalog access and selects the requester's stored token with GitLab sign-in or the configured service token in shared deployments. Inspect private credential selection, project filters and versioned service configuration for restrictions enforced only on the runner path. Preserve stricter personal or team restrictions and the disabled-by-default conversation setting.

Report the affected component and smallest compatibility change if needed. Inspect source only.
