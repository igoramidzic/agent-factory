# Diagnose a missing merge request comment

A regular GitLab comment from another person can appear under **Suggestions**. It does not need a change request or a resolvable thread. Leave automatic tasks off while investigating. The switches only control whether the factory starts work for you.

## Check a comment

1. In GitLab, copy the comment link. Keep the `#note_…` fragment to check that exact comment. An MR link or `group/project!123` checks the whole MR instead.
2. In Agent Factory, open **Account → Diagnose MR suggestions**, paste the link and select **Check MR**.
3. Read the result. **Copy diagnostics** copies the outcome, connection mode and available flags, counts and HTTP status. It excludes the link, project, usernames, credentials and comment text. Keep the raw GitLab response and browser request headers private.

The check refreshes the author list and inspects one eligible MR. It bypasses cached previews and the normal per-poll budget. It never starts a task or connects a repository. If the comment qualifies, the web app refreshes **Suggestions**. Several comments on one MR can share a row.

## Pending comments but no suggestion

A positive **Pending in batch** count means the factory found qualifying feedback. If the diagnostic bypassed a cached preview, it read fresh comments. When the result is `not_writable`, the project did not match a connected repository and the check for starting work on that project failed. For a personal connection, search for the exact project in **Choose repository**. If it appears under **You can work on**, older deployments may have missed Developer access inherited through a group.

The diagnostic now includes `projectAccess` for this check. It never pushes to test access.

- `not_found` — The project lookup returned 404. Check visibility and whether the GitLab proxy accepts encoded subgroup paths.
- `archived` or `no_default_branch` — GitLab marked the project archived or did not return a default branch.
- `developer_unconfirmed` — GitLab did not confirm Developer access. Check the reported project role and group membership. A role of `none` means the project response reported no qualifying role.
- `direct` or `membership` — GitLab confirmed at least Developer access through project permissions or the [filtered project list](https://docs.gitlab.com/api/projects/#list-all-projects). Branch protection and token scopes still apply. Automatic starts require a connected project.

## Interpret the result

| Result                                                | What to check                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `missing_login` or `loginMapped: false`               | With a shared token, the catalog entry for your sign-in email needs `scm.gitlab` set to your GitLab username without `@`. See the [example catalog](../config/factory.example.yaml). New SSO accounts start without this mapping. A factory-created MR can still match through your original task.    |
| `outside_catalog`, `read_only_repo` or `not_writable` | Compare the GitLab project path including subgroups with the catalog slug. Check the GitLab provider, your project access and whether the project permits changes.                                                                                                                                    |
| `not_listed`, `wrong_instance` or `stale`             | Check the configured GitLab URL including any path prefix, MR author, token visibility and whether the MR is still open. The search covers up to 200 recently updated open MRs per author and excludes forks and archived projects. A missing match does not reveal whether someone else’s MR exists. |
| `active_task`, `dismissed` or `seen`                  | An active task hides that MR, including while waiting for input. A dismissal or completed task hides comments through the corresponding note ID.                                                                                                                                                      |
| `zero_count`                                          | GitLab’s MR list reported zero user comments, so normal scans skip discussions. The diagnostic still reads them. A positive pending count indicates a discrepancy between the two responses.                                                                                                          |
| `missing_note` or `no_comments`                       | Check the comment link and whether the connection can see the comment. The first 200 discussion items are read. The 30 oldest eligible threads form the next batch.                                                                                                                                   |
| `gitlab_error`                                        | The stage identifies the failed lookup. Check authentication for 401, access for 403 and rate limiting for 429. An absent status can indicate a network or response problem.                                                                                                                          |
| `eligible`                                            | Look for the MR under **Suggestions** and expand the list. Normal refreshes run every two minutes while Tasks is visible. The API can reuse unchanged comment previews for five minutes.                                                                                                              |

## If the diagnostic menu is missing

On an older deployment, open the browser’s developer tools, select **Network**, reload **Tasks** and filter by `suggestions`. Use the requests already made by your signed-in browser.

- `GET /v1/suggestions/automation` returning JSON `null` means suggestions are unavailable. Check `AF_SCM_GITLAB_MODE=read-write` and whether GitLab sign-in or a factory token is configured. An empty `enabled` array means automatic starts are off.
- `GET /v1/suggestions` returning an empty array under `suggestions` means no suggestions reached your account on this poll. Check your username mapping, catalog and active tasks first. A 502 means a GitLab lookup failed.
- If these routes return 404, check the deployed revision and the reverse proxy’s API routing. The new account menu and `POST /v1/suggestions/diagnose` require the matching web and API revision.
