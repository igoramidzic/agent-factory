# 11 — Missing merge request comments

Follow the [source comparison guide](update-the-code.md). Does company-only code or versioned configuration prevent a regular GitLab comment from reaching the right requester, or block the upstream diagnostic for it?

Compare the company sources with these upstream paths.

- **Identity and access.** With a shared GitLab token, `apps/api/src/suggestions.ts` uses `scm.gitlab` to find personal MRs. Factory-created MRs can also match through the requesting user’s original task. New OIDC accounts in `apps/api/src/oidc-signin.ts` have no GitLab mapping by default. Does a company account bootstrap or catalog override omit or replace that mapping, change the project slug or restrict the global author query?
- **Personal project access.** For a project outside the connected catalog, `packages/scm-gitlab/src/directory.ts` checks Developer access through project permissions and, if needed, a filtered `GET /projects` query. Does private code restrict encoded subgroup paths, omit the project ID or default branch, or strip `membership`, `min_access_level`, `id_after` or `id_before`? Preserve intentional project access restrictions.
- **Standalone comments.** In `packages/scm-gitlab/src/gitlab.ts`, a zero `user_notes_count` skips regular discussion reads. A non-system `individual_note: true` entry can qualify without a resolvable thread. Does a private GitLab adapter or proxy change these fields, remove individual notes or restrict the discussions endpoint?
- **Diagnosis.** The account menu uses the authenticated `POST /v1/suggestions/diagnose` route in `apps/api/src/app.ts`. Does a private menu override or route allowlist prevent access to that lookup?

Preserve intentional project and credential restrictions. Report the controlling company definition and whether a company-only change is needed. If resolving the question depends on an untracked catalog, live identity or actual GitLab response, report that part as undetermined. Limit the review to source inspection.
