# 05 — Branch names and merge request discussions

Use the [source comparison guide](update-the-code.md). Do private GitLab conventions or integrations conflict with upstream publishing?

- Compare company `AF_BRANCH_PREFIX` overrides, branch filters and title rules with the upstream `codi-boxes/` default, optional ticket and Conventional Commit titles. A deliberate prefix override alone is compatible.
- Inspect company templates and parsers for assumptions about the old description, review sections or approval recommendation. Upstream records that recommendation without granting approval.
- Trace private GitLab adapters and route policies for creating discussions, reading replies and resolving threads. Look for wrappers that discard discussion IDs, diff positions or follow-up replies.
- Can the company GitLab integration attribute feedback to the right requester? Compare private identity mappings and proxy rules with `apps/api/src/suggestions.ts`. A shared token relies on the recorded task owner for factory-created MRs and the catalog GitLab login for personal MRs. Check for policies that restrict the global `GET /merge_requests` author filters or strip the note IDs used to match discussions. Preserve intentional restrictions on project access.
- Do private GitLab proxies, scanning templates or job names affect conflict and security suggestions? Compare them with `packages/scm-gitlab/src/gitlab.ts` and `pipeline-security.ts`. Upstream reads mergeability and the failed head pipeline from the single merge request endpoint. It reads pipeline findings through GraphQL and can recognize a failed scanner through the pipeline jobs API. Identify any private job names or report formats that only company code defines, and preserve intentional access restrictions.
- Check whether private migrations or tables conflict with `0009_suggestion_dismissals` (`suggestion_dismissals`), `0010_check_dismissals` (`suggestion_check_dismissals`) or `0011_suggestion_automation` (`suggestion_automation` and `suggestion_starts`). Upstream scopes a dismissal to a requester, project and merge request, then distinguishes a note ID from a check kind and revision.
- Does a private API wrapper require an interactive session for GitLab access or task submission? Compare it with the opted-in background checks in `apps/api/src/main.ts` and the authenticated `GET` and `PUT /v1/suggestions/automation` routes. Preserve intentional access restrictions.

Report any company rule or consumer that needs an adjustment and the contract it depends on.
