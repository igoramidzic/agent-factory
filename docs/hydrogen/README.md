# Company code reviews for Hydrogen

Hydrogen answers one question for each assigned task. **Does the company code need a change that upstream cannot identify on its own?**

## Update before every review

**Always bring the latest upstream `main` into local `igor-dev` before starting a numbered task.** A request to do a task includes this update, even when it names only the task number.

1. Follow the [snapshot update guide](update-the-code.md). Fast-forward `igor-dev` from its GitLab origin, get a fresh separate copy of upstream `main` and read the assigned task from that copy.
2. If the upstream revision is missing from `igor-dev`, merge a local snapshot of its files while preserving company changes. Never pull upstream Git history into GitLab or connect the remotes.
3. Verify the imported revision matches the fresh upstream revision. If the update is blocked, report **Undetermined** with the reason and stop. Do not review stale code.

After the update, the review is read-only. Compare source files, including versioned configuration, on the company laptop. Do not push. Do not run tests, builds, migrations or pipelines, deploy anything, use the live app or query running services. Do not ask Igor for inputs, approvals, manual checks or other follow-up work.

## Open reviews

Each review is independent. Read only the assigned task and use the [source comparison guide](update-the-code.md).

| Task                                                                                  | Company code to review                                                  |
| ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [01 · Python and .NET](01-python-and-dotnet.md)                                       | Image overrides, .NET 8 requirements and package sources                |
| [02 · Service scaling](02-one-copy-of-the-service.md)                                 | Revision minimums and concurrency limits for task streams               |
| [03 · Container history and notifications](03-container-history-and-notifications.md) | Retention rules, history consumers and notification overrides           |
| [04 · Task stages and timeline](04-clearer-task-stages.md)                            | Custom navigation, task views and event handling                        |
| [05 · Merge requests](05-merge-request-names-and-threads.md)                          | Publishing, feedback, security checks and automatic tasks               |
| [06 · Task composer](06-task-composer.md)                                             | Submission clients, repository selection, drafts, search and onboarding |
| [07 · Repository links](07-repository-links.md)                                       | GitLab URL handling and task response consumers                         |
| [08 · Cancellation and resume](08-task-cancellation.md)                               | Runner routes, cancellation state and follow-up controls                |
| [10 · Kaniko job environment](10-kaniko-job-environment.md)                           | Project-level control of the Kaniko executor environment                |
| [16 · pytest in task images](16-pytest.md)                                            | Python interpreter, image packages and private package sources          |
| [18 · Service task titles](18-service-task-titles.md)                                 | Main service model settings and access for early titles                 |
| [19 · Embedded Pi SDK](19-pi-sdk.md)                                                  | Private AI SDK controls and transcript consumers                        |
| [20 · Warm runners](20-warm-runners.md)                                               | Private cleanup rules and runner call allowlists during idle windows    |
| [21 · Workspace release](21-workspace-release.md)                                     | Private task detail projections and release route restrictions          |
| [22 · Workspace extensions](22-workspace-extensions.md)                               | Private idle limits and extension route filters                         |
| [23 · Pi runner settings](23-pi-runner-settings.md)                                   | Private image defaults, credential mounts and runner overrides          |
| [24 · Coverage job](24-coverage-job.md)                                               | PostgreSQL availability in private GitLab coverage jobs                 |
| [25 · Agent connections](25-agent-connections.md)                                     | Gateway routes and authentication headers for hosted MCP                |
| [26 · GitLab project discovery](26-gitlab-project-discovery.md)                       | Caller identity and project permissions for MCP repository selection    |
| [27 · Task source compatibility](27-task-origin.md)                                   | Private task consumers with a fixed set of creation sources             |
| [28 · Runner model routing](28-runner-model-routing.md)                               | Runner model overrides and private routing for Claude on Vertex         |
| [29 · Task model picker](29-task-model-picker.md)                                     | API model list and default in service configuration                     |
| [30 · Task thinking level](30-task-thinking-level.md)                                 | Model list order, API effort setting and reasoning on private routes    |
| [31 · Conversation summary output limit](31-summary-output-limit.md)                  | Private model routing and output limits for the summary retry           |
| [32 · Default service titles](32-default-service-titles.md)                           | Service model access and explicit title overrides in private templates  |
| [33 · Task clarification replies](33-clarification-input.md)                          | Private handlers and database constraints for clarification replies     |
| [34 · Runner starts](34-runner-starts.md)                                             | Job task count, retries and independent launch paths                    |
| [35 · Dispatcher revisions](35-dispatcher-revisions.md)                               | Older dispatchers sharing a queue during service rollouts               |
| [36 · Task page versions](36-task-page-versions.md)                                   | Web bundle and API versions during a release                            |
| [37 · External PostgreSQL](37-external-postgres.md)                                   | Image overrides and startup checks that require PostgreSQL binaries     |
| [38 · Provider workspaces](38-provider-workspaces.md)                                 | Private catalog synchronization and workspace uniqueness                |
| [39 · Private conversation isolation](39-private-conversations.md)                    | Company-only task readers and box queue queries                         |
| [40 · GitLab access for private chat](40-conversation-repository-access.md)           | Company-only GitLab credential and repository filters                   |
| [41 · Private execution runners](41-private-execution-runners.md)                     | Company runner isolation and private RPC restrictions                   |
| [42 · Draft transport](42-private-draft-transport.md)                                 | Private runner RPC body limits and draft fields                         |
| [43 · Private publication routing](43-private-publication-routing.md)                 | Company queue predicates and runner RPC allowlists                      |
| [44 · Personal review scope](44-personal-review-scope.md)                             | Company restrictions on reading MRs outside the selected catalog        |
| [45 · Personal GitLab actions](45-personal-gitlab-actions.md)                         | Personal credential routing and separate action permissions             |
| [46 · Saved environment runners](46-environment-runners.md)                           | Company template overrides and filters on pinned environment settings   |
| [47 · Account preferences](47-account-preferences.md)                                 | Private consumers of the removed tour completion field and endpoint     |
| [48 · Task and chat privacy](48-task-privacy.md)                                      | Private task readers and overrides for team visibility                  |
| [49 · Chat title routing](49-chat-title-routing.md)                                   | Service title overrides and private chat model restrictions             |

## Report

Start with the upstream revision and whether it was imported, already current or blocked. Give a short finding for the assigned question, then stop.

- **Change needed** — Identify the company component, the incompatibility in its source and the smallest change that would resolve it.
- **No company change needed** — State which code supports that conclusion.
- **Undetermined** — Name the missing source or unresolved dependency and limit the conclusion accordingly. Do not turn the gap into a checklist.

Keep private paths, hostnames, credentials and source excerpts on the laptop. Use component names and placeholders in the report.
