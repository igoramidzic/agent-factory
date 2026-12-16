# 05 — Branch names and merge request discussions

Use the [source comparison guide](update-the-code.md). Do private GitLab conventions or integrations conflict with upstream publishing?

- Compare company `AF_BRANCH_PREFIX` overrides, branch filters and title rules with the upstream `codi-boxes/` default, optional ticket and Conventional Commit titles. A deliberate prefix override alone is compatible.
- Inspect company templates and parsers for assumptions about the old description, review sections or approval recommendation. Upstream records that recommendation without granting approval.
- Trace private GitLab adapters and route policies for creating discussions, reading replies and resolving threads. Look for wrappers that discard discussion IDs, diff positions or follow-up replies.
- Can the company GitLab integration attribute feedback to the right requester? Compare private identity mappings and proxy rules with `apps/api/src/suggestions.ts`. A shared token relies on the recorded task owner for factory-created MRs and the catalog GitLab login for personal MRs. Check for policies that restrict the global `GET /merge_requests` author filters or strip the note IDs used to match discussions. Preserve intentional restrictions on project access.
- Check whether a private migration already uses `0009_suggestion_dismissals` or defines a conflicting `suggestion_dismissals` table. Upstream keys a dismissal by requester, project, merge request and note.

Report any company rule or consumer that needs an adjustment and the contract it depends on.
