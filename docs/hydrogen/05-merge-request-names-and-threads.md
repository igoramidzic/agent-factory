# 05 — Branch names and merge request discussions

Use the [source comparison guide](update-the-code.md). Do private GitLab conventions or integrations conflict with upstream publishing?

- Compare company `AF_BRANCH_PREFIX` overrides, branch filters and title rules with the upstream `codi-boxes/` default, optional ticket and Conventional Commit titles. A deliberate prefix override alone is compatible.
- Inspect company templates and parsers for assumptions about the old description, review sections or approval recommendation. Upstream records that recommendation without granting approval.
- Trace private GitLab adapters and route policies for creating discussions, reading replies and resolving threads. Look for wrappers that discard discussion IDs, diff positions or follow-up replies.

Report any company rule or consumer that needs an adjustment and the contract it depends on.
