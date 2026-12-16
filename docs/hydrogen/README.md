# Company code reviews for Hydrogen

Hydrogen answers one question for each assigned task. **Does the company code need a change that upstream cannot identify on its own?**

Compare source files, including versioned configuration, on the company laptop. Keep both repositories unchanged. Do not run tests, builds, migrations or pipelines, deploy anything, use the live app or query running services. Do not ask Igor for inputs, approvals, manual checks or other follow-up work.

## Open reviews

Each review is independent. Read only the assigned task and use the [source comparison guide](update-the-code.md).

| Task                                                                                  | Company code to review                                        |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| [01 · Python and .NET](01-python-and-dotnet.md)                                       | Image customizations and package sources                      |
| [02 · Service scaling](02-one-copy-of-the-service.md)                                 | Terraform and CI settings that keep old revisions running     |
| [03 · Container history and notifications](03-container-history-and-notifications.md) | Retention rules, history consumers and notification overrides |
| [04 · Task stages and timeline](04-clearer-task-stages.md)                            | Custom navigation, task views and event handling              |
| [05 · Merge requests](05-merge-request-names-and-threads.md)                          | Naming rules, templates and discussion adapters               |
| [06 · Task composer](06-task-composer.md)                                             | Submission clients, repository selection, drafts and search   |
| [07 · Repository links](07-repository-links.md)                                       | GitLab URL handling and task response consumers               |
| [08 · Cancellation and resume](08-task-cancellation.md)                               | Runner routes, cancellation state and follow-up controls      |
| [09 · Kaniko memory](09-kaniko-memory.md)                                             | Kaniko cache settings and Rust installer overrides            |

## Report

Give a short finding for the assigned question, then stop.

- **Change needed** — Identify the company component, the incompatibility in its source and the smallest change that would resolve it.
- **No company change needed** — State which code supports that conclusion. An upstream change missing from an older snapshot alone requires no company edit.
- **Undetermined** — Name the missing source or unresolved dependency and limit the conclusion accordingly. Do not turn the gap into a checklist.

Keep private paths, hostnames, credentials and source excerpts on the laptop. Use component names and placeholders in the report.
